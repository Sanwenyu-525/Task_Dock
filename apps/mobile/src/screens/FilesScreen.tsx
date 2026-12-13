// 文件互传：电脑 → 手机下载、手机 → 电脑上传。
//
// 交互约束：
// - 同一时刻只跑一个传输（顺序执行），避免多路分块互相抢占内存与带宽；
// - 下载必须先选定接收目录（SAF 授权持久化），未选时现场弹出选择器；
// - 页面只展示持久化任务，取消/恢复由应用级前台协调器处理；
// - 所有网络错误都在页内 Toast 展示，不弹系统对话框（除删除确认）。
//
// 布局约束：
// - 「发送文件到电脑」固定在底部操作区：列表再长也不用滚到底才能发送；
// - 传输进行时底部操作区切换为进度与取消，进度始终可见、不随列表滚走；
// - 列表按方向分组，只有接收中/失败才用语义色，可下载/已接收保持中性，
//   避免整列彩色噪音把真正的异常淹掉。

import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import {
  ActivityIndicator,
  Alert,
  RefreshControl,
  ScrollView,
  StyleSheet,
  Text,
  View,
} from "react-native";

import { AppBar } from "../components/AppBar";
import { EmptyState } from "../components/EmptyState";
import { FileTypeIcon, fileTypeOf } from "../components/FileTypeIcon";
import { GlassCard } from "../components/GlassCard";
import { AppIcon } from "../components/icons/AppIcon";
import { PressableScale } from "../components/PressableScale";
import { useToast } from "../feedback/ToastProvider";
import { useToastBottomAnchor } from "../feedback/ToastLayoutProvider";
import { getSetting, setSetting } from "../db/kv";
import type { FileTransferTask } from "../db/fileTransfers";
import { fileTransferIdentity, fileTransferTasks } from "../lib/sync/fileTransferTasks";
import { loadConnection, readToken, type PairedConnection } from "../db/syncConnection";
import { AppError, describeError, isAppError } from "../lib/errors";
import { useWindowInsets } from "../lib/insets";
import type { Nav } from "../lib/nav";
import { deriveSyncKey } from "../lib/sync/crypto";
import { createSecureFetch } from "../lib/sync/secureFetch";
import {
  MANUAL_LIST_MAX_RETRIES,
  MANUAL_LIST_TIMEOUT_MS,
  classifyListError,
  createFileClient,
  createListRunTracker,
  type FileClient,
  type ListErrorState,
  type RemoteFile,
} from "../lib/sync/files";
import {
  AUTHORIZATION_LABEL,
  CONNECTION_LABEL,
  authorizationTone,
  connectionTone,
  hydrateLinkState,
  reportLinkChecking,
  reportLinkFailure,
  reportLinkOnline,
  reportLinkUnknown,
  useLinkState,
} from "../lib/sync/linkState";
import {
  directoryLabel,
  formatBytes,
  pickLocalFiles,
  pickSaveDirectory,
  previewLocalFile,
  uploadDisplayName,
} from "../lib/sync/fileIo";
import { useTheme } from "../theme/ThemeProvider";
import { font, radius, space } from "../theme/tokens";

/** 接收目录的 SAF URI；只在用户主动选择后写入。 */
const SAVE_DIR_KEY = "files.save_dir.v1";
/** 单次最多上传的文件数：防止误选整个目录导致长时间占用。 */
const MAX_BATCH_FILES = 20;
/** 36dp 视觉按钮补到 44dp 命中区。 */
const ROW_HIT_SLOP = { top: 4, bottom: 4, left: 4, right: 4 } as const;

type MetaTone = "muted" | "warn" | "danger";

/** 文件行的状态文案：可下载是默认态，不上色也不重复成胶囊。 */
function fileStatus(file: RemoteFile): { text: string; tone: MetaTone } {
  if (file.status === "failed") return { text: "传输失败", tone: "danger" };
  if (file.status === "pending") {
    return {
      text: `${file.direction === "to_phone" ? "接收中" : "上传中"} ${file.received_chunks}/${file.chunks}`,
      tone: "warn",
    };
  }
  // 手机上传完成后仍保留在「发往电脑」列表里：明确标出「已接收」，
  // 避免用户把一条已完成记录误读成待处理。
  if (file.direction === "to_desktop") return { text: "已接收", tone: "muted" };
  return { text: "", tone: "muted" };
}

function formatFileTime(iso: string | null): string {
  if (!iso) return "";
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return "";
  const pad = (value: number) => String(value).padStart(2, "0");
  const now = new Date();
  const time = `${pad(date.getHours())}:${pad(date.getMinutes())}`;
  const sameDay =
    date.getFullYear() === now.getFullYear() &&
    date.getMonth() === now.getMonth() &&
    date.getDate() === now.getDate();
  return sameDay ? `今天 ${time}` : `${date.getMonth() + 1}月${date.getDate()}日 ${time}`;
}

function RemoveIcon({ color }: { color: string }) {
  return <AppIcon name="close" color={color} size={14} />;
}

function SectionHeader({
  title,
  count,
  tone,
}: {
  title: string;
  count: number;
  tone: "accent" | "ok";
}) {
  const { tokens } = useTheme();

  return (
    <View style={styles.sectionHead}>
      <View
        style={[
          styles.sectionIcon,
          { backgroundColor: tone === "accent" ? tokens.accentSoft : tokens.okSoft },
        ]}
      >
        <AppIcon
          name={tone === "accent" ? "download" : "upload"}
          color={tone === "accent" ? tokens.accent : tokens.ok}
          size={18}
        />
      </View>
      <Text accessibilityRole="header" style={[styles.sectionTitle, { color: tokens.text }]}>
        {title}
      </Text>
      <Text style={[styles.sectionCount, { color: tokens.muted }]}>{`(${count})`}</Text>
      <View style={[styles.sectionRule, { backgroundColor: tokens.separator }]} />
    </View>
  );
}

function EmptyPanel({ title, hint }: { title: string; hint: string }) {
  const { tokens } = useTheme();

  return (
    <View style={[styles.emptyPanel, { backgroundColor: tokens.track }]}>
      <Text style={[styles.emptyTitle, { color: tokens.textSoft }]}>{title}</Text>
      <Text style={[styles.emptyHint, { color: tokens.muted }]}>{hint}</Text>
    </View>
  );
}

function FileRow({
  file,
  action,
  removeLabel,
  removeDisabled,
  onRemove,
}: {
  file: RemoteFile;
  action?: ReactNode;
  removeLabel: string;
  removeDisabled: boolean;
  onRemove: () => void;
}) {
  const { tokens } = useTheme();
  const incoming = file.direction === "to_phone";
  const status = fileStatus(file);
  const metaColor =
    status.tone === "danger"
      ? tokens.danger
      : status.tone === "warn"
        ? tokens.warn
        : tokens.muted;
  const meta = [
    formatBytes(file.size),
    formatFileTime(file.completed_at ?? file.created_at),
    status.text,
  ]
    .filter(Boolean)
    .join(" · ");

  return (
    <View
      style={[styles.fileRow, { backgroundColor: tokens.card, borderColor: tokens.cardBorder }]}
    >
      <View
        style={[
          styles.fileTile,
          { backgroundColor: incoming ? tokens.accentSoft : tokens.okSoft },
        ]}
      >
        <FileTypeIcon kind={fileTypeOf(file.name)} />
      </View>

      <View style={styles.fileMain}>
        <Text numberOfLines={1} style={[styles.fileName, { color: tokens.text }]}>
          {file.name}
        </Text>
        <Text numberOfLines={1} style={[styles.fileMeta, { color: metaColor }]}>
          {meta}
        </Text>
      </View>

      {action}

      <PressableScale
        onPress={onRemove}
        accessibilityLabel={removeLabel}
        disabled={removeDisabled}
        hitSlop={ROW_HIT_SLOP}
        contentStyle={styles.removeButton}
      >
        <RemoveIcon color={tokens.muted} />
      </PressableScale>
    </View>
  );
}

export function FilesScreen({ nav }: { nav: Nav }) {
  const { tokens } = useTheme();
  const insets = useWindowInsets();
  /** 配对授权 / 当前连接：与同步页、配对页共用同一份状态，不在这里另存一份 */
  const link = useLinkState();

  const [connection, setConnection] = useState<PairedConnection | null>(null);
  const [files, setFiles] = useState<RemoteFile[]>([]);
  const [listedIdentity, setListedIdentity] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  /**
   * 首屏加载阶段：先确认本机配好没有（检测电脑连接），再读传输记录。
   * 两个阶段的文案必须分开，用户才知道卡在哪一步、是不是电脑没开。
   */
  const [phase, setPhase] = useState<"detecting" | "listing">("detecting");
  const [refreshing, setRefreshing] = useState(false);
  const [saveDir, setSaveDir] = useState<string | null>(null);
  const [tasks, setTasks] = useState<FileTransferTask[]>([]);
  /**
   * 列表读取失败后的持久错误态：离线可重试 / 授权失效 / 安全校验失败 / 未配对引导。
   * 不再把超时或离线降级成一闪而过的 Toast 或空列表。
   */
  const [listError, setListError] = useState<ListErrorState | null>(null);
  const [rejectedFiles, setRejectedFiles] = useState(0);

  const mounted = useRef(true);
  const clientRef = useRef<FileClient | null>(null);
  const clientIdentity = useRef<string | null>(null);
  /**
   * 列表读取并发护栏：同一时刻只允许一个在途列表请求；新刷新开始后旧序号的
   * 响应/错误直接忽略，连续点重试不会产生多个并行列表请求。
   */
  const listTracker = useRef(createListRunTracker());
  const { showToast } = useToast();
  // 底部发送/进度操作区实际测量；错误态隐藏 dock 时同步撤销锚点。
  const dockVisible = Boolean(connection && !loading && !listError);
  const bottomAnchor = useToastBottomAnchor(dockVisible, false);

  const ensureClient = useCallback(async (): Promise<FileClient> => {
    const meta = await loadConnection();
    if (!meta) {
      throw new AppError(
        "validation",
        "尚未配对，请先与桌面端配对",
        undefined,
        "not_paired",
      );
    }
    const identity = fileTransferIdentity(meta);
    if (clientRef.current && clientIdentity.current === identity) return clientRef.current;
    clientRef.current?.cancelList();
    const token = await readToken();
    if (!token) {
      throw new AppError(
        "validation",
        "本机配对令牌不可用，请重新配对",
        undefined,
        "not_paired",
      );
    }
    const syncKey = await deriveSyncKey(token);
    const client = createFileClient({ baseUrl: meta.baseUrl, token, syncKey,
      fetchImpl: createSecureFetch({ pin: meta.tlsFingerprint }) });
    clientRef.current = client;
    clientIdentity.current = identity;
    if (mounted.current) setConnection(meta);
    return client;
  }, []);

  const refresh = useCallback(
    async (quiet = false, manual = false) => {
      if (!quiet) setRefreshing(true);
      const run = listTracker.current.begin();
      // 新一次刷新先取消上一次在途列表读取；只取消列表，不触碰在途上传/下载。
      clientRef.current?.cancelList();
      if (mounted.current) {
        setPhase(clientRef.current ? "listing" : "detecting");
        // 连接检测只更新「当前连接」，不动配对授权。
        reportLinkChecking();
      }
      try {
        const client = await ensureClient();
        const sourceIdentity = clientIdentity.current;
        if (listTracker.current.stale(run)) return;
        if (mounted.current) setPhase("listing");
        // 首次/自动读取用页面默认的 3.5s × 0 次快速失败预算；
        // 用户点「重试」/下拉刷新才用独立的手动预算（4.5s × 1 次）。
        let rejected = 0;
        const next = await client.list({
          onRejected: (count) => { rejected = count; },
          ...(manual ? {
            timeoutMs: MANUAL_LIST_TIMEOUT_MS,
            maxRetries: MANUAL_LIST_MAX_RETRIES,
          } : {}),
        });
        if (listTracker.current.stale(run) || !mounted.current) return;
        const current = await loadConnection();
        if (listTracker.current.stale(run) || !mounted.current) return;
        if (!current || fileTransferIdentity(current) !== sourceIdentity) {
          throw new AppError("validation", "配对已变化，请刷新原设备的文件列表");
        }
        setFiles(next);
        setRejectedFiles(rejected);
        setListedIdentity(sourceIdentity);
        setListError(null);
        // 列表读取成功 = 认证与指纹校验都通过，才可以把「当前连接」置为在线。
        reportLinkOnline();
      } catch (error) {
        // 过期请求（被新刷新取代或已卸载）的结果一律忽略，不覆盖当前错误态。
        if (listTracker.current.stale(run) || !mounted.current) return;
        const failure = classifyListError(error);
        setListError(failure);
        // 只有连接层/授权/安全类失败才更新全局链路状态：
        // 读取失败（响应不合法）与未配对不代表电脑不可达。
        if (failure.kind === "offline") {
          const timedOut = isAppError(error) && error.code === "request_timeout";
          reportLinkFailure(timedOut ? "timeout" : "offline", failure.message);
        } else if (failure.kind === "auth" || failure.kind === "tls") {
          reportLinkFailure(failure.kind, failure.message);
        } else if (failure.kind === "unpaired") {
          // 没有可用凭据：连接状态回到「未检测」，不把「检测中」永久挂住。
          reportLinkUnknown();
        }
      } finally {
        if (mounted.current && !listTracker.current.stale(run)) {
          setRefreshing(false);
          setLoading(false);
        }
      }
    },
    [ensureClient],
  );

  useEffect(() => {
    mounted.current = true;
    void hydrateLinkState().catch(() => undefined);
    void (async () => {
      const [meta, dir] = await Promise.all([
        loadConnection().catch(() => null),
        getSetting(SAVE_DIR_KEY).catch(() => null),
      ]);
      if (!mounted.current) return;
      setConnection(meta);
      setSaveDir(dir);
      if (meta) {
        await refresh(true);
      } else {
        setLoading(false);
      }
    })();
    return () => {
      mounted.current = false;
      listTracker.current.dispose();
      // 页面只释放自己的列表请求；传输由应用级前台协调器持有。
      clientRef.current?.cancelList();
    };
  }, [refresh]);

  const chooseSaveDir = useCallback(async (): Promise<string | null> => {
    try {
      const uri = await pickSaveDirectory();
      await setSetting(SAVE_DIR_KEY, uri);
      if (mounted.current) setSaveDir(uri);
      return uri;
    } catch (error) {
      if (mounted.current) {
        showToast(`选择接收位置失败：${describeError(error)}`, "danger");
      }
      return null;
    }
  }, [showToast]);

  useEffect(() => {
    let live = true;
    const settledStates = new Map<string, string>();
    const read = (id?: string) => {
      void (id ? fileTransferTasks.get(id).then((task) => {
        if (live && task) {
          setTasks((previous) => [...previous.filter((item) => item.id !== task.id), task]
            .sort((a, b) => a.createdAt - b.createdAt));
          const previous = settledStates.get(task.id);
          settledStates.set(task.id, task.state);
          if (previous !== task.state && ["completed", "failed", "cancelled"].includes(task.state)) {
            void refresh(true);
          }
        }
      }) : fileTransferTasks.list().then((next) => {
        for (const task of next) settledStates.set(task.id, task.state);
        if (live) setTasks(next);
      })).catch((error) => {
        if (live) showToast(`读取本机传输任务失败：${describeError(error)}`, "danger");
      });
    };
    const unsubscribe = fileTransferTasks.subscribe(read);
    read();
    return () => { live = false; unsubscribe(); };
  }, [refresh, showToast]);

  let currentIdentity: string | null = null;
  try { if (connection) currentIdentity = fileTransferIdentity(connection); } catch { /* 配对错误由现有错误面板展示。 */ }
  const ownTasks = tasks.filter((task) => task.identity === currentIdentity);
  const activeTask = ownTasks.find((task) => task.state === "running");
  const transfer = activeTask ? {
    ...activeTask, fileId: activeTask.remoteId,
    chunkBytes: activeTask.remote?.chunk_size ?? (activeTask.total > 0 ? Math.ceil(activeTask.size / activeTask.total) : 0),
  } : null;
  const downloaded = Object.fromEntries(ownTasks.filter((task) => task.state === "completed" && task.localUri)
    .map((task) => [task.remoteId, task.localUri!]));

  const cancelTransfer = useCallback(() => {
    if (activeTask) void fileTransferTasks.cancel(activeTask.id).catch((error) => showToast(describeError(error), "danger"));
  }, [activeTask, showToast]);

  const startDownload = useCallback(async (file: RemoteFile) => {
    const sourceIdentity = listedIdentity;
    if (!sourceIdentity) return;
    let directory = saveDir;
    if (!directory) directory = await chooseSaveDir();
    if (!directory) return;
    try { await fileTransferTasks.enqueueDownload(file, directory, sourceIdentity); }
    catch (error) { showToast(`下载失败：${describeError(error)}`, "danger"); }
  }, [chooseSaveDir, listedIdentity, saveDir, showToast]);

  const startUpload = useCallback(async () => {
    try {
      const sourceIdentity = listedIdentity;
      if (!sourceIdentity) return;
      const picked = await pickLocalFiles();
      if (picked.length > MAX_BATCH_FILES) {
        showToast(`一次最多发送 ${MAX_BATCH_FILES} 个文件，请分批选择`, "danger");
        return;
      }
      for (const file of picked) {
        await fileTransferTasks.enqueueUpload({ uri: file.uri, name: uploadDisplayName(file), size: file.size }, sourceIdentity);
      }
    } catch (error) { showToast(`添加发送任务失败：${describeError(error)}`, "danger"); }
  }, [listedIdentity, showToast]);

  const removeRemote = useCallback((file: RemoteFile) => {
    const sourceIdentity = listedIdentity;
    if (!sourceIdentity) return;
    if (file.direction === "to_phone") {
      // 这是本机接收记录，不能删除其他接收方共用的桌面副本。
      void fileTransferTasks.hideRemote(file, sourceIdentity).catch((error) => showToast(describeError(error), "danger"));
      return;
    }
    Alert.alert(`删除「${file.name}」？`, "将删除电脑上已接收的文件。", [
      { text: "取消", style: "cancel" },
      { text: "删除", style: "destructive", onPress: () => {
        void (async () => {
          try {
            const client = await ensureClient();
            if (clientIdentity.current !== sourceIdentity) throw new AppError("validation", "配对已变化，请刷新列表后再操作");
            await client.remove(file.id);
            if (mounted.current) { showToast("已删除电脑端副本", "success"); await refresh(true); }
          } catch (error) { if (mounted.current) showToast(`删除失败：${describeError(error)}`, "danger"); }
        })();
      } },
    ]);
  }, [ensureClient, listedIdentity, refresh, showToast]);

  const openLocal = useCallback(
    async (uri: string) => {
      try {
        await previewLocalFile(uri);
      } catch (error) {
        await fileTransferTasks.recordOpenFailure(uri, describeError(error),
          isAppError(error) && error.code === "local_file_unavailable");
        showToast(`打开文件失败：${describeError(error)}`, "danger");
      }
    },
    [showToast],
  );

  const hiddenIds = new Set(ownTasks.filter((task) => task.hidden).map((task) => task.remoteId));
  const incoming = files.filter((file) => file.direction === "to_phone" && !hiddenIds.has(file.id));
  const outgoing = files.filter((file) => file.direction === "to_desktop");
  const percent =
    transfer && transfer.total > 0
      ? Math.min(100, Math.round((transfer.done / transfer.total) * 100))
      : 0;
  const doneBytes =
    transfer && transfer.chunkBytes > 0
      ? Math.min(transfer.size, transfer.done * transfer.chunkBytes)
      : 0;

  /** 错误面板标题按分类区分：授权失效、安全校验、连接失败、读取失败不能混为一谈 */
  const errorTitle = !listError
    ? ""
    : listError.kind === "auth"
      ? "配对授权已失效"
      : listError.kind === "tls"
        ? "连接安全校验失败"
        : listError.kind === "offline"
          ? link.connection === "timeout"
            ? "连接超时"
            : "连接失败"
          : "读取传输记录失败";

  const toneColor = (tone: "ok" | "warn" | "danger" | "muted") =>
    tone === "ok"
      ? tokens.ok
      : tone === "warn"
        ? tokens.warn
        : tone === "danger"
          ? tokens.danger
          : tokens.faint;

  return (
    <View style={[styles.root, { backgroundColor: tokens.bg }]}>
      <AppBar
        title="文件互传"
        onBack={() => nav.back()}
        right={
          <PressableScale
            onPress={() => void refresh(false, true)}
            accessibilityLabel="刷新文件列表"
            disabled={refreshing}
            contentStyle={styles.refresh}
          >
            <Text style={[styles.refreshText, { color: refreshing ? tokens.muted : tokens.accentText }]}>
              {refreshing ? "刷新中" : "刷新"}
            </Text>
          </PressableScale>
        }
      />

      <ScrollView
        style={styles.scroll}
        contentContainerStyle={styles.content}
        keyboardShouldPersistTaps="handled"
        showsVerticalScrollIndicator={false}
        refreshControl={
          connection ? (
            <RefreshControl
              refreshing={refreshing}
              onRefresh={() => void refresh(false, true)}
              tintColor={tokens.accent}
              colors={[tokens.accent]}
              progressBackgroundColor={tokens.card}
            />
          ) : undefined
        }
      >
        {link.loaded ? (
          <View style={[styles.linkBar, { borderColor: tokens.separator }]}>
            <View style={styles.linkRow}>
              <View
                style={[
                  styles.linkDot,
                  { backgroundColor: toneColor(authorizationTone(link.authorization)) },
                ]}
              />
              <Text style={[styles.linkText, { color: tokens.textSoft }]}>
                配对授权：{AUTHORIZATION_LABEL[link.authorization]}
              </Text>
            </View>
            <View style={styles.linkRow}>
              <View
                style={[
                  styles.linkDot,
                  { backgroundColor: toneColor(connectionTone(link.connection)) },
                ]}
              />
              <Text style={[styles.linkText, { color: tokens.textSoft }]}>
                当前连接：{CONNECTION_LABEL[link.connection]}
              </Text>
            </View>
            {link.lastSuccessAt ? (
              <Text style={[styles.linkStamp, { color: tokens.muted }]}>
                上次成功连接：{formatFileTime(link.lastSuccessAt)}
              </Text>
            ) : null}
          </View>
        ) : null}

        {tasks.some((task) => !task.hidden) ? (
          <View style={{ gap: space.sm }}>
            <SectionHeader title="本机传输任务" count={tasks.filter((task) => !task.hidden).length} tone="accent" />
            <Text style={[styles.emptyHint, { color: tokens.muted }]}>仅在前台传输；退后台或进程退出后请点继续。取消不会删除电脑副本。</Text>
            {tasks.filter((task) => !task.hidden).map((task) => (
              <View key={task.id} style={[styles.fileRow, { backgroundColor: tokens.card, borderColor: tokens.cardBorder }]}>
                <View style={styles.fileMain}>
                  <Text numberOfLines={1} style={[styles.fileName, { color: tokens.text }]}>{task.name}</Text>
                  <Text style={[styles.fileMeta, { color: task.error ? tokens.danger : tokens.muted }]}>
                    {{ queued: "等待传输", running: "传输中", paused: "已暂停", failed: "失败", cancelled: "已取消", completed: "已完成" }[task.state]}
                    {task.identity !== currentIdentity ? " · 原配对任务" : ""}
                    {task.error ? ` · ${task.error}` : ""}
                  </Text>
                </View>
                {task.state === "completed" && task.localUri ? (
                  <PressableScale onPress={() => void openLocal(task.localUri!)} accessibilityLabel={`打开已接收 ${task.name}`} contentStyle={styles.rowAction}>
                    <Text style={[styles.rowActionText, { color: tokens.accentText }]}>打开</Text>
                  </PressableScale>
                ) : task.state === "running" || task.state === "queued" ? (
                  <PressableScale onPress={() => void fileTransferTasks.cancel(task.id).catch((error) => showToast(describeError(error), "danger"))} accessibilityLabel={`取消 ${task.name}`} contentStyle={styles.rowAction}>
                    <Text style={[styles.rowActionText, { color: tokens.danger }]}>取消</Text>
                  </PressableScale>
                ) : task.state !== "completed" ? (
                  <PressableScale onPress={() => void fileTransferTasks.resume(task.id).catch((error) => showToast(describeError(error), "danger"))} accessibilityLabel={`继续 ${task.name}`} contentStyle={styles.rowAction}>
                    <Text style={[styles.rowActionText, { color: tokens.accentText }]}>继续</Text>
                  </PressableScale>
                ) : null}
              </View>
            ))}
          </View>
        ) : null}

        {loading ? (
          <View style={styles.loading}>
            <ActivityIndicator color={tokens.accent} />
            <Text style={[styles.hint, { color: tokens.muted }]}>
              {phase === "detecting" ? "正在检测电脑连接…" : "正在读取传输记录…"}
            </Text>
          </View>
        ) : !connection || listError?.kind === "unpaired" ? (
          <EmptyState
            icon="transfer"
            title="尚未配对"
            hint="文件互传需要先与桌面端在同一 Wi-Fi 下配对，传输只走局域网。"
            actionLabel="去配对"
            onAction={() => nav.push("pairing")}
          />
        ) : listError ? (
          <View style={styles.errorPanel}>
            <Text style={[styles.errorTitle, { color: tokens.danger }]}>{errorTitle}</Text>
            <Text style={[styles.errorText, { color: tokens.text }]}>{listError.message}</Text>
            {listError.kind === "offline" ? (
              <Text style={[styles.errorHint, { color: tokens.muted }]}>
                配对仍有效，无需重新配对；请确认电脑端已启动并开启「手机互传」。
              </Text>
            ) : null}
            {listError.kind === "tls" ? (
              <Text style={[styles.errorHint, { color: tokens.muted }]}>
                为避免中间人攻击，本机不会在指纹不一致时传输任何数据。
              </Text>
            ) : null}
            <PressableScale
              onPress={() => {
                if (listError.needsRepair) {
                  nav.push("pairing");
                } else {
                  void refresh(false, true);
                }
              }}
              disabled={refreshing}
              accessibilityLabel={listError.needsRepair ? "重新扫码配对" : "重试读取传输记录"}
              contentStyle={[
                styles.errorAction,
                listError.needsRepair
                  ? { backgroundColor: tokens.dangerFill }
                  : { backgroundColor: tokens.accentFill },
              ]}
            >
              <Text
                style={[
                  styles.errorActionText,
                  { color: listError.needsRepair ? tokens.onDanger : tokens.onAccent },
                ]}
              >
                {refreshing
                  ? "正在重试…"
                  : listError.needsRepair
                    ? "重新配对"
                    : "重试"}
              </Text>
            </PressableScale>
          </View>
        ) : (
          <>
            {rejectedFiles > 0 ? (
              <View style={[styles.emptyPanel, { backgroundColor: tokens.warnSoft }]} accessibilityLiveRegion="polite">
                <Text style={[styles.emptyTitle, { color: tokens.warn }]}>
                  {files.length === 0 ? "传输记录均未通过校验" : "部分传输记录未通过校验"}
                </Text>
                <Text style={[styles.emptyHint, { color: tokens.text }]}>
                  已跳过 {rejectedFiles} 条格式无效的记录。{files.length > 0 ? "其余文件可正常使用。" : "当前没有通过校验的远端文件。"}
                  请在电脑端检查异常记录后刷新。
                </Text>
              </View>
            ) : null}
            <GlassCard style={styles.dirCard}>
              <View style={styles.dirMain}>
                <Text style={[styles.dirLabel, { color: tokens.muted }]}>接收位置</Text>
                <Text numberOfLines={1} style={[styles.dirValue, { color: tokens.text }]}>
                  {saveDir ? directoryLabel(saveDir) : "尚未选择"}
                </Text>
              </View>
              <PressableScale
                onPress={() => void chooseSaveDir()}
                accessibilityLabel={saveDir ? "更改接收位置" : "选择接收位置"}
                contentStyle={styles.dirAction}
              >
                <Text style={[styles.dirActionText, { color: tokens.accentText }]}>
                  {saveDir ? "更改" : "选择"}
                </Text>
              </PressableScale>
            </GlassCard>

            <SectionHeader title="来自电脑" count={incoming.length} tone="accent" />
            {incoming.length === 0 ? (
              <EmptyPanel
                title={rejectedFiles > 0 && files.length === 0 ? "没有通过校验的可下载文件" : "还没有可下载的文件"}
                hint="在电脑端左侧导航「手机互传」点「发送文件」，文件会出现在这里。"
              />
            ) : (
              incoming.map((file) => {
                const localUri = downloaded[file.id];
                const active = transfer?.fileId === file.id;
                let action: ReactNode = null;
                if (localUri) {
                  action = (
                    <PressableScale
                      onPress={() => void openLocal(localUri)}
                      accessibilityLabel={`打开 ${file.name}`}
                      hitSlop={ROW_HIT_SLOP}
                      contentStyle={[styles.rowAction, { backgroundColor: tokens.accentSoft }]}
                    >
                      <Text style={[styles.rowActionText, { color: tokens.accentText }]}>打开</Text>
                    </PressableScale>
                  );
                } else if (active) {
                  action = (
                    <Text style={[styles.rowBusy, { color: tokens.accentText }]}>下载中</Text>
                  );
                } else if (file.status === "ready") {
                  action = (
                    <PressableScale
                      onPress={() => void startDownload(file)}
                      accessibilityLabel={`下载 ${file.name}`}
                      disabled={Boolean(transfer)}
                      hitSlop={ROW_HIT_SLOP}
                      contentStyle={[styles.rowAction, { backgroundColor: tokens.accentFill }]}
                    >
                      <Text style={[styles.rowActionText, { color: tokens.onAccent }]}>下载</Text>
                    </PressableScale>
                  );
                } else if (file.status === "pending") {
                  action = <Text style={[styles.rowBusy, { color: tokens.muted }]}>等待中</Text>;
                }
                return (
                  <FileRow
                    key={file.id}
                    file={file}
                    action={action}
                    removeLabel={`隐藏本机接收记录 ${file.name}`}
                    removeDisabled={active}
                    onRemove={() => removeRemote(file)}
                  />
                );
              })
            )}

            <SectionHeader title="发往电脑" count={outgoing.length} tone="ok" />
            {outgoing.length === 0 ? (
              <EmptyPanel
                title={rejectedFiles > 0 && files.length === 0 ? "没有通过校验的上传记录" : "还没有上传记录"}
                hint="点下方「发送文件到电脑」，从手机选择文件上传；上传完成后保存在电脑的应用数据目录。"
              />
            ) : (
              outgoing.map((file) => (
                <FileRow
                  key={file.id}
                  file={file}
                  removeLabel={`从电脑移除 ${file.name}`}
                  removeDisabled={false}
                  onRemove={() => removeRemote(file)}
                />
              ))
            )}

            <Text style={[styles.footer, { color: tokens.faint }]}>
              文件只在局域网内传输，不经过云端；下载文件保存在你选择的接收位置。
            </Text>
          </>
        )}
      </ScrollView>

      {/* 列表错误态（离线 / 校验失败 / 未配对）下不展示上传按钮：避免点了才走失败 Toast，
          错误面板已提供重试或重新配对入口；传输进行中不受影响。 */}
      {connection && !loading && !listError ? (
        <View
          style={[
            styles.dock,
            {
              backgroundColor: tokens.card,
              borderColor: tokens.separator,
              paddingBottom: insets.bottom + space.md,
            },
          ]}
          onLayout={bottomAnchor.onLayout}
        >
          {transfer ? (
            <>
              <View style={styles.dockHead}>
                <Text style={[styles.dockKind, { color: tokens.accentText }]}>
                  {transfer.kind === "upload" ? "正在上传" : "正在下载"}
                </Text>
                <Text numberOfLines={1} style={[styles.dockName, { color: tokens.text }]}>
                  {transfer.name}
                </Text>
                <PressableScale
                  onPress={cancelTransfer}
                  accessibilityLabel="取消传输"
                  contentStyle={styles.cancelButton}
                >
                  <Text style={[styles.cancelText, { color: tokens.danger }]}>取消</Text>
                </PressableScale>
              </View>
              <View
                accessibilityRole="progressbar"
                accessibilityLabel={`${transfer.kind === "upload" ? "上传" : "下载"}进度`}
                accessibilityValue={{ min: 0, max: 100, now: percent }}
                style={[styles.progressTrack, { backgroundColor: tokens.track }]}
              >
                <View
                  style={[
                    styles.progressFill,
                    { backgroundColor: tokens.accentFill, width: `${percent}%` },
                  ]}
                />
              </View>
              <View style={styles.dockFoot}>
                <Text style={[styles.dockMeta, { color: tokens.muted }]}>
                  {transfer.total > 0
                    ? `${formatBytes(doneBytes)} / ${formatBytes(transfer.size)} · ${percent}%`
                    : "准备中…"}
                </Text>
              </View>
            </>
          ) : (
            <PressableScale
              onPress={() => void startUpload()}
              accessibilityLabel="发送文件到电脑"
              contentStyle={[styles.uploadButton, { backgroundColor: tokens.accentFill }]}
            >
              <Text style={[styles.uploadText, { color: tokens.onAccent }]}>
                发送文件到电脑
              </Text>
            </PressableScale>
          )}
        </View>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  root: {
    flex: 1,
  },
  // 底部操作区是 ScrollView 的兄弟节点：必须显式 flex:1，列表再长也不会把操作区顶出屏幕。
  scroll: {
    flex: 1,
  },
  content: {
    paddingHorizontal: space.lg,
    paddingTop: space.md,
    paddingBottom: space.xl,
    gap: space.sm,
  },
  refresh: {
    minHeight: 44,
    justifyContent: "center",
    paddingHorizontal: space.xs,
  },
  refreshText: {
    fontSize: font.body,
    fontWeight: "600",
  },
  loading: {
    alignItems: "center",
    gap: space.sm,
    paddingVertical: space.xl,
  },
  /** 授权/连接状态条：两个状态并排展示，避免把「已配对」误读成「电脑在线」 */
  linkBar: {
    borderBottomWidth: StyleSheet.hairlineWidth,
    paddingBottom: space.sm,
    gap: 3,
  },
  linkRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: space.xs + 1,
  },
  linkDot: {
    width: 7,
    height: 7,
    borderRadius: 4,
  },
  linkText: {
    fontSize: font.label,
    fontWeight: "600",
  },
  linkStamp: {
    fontSize: font.label,
    fontVariant: ["tabular-nums"],
  },
  hint: {
    fontSize: font.meta,
  },
  dirCard: {
    padding: space.md,
    // GlassCard 默认是纵向容器；接收位置与「更改」必须显式横排，
    // 否则按钮会掉到下一行、把卡片撑高。
    flexDirection: "row",
    alignItems: "center",
    gap: space.sm,
  },
  dirMain: {
    flex: 1,
    gap: 2,
  },
  dirLabel: {
    fontSize: font.label,
    fontWeight: "600",
    letterSpacing: 0.3,
  },
  dirValue: {
    fontSize: font.body,
    fontWeight: "600",
  },
  dirAction: {
    minHeight: 44,
    minWidth: 52,
    alignItems: "center",
    justifyContent: "center",
    paddingHorizontal: space.sm,
  },
  dirActionText: {
    fontSize: font.body,
    fontWeight: "600",
  },
  sectionHead: {
    flexDirection: "row",
    alignItems: "center",
    gap: space.sm,
    marginTop: space.lg,
  },
  sectionIcon: {
    width: 24,
    height: 24,
    borderRadius: radius.tile,
    alignItems: "center",
    justifyContent: "center",
  },
  sectionTitle: {
    fontSize: font.section,
    fontWeight: "700",
  },
  sectionCount: {
    fontSize: font.label,
    fontWeight: "600",
    fontVariant: ["tabular-nums"],
  },
  sectionRule: {
    flex: 1,
    height: StyleSheet.hairlineWidth,
  },
  emptyPanel: {
    borderRadius: radius.row,
    padding: space.md,
    gap: 3,
  },
  emptyTitle: {
    fontSize: font.body,
    fontWeight: "600",
  },
  emptyHint: {
    fontSize: font.meta,
    lineHeight: 18,
  },
  fileRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: space.sm,
    padding: space.sm,
    borderRadius: radius.row,
    borderWidth: StyleSheet.hairlineWidth,
  },
  fileTile: {
    width: 38,
    height: 38,
    borderRadius: radius.tile,
    alignItems: "center",
    justifyContent: "center",
  },
  fileMain: {
    flex: 1,
    gap: 2,
  },
  fileName: {
    fontSize: font.body,
    fontWeight: "600",
  },
  fileMeta: {
    fontSize: font.meta,
    fontVariant: ["tabular-nums"],
  },
  rowAction: {
    minHeight: 36,
    minWidth: 56,
    paddingHorizontal: space.md,
    borderRadius: radius.control,
    alignItems: "center",
    justifyContent: "center",
  },
  rowActionText: {
    fontSize: font.meta,
    fontWeight: "700",
  },
  rowBusy: {
    fontSize: font.meta,
    fontWeight: "600",
    paddingHorizontal: space.xs,
  },
  removeButton: {
    width: 36,
    height: 36,
    alignItems: "center",
    justifyContent: "center",
  },
  errorPanel: {
    padding: space.md,
    gap: space.sm,
    alignItems: "center",
  },
  errorTitle: {
    fontSize: font.body,
    fontWeight: "700",
  },
  errorText: {
    fontSize: font.label,
    lineHeight: 17,
    textAlign: "center",
  },
  errorHint: {
    fontSize: font.label,
    lineHeight: 16,
    textAlign: "center",
  },
  errorAction: {
    minHeight: 44,
    minWidth: 88,
    marginTop: space.xs,
    paddingHorizontal: space.md,
    borderRadius: radius.control,
    alignItems: "center",
    justifyContent: "center",
  },
  errorActionText: {
    fontSize: font.meta,
    fontWeight: "700",
  },
  footer: {
    marginTop: space.lg,
    fontSize: font.label,
    lineHeight: 17,
    textAlign: "center",
  },
  dock: {
    borderTopWidth: StyleSheet.hairlineWidth,
    paddingHorizontal: space.lg,
    paddingTop: space.md,
    gap: space.sm,
  },
  dockHead: {
    flexDirection: "row",
    alignItems: "center",
    gap: space.sm,
    minHeight: 28,
  },
  dockKind: {
    fontSize: font.label,
    fontWeight: "700",
    letterSpacing: 0.3,
  },
  dockName: {
    flex: 1,
    fontSize: font.body,
    fontWeight: "600",
  },
  cancelButton: {
    minHeight: 44,
    justifyContent: "center",
    paddingHorizontal: space.sm,
  },
  cancelText: {
    fontSize: font.body,
    fontWeight: "600",
  },
  progressTrack: {
    height: 8,
    borderRadius: radius.chip,
    overflow: "hidden",
  },
  progressFill: {
    height: "100%",
    borderRadius: radius.chip,
  },
  dockFoot: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    gap: space.sm,
  },
  dockMeta: {
    fontSize: font.label,
    fontVariant: ["tabular-nums"],
  },
  uploadButton: {
    minHeight: 48,
    borderRadius: radius.control,
    alignItems: "center",
    justifyContent: "center",
  },
  uploadText: {
    fontSize: font.title,
    fontWeight: "700",
  },
});
