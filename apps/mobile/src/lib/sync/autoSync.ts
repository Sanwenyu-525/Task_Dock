// 前台自动同步：把「用户手动点立即同步」变成「回到前台 / 写完一条内容后自动补齐」。
//
// 边界（docs/mobile/11-background-sync-design.md 方案 A+B 的落地版）：
// - 只在前台运行；小说书架和只读阅读优先使用服务器等待通知，断线/旧版本才按 60 秒低频补齐；
// - 判定链：开关 → 已配对 + 令牌 → 网络非计费 → 单飞 → 退避 → 最小间隔；
// - 复用 engine.syncNow 的单飞/超时/退避与 outbox 同事务契约，不复制同步逻辑；
// - 失败静默（不弹 Toast），但状态落到同步页（最近结果 + 失败原因 + 下次重试）；
// - 「本地保存成功」与「桌面端已确认」是两个状态：这里只推进同步结果，不修改本地记录。
import { countAttachmentsForTransfer } from "../../db/attachments";
import { readAutoSyncState, saveAutoSyncState, type AutoSyncState } from "../../db/autoSyncState";
import { getSetting, setSetting } from "../../db/kv";
import { countPendingSyncWork, countSyncConflicts, loadSyncCursor, loadSyncResult, type SyncLastResult } from "../../db/sync";
import { connectionSignal, isConnectionCancelled, loadConnection, readToken, withLocalConnectionQueue, withSyncConnection } from "../../db/syncConnection";
import { isSyncing, observeSyncRound, syncNow,refreshDraftReceiptsForCurrentSource } from "./engine";
import { isLegacyConnection, isPrivateNovelEndpoint } from "./connectionState";
import { hasSyncAuthInvalid, reportSyncAuthInvalid } from "./linkState";
import { waitForNovelChange } from "./novelEventWait";
import { readLegacyDraftReceiptWatch,hasPendingLegacyDraftReceiptForChapter,type DraftReceiptWatchSnapshot } from "../../db/legacyDraftReceipts";
import { AppError } from "../errors";
import { subscribeLocalChange, subscribeLocalSyncPending } from "./localChange";
import { probeNetworkMetering, probeUnmeteredWifi, type NetworkMetering } from "../net/network";

/** 两次成功自动同步之间的最小间隔：前台频繁切换不重复拉取 */
export const AUTO_SYNC_MIN_INTERVAL_MS = 5 * 60_000;
/** Only while the novel shelf or read-only Reader is visible on a verified LAN pair. */
export const NOVEL_FRESHNESS_INTERVAL_MS = 60_000;
/** 本地写入后的合并窗口：连续保存多条只同步一次 */
export const AUTO_SYNC_DEBOUNCE_MS = 8_000;
/** Limit extra successful annotation-drain rounds triggered by one opportunity. */
const ANNOTATION_CONTINUATION_BUDGET = 3;
const unknownPendingWork: Awaited<ReturnType<typeof countPendingSyncWork>> = {
  pendingOps: 0, annotationSendable: 0, annotationReadbackPending: 0, annotationVerified: false,
  annotationConflicts: 0, annotationKindBlocked: 0, annotationKindCapability: "unknown", protectedDrafts: 0,
};
const annotationDeliverable = (work: typeof unknownPendingWork) => work.annotationSendable + work.annotationReadbackPending;
const annotationWorkTotal = (work: typeof unknownPendingWork) => annotationDeliverable(work) + work.annotationKindBlocked;
// A new valid typed record should get one normal capability check even after
// a recent success; a proved unsupported old host must not cause retry spin.
const needsKindProbe = (work: typeof unknownPendingWork) =>
  work.annotationKindBlocked > 0 && work.annotationKindCapability === "unknown";
// Ordinary outbox work (including this pair's eligible novel drafts/progress)
// was counted independently of annotation capability. Either can justify a
// single follow-up after an external save was coalesced into an older round.
const hasTrailingWriteWork = (work: typeof unknownPendingWork) =>
  work.pendingOps - work.annotationSendable > 0 ||
  annotationDeliverable(work) > 0 || needsKindProbe(work);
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
  if (!next.enabled) {
    cancelAutoSync();
    setNovelFreshnessActive(false);
  }
  return next;
}

export type AutoSyncReason =
  | "foreground"
  | "local_change"
  | "manual_after_save"
  | "retry"
  | "startup"
  | "novel_freshness"
  | "novel_event";

export type AutoSyncSkipReason =
  | "disabled"
  | "unpaired"
  | "no_token"
  | "auth_invalid"
  | "legacy_connection"
  | "metered_network"
  | "unknown_network"
  | "wifi_required"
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
  /** 上一轮同配对达到拉取页限，仍需确认终点；不是本机待发数量。 */
  hasPullContinuation?: boolean;
  /** Only the scoped novel freshness timer may select this shorter pure-pull interval. */
  novelFreshness?: boolean;
  /** A verified server change hint or persisted incomplete round, not a timer. */
  novelEvent?: boolean;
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
    !input.novelEvent && input.lastSuccessAt > 0 &&
    input.now - input.lastSuccessAt < (input.novelFreshness ? NOVEL_FRESHNESS_INTERVAL_MS : AUTO_SYNC_MIN_INTERVAL_MS) &&
    !input.hasPendingLocalChanges &&
    !input.hasPullContinuation &&
    // An explicit persisted retry that has reached its backoff deadline is
    // not a fresh pure pull; never consume that timer as "too_soon".
    input.nextAttemptAt <= 0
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
    case "auth_invalid":
      return "授权失效，已暂停自动同步，请重新配对或手动验证";
    case "legacy_connection":
      return "旧连接需重新配对";
    case "metered_network":
      return "当前是计费网络（已开启仅 Wi-Fi 同步）";
    case "unknown_network":
      return "无法确认网络类型（按计费网络处理）";
    case "wifi_required":
      return "小说空间自动刷新仅在已配对的局域网 Wi-Fi 下运行";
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
  /** 当前待发送操作；已 ACK 但待回读的批注单独记录。 */
  pendingOps: number;
  annotationReadbackPending: number;
  annotationConflictCount: number;
  annotationVerified: boolean;
  annotationKindBlocked: number;
  annotationKindCapability: "unknown" | "unsupported" | "supported";
  /** Local evidence excluded from the legacy sender; never count as delivered. */
  protectedDrafts: number;
  queueCountsVerified: boolean;
  /** 待发送附件数（pending + failed） */
  pendingAttachments: number;
  attachmentCountVerified: boolean;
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
let statusReadRevision=0;
let statusPublishedRevision=0;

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
  const revision=++statusReadRevision;
  // Pairing invalidates its former signal before the metadata/mirror reset
  // commits. A new UI status read must wait for that existing FIFO boundary.
  // Do not hold it around countPendingSyncWork (annotation reads acquire it).
  await withLocalConnectionQueue(async () => undefined);
  const [observedWork, observedAttachments, observedConflicts, lastResult, settings, state] =
    await Promise.all([
      countPendingSyncWork().catch(() => null),
      countAttachmentsForTransfer().catch(() => null),
      countSyncConflicts().catch(() => null),
      loadSyncResult({ currentSourceOnly: true }).catch(() => null),
      loadAutoSyncSettings().catch(() => ({
        enabled: false,
        wifiOnly: true,
        autoTransferAttachments: false,
      })),
      readAutoSyncState().catch(() => null),
    ]);

  const work=observedWork ?? unknownPendingWork;
  const conflictCount=observedConflicts ?? 0;
  const pendingAttachments = observedAttachments ?? 0;
  const attachmentCountVerified = observedAttachments !== null;
  const { pendingOps, annotationReadbackPending, annotationConflicts, annotationVerified, annotationKindBlocked, annotationKindCapability, protectedDrafts } = work;
  const queueCountsVerified = observedWork !== null && observedConflicts !== null;
  const lastSuccessAt = state?.lastSuccessAt ?? 0;
  const syncing = isSyncing();
  const phase: SyncPhase = syncing
    ? "syncing"
    : lastResult?.error
      ? "failed"
      : conflictCount > 0 || annotationConflicts > 0
        ? "conflict"
        : pendingOps > 0 || annotationReadbackPending > 0 || annotationKindBlocked > 0 || protectedDrafts > 0 || pendingAttachments > 0 ||
          !queueCountsVerified || !attachmentCountVerified || (Boolean(state?.connection) && !annotationVerified) || lastResult?.pullComplete === false
          ? "pending"
          : "idle";

  const snapshot: SyncStatusSnapshot = {
    phase,
    pendingOps,
    annotationReadbackPending,
    annotationConflictCount: annotationConflicts,
    annotationVerified,
    annotationKindBlocked,
    annotationKindCapability,
    protectedDrafts,
    queueCountsVerified,
    pendingAttachments,
    attachmentCountVerified,
    conflictCount,
    lastResult,
    lastSuccessAt,
    settings,
    lastAutoNote,
    updatedAt: Date.now(),
  };
  if (signal.aborted || signal !== connectionSignal()) return snapshot;
  // Native SQLite queries can return out of order on the same pairing too.
  // A slow pre-ACK query must not overwrite a newer, already-published view.
  if(revision<statusPublishedRevision) return cachedStatus ?? snapshot;
  statusPublishedRevision=revision;
  emitStatus(snapshot);
  return snapshot;
}

// ── 调度 ──────────────────────────────────────────────────────────────

let debounceTimer: ReturnType<typeof setTimeout> | null = null;
let retryTimer: ReturnType<typeof setTimeout> | null = null;
let runInFlight: { signal: AbortSignal; task: Promise<AutoSyncOutcome>; trailingLocalChange: boolean } | null = null;
/** 应用是否在前台：只有前台才允许排定时器、发起自动请求（Android 不保证后台准点执行） */
let foreground = false;
/**
 * 后台期间发生过本地写入：outbox 本身已经是持久化的「待同步」状态，
 * 这个标记只用于回到前台时立即补一次检查，避免被「5 分钟最小间隔」吞掉。
 */
let pendingWhileBackground: AbortSignal | null = null;

type NovelEventMode = "connecting" | "healthy" | "fallback" | "unsupported" | "blocked";
interface EditorReceiptDemand{projectId:string;chapterId:string;signal:AbortSignal}
interface NovelFreshnessScope {
  signal: AbortSignal;
  editor?:EditorReceiptDemand;
  onAbort: () => void;
  eventMode: NovelEventMode;
  eventFailures: number;
}
let novelFreshnessScope: NovelFreshnessScope | null = null;
let globalNovelSignal:AbortSignal|null=null;
let editorReceiptDemand:EditorReceiptDemand|null=null;
let novelFreshnessTimer: ReturnType<typeof setTimeout> | null = null;
let novelReconnectTimer: ReturnType<typeof setTimeout> | null = null;
let novelWatch: {controller: AbortController; task: Promise<void>} | null = null;

// No new remote transport or discovery: only an existing, literal private
// IPv4 endpoint over its already pinned HTTPS connection is eligible. The
// native Wi-Fi probe rejects VPN/cellular/unknown routes independently.


function clearNovelFreshnessTimer(): void {
  if (novelFreshnessTimer !== null) clearTimeout(novelFreshnessTimer);
  novelFreshnessTimer = null;
}

function isNovelFreshnessCurrent(scope: NovelFreshnessScope | undefined | null): scope is NovelFreshnessScope {
  return !!scope && novelFreshnessScope === scope && foreground &&
    !scope.signal.aborted && scope.signal === connectionSignal();
}

function isNovelSyncCurrent(reason: AutoSyncReason, scope: NovelFreshnessScope | undefined): boolean {
  return isNovelFreshnessCurrent(scope) && !scope.editor && (reason!=="novel_freshness" ||
    scope.eventMode==="fallback" || scope.eventMode==="unsupported");
}

function scheduleNovelFreshness(scope: NovelFreshnessScope): void {
  if (!isNovelFreshnessCurrent(scope) || scope.editor || novelFreshnessTimer !== null ||
      (scope.eventMode!=="fallback" && scope.eventMode!=="unsupported")) return;
  novelFreshnessTimer=setTimeout(() => {
    novelFreshnessTimer=null;
    if (!isNovelFreshnessCurrent(scope) || (scope.eventMode!=="fallback" && scope.eventMode!=="unsupported")) return;
    // One existing scheduler/engine, no forced concurrent request and no
    // extra annotation continuation from a periodic freshness opportunity.
    void runAutoSyncWithBudget("novel_freshness",0,scope).then(outcome=>{
      // A fresh, still-visible legacy-host lease can join an older
      // same-signal preflight cancelled when its original view departed.
      // That cancellation does not close the new lease. Let the existing
      // scope/foreground/source/mode guard decide whether to rearm the
      // normal interval, never issue an immediate retry.
      if (!["disabled","unpaired","no_token","auth_invalid","legacy_connection"].includes(outcome.reason)) scheduleNovelFreshness(scope);
    }).catch(()=>undefined);
  }, NOVEL_FRESHNESS_INTERVAL_MS);
}

function cancelNovelWatch(): void {
  if (novelReconnectTimer !== null) clearTimeout(novelReconnectTimer);
  novelReconnectTimer=null;
  novelWatch?.controller.abort();
}

function beginNovelWatch(scope: NovelFreshnessScope): void {
  if (!isNovelFreshnessCurrent(scope) || scope.eventMode==="blocked") return;
  if (scope.eventMode==="unsupported") { scheduleNovelFreshness(scope); return; }
  if (novelWatch || novelReconnectTimer!==null) return;
  const controller=new AbortController();
  const task:Promise<void>=(scope.editor?watchEditorReceipts(scope,controller.signal):watchNovelEvents(scope,controller.signal)).finally(()=>{
    if(novelWatch?.task!==task)return;
    novelWatch=null;
    // A fast route/foreground re-entry must wait for the cancelled native
    // operation to settle before opening another held request.
    const current=novelFreshnessScope;
    if(current&&isNovelFreshnessCurrent(current)&&current.eventMode==="connecting") beginNovelWatch(current);
  });
  novelWatch={controller,task};
}

function fallbackNovelWatch(scope: NovelFreshnessScope, unsupported=false): void {
  if (!isNovelFreshnessCurrent(scope)) return;
  scope.eventMode=unsupported?"unsupported":"fallback";
  scheduleNovelFreshness(scope);
  if(unsupported||novelReconnectTimer!==null)return;
  scope.eventFailures=Math.min(scope.eventFailures+1,3);
  const delay=30_000*2**(scope.eventFailures-1);
  novelReconnectTimer=setTimeout(()=>{
    novelReconnectTimer=null;
    if(isNovelFreshnessCurrent(scope)&&scope.eventMode==="fallback")beginNovelWatch(scope);
  },delay);
}

async function watchNovelEvents(scope:NovelFreshnessScope, watchSignal:AbortSignal):Promise<void> {
  const current=()=>!watchSignal.aborted&&isNovelFreshnessCurrent(scope);
  let unsupportedReceiptVersion:string|null=null;
  const receiptAdvanced=(before:DraftReceiptWatchSnapshot,after:DraftReceiptWatchSnapshot,used:boolean)=>
    used&&before.version!==null&&(!after.hasPending||after.version!==null&&after.version!==before.version);

  const fallback=(unsupported=false)=>{if(current())fallbackNovelWatch(scope,unsupported);};
  const blocked=()=>{if(current()){scope.eventMode="blocked";clearNovelFreshnessTimer();}};
  try {
    while(current()){
      const settings=await loadAutoSyncSettings();
      if(!current())return;
      if(!settings.enabled){blocked();return;}
      const state=await readAutoSyncState();
      if(!current())return;
      if(!state.connection||isLegacyConnection(state.connection)||await hasSyncAuthInvalid(state.connection)){blocked();return;}
      if(!current())return;
      if(!isPrivateNovelEndpoint(state.connection)||!probeUnmeteredWifi()||state.nextAttemptAt>Date.now()){fallback();return;}
      const connection=state.connection;
      const snapshot=await withSyncConnection(scope.signal,connection,async()=>({
        token:await readToken(),cursor:await loadSyncCursor(),lastResult:await loadSyncResult(),
        draftWatch:await readLegacyDraftReceiptWatch(connection),
      }));
      if(!current())return;
      if(!snapshot.token){blocked();return;}
      // A previous round may have committed its general cursor before its
      // separate annotation stream completed. Recover that genuine partial
      // evidence once, even if the event waiter would now be idle.
      if(snapshot.lastResult?.pullComplete===false){
        // A live external round may have created the durable incomplete
        // checkpoint just before we sampled it. Observe rather than collide
        // with that round or mistake its honest partial marker for downtime.
        const external=runInFlight?.signal===scope.signal ? null : observeSyncRound(scope.signal);
        if(external){
          const completed=await external.catch(()=>null);
          if(!current())return;
          if(completed?.pullComplete===true)continue;
          fallback();return;
        }
        const outcome=await runAutoSyncWithBudget("novel_event",0,scope);
        if(!current())return;
        if(!outcome.ran||outcome.error||outcome.result?.pullComplete!==true){fallback();return;}
        continue;
      }
      const started=Date.now();
      const privateVersion:string|null=snapshot.draftWatch.version!==unsupportedReceiptVersion?snapshot.draftWatch.version:null;
      const readProgress=()=>withSyncConnection(scope.signal,connection,async()=>({
        cursor:await loadSyncCursor(),draftWatch:await readLegacyDraftReceiptWatch(connection),
      }));
      const progressed=(before:{cursor:string;draftWatch:DraftReceiptWatchSnapshot},after:typeof before)=>
        (after.cursor||"0")!==(before.cursor||"0")||receiptAdvanced(before.draftWatch,after.draftWatch,privateVersion!==null);
      const {request}=await withSyncConnection(scope.signal,connection,async()=>({
        request:current()&&probeUnmeteredWifi()
          ? privateVersion ? waitForNovelChange(connection,snapshot.token!,snapshot.cursor,watchSignal,undefined,privateVersion)
            : waitForNovelChange(connection,snapshot.token!,snapshot.cursor,watchSignal)
          : Promise.resolve("cancelled" as const),
      }));
      const hint=await request;
      if(!current())return;
      if(hint==="unauthorized"){
        await reportSyncAuthInvalid(scope.signal,connection,"同步通知授权已失效（HTTP 401）").catch(()=>false);
        blocked();return;
      }
      if(hint==="blocked"){blocked();return;}
      if(hint==="receipt_unsupported"){
        // Older wait routes can ignore the new header; retain ordinary
        // general-stream notifications rather than assuming private support.
        unsupportedReceiptVersion=privateVersion;
        continue;
      }
      if(hint==="unsupported"){fallback(true);return;}
      if(hint==="unavailable"||hint==="rate_limited"||hint==="cancelled"){fallback();return;}
      if(hint==="idle"&&Date.now()-started<1_000){fallback();return;} // avoid a broken server fast idle loop
      scope.eventMode="healthy";clearNovelFreshnessTimer();
      if(hint==="idle"){scope.eventFailures=0;continue;}
      // Another successful sync may have covered the hint while this held
      // request was active. Re-read durable cursor; never apply hint payload.
      const before=await readProgress();
      if(!current())return;
      if(progressed(snapshot,before)){scope.eventFailures=0;continue;}
      const joinedScheduler=runInFlight?.signal===scope.signal;
      const observedExternal=joinedScheduler ? null : observeSyncRound(scope.signal);
      let outcome=await runAutoSyncWithBudget("novel_event",0,scope);
      if(!current())return;
      // The hint can arrive after an older round's last pull. Joining that
      // round (or a throttled foreground preflight) is not evidence of having
      // consumed this hint. An explicitly successful older round gets one
      // guarded recheck, only if its durable cursor still has not advanced.
      let recheck=(!outcome.ran && (outcome.reason==="cancelled" ||
        (joinedScheduler && outcome.reason==="too_soon"))) ||
        (joinedScheduler && outcome.ran && !outcome.error && outcome.result?.pullComplete===true);
      if(!outcome.ran && outcome.reason==="in_flight"){
        // A background pull-only or manual full round is outside our own
        // scheduler. Observe it without sending or escalating it; a failed
        // or incomplete round must use the normal backoff path, not retry.
        const active=observedExternal ?? observeSyncRound(scope.signal);
        if(active){
          const completed=await active.catch(()=>null);
          if(!current())return;
          recheck=completed?.pullComplete===true;
        }
      }
      if(recheck){
        const covered=await readProgress();
        if(!current())return;
        if(progressed(before,covered)){scope.eventFailures=0;continue;}
        outcome=await runAutoSyncWithBudget("novel_event",0,scope);
        if(!current())return;
      }
      const after=await readProgress();
      if(!current())return;
      if(!outcome.ran||outcome.error||outcome.result?.pullComplete!==true||!progressed(before,after)){fallback();return;}
      scope.eventFailures=0;
    }
  } catch {
    fallback(); // a cancelled/replaced scope is never retried
  }
}

/** The Editor owns a separate demand, not a second worker. The
 * shell's global-reader cleanup cannot inadvertently cancel a new Editor
 * registration made during the same layout commit. Both use the current
 * source signal; an aborted old demand is never rebound. */
export function setNovelFreshnessActive(active:boolean):void{
  globalNovelSignal=active?connectionSignal():null;
  reconcileNovelWatchScope();
}
export function registerEditorDraftReceiptLease(scope:EditorReceiptDemand):()=>void{
  if(scope.signal.aborted||scope.signal!==connectionSignal()||!scope.projectId||!scope.chapterId)return ()=>undefined;
  const owned={...scope};editorReceiptDemand=owned;reconcileNovelWatchScope();
  return ()=>{if(editorReceiptDemand===owned){editorReceiptDemand=null;reconcileNovelWatchScope();}};
}
function reconcileNovelWatchScope():void{
  const current=connectionSignal(),existing=novelFreshnessScope;
  const editor=editorReceiptDemand?.signal===current&&!current.aborted?editorReceiptDemand:undefined;
  const global=globalNovelSignal===current&&!current.aborted;
  const wanted=global||editor?current:null;
  const mode=global?undefined:editor;
  if(wanted&&existing?.signal===wanted&&existing.editor===mode){beginNovelWatch(existing);return;}
  clearNovelFreshnessTimer();cancelNovelWatch();
  existing?.signal.removeEventListener("abort",existing.onAbort);
  novelFreshnessScope=null;
  if(!wanted)return;
  const scope:NovelFreshnessScope={signal:wanted,editor:mode,eventMode:"connecting",eventFailures:0,onAbort:()=>{
    if(globalNovelSignal===wanted)globalNovelSignal=null;
    if(editorReceiptDemand?.signal===wanted)editorReceiptDemand=null;
    if(novelFreshnessScope===scope)reconcileNovelWatchScope();
  }};
  novelFreshnessScope=scope;
  wanted.addEventListener("abort",scope.onAbort,{once:true});
  beginNovelWatch(scope);
}

/** Editor receipt-only mode uses the identical authenticated held-request
 * worker, but no global cursor, normal scheduler or ordinary sync success.
 * A legacy host that ignores the explicit ONLY marker stops this demand. */
async function watchEditorReceipts(scope:NovelFreshnessScope,watchSignal:AbortSignal):Promise<void>{
  const editor=scope.editor!;
  const current=()=>!watchSignal.aborted&&isNovelFreshnessCurrent(scope);
  const stop=()=>{if(current())scope.eventMode="blocked";};
  let probed=false;
  try{
    while(current()){
      const settings=await loadAutoSyncSettings(),state=await readAutoSyncState();
      if(!current())return;
      if(!settings.enabled||!state.connection||state.nextAttemptAt>Date.now()||
        !isPrivateNovelEndpoint(state.connection)||!probeUnmeteredWifi()||
        await hasSyncAuthInvalid(state.connection)){stop();return;}
      const connection=state.connection;
      const snapshot=await withSyncConnection(scope.signal,connection,async()=>({
        token:await readToken(),watch:await readLegacyDraftReceiptWatch(connection),
        eligible:await hasPendingLegacyDraftReceiptForChapter(connection,editor.projectId,editor.chapterId),
      }));
      if(!current())return;
      if(!snapshot.token||!snapshot.eligible||!snapshot.watch.hasPending){stop();return;}
      const version=snapshot.watch.version;
      if(!version){
        // At most one initial capability/readback opportunity for a newly
        // focused, already bound pending submission. Never poll old hosts.
        if(probed){stop();return;}
        probed=true;
        if(!await refreshDraftReceiptsForCurrentSource(scope.signal,watchSignal,editor,{observedVersion:null})){stop();return;}
        continue;
      }
      const started=Date.now();
      const {request}=await withSyncConnection(scope.signal,connection,async()=>({
        request:current()&&probeUnmeteredWifi()
          ? waitForNovelChange(connection,snapshot.token!,"0",watchSignal,undefined,version,true)
          : Promise.resolve("cancelled" as const),
      }));
      const hint=await request;
      if(!current())return;
      if(hint==="unauthorized"){
        await reportSyncAuthInvalid(scope.signal,connection,"Editor receipt watch authorization expired").catch(()=>false);
        stop();return;
      }
      if(hint==="idle"&&Date.now()-started>=1_000){scope.eventMode="healthy";continue;}
      if(hint!=="changed"){stop();return;}
      // A normal round may already have confirmed this private version.
      const before=await withSyncConnection(scope.signal,connection,()=>readLegacyDraftReceiptWatch(connection));
      if(!current())return;
      if(!before.hasPending){stop();return;}
      if(before.version&&before.version!==version)continue;
      const checked=await refreshDraftReceiptsForCurrentSource(scope.signal,watchSignal,editor,{observedVersion:version});
      if(!current())return;
      const after=await withSyncConnection(scope.signal,connection,()=>readLegacyDraftReceiptWatch(connection));
      if(!checked||!after.hasPending||!after.version||after.version===version){stop();return;}
      scope.eventMode="healthy";
    }
  }catch{stop();}
}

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
  // Cancellation invalidates a coalesced trigger as well as existing timers.
  // Foreground resume will recheck durable work, rather than reuse old intent.
  if (runInFlight) runInFlight.trailingLocalChange = false;
  if (debounceTimer) {
    clearTimeout(debounceTimer);
    debounceTimer = null;
  }
  clearRetryTimer();
  clearNovelFreshnessTimer();
  if(novelFreshnessScope&&novelFreshnessScope.eventMode!=="unsupported"){
    novelFreshnessScope.eventMode=foreground?"blocked":"connecting";
  }
  cancelNovelWatch();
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
  if (novelFreshnessScope) {
    if(novelFreshnessScope.eventMode==="blocked")novelFreshnessScope.eventMode="connecting";
    beginNovelWatch(novelFreshnessScope);
  }
}

async function resumeAfterForeground(): Promise<void> {
  const signal = connectionSignal();
  try {
    const settings = await loadAutoSyncSettings();
    if (!settings.enabled || !foreground) return;
    const [state, work, lastResult] = await Promise.all([
      readAutoSyncState(),
      countPendingSyncWork().catch(() => unknownPendingWork),
      loadSyncResult().catch(() => null),
    ]);
    // 读库期间又退到后台：不排任何计时器
    if (!foreground || signal.aborted) return;
    if (await hasSyncAuthInvalid(state.connection)) { if (!signal.aborted) cancelAutoSync(); return; }
    if (signal.aborted) return;
    if (state.nextAttemptAt > Date.now()) {
      scheduleRetryAt(state.nextAttemptAt);
      return;
    }
    if (state.nextAttemptAt > 0) {
      // 退避已过（例如进程重启后回到前台）：直接走一次请求，仍受防抖/单飞约束
      void runAutoSync("retry");
      return;
    }
    if (work.pendingOps > 0 || work.annotationReadbackPending > 0 || work.annotationKindBlocked > 0 || pendingWhileBackground === signal || lastResult?.pullComplete === false) {
      pendingWhileBackground = null;
      // Resume can overlap a round that began before the local write.
      // Treat verified remaining work as one fresh opportunity only
      // if this exact generation is still in flight; pure foreground pulls
      // must not earn a trailing write round.
      const needsTrailingCheck = runInFlight?.signal === signal && hasTrailingWriteWork(work);
      requestAutoSync(needsTrailingCheck ? "local_change" : "foreground");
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
export function runAutoSync(reason: AutoSyncReason): Promise<AutoSyncOutcome> {
  return runAutoSyncWithBudget(reason, ANNOTATION_CONTINUATION_BUDGET);
}

async function runAutoSyncWithBudget(reason: AutoSyncReason, continuationBudget: number, freshnessScope?: NovelFreshnessScope): Promise<AutoSyncOutcome> {
  const signal = statusSignal();
  if ((reason==="novel_freshness"||reason==="novel_event")&&!isNovelSyncCurrent(reason,freshnessScope)) return {ran:false,reason:"cancelled"};
  // 后台/刚被系统收走：一律不发网络请求。outbox 已是持久化待同步状态，
  // 回前台由 resumeAfterForeground 按实际条数补一次，不会丢数据。
  if (!foreground) {
    pendingWhileBackground = signal;
    lastAutoNote = `${describeSkipReason("background")}（${reason}）`;
    return { ran: false, reason: "background" };
  }
  if (runInFlight?.signal === signal) {
    // A user write can land after this run captured its pending operations.
    // The external local-change debounce is not evidence that it was sent.
    // Internal bounded continuation is not a fresh trailing write intent.
    if (reason === "local_change" && continuationBudget === ANNOTATION_CONTINUATION_BUDGET) {
      runInFlight.trailingLocalChange = true;
    }
    return runInFlight.task;
  }
  const task: Promise<AutoSyncOutcome> = executeAutoSync(reason, signal, continuationBudget, freshnessScope).then(async outcome => {
    if (runInFlight?.task === task && runInFlight.trailingLocalChange &&
        foreground && !signal.aborted && signal === connectionSignal() &&
        outcome.ran && !outcome.error && outcome.result?.pullComplete === true) {
      // One fresh read after this exact generation's successful round. If
      // the original run did send the new write, do not retry it.
      const remaining = await countPendingSyncWork().catch(() => null);
      if (remaining && hasTrailingWriteWork(remaining) &&
          runInFlight?.task === task && runInFlight.trailingLocalChange &&
          foreground && !signal.aborted && signal === connectionSignal() && !debounceTimer) {
        // This was a distinct external write, not unverified backlog progress.
        // It earns one bounded trailing round, then normal progress-only rules.
        scheduleAutoSync("local_change", ANNOTATION_CONTINUATION_BUDGET - 1);
      }
    }
    return outcome;
  }).finally(() => {
    if (runInFlight?.task === task) runInFlight = null;
  });
  runInFlight = { signal, task, trailingLocalChange: false };
  return task;
}

async function executeAutoSync(
  reason: AutoSyncReason,
  signal: AbortSignal,
  continuationBudget: number,
  freshnessScope?: NovelFreshnessScope,
  observedExternalRound = false,
): Promise<AutoSyncOutcome> {
  const cancelled: AutoSyncOutcome = { ran: false, reason: "cancelled" };
  let previous: AutoSyncState | undefined;
  try {
    const [settings, token, work, state, lastResult] = await Promise.all([
      loadAutoSyncSettings(),
      readToken(),
      countPendingSyncWork().catch(() => unknownPendingWork),
      readAutoSyncState(),
      loadSyncResult().catch(() => null),
    ]);
    if (signal.aborted) return cancelled;
    previous = state;
    if (await hasSyncAuthInvalid(state.connection)) {
      if (signal.aborted) return cancelled;
      cancelAutoSync(); lastAutoNote=describeSkipReason("auth_invalid");
      return {ran:false,reason:"auth_invalid"};
    }
    if (signal.aborted) return cancelled;
    const paired = Boolean(state.connection) && !isLegacyConnection(state.connection);
    const freshness = reason==="novel_freshness"||reason==="novel_event";
    if (freshness && !isNovelSyncCurrent(reason,freshnessScope)) return cancelled;
    const metering = probeNetworkMetering();
    const decision = decideAutoSync({
      settings,
      paired,
      hasToken: Boolean(token),
      metering,
      hasPendingLocalChanges: work.pendingOps > 0 || work.annotationReadbackPending > 0 || needsKindProbe(work),
      hasPullContinuation: lastResult?.pullComplete === false,
      novelFreshness: freshness,
      novelEvent: reason==="novel_event",
      now: Date.now(),
      lastSuccessAt: state.lastSuccessAt,
      nextAttemptAt: state.nextAttemptAt,
      syncing: isSyncing(),
    });

    if (!decision.run) {
      // A manual full sync or a native background pull may own the engine
      // without a scheduler run. A write/expired retry cannot be considered
      // handled merely because that unrelated engine round is busy. Observe
      // once without starting I/O, then read all gates and durable work again.
      if (decision.reason === "in_flight" && !freshness && !observedExternalRound &&
          (hasTrailingWriteWork(work) || lastResult?.pullComplete === false || reason === "retry")) {
        const active = observeSyncRound(signal);
        if (active) {
          // No escalation of an already running pull-only task: its outcome
          // may revoke authorization or the app may enter the background.
          await active.catch(() => undefined);
          if (signal.aborted || signal !== connectionSignal()) return cancelled;
          if (!foreground) {
            pendingWhileBackground = signal;
            return { ran: false, reason: "background" };
          }
          return await executeAutoSync(reason, signal, continuationBudget, freshnessScope, true);
        }
      }
      lastAutoNote = freshness && decision.reason==="too_soon"
        ? "距上次成功同步不足 1 分钟" : `${describeSkipReason(decision.reason)}（${reason}）`;
      return { ran: false, reason: decision.reason };
    }
    if (observedExternalRound && reason !== "retry" &&
        !hasTrailingWriteWork(work) && lastResult?.pullComplete !== false) {
      // The observed manual round already consumed the genuine local work;
      // do not start an extra pure pull or mark an old result as our success.
      lastAutoNote = describeSkipReason("too_soon");
      return { ran: false, reason: "too_soon" };
    }
    if (freshness && (!isPrivateNovelEndpoint(state.connection) || !probeUnmeteredWifi())) {
      lastAutoNote=describeSkipReason("wifi_required");
      return {ran:false,reason:"wifi_required"};
    }

    // 判定与真正发请求之间可能过去了几百毫秒（读库/网络探测）：执行前复查前台与开关。
    // 退后台只取消定时器，无法中断已经开始的请求；但绝不能在这里新起一个。
    const latestSettings = await loadAutoSyncSettings().catch(() => settings);
    if (signal.aborted || (freshness && !isNovelSyncCurrent(reason,freshnessScope))) return cancelled;
    if (!foreground) {
      pendingWhileBackground = signal;
      lastAutoNote = `${describeSkipReason("background")}（${reason}）`;
      return { ran: false, reason: "background" };
    }
    if (!latestSettings.enabled) {
      lastAutoNote = `${describeSkipReason("disabled")}（${reason}）`;
      return { ran: false, reason: "disabled" };
    }

    // Wi-Fi may have changed while settings were read.
    if (freshness && !probeUnmeteredWifi()) {
      lastAutoNote=describeSkipReason("wifi_required");
      return {ran:false,reason:"wifi_required"};
    }
    const result = await syncNow();
    const complete = result.pullComplete === true;
    await saveAutoSyncState(signal, {
      connection: state.connection,
      lastSuccessAt: complete ? Date.now() : state.lastSuccessAt,
      failures: 0, nextAttemptAt: 0,
    });
    if (signal.aborted) return cancelled;
    clearRetryTimer();
    // End of the pull is not the same as all local work being delivered.
    // Separate persisted queue/readback/conflict counts describe the latter.
    lastAutoNote = `自动同步本轮（${reason}）：接收 ${result.applied}，发送 ${result.pushed}` +
      (complete ? "，已确认拉取终点" : "，尚未确认拉取完毕");
    // One full wire round sends at most 50 annotations. Continue only after
    // actual verified progress and a successful complete round, under the same
    // foreground/debounce/single-flight rules and a finite budget. No timer for
    // unchanged work, old servers, unknown outcomes, or partial pull.
    if (complete && continuationBudget > 0 &&
        annotationWorkTotal(work) > 0 && foreground && !signal.aborted) {
      const remaining = await countPendingSyncWork().catch(() => null);
      // Counts may be partially verified when an unrelated corrupt row is
      // preserved. Positive eligible/readback counts still describe actual
      // work; the unknown-read fallback contains zero, never fabricated jobs.
      if (remaining && !signal.aborted && signal === connectionSignal() &&
          foreground && annotationDeliverable(remaining) > 0 &&
          annotationWorkTotal(remaining) < annotationWorkTotal(work) && !debounceTimer) {
        scheduleAutoSync("local_change", continuationBudget - 1);
      }
    }
    if (signal.aborted) return cancelled;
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
    if (error instanceof AppError && error.code === "unauthorized") {
      cancelAutoSync();
      lastAutoNote=describeSkipReason("auth_invalid");
      if (previous) await saveAutoSyncState(signal, {...previous,failures:0,nextAttemptAt:0}).catch(()=>undefined);
      return signal.aborted ? cancelled : {ran:true,reason:"auth_invalid",error:message};
    }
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
    lastAutoNote = foreground && reason!=="novel_freshness" && reason!=="novel_event"
      ? `自动同步失败（${reason}）：${message}；${Math.round(
          backoffForFailure(failures) / 1000,
        )} 秒后重试`
      : `自动同步失败（${reason}）：${message}；下次满足条件时重试`;
    // A novel-only periodic attempt must not leave an unscoped retry timer
    // behind after the user exits the visible novel read routes. Persist the same backoff;
    // the next eligible novelty tick or normal explicit trigger respects it.
    if (foreground && reason!=="novel_freshness" && reason!=="novel_event") scheduleRetryAt(next);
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
  scheduleAutoSync(reason, ANNOTATION_CONTINUATION_BUDGET);
}

function scheduleAutoSync(reason: AutoSyncReason, continuationBudget: number): void {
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
      if (await hasSyncAuthInvalid(await loadConnection())) { if (!signal.aborted) cancelAutoSync(); return; }
      if (signal.aborted) return;
      // 读设置期间退到后台：不再设防抖计时（否则 8 秒后仍会发起请求）
      if (!foreground) {
        pendingWhileBackground = signal;
        return;
      }
      // 只合并编辑触发的防抖；退避期间的编辑不能取消已排定的重试。
      // Remember a fresh write before replacing the timer: a later foreground
      // or manual-after-save trigger may consume that timer with another reason.
      if (reason === "local_change" && continuationBudget === ANNOTATION_CONTINUATION_BUDGET && runInFlight?.signal === signal) {
        runInFlight.trailingLocalChange = true;
      }
      if (debounceTimer) clearTimeout(debounceTimer);
      debounceTimer = setTimeout(() => {
        debounceTimer = null;
        if (!signal.aborted) void runAutoSyncWithBudget(reason, continuationBudget);
      }, AUTO_SYNC_DEBOUNCE_MS);
    } catch {
      // 读设置失败视为关闭，不启动任何网络行为
    }
  })();
}

// 数据层每次成功写库都会通知：写入后 8s 合并触发一次同步（开关关闭时直接返回）。
subscribeLocalChange(() => requestAutoSync("local_change"));
// Receipt-only/local progress queue commits do not require catalog/Reader invalidation.
subscribeLocalSyncPending(() => requestAutoSync("local_change"));
