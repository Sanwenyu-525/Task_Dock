// 冲突处理：同步 push 遇到 base_rev 不一致时，这里逐条让用户选择保留哪一端，
// 或对任务/笔记/收集箱按字段逐项选择本机值或桌面端值后合并重发（不自动判定冲突）。
import { useCallback, useEffect, useRef, useState } from "react";
import { ScrollView, StyleSheet, Text, View } from "react-native";

import { AppBar } from "../components/AppBar";
import { Badge } from "../components/Badge";
import { EmptyState } from "../components/EmptyState";
import { GlassCard } from "../components/GlassCard";
import { PressableScale } from "../components/PressableScale";
import { useToast } from "../feedback/ToastProvider";
import {
  readConflictMergePreview,
  resolveConflictWithMerge,
  type ConflictMergeChoice,
  type ConflictMergePreview,
} from "../db/conflictMerge";
import {
  isLifeNameConflict,
  listSyncConflicts,
  resolveConflictWithLocal,
  resolveConflictWithServer,
  resolveLifeNameConflict,
  type SyncConflictRow,
} from "../db/sync";
import { connectionSignal, withLocalConnectionQueue } from "../db/syncConnection";
import { describeError } from "../lib/errors";
import type { Nav } from "../lib/nav";
import { loadSyncStatus } from "../lib/sync/autoSync";
import { syncNow } from "../lib/sync/engine";
import { notifyLocalChange } from "../lib/sync/localChange";
import { useTheme } from "../theme/ThemeProvider";
import { font, radius, space } from "../theme/tokens";

const REASON_LABEL: Record<string, string> = {
  revision_mismatch: "桌面端已更新",
  deleted_on_server: "桌面端已删除",
  record_missing: "桌面端没有该记录",
  invalid_patch: "补丁被拒绝",
  permission_denied: "设备权限不足",
  life_item_name_conflict: "同名商品不同 ID",
  source_missing: "小说来源不可用",
  unknown: "未知冲突",
};

const ENTITY_LABEL: Record<string, string> = {
  task: "任务",
  note: "笔记",
  capture: "收集箱",
  life_item: "生活商品",
  life_event: "生活记录",
  life_event_item: "购买明细",
  life_document_link: "票据关联",
};

const NOVEL_RECOVERY: Record<string, { label: string; hint: string }> = {
  novel_draft: { label: "小说草稿", hint: "草稿保留在本机。请在小说书架「本机草稿」或编辑器核对来源后处理。" },
  novel_progress: { label: "小说接力", hint: "请先同步核对作品及章节，再从阅读或编辑页更新接力位置。" },
  novel_mobile_intake: { label: "小说摘录提交", hint: "请在对应作品的摘录列表核对电脑与原提交记录。" },
  novel_annotation: { label: "小说批注", hint: "请在对应作品的批注列表核对两个版本。" },
};

function ordinaryConflict(conflict: SyncConflictRow): boolean {
  return Object.prototype.hasOwnProperty.call(ENTITY_LABEL, conflict.entity)
    && (!isLifeNameConflict(conflict) || conflict.entity === "life_item");
}

function novelRecovery(entity: string) {
  return Object.prototype.hasOwnProperty.call(NOVEL_RECOVERY, entity) ? NOVEL_RECOVERY[entity] : null;
}

function sameConflict(a: SyncConflictRow | undefined, b: SyncConflictRow): boolean {
  return !!a && a.op_id === b.op_id && a.entity === b.entity && a.target_id === b.target_id &&
    a.reason === b.reason && a.server_json === b.server_json && a.created_at === b.created_at;
}

function sameSource(signal: AbortSignal): boolean {
  return !signal.aborted && signal === connectionSignal();
}

function choiceKey(id: string, field: string): string {
  return JSON.stringify([id, field]);
}

interface ConflictSnapshot {
  version: number;
  rows: SyncConflictRow[];
  previews: Record<string, ConflictMergePreview | null>;
}

interface ServerRecordPreview {
  title: string | null;
  deleted: boolean;
  rev: number | null;
}

function parseServerRecord(raw: string | null): ServerRecordPreview {
  if (!raw) return { title: null, deleted: false, rev: null };
  try {
    const value = JSON.parse(raw) as {
      fields?: Record<string, unknown>;
      deleted?: boolean;
      rev?: number;
    };
    const rawTitle = value.fields?.title;
    const rawName = value.fields?.name;
    const rawContent = value.fields?.content;
    const title =
      typeof rawTitle === "string" && rawTitle.trim()
        ? rawTitle
        : typeof rawName === "string" && rawName.trim()
          ? rawName
          : typeof rawContent === "string" && rawContent.trim()
            ? rawContent
            : null;
    return {
      title,
      deleted: value.deleted === true,
      rev: typeof value.rev === "number" ? value.rev : null,
    };
  } catch {
    return { title: null, deleted: false, rev: null };
  }
}

function formatTime(ms: number): string {
  const date = new Date(ms);
  if (Number.isNaN(date.getTime())) return "—";
  const pad = (value: number) => String(value).padStart(2, "0");
  return `${date.getMonth() + 1}月${date.getDate()}日 ${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

export function ConflictScreen(props: { nav: Nav; version?: number }) {
  const [owner, setOwner] = useState(() => ({ signal: connectionSignal(), revision: 0 }));
  const signal = owner.signal;
  useEffect(() => {
    const invalidate = () => {
      if (sameSource(signal)) return;
      setOwner(current => current.signal === signal
        ? { signal: connectionSignal(), revision: current.revision + 1 } : current);
    };
    signal.addEventListener("abort", invalidate, { once: true });
    invalidate();
    return () => signal.removeEventListener("abort", invalidate);
  }, [signal]);
  return <ConflictSourceView key={owner.revision} {...props} signal={signal} />;
}

function ConflictSourceView({ nav, version = 0, signal }: { nav: Nav; version?: number; signal: AbortSignal }) {
  const { tokens } = useTheme();
  const [snapshot, setSnapshot] = useState<ConflictSnapshot | null>(null);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [sendNote, setSendNote] = useState<string | null>(null);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [expandedId, setExpandedId] = useState<string | null>(null);
  const [choices, setChoices] = useState<Record<string, ConflictMergeChoice>>({});
  const mounted = useRef(true);
  const loadSequence = useRef(0);
  const latestVersion = useRef(version);
  latestVersion.current = version;
  const readySnapshot = useRef<ConflictSnapshot | null>(null);
  const previousSnapshot = useRef<ConflictSnapshot | null>(null);
  const busyRef = useRef(false);

  const { showToast } = useToast();
  const current = useCallback(() => mounted.current && sameSource(signal), [signal]);

  // Read the rows and their field previews as one UI snapshot. A refresh
  // failure leaves the previous choices visible but cannot enable a stale write.
  const load = useCallback(async (): Promise<ConflictSnapshot | null> => {
    if (!current()) return null;
    const request = ++loadSequence.current;
    const readVersion = latestVersion.current;
    const valid = () => current() && request === loadSequence.current && readVersion === latestVersion.current;
    readySnapshot.current = null;
    setLoading(true);
    setLoadError(null);
    try {
      // Invalidate occurs before a pairing transaction commits. Wait for
      // that transaction too, otherwise a fresh signal can read the old list.
      const result = await withLocalConnectionQueue(async () => {
        if (!valid()) return null;
        const rows = await listSyncConflicts();
        if (!valid()) return null;
        const entries = await Promise.all(rows.map(async row => {
          if (!ordinaryConflict(row)) return [row.op_id, null] as const;
          // Nonmergeable is a normal preview result. A failed DB read
          // must not erase a previously reviewed field selection.
          return [row.op_id, await readConflictMergePreview(row)] as const;
        }));
        return { rows, previews: Object.fromEntries(entries) };
      });
      if (!result || !valid()) return null;
      const { rows, previews } = result;
      const next: ConflictSnapshot = { version: readVersion, rows, previews };
      const previous = previousSnapshot.current;
      const retainedKeys = new Set<string>();
      const changed = new Set<string>();
      for (const row of rows) {
        const prior = previous?.rows.find(item => item.op_id === row.op_id);
        if (sameConflict(prior, row) && JSON.stringify(previous?.previews[row.op_id]) === JSON.stringify(previews[row.op_id])) {
          for (const field of previews[row.op_id]?.fields ?? []) retainedKeys.add(choiceKey(row.op_id, field.key));
        } else if (prior) {
          changed.add(row.op_id);
        }
      }
      setChoices(old => Object.fromEntries(Object.entries(old).filter(([key]) => retainedKeys.has(key))));
      // A changed remote version must be reviewed again, not silently inherit
      // a field choice meant for its previous values.
      setExpandedId(old => old && rows.some(row => row.op_id === old) && !changed.has(old) ? old : null);
      previousSnapshot.current = next;
      readySnapshot.current = next;
      setSnapshot(next);
      return next;
    } catch (error) {
      if (valid()) setLoadError(describeError(error));
      return null;
    } finally {
      if (valid()) setLoading(false);
    }
  }, [current]);

  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      readySnapshot.current = null;
      loadSequence.current += 1;
    };
  }, []);
  useEffect(() => { void load(); }, [load, version]);

  const conflicts = sameSource(signal) ? snapshot?.rows ?? [] : [];
  const previews = snapshot?.previews ?? {};
  const actionsDisabled = busyId !== null || loading || !!loadError || !sameSource(signal) ||
    !snapshot || snapshot.version !== version || readySnapshot.current !== snapshot;

  const resolve = async (conflict: SyncConflictRow, mode: "server" | "local" | "name" | "merge") => {
    if (busyRef.current || actionsDisabled || !current() || !ordinaryConflict(conflict) || !snapshot ||
      readySnapshot.current !== snapshot || latestVersion.current !== snapshot.version) return;
    busyRef.current = true;
    setBusyId(conflict.op_id);
    setSendNote(null);
    let committed = false;
    try {
      const preview = previews[conflict.op_id];
      const picked: Record<string, ConflictMergeChoice> = {};
      if (mode === "merge") {
        if (!preview?.mergeable) return;
        for (const field of preview.fields) picked[field.key] = choices[choiceKey(conflict.op_id, field.key)] ?? "local";
      }

      // Existing queue serializes local decisions with sync settlement and
      // pairing commits. No network wait is held inside it.
      await withLocalConnectionQueue(async () => {
        if (!current() || readySnapshot.current !== snapshot || latestVersion.current !== snapshot.version) {
          throw new Error("冲突已更新，请重新核对");
        }
        const actual = (await listSyncConflicts()).find(row => row.op_id === conflict.op_id);
        if (!current() || !sameConflict(actual, conflict)) throw new Error("冲突已更新，请重新核对");
        if (mode === "merge") {
          const actualPreview = await readConflictMergePreview(conflict);
          if (!current() || JSON.stringify(actualPreview) !== JSON.stringify(preview)) {
            throw new Error("冲突字段已更新，请重新核对");
          }
          await resolveConflictWithMerge(conflict, picked);
        } else if (mode === "name") {
          await resolveLifeNameConflict(conflict);
        } else if (mode === "server") {
          await resolveConflictWithServer(conflict);
        } else {
          await resolveConflictWithLocal(conflict);
        }
        committed = true;
      });
      if (!sameSource(signal)) return;

      // The local decision really committed even if the user left the page.
      // Notify the source's existing scheduler and invalidate other views.
      notifyLocalChange();
      void load();
      if (mode === "server") {
        await loadSyncStatus().catch(() => undefined);
        if (current()) showToast("已采用桌面端版本", "success");
        return;
      }

      if (!sameSource(signal)) return;
      const outcome = await syncNow();
      if (!sameSource(signal)) return;
      const latest = current() ? await load() : null;
      // SyncScreen may already be open by the time this round completes.
      // Publish persisted state even if the originating conflict page left.
      const status = await loadSyncStatus();
      if (!current()) return;
      const repeated = latest?.rows.some(row => row.entity === conflict.entity && row.target_id === conflict.target_id);
      if ((latest?.rows.length ?? 0) > 0 || outcome.conflicts > 0 || status.conflictCount > 0 || status.annotationConflictCount > 0) {
        setSendNote("上次同步仍有冲突待处理");
        showToast(repeated ? "本机决定已保存，桌面端再次返回冲突" : "本机决定已保存，本轮仍有冲突待处理", "warn");
      } else if (latest && status.queueCountsVerified && status.annotationVerified &&
        status.pendingOps === 0 && status.annotationReadbackPending === 0 && status.protectedDrafts === 0 &&
        outcome.pullComplete === true && !outcome.error && outcome.rejected === 0 && outcome.deferred === 0) {
        showToast("本机决定已保存，本轮同步完成", "success");
      } else {
        setSendNote("本轮结果尚未确认，可在同步中心继续");
        showToast("本机决定已保存，本轮同步尚未确认完成", "info");
      }
    } catch (error) {
      if (!current()) {
        if (committed && sameSource(signal)) await loadSyncStatus().catch(() => undefined);
        return;
      }
      if (committed) {
        setSendNote("本机决定已保存，可在同步中心重试发送");
        showToast(`本机决定已保存，后续同步未确认：${describeError(error)}`, "warn");
      } else {
        showToast(`处理失败：${describeError(error)}`, "danger");
      }
      // A push may have committed before a later pull failed. Reload real
      // state; do not leave the already-consumed decision button available.
      await load();
      await loadSyncStatus().catch(() => undefined);
    } finally {
      busyRef.current = false;
      if (current()) setBusyId(null);
    }
  };

  return (
    <View style={styles.container}>
      <AppBar
        title="处理冲突"
        badge={
          conflicts.length > 0 ? (
            <Badge label={`${conflicts.length} 待处理`} tone="unimplemented" />
          ) : undefined
        }
        onBack={nav.back}
      />

      <ScrollView
        contentContainerStyle={styles.content}
        showsVerticalScrollIndicator={false}
      >
        <View style={[styles.explainer, { backgroundColor: tokens.accentSoft }]}>
          <Text style={[styles.explainerText, { color: tokens.text }]}>
            同一任务、笔记或收集箱条目在两台设备被修改时，同步不会自动覆盖任何一端。
            选择后写回本地并重新同步；小说类冲突在原功能核对。截止时间、提醒、重复规则永不使用
            「最后写入者覆盖」。
          </Text>
        </View>

        {loadError ? (
          <View style={styles.mergeFields}>
            <Text style={[styles.cardMeta, { color: tokens.danger }]}>读取冲突失败：{loadError}</Text>
            <PressableScale accessibilityLabel="重新读取冲突" disabled={busyId !== null}
              onPress={() => void load()} contentStyle={[styles.mergeToggle, { borderColor: tokens.cardBorder }]}>
              <Text style={[styles.mergeToggleText, { color: tokens.text }]}>重新读取</Text>
            </PressableScale>
          </View>
        ) : null}
        {sendNote ? (
          <View style={styles.mergeFields}>
            <Text style={[styles.cardMeta, { color: tokens.warn }]}>{sendNote}</Text>
            <PressableScale accessibilityLabel="查看同步状态" onPress={() => nav.push("sync")}
              contentStyle={[styles.mergeToggle, { borderColor: tokens.cardBorder }]}>
              <Text style={[styles.mergeToggleText, { color: tokens.text }]}>查看同步状态</Text>
            </PressableScale>
          </View>
        ) : null}
        {loading || !sameSource(signal) ? (
          <Text style={[styles.loading, { color: tokens.muted }]}>读取冲突…</Text>
        ) : null}
        {conflicts.length === 0 ? (!loading && !loadError && sameSource(signal) ? (
          <EmptyState
            icon="warning"
            title="暂无需要处理的冲突"
            hint="待发送和待回读的数据可在同步中心查看"
          />
        ) : null) : (
          conflicts.map((conflict) => {
            const recovery = novelRecovery(conflict.entity);
            const supported = ordinaryConflict(conflict);
            // Special/unknown envelopes cannot prove the displayed snapshot
            // is the current computer's version. Preserve evidence without
            // presenting old remote content as a current resolution choice.
            const server = parseServerRecord(supported ? conflict.server_json : null);
            const entityLabel = recovery?.label ?? (supported ? ENTITY_LABEL[conflict.entity] : "记录");
            const title =
              server.title?.trim() ||
              `${entityLabel} ${conflict.target_id.slice(0, 8)}`;
            const busy = busyId === conflict.op_id;
            const nameConflict = supported && isLifeNameConflict(conflict);
            const preview = previews[conflict.op_id] ?? null;
            const diffFields =
              preview?.mergeable === true
                ? preview.fields.filter((field) => field.differs)
                : [];
            const canMerge =
              supported && !nameConflict && !server.deleted && preview?.mergeable === true && diffFields.length > 0;
            const expanded = expandedId === conflict.op_id;
            return (
              <GlassCard key={conflict.op_id} style={styles.card}>
                <View style={styles.cardHeader}>
                  <Text style={[styles.cardTitle, { color: tokens.text }]} numberOfLines={1}>
                    {title}
                  </Text>
                  <Badge
                    label={REASON_LABEL[conflict.reason] ?? REASON_LABEL.unknown}
                    tone="unimplemented"
                  />
                </View>
                <Text style={[styles.cardMeta, { color: tokens.muted }]}>
                  {entityLabel} · {formatTime(conflict.created_at)}
                  {server.rev != null ? ` · 桌面端版本 ${server.rev}` : ""}
                  {server.deleted ? " · 桌面端已删除" : ""}
                </Text>
                {nameConflict ? (
                  <Text style={[styles.cardMeta, { color: tokens.textSoft }]}>
                    两端离线创建了同名商品。关联到桌面端商品后，本机购买明细、日期、金额与名称快照都会保留。
                  </Text>
                ) : null}
                {canMerge ? (
                  <View style={styles.mergeBox}>
                    <PressableScale
                      accessibilityLabel="按字段合并"
                      disabled={actionsDisabled}
                      onPress={() => setExpandedId(expanded ? null : conflict.op_id)}
                      contentStyle={[
                        styles.mergeToggle,
                        { borderColor: tokens.cardBorder },
                      ]}
                    >
                      <Text style={[styles.mergeToggleText, { color: tokens.text }]}>
                        {expanded ? "收起字段合并" : `按字段合并（${diffFields.length} 项不同）`}
                      </Text>
                    </PressableScale>
                    {expanded ? (
                      <View style={styles.mergeFields}>
                        {diffFields.map((field) => {
                          const key = choiceKey(conflict.op_id, field.key);
                          const chosen = choices[key] ?? "local";
                          return (
                            <View key={field.key} style={styles.mergeField}>
                              <Text style={[styles.mergeFieldLabel, { color: tokens.text }]}>
                                {field.label}
                              </Text>
                              <View style={styles.mergeOptions}>
                                <PressableScale
                                  accessibilityLabel={`${field.label} 使用本机`}
                                  disabled={actionsDisabled}
                                  onPress={() =>
                                    setChoices((previous) => ({ ...previous, [key]: "local" }))
                                  }
                                  style={styles.mergeOptionSlot}
                                  contentStyle={[
                                    styles.mergeOption,
                                    {
                                      borderColor:
                                        chosen === "local" ? tokens.accentFill : tokens.cardBorder,
                                      backgroundColor:
                                        chosen === "local" ? tokens.accentSoft : "transparent",
                                    },
                                  ]}
                                >
                                  <Text style={[styles.mergeOptionTitle, { color: tokens.text }]}>
                                    {chosen === "local" ? "本机 ✓" : "本机"}
                                  </Text>
                                  <Text
                                    style={[styles.mergeOptionValue, { color: tokens.textSoft }]}
                                    numberOfLines={2}
                                  >
                                    {field.localText}
                                  </Text>
                                </PressableScale>
                                <PressableScale
                                  accessibilityLabel={`${field.label} 使用桌面端`}
                                  disabled={actionsDisabled}
                                  onPress={() =>
                                    setChoices((previous) => ({ ...previous, [key]: "server" }))
                                  }
                                  style={styles.mergeOptionSlot}
                                  contentStyle={[
                                    styles.mergeOption,
                                    {
                                      borderColor:
                                        chosen === "server" ? tokens.accentFill : tokens.cardBorder,
                                      backgroundColor:
                                        chosen === "server" ? tokens.accentSoft : "transparent",
                                    },
                                  ]}
                                >
                                  <Text style={[styles.mergeOptionTitle, { color: tokens.text }]}>
                                    {chosen === "server" ? "桌面端 ✓" : "桌面端"}
                                  </Text>
                                  <Text
                                    style={[styles.mergeOptionValue, { color: tokens.textSoft }]}
                                    numberOfLines={2}
                                  >
                                    {field.serverText}
                                  </Text>
                                </PressableScale>
                              </View>
                            </View>
                          );
                        })}
                        <PressableScale
                          accessibilityLabel="应用合并并重新发送"
                          disabled={actionsDisabled}
                          onPress={() => void resolve(conflict, "merge")}
                          style={styles.actionSlot}
                          contentStyle={[
                            styles.actionBtn,
                            styles.actionPrimary,
                            { backgroundColor: busy ? tokens.track : tokens.accentFill },
                          ]}
                        >
                          <Text style={[styles.actionText, { color: tokens.onAccent }]}>
                            {busy ? "处理中…" : "应用合并并重新发送"}
                          </Text>
                        </PressableScale>
                      </View>
                    ) : null}
                  </View>
                ) : null}
                <View style={styles.actions}>
                  {!supported ? (
                    <View style={[styles.mergeFields, styles.actionSlot]}>
                      <Text style={[styles.cardMeta, { color: tokens.textSoft }]}>
                        {recovery?.hint ?? "此类记录无法在这里直接解决，原冲突记录已保留。"}
                      </Text>
                      {recovery ? (
                        <PressableScale accessibilityLabel="打开小说空间" disabled={actionsDisabled}
                          onPress={() => nav.push("novels")}
                          contentStyle={[styles.actionBtn, { borderColor: tokens.cardBorder }]}>
                          <Text style={[styles.actionText, { color: tokens.text }]}>打开小说空间</Text>
                        </PressableScale>
                      ) : null}
                    </View>
                  ) : nameConflict ? (
                    <PressableScale
                      onPress={() => void resolve(conflict, "name")}
                      disabled={actionsDisabled}
                      accessibilityLabel="关联到桌面端已有商品"
                      style={styles.actionSlot}
                      contentStyle={[
                        styles.actionBtn,
                        styles.actionPrimary,
                        { backgroundColor: busy ? tokens.track : tokens.accentFill },
                      ]}
                    >
                      <Text style={[styles.actionText, { color: tokens.onAccent }]}>
                        {busy ? "处理中…" : "关联到已有商品"}
                      </Text>
                    </PressableScale>
                  ) : (
                    <>
                      {conflict.server_json ? (
                        <PressableScale
                          onPress={() => void resolve(conflict, "server")}
                          disabled={actionsDisabled}
                          accessibilityLabel="采用桌面端版本"
                          style={styles.actionSlot}
                          contentStyle={[styles.actionBtn, { borderColor: tokens.cardBorder }]}
                        >
                          <Text style={[styles.actionText, { color: tokens.text }]}>采用桌面端</Text>
                        </PressableScale>
                      ) : null}
                      <PressableScale
                        onPress={() => void resolve(conflict, "local")}
                        disabled={actionsDisabled}
                        accessibilityLabel="保留本机版本并重新发送"
                        style={styles.actionSlot}
                        contentStyle={[
                          styles.actionBtn,
                          styles.actionPrimary,
                          { backgroundColor: busy ? tokens.track : tokens.accentFill },
                        ]}
                      >
                        <Text style={[styles.actionText, { color: tokens.onAccent }]}>
                          {busy ? "处理中…" : "保留本机"}
                        </Text>
                      </PressableScale>
                    </>
                  )}
                </View>
              </GlassCard>
            );
          })
        )}

        <GlassCard style={styles.ruleCard}>
          <Text style={[styles.ruleTitle, { color: tokens.text }]}>冲突判定规则</Text>
          <Text style={[styles.ruleText, { color: tokens.textSoft }]}>
            以修改前的服务端版本（base_rev）判定：本地提交时桌面端已经变化，就返回冲突而不落库。
            「保留本机」会把本地版本对齐到桌面端版本后重新提交；若期间桌面端又改过，会再次产生冲突。
          </Text>
        </GlassCard>
      </ScrollView>
    </View>
  );
}

const styles = StyleSheet.create({
  container: {
    flex: 1,
  },
  content: {
    paddingHorizontal: space.lg,
    paddingBottom: 48,
    gap: space.md,
  },
  explainer: {
    marginTop: space.md,
    padding: space.md,
    borderRadius: 16,
  },
  explainerText: {
    fontSize: font.body,
    lineHeight: 19,
  },
  loading: {
    fontSize: font.body,
    textAlign: "center",
    paddingVertical: space.lg,
  },
  card: {
    padding: space.md,
    gap: space.sm,
  },
  cardHeader: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    gap: space.sm,
  },
  cardTitle: {
    flex: 1,
    fontSize: font.title,
    fontWeight: "700",
  },
  cardMeta: {
    fontSize: font.label,
  },
  mergeBox: {
    gap: space.sm,
  },
  mergeToggle: {
    minHeight: 36,
    alignItems: "center",
    justifyContent: "center",
    borderRadius: radius.control,
    borderWidth: StyleSheet.hairlineWidth,
    paddingHorizontal: space.sm,
  },
  mergeToggleText: {
    fontSize: font.body,
    fontWeight: "600",
  },
  mergeFields: {
    gap: space.sm,
  },
  mergeField: {
    gap: space.xs,
  },
  mergeFieldLabel: {
    fontSize: font.label,
    fontWeight: "600",
  },
  mergeOptions: {
    flexDirection: "row",
    gap: space.sm,
  },
  mergeOptionSlot: {
    flex: 1,
  },
  mergeOption: {
    minHeight: 52,
    padding: space.sm,
    gap: 2,
    borderRadius: radius.control,
    borderWidth: StyleSheet.hairlineWidth,
  },
  mergeOptionTitle: {
    fontSize: font.label,
    fontWeight: "600",
  },
  mergeOptionValue: {
    fontSize: font.label,
  },
  actions: {
    flexDirection: "row",
    gap: space.sm,
  },
  actionSlot: {
    flex: 1,
  },
  actionBtn: {
    minHeight: 40,
    alignItems: "center",
    justifyContent: "center",
    borderRadius: radius.control,
    borderWidth: StyleSheet.hairlineWidth,
  },
  actionPrimary: {
    borderWidth: 0,
  },
  actionText: {
    fontSize: font.body,
    fontWeight: "600",
  },
  ruleCard: {
    padding: space.md,
    gap: space.xs,
  },
  ruleTitle: {
    fontSize: font.body,
    fontWeight: "600",
  },
  ruleText: {
    fontSize: font.body,
    lineHeight: 19,
  },
});
