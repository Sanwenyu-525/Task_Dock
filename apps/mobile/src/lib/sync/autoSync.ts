// 前台自动同步：把「用户手动点立即同步」变成「回到前台 / 写完一条内容后自动补齐」。
//
// 边界（docs/mobile/11-background-sync-design.md 方案 A+B 的落地版）：
// - 只在应用前台运行；不做后台任务、不做常驻轮询、不注册网络监听；
// - 判定链：开关 → 已配对 + 令牌 → 网络非计费 → 单飞 → 退避 → 最小间隔；
// - 复用 engine.syncNow 的单飞/超时/退避与 outbox 同事务契约，不复制同步逻辑；
// - 失败静默（不弹 Toast），但状态落到同步页（最近结果 + 失败原因 + 下次重试）；
// - 「本地保存成功」与「桌面端已确认」是两个状态：这里只推进同步结果，不修改本地记录。
import { countAttachmentsForTransfer } from "../../db/attachments";
import { readAutoSyncState, saveAutoSyncState, type AutoSyncState } from "../../db/autoSyncState";
import { getSetting, setSetting } from "../../db/kv";
import { countPendingSyncOps, countSyncConflicts, loadSyncResult, type SyncLastResult } from "../../db/sync";
import { connectionSignal, isConnectionCancelled, readToken } from "../../db/syncConnection";
import { isSyncing, syncNow } from "./engine";
import { isLegacyConnection } from "./connectionState";
import { subscribeLocalChange } from "./localChange";
import { probeNetworkMetering, type NetworkMetering } from "../net/network";

/** 两次成功自动同步之间的最小间隔：前台频繁切换不重复拉取 */
export const AUTO_SYNC_MIN_INTERVAL_MS = 5 * 60_000;
/** 本地写入后的合并窗口：连续保存多条只同步一次 */
export const AUTO_SYNC_DEBOUNCE_MS = 8_000;
/** 失败退避：30s → 60s → 120s → 300s（封顶，不无限增长） */
export const AUTO_SYNC_BACKOFF_MS = [30_000, 60_000, 120_000, 300_000] as const;

const KEY_ENABLED = "sync.auto.enabled";
const KEY_WIFI_ONLY = "sync.auto.wifi_only";
const KEY_TRANSFER_ATTACHMENTS = "sync.auto.transfer_attachments";

export interface AutoSyncSettings {
  /** 前台自动同步总开关（默认开：这是本次交付的核心效率能力） */
  enabled: boolean;
  /** 只在非计费网络下自动同步（默认开；判定不可用视为计费） */
  wifiOnly: boolean;
  /** 采集附件是否随同步自动发送到桌面端（默认关：涉及用户照片/录音，必须显式开启） */
  autoTransferAttachments: boolean;
}

async function readFlag(key: string, fallback: boolean): Promise<boolean> {
  const raw = await getSetting(key);
  if (raw == null) return fallback;
  return raw === "1";
}

export async function loadAutoSyncSettings(): Promise<AutoSyncSettings> {
  const [enabled, wifiOnly, autoTransferAttachments] = await Promise.all([
    readFlag(KEY_ENABLED, true),
    readFlag(KEY_WIFI_ONLY, true),
    readFlag(KEY_TRANSFER_ATTACHMENTS, false),
  ]);
  return { enabled, wifiOnly, autoTransferAttachments };
}

export async function saveAutoSyncSettings(
  patch: Partial<AutoSyncSettings>,
): Promise<AutoSyncSettings> {
  if (patch.enabled !== undefined) await setSetting(KEY_ENABLED, patch.enabled ? "1" : "0");
  if (patch.wifiOnly !== undefined) await setSetting(KEY_WIFI_ONLY, patch.wifiOnly ? "1" : "0");
  if (patch.autoTransferAttachments !== undefined) {
    await setSetting(KEY_TRANSFER_ATTACHMENTS, patch.autoTransferAttachments ? "1" : "0");
  }
  const next = await loadAutoSyncSettings();
  await loadSyncStatus();
  if (!next.enabled) cancelAutoSync();
  return next;
}

export type AutoSyncReason =
  | "foreground"
  | "local_change"
  | "manual_after_save"
  | "retry"
  | "startup";

export type AutoSyncSkipReason =
  | "disabled"
  | "unpaired"
  | "no_token"
  | "legacy_connection"
  | "metered_network"
  | "unknown_network"
  | "in_flight"
  | "backoff"
  | "too_soon"
  | "background"
  | "cancelled"
  | "ok";

export interface AutoSyncDecisionInput {
  settings: AutoSyncSettings;
  /** 连接元数据存在且不是 v1 遗留连接 */
  paired: boolean;
  hasToken: boolean;
  metering: NetworkMetering;
  hasPendingLocalChanges: boolean;
  now: number;
  lastSuccessAt: number;
  nextAttemptAt: number;
  syncing: boolean;
}

export interface AutoSyncDecision {
  run: boolean;
  reason: AutoSyncSkipReason;
}

/**
 * 纯判定：什么时候允许自动同步。
 *
 * 「无本地变更」不是跳过理由：桌面端可能改了任务/笔记，前台恢复需要 pull 一次；
 * 但「刚成功同步过」只应节流「纯拉取」，不能节流「本地有待推送的写入」——
 * 否则保存一条任务后 5 分钟内都不会上传，与「写完就同步」的目标冲突。
 */
export function decideAutoSync(input: AutoSyncDecisionInput): AutoSyncDecision {
  if (!input.settings.enabled) return { run: false, reason: "disabled" };
  if (!input.paired) return { run: false, reason: "unpaired" };
  if (!input.hasToken) return { run: false, reason: "no_token" };
  if (input.settings.wifiOnly) {
    if (input.metering === "metered") return { run: false, reason: "metered_network" };
    if (input.metering === "unknown") return { run: false, reason: "unknown_network" };
  }
  if (input.syncing) return { run: false, reason: "in_flight" };
  if (input.nextAttemptAt > input.now) return { run: false, reason: "backoff" };
  if (
    input.lastSuccessAt > 0 &&
    input.now - input.lastSuccessAt < AUTO_SYNC_MIN_INTERVAL_MS &&
    !input.hasPendingLocalChanges
  ) {
    return { run: false, reason: "too_soon" };
  }
  return { run: true, reason: "ok" };
}

/** 第 n 次连续失败后的等待时间（n 从 1 开始） */
export function backoffForFailure(failures: number): number {
  const index = Math.min(Math.max(failures - 1, 0), AUTO_SYNC_BACKOFF_MS.length - 1);
  return AUTO_SYNC_BACKOFF_MS[index];
}

export function describeSkipReason(reason: AutoSyncSkipReason): string {
  switch (reason) {
    case "disabled":
      return "自动同步已关闭";
    case "unpaired":
      return "尚未配对桌面端";
    case "no_token":
      return "本机配对令牌不可用";
    case "legacy_connection":
      return "旧连接需重新配对";
    case "metered_network":
      return "当前是计费网络（已开启仅 Wi-Fi 同步）";
    case "unknown_network":
      return "无法确认网络类型（按计费网络处理）";
    case "in_flight":
      return "同步正在进行";
    case "backoff":
      return "等待重试冷却";
    case "too_soon":
      return "距上次成功同步不足 5 分钟";
    case "background":
      return "应用不在前台，已推迟到回前台";
    case "cancelled":
      return "配对已变更，本次同步已取消";
    case "ok":
      return "可同步";
  }
}

// ── 状态快照（同步页 / 采集页共用，不引入状态库）────────────────────────

export type SyncPhase = "idle" | "pending" | "syncing" | "failed" | "conflict" | "unpaired";

export interface SyncStatusSnapshot {
  phase: SyncPhase;
  /** outbox 里待发送的操作数（任务/笔记/收集箱合计） */
  pendingOps: number;
  /** 待发送附件数（pending + failed） */
  pendingAttachments: number;
  conflictCount: number;
  lastResult: SyncLastResult | null;
  lastSuccessAt: number;
  settings: AutoSyncSettings;
  /** 上一次自动同步跳过/执行的原因（人类可读） */
  lastAutoNote: string | null;
  updatedAt: number;
}

type StatusListener = (snapshot: SyncStatusSnapshot) => void;
type CompletedListener = (result: SyncLastResult) => void;

const statusListeners = new Set<StatusListener>();
const completedListeners = new Set<CompletedListener>();
let cachedStatus: SyncStatusSnapshot | null = null;
let lastAutoNote: string | null = null;
let cachedSignal: AbortSignal | null = null;

function statusSignal(): AbortSignal {
  const signal = connectionSignal();
  if (cachedSignal !== signal) {
    cachedStatus = null;
    lastAutoNote = null;
    cachedSignal = signal;
  }
  return signal;
}

export function getCachedSyncStatus(): SyncStatusSnapshot | null {
  statusSignal();
  return cachedStatus;
}

export function subscribeSyncStatus(listener: StatusListener): () => void {
  statusListeners.add(listener);
  const current = getCachedSyncStatus();
  if (current) listener(current);
  return () => {
    statusListeners.delete(listener);
  };
}

/** 同步成功后通知外层刷新列表（pull 可能改了任务/笔记/收集箱）。 */
export function subscribeSyncCompleted(listener: CompletedListener): () => void {
  completedListeners.add(listener);
  return () => {
    completedListeners.delete(listener);
  };
}

function emitStatus(snapshot: SyncStatusSnapshot): void {
  cachedStatus = snapshot;
  for (const listener of statusListeners) {
    try {
      listener(snapshot);
    } catch {
      // 订阅方异常不影响调度
    }
  }
}

export async function loadSyncStatus(): Promise<SyncStatusSnapshot> {
  const signal = statusSignal();
  const [pendingOps, pendingAttachments, conflictCount, lastResult, settings, state] =
    await Promise.all([
      countPendingSyncOps().catch(() => 0),
      countAttachmentsForTransfer().catch(() => 0),
      countSyncConflicts().catch(() => 0),
      loadSyncResult().catch(() => null),
      loadAutoSyncSettings().catch(() => ({
        enabled: false,
        wifiOnly: true,
        autoTransferAttachments: false,
      })),
      readAutoSyncState().catch(() => null),
    ]);

  const lastSuccessAt = state?.lastSuccessAt ?? 0;
  const syncing = isSyncing();
  const phase: SyncPhase = syncing
    ? "syncing"
    : lastResult?.error
      ? "failed"
      : conflictCount > 0
        ? "conflict"
        : pendingOps > 0 || pendingAttachments > 0
          ? "pending"
          : "idle";

  const snapshot: SyncStatusSnapshot = {
    phase,
    pendingOps,
    pendingAttachments,
    conflictCount,
    lastResult,
    lastSuccessAt,
    settings,
    lastAutoNote,
    updatedAt: Date.now(),
  };
  if (!signal.aborted) emitStatus(snapshot);
  return snapshot;
}

// ── 调度 ──────────────────────────────────────────────────────────────

let debounceTimer: ReturnType<typeof setTimeout> | null = null;
let retryTimer: ReturnType<typeof setTimeout> | null = null;
let runInFlight: { signal: AbortSignal; task: Promise<AutoSyncOutcome> } | null = null;
/** 应用是否在前台：只有前台才允许排定时器、发起自动请求（Android 不保证后台准点执行） */
let foreground = false;
/**
 * 后台期间发生过本地写入：outbox 本身已经是持久化的「待同步」状态，
 * 这个标记只用于回到前台时立即补一次检查，避免被「5 分钟最小间隔」吞掉。
 */
let pendingWhileBackground: AbortSignal | null = null;

export interface AutoSyncOutcome {
  ran: boolean;
  reason: AutoSyncSkipReason;
  result?: SyncLastResult;
  error?: string;
}

function clearRetryTimer(): void {
  if (retryTimer) {
    clearTimeout(retryTimer);
    retryTimer = null;
  }
}

/** 取消所有待执行的自动同步（解除配对、关闭开关、退到后台时调用）。 */
export function cancelAutoSync(): void {
  if (debounceTimer) {
    clearTimeout(debounceTimer);
    debounceTimer = null;
  }
  clearRetryTimer();
}

/**
 * 前台状态变化：退后台取消所有待执行调度；回前台重新检查待同步数据与退避。
 *
 * 这是「后台不发请求」与「前台不丢数据」的落点：
 * - 退后台必须同时取消防抖计时与重试计时，否则 8 秒防抖到期仍会在后台拉起网络请求；
 * - 回前台不能只依赖 next_attempt_at：后台期间的本地写入没有任何计时器，
 *   必须按 outbox 实际待发送条数补一次（仍受防抖/单飞/退避约束）。
 */
export function setAutoSyncForeground(active: boolean): void {
  foreground = active;
  if (!active) {
    cancelAutoSync();
    return;
  }
  void resumeAfterForeground();
}

async function resumeAfterForeground(): Promise<void> {
  const signal = connectionSignal();
  try {
    const settings = await loadAutoSyncSettings();
    if (!settings.enabled || !foreground) return;
    const [state, pendingOps] = await Promise.all([
      readAutoSyncState(),
      countPendingSyncOps().catch(() => 0),
    ]);
    // 读库期间又退到后台：不排任何计时器
    if (!foreground || signal.aborted) return;
    if (state.nextAttemptAt > Date.now()) {
      scheduleRetryAt(state.nextAttemptAt);
      return;
    }
    if (state.nextAttemptAt > 0) {
      // 退避已过（例如进程重启后回到前台）：直接走一次请求，仍受防抖/单飞约束
      void runAutoSync("retry");
      return;
    }
    if (pendingOps > 0 || pendingWhileBackground === signal) {
      pendingWhileBackground = null;
      requestAutoSync("foreground");
    }
  } catch {
    // 读设置失败不排任何网络行为
  }
}

function scheduleRetryAt(at: number): void {
  clearRetryTimer();
  if (!foreground) return;
  const signal = connectionSignal();
  const delay = at - Date.now();
  retryTimer = setTimeout(
    () => {
      retryTimer = null;
      if (!foreground || signal.aborted) return;
      void runAutoSync("retry");
    },
    Math.max(1_000, Math.min(delay, AUTO_SYNC_BACKOFF_MS[AUTO_SYNC_BACKOFF_MS.length - 1])),
  );
}

/**
 * 执行一次自动同步（已调度过防抖）。并发触发返回同一个在途 Promise。
 *
 * 不抛错：所有失败都折算成 outcome.error 并落到同步页状态。
 */
export async function runAutoSync(reason: AutoSyncReason): Promise<AutoSyncOutcome> {
  const signal = statusSignal();
  // 后台/刚被系统收走：一律不发网络请求。outbox 已是持久化待同步状态，
  // 回前台由 resumeAfterForeground 按实际条数补一次，不会丢数据。
  if (!foreground) {
    pendingWhileBackground = signal;
    lastAutoNote = `${describeSkipReason("background")}（${reason}）`;
    return { ran: false, reason: "background" };
  }
  if (runInFlight?.signal === signal) return runInFlight.task;
  const task = executeAutoSync(reason, signal).finally(() => {
    if (runInFlight?.task === task) runInFlight = null;
  });
  runInFlight = { signal, task };
  return task;
}

async function executeAutoSync(reason: AutoSyncReason, signal: AbortSignal): Promise<AutoSyncOutcome> {
  const cancelled: AutoSyncOutcome = { ran: false, reason: "cancelled" };
  let previous: AutoSyncState | undefined;
  try {
    const [settings, token, pendingOps, state] = await Promise.all([
      loadAutoSyncSettings(),
      readToken(),
      countPendingSyncOps().catch(() => 0),
      readAutoSyncState(),
    ]);
    if (signal.aborted) return cancelled;
    previous = state;
    const paired = Boolean(state.connection) && !isLegacyConnection(state.connection);
    const metering = probeNetworkMetering();
    const decision = decideAutoSync({
      settings,
      paired,
      hasToken: Boolean(token),
      metering,
      hasPendingLocalChanges: pendingOps > 0,
      now: Date.now(),
      lastSuccessAt: state.lastSuccessAt,
      nextAttemptAt: state.nextAttemptAt,
      syncing: isSyncing(),
    });

    if (!decision.run) {
      lastAutoNote = `${describeSkipReason(decision.reason)}（${reason}）`;
      return { ran: false, reason: decision.reason };
    }

    // 判定与真正发请求之间可能过去了几百毫秒（读库/网络探测）：执行前复查前台与开关。
    // 退后台只取消定时器，无法中断已经开始的请求；但绝不能在这里新起一个。
    const latestSettings = await loadAutoSyncSettings().catch(() => settings);
    if (signal.aborted) return cancelled;
    if (!foreground) {
      pendingWhileBackground = signal;
      lastAutoNote = `${describeSkipReason("background")}（${reason}）`;
      return { ran: false, reason: "background" };
    }
    if (!latestSettings.enabled) {
      lastAutoNote = `${describeSkipReason("disabled")}（${reason}）`;
      return { ran: false, reason: "disabled" };
    }

    const result = await syncNow();
    await saveAutoSyncState(signal, {
      connection: state.connection, lastSuccessAt: Date.now(), failures: 0, nextAttemptAt: 0,
    });
    if (signal.aborted) return cancelled;
    clearRetryTimer();
    lastAutoNote = `自动同步完成（${reason}）：接收 ${result.applied}，发送 ${result.pushed}`;
    for (const listener of completedListeners) {
      try {
        listener(result);
      } catch {
        // 订阅方异常不影响同步
      }
    }
    return { ran: true, reason: "ok", result };
  } catch (error) {
    if (signal.aborted || isConnectionCancelled(error)) return cancelled;
    const message = error instanceof Error ? error.message : String(error);
    const failures = (previous?.failures ?? 0) + 1;
    const next = Date.now() + backoffForFailure(failures);
    if (previous) {
      try {
        await saveAutoSyncState(signal, { ...previous, failures, nextAttemptAt: next });
      } catch (writeError) {
        // 存储失败时仍保留本次失败原因并在前台计时；过期轮次绝不安排新重试。
        if (isConnectionCancelled(writeError)) return cancelled;
      }
    }
    if (signal.aborted) return cancelled;
    // 文案必须与实际行为一致：前台有定时器时才是「X 秒后重试」；否则只能说「下次满足条件」
    lastAutoNote = foreground
      ? `自动同步失败（${reason}）：${message}；${Math.round(
          backoffForFailure(failures) / 1000,
        )} 秒后重试`
      : `自动同步失败（${reason}）：${message}；下次满足条件时重试`;
    if (foreground) scheduleRetryAt(next);
    return { ran: true, reason: "ok", error: message };
  } finally {
    if (!signal.aborted) await loadSyncStatus().catch(() => undefined);
  }
}

/**
 * 请求一次自动同步（防抖合并）。
 *
 * 调用点：App 回到前台、任意本地写入、保存采集后。重复调用只保留最后一次调度，
 * 因此连续输入 10 条收集箱也只会触发一次同步。
 */
export function requestAutoSync(reason: AutoSyncReason): void {
  const signal = connectionSignal();
  // 后台不发请求，也不排计时器：只记录「回前台需要补一次」。
  if (!foreground) {
    pendingWhileBackground = signal;
    return;
  }
  void (async () => {
    try {
      const settings = await loadAutoSyncSettings();
      if (!settings.enabled || signal.aborted) return;
      // 读设置期间退到后台：不再设防抖计时（否则 8 秒后仍会发起请求）
      if (!foreground) {
        pendingWhileBackground = signal;
        return;
      }
      // 只合并编辑触发的防抖；退避期间的编辑不能取消已排定的重试。
      if (debounceTimer) clearTimeout(debounceTimer);
      debounceTimer = setTimeout(() => {
        debounceTimer = null;
        if (!signal.aborted) void runAutoSync(reason);
      }, AUTO_SYNC_DEBOUNCE_MS);
    } catch {
      // 读设置失败视为关闭，不启动任何网络行为
    }
  })();
}

// 数据层每次成功写库都会通知：写入后 8s 合并触发一次同步（开关关闭时直接返回）。
subscribeLocalChange(() => requestAutoSync("local_change"));
