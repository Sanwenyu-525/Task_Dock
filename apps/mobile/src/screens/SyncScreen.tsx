// 同步中心：已配对连接展示真实状态，可测试连通性、立即同步、配置前台自动同步与附件传送。
// 同步范围：普通记录双向；小说正文只读镜像，批注双向、阅读进度与明确提交的草稿上行；附件走独立通道。
import { useCallback, useEffect, useRef, useState } from "react";
import { ScrollView, StyleSheet, Text, View } from "react-native";

import { AppBar } from "../components/AppBar";
import { Badge } from "../components/Badge";
import { EmptyState } from "../components/EmptyState";
import { GlassCard } from "../components/GlassCard";
import { PressableScale } from "../components/PressableScale";
import { SettingActionRow } from "../components/SettingActionRow";
import { SettingRow } from "../components/SettingRow";
import { SettingSection } from "../components/SettingSection";
import { ToggleSwitch } from "../components/ToggleSwitch";
import { useToast } from "../feedback/ToastProvider";
import { countDeferredLifeChanges } from "../db/lifeSync";
import {
  connectionSignal,
  isConnectionCancelled,
  loadConnection,
  readToken,
  type PairedConnection,
  withLocalConnectionQueue,
  withSyncConnection,
} from "../db/syncConnection";
import { describeError } from "../lib/errors";
import { useWindowInsets } from "../lib/insets";
import type { Nav } from "../lib/nav";
import {
  loadSyncStatus,
  requestAutoSync,
  saveAutoSyncSettings,
  subscribeSyncStatus,
  type AutoSyncSettings,
  type SyncStatusSnapshot,
} from "../lib/sync/autoSync";
import { transferPendingAttachments } from "../lib/sync/attachmentTransfer";
import {
  loadBackgroundPullSettings,
  saveBackgroundPullSettings,
} from "../lib/sync/backgroundPull";
import { isLegacyConnection } from "../lib/sync/connectionState";
import { syncNow } from "../lib/sync/engine";
import {
  AUTHORIZATION_LABEL,
  CONNECTION_LABEL,
  authorizationTone,
  connectionTone,
  getLinkState,
  hasCredentials,
  hydrateLinkState,
  reportLinkUnknown,
  useLinkState,
} from "../lib/sync/linkState";
import { useTheme } from "../theme/ThemeProvider";
import { font, radius, space } from "../theme/tokens";
import { ConnectionAddressEditor } from "./ConnectionAddressEditor";
import { useConnectionTest } from "./useConnectionTest";
import { useUnpairConnection } from "./useUnpairConnection";

function formatStamp(iso: string | null): string {
  if (!iso) return "尚未连接";
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return "尚未连接";
  const pad = (value: number) => String(value).padStart(2, "0");
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(
    date.getHours(),
  )}:${pad(date.getMinutes())}`;
}

function fingerprintLabel(value: string): string {
  if (value.length === 8) return `${value.slice(0, 4)}-${value.slice(4)}`;
  if (value.length === 64) return `${value.slice(0, 8)}…${value.slice(-8)}`;
  return value;
}

export function SyncScreen({ nav }: { nav: Nav }) {
  const { tokens } = useTheme();
  const insets = useWindowInsets();
  const [storedConnection, setConnection] = useState<PairedConnection | null>(null);
  const [storedHasToken, setHasToken] = useState(false);
  const [metaOn, setMetaOn] = useState<AbortSignal | null>(null);
  /**
   * 配对授权与当前连接是两个独立状态，统一来自 linkState：
   * 这里不再维护「invalid」这样的本地布尔值，避免与文件互传/配对页互相矛盾。
   */
  const link = useLinkState();
  const [signal, setSignal] = useState(connectionSignal);
  // Pairing invalidates the old signal before the committed link state
  // changes. Drop old queue display at that first boundary.
  useEffect(() => {
    const invalidate = () => { const next = connectionSignal(); if (next !== signal) setSignal(next); };
    signal.addEventListener("abort", invalidate, { once: true });
    invalidate();
    return () => signal.removeEventListener("abort", invalidate);
  }, [signal]);
  const [loadedOn, setLoadedOn] = useState<AbortSignal | null>(null);
  const loading = loadedOn !== signal || signal.aborted;
  const metaCurrent = metaOn === signal && !signal.aborted;
  // Keep the address editor mounted through its own committed migration
  // callback. Hide the old metadata and disable its controls until the new
  // source is actually read, rather than interrupting a verified update.
  const connection = storedConnection;
  const hasToken = storedHasToken;
  const [syncingOn, setSyncingOn] = useState<AbortSignal | null>(null);
  const syncing = syncingOn === signal;
  const [queueSnapshot,setQueueSnapshot]=useState<{signal:AbortSignal;status:SyncStatusSnapshot}|null>(null);
  const queueStatus=queueSnapshot?.signal===signal&&!signal.aborted?queueSnapshot.status:null;
  const pendingOps = queueStatus?.queueCountsVerified ? queueStatus.pendingOps : null;
  const pendingAttachments = queueStatus?.attachmentCountVerified ? queueStatus.pendingAttachments : null;
  const conflictCount = queueStatus?.queueCountsVerified ? queueStatus.conflictCount : null;
  const lastResult = queueStatus?.lastResult ?? null;
  const autoNote = queueStatus?.lastAutoNote ?? null;
  const [deferredSnapshot, setDeferredSnapshot] = useState<{signal:AbortSignal;count:number|null}|null>(null);
  const deferredCount = deferredSnapshot?.signal === signal && !signal.aborted ? deferredSnapshot.count : null;
  const [autoSettings, setAutoSettings] = useState<AutoSyncSettings | null>(null);
  const [backgroundPullEnabled, setBackgroundPullEnabled] = useState(false);
  const [transferringOn, setTransferringOn] = useState<AbortSignal | null>(null);
  const transferring = transferringOn === signal;
  const mounted = useRef(true);
  const refreshSequence=useRef(0);
  const manualRun = useRef<AbortSignal | null>(null);

  const { showToast } = useToast();
  const { testing, testConnection } = useConnectionTest(connection, mounted, setHasToken);
  const { unpair, unpairing } = useUnpairConnection(connection, mounted, () => {
    setConnection(null);
    setHasToken(false);
    setQueueSnapshot(null);
    setDeferredSnapshot(null);
  }, "bottom");
  const testDisabled = unpairing || testing || loading || !metaCurrent;
  const syncDisabled = unpairing || syncing || loading || !metaCurrent;

  const refresh = useCallback(async () => {
    if (signal.aborted) return;
    const id=++refreshSequence.current;
    const current=()=>mounted.current&&!signal.aborted&&refreshSequence.current===id;
    try {
      // The fresh generation may still be waiting for its pairing commit.
      // Release the FIFO before the independent/possibly slow page reads.
      await withLocalConnectionQueue(async () => undefined);
      if (!current()) return;
      // Cold hydration is idempotent; never start it under a new signal
      // while the old connection metadata is still awaiting its reset.
      void hydrateLinkState().catch(() => undefined);
      const [meta, token, deferred, background] = await Promise.all([
        loadConnection(), readToken(), countDeferredLifeChanges().catch(() => null), loadBackgroundPullSettings(),
        // Publish all queue/result fields through the same guarded status
        // subscription. A second set of independent DB reads could race it.
        loadSyncStatus(),
      ]);
      if (!current()) return;
      setConnection(meta);
      setHasToken(Boolean(token));
      setMetaOn(signal);
      setDeferredSnapshot({signal,count:deferred});
      setBackgroundPullEnabled(background.enabled);
    } catch (error) {
      if (current()) showToast(`读取同步状态失败：${describeError(error)}`, "danger");
    } finally {
      if (current()) setLoadedOn(signal);
    }
  }, [showToast, signal]);

  useEffect(() => {
    mounted.current = true;
    void refresh();
    // 自动同步/附件传送完成后实时刷新计数，不靠轮询
    const unsubscribe = subscribeSyncStatus((snapshot) => {
      if (!mounted.current || signal.aborted) return;
      setAutoSettings(snapshot.settings);
      setQueueSnapshot({signal,status:snapshot});
    });
    return () => {
      mounted.current = false;
      unsubscribe();
    };
  }, [refresh, signal]);

  const updateAutoSettings = useCallback(
    async (patch: Partial<AutoSyncSettings>) => {
      try {
        const next = await saveAutoSyncSettings(patch);
        if (!mounted.current) return;
        setAutoSettings(next);
        showToast("同步设置已保存", "success", "bottom");
      } catch (error) {
        if (mounted.current) showToast(`保存设置失败：${describeError(error)}`, "danger", "bottom");
      }
    },
    [showToast],
  );

  const updateBackgroundPull = useCallback(
    async (enabled: boolean) => {
      try {
        const next = await saveBackgroundPullSettings({ enabled });
        if (!mounted.current) return;
        setBackgroundPullEnabled(next.enabled);
        showToast("同步设置已保存", "success", "bottom");
      } catch (error) {
        if (mounted.current) showToast(`保存设置失败：${describeError(error)}`, "danger", "bottom");
      }
    },
    [showToast],
  );

  /** 已配对 = 授权状态为已配对；电脑是否在线由 link.connection 单独表达 */
  const paired = link.authorization === "paired";
  const transferDisabled = unpairing || transferring || loading || !metaCurrent || !paired;
  const authBlocked =
    link.authorization === "auth_invalid" || link.authorization === "security_error";
  const credentials = hasCredentials(link.authorization);

  const onAddressUpdated = useCallback(async (next: PairedConnection) => {
    // Migration rotates the old lease after commit. Re-check the returned
    // identity on the new lease before displaying it or scheduling normal sync.
    const nextSignal = connectionSignal();
    await withSyncConnection(nextSignal, next, async current => {
      if (!mounted.current || nextSignal.aborted) return;
      setConnection(current);
      setMetaOn(nextSignal);
      if (getLinkState().authorization === "paired") {
        reportLinkUnknown(); // Never clear persistent authorization/security markers.
        requestAutoSync("manual_after_save"); // respects foreground, network and user settings
      }
      showToast("连接地址已更新，配对和待同步数据保留", "success", "bottom");
    }).catch(() => undefined); // A competing pairing owns the new page now.
  }, [showToast]);

  const runSync = useCallback(async () => {
    if (manualRun.current === signal || syncDisabled || !paired || signal.aborted || signal !== connectionSignal()) return;
    manualRun.current = signal;
    setSyncingOn(signal);
    try {
      const outcome = await syncNow();
      if (signal.aborted || signal !== connectionSignal()) return;
      // The just-settled database, not only the wire cursor, tells us which
      // records still require delivery, authoritative readback or a decision.
      // Publish even if this page left: a newly opened same-source screen
      // may already have rendered while the round was still in flight.
      const status=await loadSyncStatus();
      if (!mounted.current || signal.aborted) return;
      const received = outcome.applied + outcome.deleted;
      const conflicts=status.conflictCount+status.annotationConflictCount;
      const endpointComplete=outcome.pullComplete===true;
      const queueVerified=status.queueCountsVerified&&status.annotationVerified;
      const complete=endpointComplete&&!outcome.error&&queueVerified&&status.attachmentCountVerified&&status.pendingOps===0&&status.annotationReadbackPending===0&&
        status.annotationKindBlocked===0&&status.protectedDrafts===0&&conflicts===0&&outcome.conflicts===0&&outcome.rejected===0&&outcome.deferred===0;
      const extras = [
        outcome.deleted > 0 ? `删除 ${outcome.deleted}` : "",
        outcome.stale > 0 ? `旧数据 ${outcome.stale}` : "",
        outcome.deferred > 0 ? `延后 ${outcome.deferred}` : "",
        outcome.rejected > 0 ? `拒绝 ${outcome.rejected}` : "",
      ]
        .filter(Boolean)
        .join("，");
      showToast(
        `${complete ? "同步完成" : "本轮同步"}：接收 ${received}${extras ? `（${extras}）` : ""}，发送 ${outcome.pushed}` +
          (conflicts > 0 ? `，${conflicts} 条冲突待处理` : outcome.conflicts > 0 ? "，本轮冲突需核对" : "") +
          (status.pendingOps > 0 ? `，${status.pendingOps} 条待发送` : "") +
          (status.annotationReadbackPending > 0 ? `，${status.annotationReadbackPending} 条批注已确认、待回读` : "") +
          (status.annotationKindBlocked > 0 ? `，${status.annotationKindBlocked} 条摘录/批注类型${status.annotationKindCapability==="unsupported"?"待电脑端支持":"待核验"}，已保留本机` : "") +
          (status.protectedDrafts > 0 ? `，${status.protectedDrafts} 份受保护草稿未参与发送` : "") +
          (!queueVerified ? "，队列状态尚未确认" : "") +
          (!status.attachmentCountVerified ? "，附件状态尚未确认" : "") +
          (endpointComplete ? "" : "，尚未确认拉取完毕，可继续同步"),
        complete ? "success" : "info",
        "bottom",
      );
      await refresh();
      if (mounted.current && !signal.aborted && autoSettings?.autoTransferAttachments) {
        const transfer = await transferPendingAttachments().catch(() => null);
        if (mounted.current && !signal.aborted && transfer && transfer.sent > 0) {
          showToast(`同步顺带发送 ${transfer.sent} 个附件到电脑`, "success", "bottom");
        }
      }
    } catch (error) {
      if (!signal.aborted && signal === connectionSignal() && !isConnectionCancelled(error)) {
        if (!mounted.current) {
          await loadSyncStatus().catch(() => undefined);
          return;
        }
        showToast(`同步失败：${describeError(error)}`, "danger", "bottom");
        // The engine may have actually committed some pages or ACKs before
        // a later read failed. Direct/manual sync does not run the scheduler
        // completion subscription; show those real persisted partial effects.
        await refresh();
      }
    } finally {
      if (manualRun.current === signal) manualRun.current = null;
      if (mounted.current && !signal.aborted) setSyncingOn(null);
    }
  }, [autoSettings?.autoTransferAttachments, refresh, showToast, signal, syncDisabled, paired]);

  /** 手动发送待传附件：pending/failed 逐条重试，单条失败不影响其他附件 */
  const sendAttachments = useCallback(async () => {
    if (transferring || signal.aborted) return;
    setTransferringOn(signal);
    try {
      const outcome = await transferPendingAttachments();
      if (!mounted.current || signal.aborted) return;
      if (outcome.unavailable) {
        showToast(outcome.message ?? "尚未配对，无法发送附件", "warn", "bottom");
      } else if (outcome.failed > 0) {
        showToast(
          `已发送 ${outcome.sent} 个，${outcome.failed} 个失败：${outcome.errors[0] ?? "未知原因"}`,
          "danger",
          "bottom",
        );
      } else if (outcome.sent > 0) {
        showToast(`已发送 ${outcome.sent} 个附件到电脑`, "success", "bottom");
      } else if (outcome.skipped > 0) {
        // 自动同步正在传同一批附件：不重复上传，也不报成失败
        showToast(`${outcome.skipped} 个附件正在传输，本次已跳过`, "info", "bottom");
      } else {
        showToast("没有待发送的附件", "info", "bottom");
      }
      await refresh();
    } catch (error) {
      if (mounted.current && !signal.aborted && !isConnectionCancelled(error)) {
        showToast(`发送附件失败：${describeError(error)}`, "danger", "bottom");
      }
    } finally {
      if (mounted.current && !signal.aborted) setTransferringOn(null);
    }
  }, [refresh, showToast, signal, transferring]);

  const toneColor = (tone: "ok" | "warn" | "danger" | "muted") =>
    tone === "ok"
      ? tokens.ok
      : tone === "warn"
        ? tokens.warn
        : tone === "danger"
          ? tokens.danger
          : tokens.faint;

  return (
    <View style={styles.container}>
      <AppBar
        title="同步"
        badge={
          credentials ? (
            <Badge
              label={AUTHORIZATION_LABEL[link.authorization]}
              tone={authorizationTone(link.authorization) === "ok" ? "active" : "unimplemented"}
            />
          ) : undefined
        }
        onBack={nav.back}
      />

      <ScrollView
        contentContainerStyle={[styles.content, { paddingBottom: 48 + insets.bottom }]}
        showsVerticalScrollIndicator={false}
      >
        <GlassCard style={styles.card}>
          <View style={styles.statusGroup}>
            <View style={styles.statusRow}>
              <View
                style={[styles.dot, { backgroundColor: toneColor(authorizationTone(link.authorization)) }]}
              />
              <Text style={[styles.statusLabel, { color: tokens.muted }]}>配对授权</Text>
              <Text style={[styles.statusValue, { color: tokens.text }]}>
                {loading || !link.loaded ? "读取中…" : AUTHORIZATION_LABEL[link.authorization]}
              </Text>
            </View>
            <View style={styles.statusRow}>
              <View
                style={[styles.dot, { backgroundColor: toneColor(connectionTone(link.connection)) }]}
              />
              <Text style={[styles.statusLabel, { color: tokens.muted }]}>当前连接</Text>
              <Text style={[styles.statusValue, { color: tokens.text }]}>
                {loading || !link.loaded ? "读取中…" : CONNECTION_LABEL[link.connection]}
              </Text>
            </View>
          </View>
          {connection && hasToken ? (
            <>
              {metaCurrent ? <>
              <Text style={[styles.serverName, { color: tokens.text }]}>
                {connection.serverName}
              </Text>
              <Text style={[styles.cardHint, { color: tokens.textSoft }]}>
                {connection.baseUrl}
              </Text>
              {link.authorization === "security_error" ? (
                <Text style={[styles.cardHint, { color: tokens.danger }]}>
                  {isLegacyConnection(connection)
                    ? "桌面端协议已升级（TLS 加密传输），旧连接不再受支持；请重新扫码配对，本机数据不会被删除。"
                    : "桌面端证书指纹校验失败（可能存在中间人），已拒绝传输。请人工确认后重新扫码配对。"}
                </Text>
              ) : link.authorization === "auth_invalid" ? (
                <Text style={[styles.cardHint, { color: tokens.danger }]}>
                  桌面端已撤销该设备或令牌已失效，请重新配对；本机数据不会被删除。
                </Text>
              ) : connection.fingerprint ? (
                <Text style={[styles.cardHint, { color: tokens.muted }]}>
                  设备指纹 {fingerprintLabel(connection.fingerprint)} · 上次成功连接{" "}
                  {formatStamp(link.lastSuccessAt ?? connection.lastSeenAt)}
                </Text>
              ) : (
                <Text style={[styles.cardHint, { color: tokens.muted }]}>
                  上次成功连接 {formatStamp(link.lastSuccessAt ?? connection.lastSeenAt)}
                </Text>
              )}
              </> : <Text style={[styles.cardHint, { color: tokens.textSoft }]}>连接信息尚未确认</Text>}
              <View style={!metaCurrent ? { display: "none" } : undefined}>
              <ConnectionAddressEditor
                key={`${connection.pairingId ?? connection.pairedAt}:${connection.baseUrl}`}
                connection={connection}
                signal={signal}
                disabled={loading || !metaCurrent || !link.loaded || !paired || unpairing || testing || syncing || transferring}
                onUpdated={onAddressUpdated}
              />
              </View>
              {metaCurrent && link.lastError &&
              (link.connection === "offline" ||
                link.connection === "timeout" ||
                link.connection === "untrusted") ? (
                <Text style={[styles.cardHint, { color: tokens.warn }]}>
                  失败原因：{link.lastError}
                  {link.connection !== "untrusted" ? "（配对仍有效，可稍后重新检测）" : ""}
                </Text>
              ) : null}
            </>
          ) : (
            <Text style={[styles.cardHint, { color: tokens.textSoft }]}>
              {!metaCurrent && (loading || credentials)
                ? "连接信息尚未确认"
                : connection
                  ? "连接信息存在，但本机令牌缺失或已损坏；请重新配对。"
                  : "与桌面端在同一 Wi-Fi 下完成配对后，这里会显示设备与最近连接时间。"}
            </Text>
          )}
          <SettingActionRow
            label="处理冲突"
            helper="两台设备同时修改同一条数据时，会在这里逐条选择保留哪一版"
            chevron
            onPress={() => nav.push("conflict")}
            trailing={
              conflictCount === null ? <Text style={[styles.busyText, { color: tokens.muted }]}>—</Text>
                : conflictCount > 0 ? <Badge label={`${conflictCount} 待处理`} tone="unimplemented" /> : undefined
            }
          />
          {queueStatus?.annotationConflictCount ? (
            <SettingActionRow label="批注冲突" helper="在小说批注列表中处理" chevron
              onPress={() => nav.push("novels")}
              trailing={<Badge label={`${queueStatus.annotationConflictCount} 待处理`} tone="unimplemented" />} />
          ) : null}
          <SettingActionRow
            label="生活同步待处理"
            helper="依赖未到、本机修改未发送、同名商品、重复票据或数据校验失败的生活变更"
            chevron
            onPress={() => nav.push("sync_deferred")}
            trailing={
              deferredCount === null ? <Text style={[styles.busyText, { color: tokens.muted }]}>—</Text>
                : deferredCount > 0 ? <Badge label={`${deferredCount} 条`} tone="unimplemented" /> : undefined
            }
          />
        </GlassCard>

        <View style={styles.tiles}>
          <View style={[styles.tile, { backgroundColor: tokens.card, borderColor: tokens.cardBorder }]}>
            <Text style={[styles.tileLabel, { color: tokens.muted }]}>待发送操作</Text>
            <Text style={[styles.tileValue, { color: tokens.accentText }]}>{pendingOps ?? "—"}</Text>
          </View>
          <View style={[styles.tile, { backgroundColor: tokens.card, borderColor: tokens.cardBorder }]}>
            <Text style={[styles.tileLabel, { color: tokens.muted }]}>待传附件</Text>
            <Text style={[styles.tileValue, { color: tokens.textSoft }]}>{pendingAttachments ?? "—"}</Text>
          </View>
          <View style={[styles.tile, { backgroundColor: tokens.card, borderColor: tokens.cardBorder }]}>
            <Text style={[styles.tileLabel, { color: tokens.muted }]}>上次接收</Text>
            <Text style={[styles.tileValue, { color: tokens.textSoft }]}>
              {lastResult ? lastResult.applied + lastResult.deleted : "—"}
            </Text>
          </View>
        </View>

        {queueStatus && (!queueStatus.queueCountsVerified || !queueStatus.attachmentCountVerified ||
          (paired && !queueStatus.annotationVerified)) ? (
          <Text style={[styles.lastResult, { color: tokens.warn }]}>队列状态尚未确认</Text>
        ) : null}
        {!!queueStatus?.annotationReadbackPending && (
          <GlassCard style={styles.attachmentCard}>
            <Text style={[styles.cardHint, { color: tokens.textSoft }]}>批注：{queueStatus.annotationReadbackPending} 条已确认，待回读</Text>
            {paired ? (
              <PressableScale accessibilityLabel="继续同步" disabled={syncDisabled} onPress={() => void runSync()}
                contentStyle={[styles.secondaryButton, { borderColor: tokens.cardBorder }]}>
                <Text style={[styles.secondaryText, { color: tokens.accentText }]}>{syncing ? "正在同步…" : "继续同步"}</Text>
              </PressableScale>
            ) : null}
          </GlassCard>
        )}
        {!!queueStatus?.annotationKindBlocked && (
          <Text style={[styles.lastResult, { color: tokens.warn }]}>
            {queueStatus.annotationKindBlocked} 条摘录/批注已保留本机 · {queueStatus.annotationKindCapability==="unsupported" ? "当前电脑端版本不支持类型同步" : "类型同步待核验"}
          </Text>
        )}
        {!!queueStatus?.protectedDrafts && (
          <Text style={[styles.lastResult, { color: tokens.warn }]}>受保护草稿：{queueStatus.protectedDrafts} 份仅保留本机，未参与发送</Text>
        )}

        {pendingAttachments !== null && pendingAttachments > 0 ? (
          <GlassCard style={styles.attachmentCard}>
            <Text style={[styles.cardHint, { color: tokens.textSoft }]}>
              {pendingAttachments} 个采集附件还在本机。照片/录音不会自动上传，除非你手动发送或开启
              「自动传送附件」。文本内容（收集箱正文）仍会正常同步。
            </Text>
            <PressableScale
              onPress={() => void sendAttachments()}
              disabled={transferDisabled}
              accessibilityLabel="发送待传附件到电脑"
              contentStyle={[
                styles.secondaryButton,
                {
                  borderColor: tokens.cardBorder,
                  opacity: transferDisabled ? 0.5 : 1,
                },
              ]}
            >
              <Text style={[styles.secondaryText, { color: tokens.accentText }]}>
                {transferring ? "正在发送附件…" : paired ? "发送待传附件" : "配对后可发送"}
              </Text>
            </PressableScale>
          </GlassCard>
        ) : null}

        {lastResult ? (
          <Text style={[styles.lastResult, { color: tokens.muted }]}>
            上次同步 {formatStamp(new Date(lastResult.at).toISOString())} · 接收{" "}
            {lastResult.applied + lastResult.deleted}
            {lastResult.deleted > 0 ? `（删除 ${lastResult.deleted}）` : ""} · 发送 {lastResult.pushed}
            {lastResult.stale > 0 ? ` · 旧数据 ${lastResult.stale}` : ""}
            {lastResult.deferred > 0 ? ` · 延后 ${lastResult.deferred}` : ""}
            {lastResult.rejected > 0 ? ` · 拒绝 ${lastResult.rejected}` : ""}
            {lastResult.conflicts > 0 ? ` · 冲突 ${lastResult.conflicts}` : ""}
            {lastResult.pullComplete === false ? " · 尚未确认拉取完毕" : ""}
            {lastResult.error ? ` · 失败：${lastResult.error}` : ""}
          </Text>
        ) : null}

        <SettingSection icon="desktop" title="已配对设备">
          {!metaCurrent && (loading || credentials) ? (
            <Text style={[styles.cardHint, { color: tokens.muted }]}>连接信息尚未确认</Text>
          ) : connection && hasToken ? (
            <SettingActionRow
              label={connection.serverName}
              helper={`${connection.baseUrl} · 上次成功连接 ${formatStamp(
                link.lastSuccessAt ?? connection.lastSeenAt,
              )}`}
              disabled={testDisabled}
              onPress={() => void testConnection()}
              trailing={
                testing || link.connection === "checking" ? (
                  <Text style={[styles.busyText, { color: tokens.muted }]}>测试中…</Text>
                ) : authBlocked ? (
                  <Badge label="需重新配对" tone="unimplemented" />
                ) : link.connection === "offline" || link.connection === "timeout" ? (
                  <Badge label="重新检测" tone="unimplemented" />
                ) : (
                  <Badge label="连接测试" tone="active" />
                )
              }
            />
          ) : (
            <EmptyState
              icon="sync"
              title="还没有配对设备"
              hint="先在桌面端发起配对，设备会出现在这里；撤销设备不会清空本机数据"
            />
          )}
        </SettingSection>

        <SettingSection icon="settings" title="同步设置">
          <SettingActionRow
            label="前台自动同步"
            helper="回到应用、或写完一条内容后自动补齐；最短间隔 5 分钟，失败按 30s→5min 退避"
            trailing={
              <ToggleSwitch
                value={autoSettings?.enabled ?? true}
                onChange={(value) => void updateAutoSettings({ enabled: value })}
                accessibilityLabel="前台自动同步"
              />
            }
          />
          <SettingActionRow
            label="仅 Wi-Fi 下同步"
            helper="无法确认网络类型时按计费网络处理，不自动同步"
            trailing={
              <ToggleSwitch
                value={autoSettings?.wifiOnly ?? true}
                onChange={(value) => void updateAutoSettings({ wifiOnly: value })}
                accessibilityLabel="仅 Wi-Fi 下同步"
              />
            }
          />
          <SettingActionRow
            label="自动传送附件"
            helper="照片/录音/文件经已配对的安全连接发到电脑；默认关闭，开启前请确认设备可信"
            trailing={
              <ToggleSwitch
                value={autoSettings?.autoTransferAttachments ?? false}
                onChange={(value) => void updateAutoSettings({ autoTransferAttachments: value })}
                accessibilityLabel="自动传送附件"
              />
            }
          />
          <SettingActionRow
            label="后台仅拉取"
            helper="由系统周期唤醒（最短约 30 分钟，实际时间由系统决定），只从电脑拉取新内容，不上传本机修改；需已配对并遵守「仅 Wi-Fi 下同步」，默认关闭"
            trailing={
              <ToggleSwitch
                value={backgroundPullEnabled}
                onChange={(value) => void updateBackgroundPull(value)}
                accessibilityLabel="后台仅拉取"
              />
            }
          />
          <SettingRow label="同步冲突时" value="不自动覆盖，写入冲突页" valueTone="muted" />
          <SettingRow label="同步范围" value="任务 / 收集箱 / 笔记 / 生活" valueTone="muted" />
          <SettingRow label="小说同步" value="正文只读 · 批注双向 · 草稿及接力上行" valueTone="muted" />
        </SettingSection>

        {autoNote ? (
          <Text style={[styles.lastResult, { color: tokens.muted }]}>上次自动同步：{autoNote}</Text>
        ) : null}

        {paired ? (
          <>
            <PressableScale
              onPress={() => void runSync()}
              disabled={syncDisabled}
              accessibilityLabel="立即同步"
              accessibilityState={{ disabled: syncDisabled }}
              contentStyle={[
                styles.primary,
                { backgroundColor: syncDisabled ? tokens.track : tokens.accentFill },
              ]}
            >
              <Text style={[styles.primaryText, { color: tokens.onAccent }]}>
                {syncing ? "正在同步…" : "立即同步"}
              </Text>
            </PressableScale>
            <PressableScale
              onPress={() => void testConnection("bottom")}
              disabled={testDisabled}
              accessibilityLabel="测试连接"
              accessibilityState={{ disabled: testDisabled }}
              contentStyle={styles.secondary}
            >
              <Text style={[styles.secondaryText, { color: tokens.accentText }]}>
                {testing ? "正在测试连接…" : "重新检测连接"}
              </Text>
            </PressableScale>
          </>
        ) : (
          <>
            {credentials ? (
              <>
                <PressableScale
                  onPress={() => void testConnection("bottom")}
                  disabled={testDisabled}
                  accessibilityLabel="重新检测连接"
                  accessibilityState={{ disabled: testDisabled }}
                  contentStyle={[styles.primary, { backgroundColor: tokens.accentFill }]}
                >
                  <Text style={[styles.primaryText, { color: tokens.onAccent }]}>
                    {testing ? "正在检测…" : "重新检测连接"}
                  </Text>
                </PressableScale>
                <Text style={[styles.cardHint, { color: tokens.warn, textAlign: "center" }]}>
                  {link.authorization === "security_error"
                    ? "连接不可信：证书指纹校验失败。请人工确认网络环境后重新扫码配对。"
                    : "授权已失效：电脑端撤销了本机，需要重新扫码配对；本机数据不会被删除。"}
                </Text>
              </>
            ) : null}
            <PressableScale
              onPress={() => nav.push("pairing")}
              accessibilityLabel={credentials ? "重新配对" : "配对新设备"}
              contentStyle={[
                credentials ? styles.secondary : styles.primary,
                credentials ? undefined : { backgroundColor: tokens.accentFill },
              ]}
            >
              <Text
                style={[
                  credentials ? styles.secondaryText : styles.primaryText,
                  { color: credentials ? tokens.accentText : tokens.onAccent },
                ]}
              >
                {credentials ? "重新配对" : "配对新设备"}
              </Text>
            </PressableScale>
          </>
        )}
        {credentials ? (
          <PressableScale
            onPress={unpair}
            accessibilityLabel="解除本机配对"
            disabled={unpairing || loading || !metaCurrent}
            contentStyle={styles.dangerLink}
          >
            <Text style={[styles.dangerText, { color: tokens.danger }]}>
              {unpairing ? "正在解除…" : "解除本机配对"}
            </Text>
          </PressableScale>
        ) : null}

        <Text style={[styles.footer, { color: tokens.faint }]}>
          小说正文从电脑读取；普通批注和摘录双向同步，阅读接力与明确提交的草稿可发送至电脑，
          不直接覆盖电脑原稿。本机私有记录不会自动上传。同步载荷已加密，自动同步只在前台运行；
          附件使用独立传输通道。
        </Text>
      </ScrollView>
    </View>
  );
}

const styles = StyleSheet.create({
  container: { flex: 1 },
  content: {
    paddingBottom: 48,
    paddingHorizontal: space.lg,
    gap: space.md,
  },
  card: {
    marginTop: space.md,
    padding: space.md,
    gap: space.sm,
  },
  statusGroup: {
    gap: space.xs,
  },
  statusRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: space.xs + 1,
  },
  dot: {
    width: 7,
    height: 7,
    borderRadius: 4,
  },
  statusLabel: {
    fontSize: font.body,
    fontWeight: "600",
    minWidth: 64,
  },
  statusValue: {
    flex: 1,
    fontSize: font.body,
    fontWeight: "600",
  },
  serverName: {
    fontSize: font.title,
    fontWeight: "700",
  },
  cardHint: {
    fontSize: font.body,
    lineHeight: 19,
  },
  tiles: {
    flexDirection: "row",
    gap: space.sm,
  },
  tile: {
    flex: 1,
    borderRadius: radius.row,
    borderWidth: StyleSheet.hairlineWidth,
    padding: space.md,
    gap: 2,
  },
  attachmentCard: {
    padding: space.md,
    gap: space.sm,
  },
  secondaryButton: {
    minHeight: 44,
    borderRadius: radius.control,
    borderWidth: StyleSheet.hairlineWidth,
    alignItems: "center",
    justifyContent: "center",
  },
  tileLabel: {
    fontSize: font.label,
    fontWeight: "600",
  },
  tileValue: {
    fontSize: font.stat,
    fontWeight: "800",
    fontVariant: ["tabular-nums"],
  },
  primary: {
    minHeight: 48,
    alignItems: "center",
    justifyContent: "center",
    borderRadius: radius.control,
  },
  primaryText: {
    fontSize: font.title,
    fontWeight: "600",
  },
  secondary: {
    minHeight: 44,
    alignItems: "center",
    justifyContent: "center",
  },
  secondaryText: {
    fontSize: font.body,
    fontWeight: "600",
  },
  dangerLink: {
    minHeight: 40,
    alignItems: "center",
    justifyContent: "center",
  },
  dangerText: {
    fontSize: font.body,
    fontWeight: "600",
  },
  busyText: {
    fontSize: font.label,
  },
  lastResult: {
    fontSize: font.label,
    lineHeight: 16,
    textAlign: "center",
    paddingHorizontal: space.sm,
  },
  footer: {
    fontSize: font.label,
    lineHeight: 16,
    textAlign: "center",
    paddingHorizontal: space.sm,
  },
});
