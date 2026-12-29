// 同步编排：pull → push → 再 pull（取回本轮写入后的服务端版本）。
//
// 约束：
// - 同一配对内并发触发共用一个 Promise，换配或解除后旧轮次不再写入；
// - 不自动重试冲突：冲突落库后交给冲突页；
// - 当前配对的同步结束后写最近结果，UI 直接读 kv，不必自己拼状态；
// - 传输走本地安全通道（secureFetch + SPKI 指纹固定）；pull 落地后触发一次
//   系统提醒对账（桌面端改过的提醒时间要在手机通知里生效），对账失败不阻断同步。
import {
  applyPullChanges,
  buildPendingOps,
  loadSyncCursor,
  loadSyncResult,
  saveSyncCursor,
  saveSyncResult,
  settlePush,
  type PendingOp,
  type PullApplyResult,
  type SyncLastResult,
} from "../../db/sync";
import {
  connectionSignal, isConnectionCancelled, readToken, touchConnection, withSyncConnection,
} from "../../db/syncConnection";
import { rescheduleAllReminders } from "../../notifications/reminderEngine";
import { AppError } from "../errors";
import { assertExactPushReceipt, assertUniquePushOperationIds } from "./protocol";
import { safeLog } from "../safeLog";

import { createSyncClient, type FetchLike, type SyncClient } from "./client";
import { deriveSyncKey } from "./crypto";
import { normalizeTlsFingerprint } from "./pairing";
import { createSecureFetch } from "./secureFetch";
import { notifySyncDataChanged,notifySyncVisibleMetadataChanged } from "./refreshSignal";
import { ANNOTATION_ENTITY, annotationCursor, applyAnnotationPage, buildAnnotationOps, settleAnnotationOps,
  readAnnotationKindState, beginAnnotationKindHydration, recordAnnotationKindCapability } from "../../db/novelAnnotationSync";
import { novelDraftDestination } from "./novelDraftDestination";
import { clearSyncAuthInvalidAfterVerifiedSync, reportSyncAuthInvalid } from "./linkState";
import { buildLegacyDraftReceiptQueries,applyLegacyDraftReceiptResults,advanceLegacyDraftReceiptWatch,type LegacyDraftReceiptLookup,hasPendingLegacyDraftReceiptForChapter,readLegacyDraftReceiptWatch } from "../../db/legacyDraftReceipts";
import { isPrivateNovelEndpoint } from "./connectionState";
import { probeUnmeteredWifi } from "../net/network";

const PAGE_SIZE = 500;
// Coalesce adjacent committed pages, without waiting on a later network request.
const UI_REFRESH_WINDOW_MS = 160;
/** 单次同步最多翻 10 页，防止异常服务端让客户端死循环。 */
const MAX_PAGES = 10;
/** 单批 push 上限：条数与 UTF-8 体积都要控制，长笔记会显著放大请求体。 */
const MAX_BATCH_OPS = 50;
/** 服务端请求体上限 1MB，客户端留出信封与 JSON 结构的余量。 */
const MAX_BATCH_BYTES = 700 * 1024;

interface ActiveSyncRound {
  signal: AbortSignal;
  mode: SyncMode;
  task: Promise<SyncLastResult>;
  /** 后台仅拉取期间收到明确的完整同步请求，合流到同一后继轮。 */
  queuedFull?: Promise<SyncLastResult>;
}

let inFlight: ActiveSyncRound | null = null;
// The ordinary engine and the Editor's read-only receipt operation share
// one source-specific dispatch slot. Receipt-only never masquerades as a
// normal sync result; a requested general round waits for its termination.
let receiptOnlyFlight:{signal:AbortSignal;task:Promise<boolean>}|null=null;

/** `.length` 是 UTF-16 码元数，中文按 3 字节估算；代理对按 6 字节高估（安全方向）。 */
function utf8Bytes(text: string): number {
  let bytes = 0;
  for (let index = 0; index < text.length; index += 1) {
    const code = text.charCodeAt(index);
    bytes += code < 0x80 ? 1 : code < 0x800 ? 2 : 3;
  }
  return bytes;
}

/** 按条数与体积切批；单条超过上限时独占一批，交给服务端 256KB 上限兜底。 */
function chunkPending(pending: readonly PendingOp[]): PendingOp[][] {
  const batches: PendingOp[][] = [];
  let current: PendingOp[] = [];
  let bytes = 0;

  for (const item of pending) {
    const size = utf8Bytes(JSON.stringify(item.op));
    if (
      current.length > 0 &&
      (current.length >= MAX_BATCH_OPS || bytes + size > MAX_BATCH_BYTES)
    ) {
      batches.push(current);
      current = [];
      bytes = 0;
    }
    current.push(item);
    bytes += size;
  }
  if (current.length > 0) batches.push(current);
  return batches;
}

export function isSyncing(): boolean {
  return inFlight !== null && !inFlight.signal.aborted;
}

/** Observe the current same-pair round without starting or escalating it. */
export function observeSyncRound(signal: AbortSignal): Promise<SyncLastResult> | null {
  const current = inFlight;
  if (!current || current.signal !== signal || signal.aborted || signal !== connectionSignal()) return null;
  return current.queuedFull ?? current.task;
}

/**
 * 触发一次同步；已有在途同步时复用同一结果。
 *
 * `fetchImpl` 仅供测试注入（默认走 secureFetch + 连接里钉住的 TLS 指纹）；
 * 生产代码不应传该参数。
 */
export function syncNow(options: { fetchImpl?: FetchLike } = {}): Promise<SyncLastResult> {
  return runSyncRound(options, "full");
}

/**
 * 仅拉取（Android 后台周期任务用）：只执行 pull（最多 10 页），不读 outbox、不 push、
 * 不做 push 后的二次 pull；本机待发修改原样留在 outbox，回到前台后的完整同步再上传。
 * 与 `syncNow` 共用单飞：若同一配对已有完整同步在途，直接复用其结果，不并发。
 */
export function pullOnlyNow(options: { fetchImpl?: FetchLike } = {}): Promise<SyncLastResult> {
  return runSyncRound(options, "pull_only");
}

type SyncMode = "full" | "pull_only";

function startSyncRound(
  options: { fetchImpl?: FetchLike },
  signal: AbortSignal,
  mode: SyncMode,
): Promise<SyncLastResult> {
  const task = execute(options, signal, mode).finally(() => {
    // 后台轮结束至后继完整轮接管之间仍保持单飞占位。
    if (inFlight?.task === task && !inFlight.queuedFull) inFlight = null;
  });
  inFlight = { signal, mode, task };
  return task;
}

function runSyncRound(options: { fetchImpl?: FetchLike }, mode: SyncMode): Promise<SyncLastResult> {
  const signal = connectionSignal();
  if(receiptOnlyFlight?.signal===signal){
    const resume=()=>{
      if(signal.aborted||signal!==connectionSignal())throw new AppError("validation","Pairing changed",undefined,"cancelled");
      return runSyncRound(options,mode);
    };
    return receiptOnlyFlight.task.then(resume,resume);
  }
  const current = inFlight;
  if (current?.signal === signal) {
    // 完整同步包含拉取；同类轮次可复用。但仅拉取不能承诺已经发送本机队列。
    if (mode === "pull_only" || current.mode === "full") return current.task;
    if (current.queuedFull) return current.queuedFull;
    const startFull = () => {
      if (signal.aborted || signal !== connectionSignal()) {
        throw new AppError("validation", "配对已变更，本次操作已取消", undefined, "cancelled");
      }
      // 原后台轮即使失败也已经结束，显式完整同步独立执行。
      // 不在这里重试 push；由既有传输与精确 op_id 回执契约处理未知结果。
      return startSyncRound(options, signal, "full");
    };
    const queued = current.task.then(startFull, startFull).finally(() => {
      // 只清仍属于旧后台轮的占位，绝不清除新配对/已接管的完整轮。
      if (inFlight === current) inFlight = null;
    });
    current.queuedFull = queued;
    return queued;
  }
  return startSyncRound(options, signal, mode);
}

interface PullTotals extends PullApplyResult {
  pulled: number;
  pullComplete: boolean;
}

interface SyncRound {
  annotationSupported?: boolean;
  /** Raw durable cursor progress can consist entirely of filtered wire rows. */
  checkpointAdvanced?: boolean;
  markIncomplete(): Promise<void>;
  visibleCommit(changed: boolean, metadataChanged?: boolean): void;
  run<T>(work: () => Promise<T>): Promise<T>;
  /** 由桌面端 pull 响应下发，移动端只回传。 */
  traceId?: string;
  /** 从首个待重放页起已经处理的 sync_changes.seq，最多 10 × 500 个，不保存正文。 */
  processed?: Set<number>;
}

function emptyPullTotals(): PullTotals {
  return { pulled: 0, applied: 0, deleted: 0, stale: 0, deferred: 0, rejected: 0, skipped: 0, pullComplete: false };
}

const cursorIdentity = (value: string) => value || "0";

async function pullAll(
  client: SyncClient,
  round: SyncRound,
  phase: "beforePush" | "afterPush",
  total: PullTotals,
): Promise<void> {
  // Share the confirmed counters with execute: a later request/transaction
  // failure must not erase rows successfully committed by earlier pages.
  total.pullComplete = false;
  let cursor = await round.run(loadSyncCursor);
  // 服务端 since="" 与 "0" 都表示初始游标；其余游标按不透明原值比较，不靠 seq 差值猜页长。

  const visited = new Set<string>([cursorIdentity(cursor)]);

  for (let page = 0; page < MAX_PAGES; page += 1) {
    const result = await client.pull(cursor, PAGE_SIZE);
    if (result.supportedEntities?.includes(ANNOTATION_ENTITY)) round.annotationSupported = true;
    const nextCursor = result.cursor || cursor;
    const nextIdentity = cursorIdentity(nextCursor);
    const advanced = nextIdentity !== cursorIdentity(cursor);
    // 服务端先按原始日志 LIMIT，再折叠同章或过滤未声明/未知实体；wire 空页也可以有进展。
    // 非空结果却不推进或绕回本轮已访问游标违反分页契约，不落地该异常页或反复重复应用。
    if ((!advanced && result.changes.length > 0) || (advanced && visited.has(nextIdentity))) {
      throw new AppError("validation", "同步分页游标异常，已保留上次确认位置");
    }
    if (advanced) visited.add(nextIdentity);
    if (result.traceId && result.traceId !== round.traceId) {
      round.traceId = result.traceId;
      // 响应处理采集点：日志只带 16 位关联 ID，不带任何同步内容。
      safeLog.info("sync", "同步链路关联", { traceId: result.traceId });
    }
    const processed = phase === "afterPush" ? round.processed : undefined;
    const changes = processed
      ? result.changes.filter((change) => !processed.has(change.rev))
      : result.changes;
    const blocked = phase === "beforePush" ? new Set<number>() : undefined;
    const outcome = await round.run(() => applyPullChanges(changes, blocked));
    total.pulled += changes.length - (blocked?.size ?? 0);
    total.applied += outcome.applied;
    total.deleted += outcome.deleted;
    total.stale += outcome.stale;
    total.deferred += outcome.deferred;
    total.rejected += outcome.rejected;
    total.skipped += outcome.skipped;
    round.visibleCommit(outcome.applied > 0 || outcome.deleted > 0 || outcome.deferred > 0);
    cursor = nextCursor;
    // 桌面已提交但回执丢失时，幂等重试只返回 ACK，不再新增日志。首轮仍处理后续页，
    // 持久游标停在受阻页之前，即使某个 push 批次失败或进程退出也能从这里重放。
    if (blocked && (blocked.size > 0 || round.processed)) {
      round.processed ??= new Set<number>();
      for (const change of changes) {
        if (!blocked.has(change.rev)) round.processed.add(change.rev);
      }
    } else {
      // Write the same-source incomplete marker before advancing the raw
      // checkpoint. An interruption before the separate annotation stream
      // starts must not hide data behind a now-current general wait cursor.
      if (advanced) await round.markIncomplete();
      await round.run(() => saveSyncCursor(cursor));
      if (advanced) round.checkpointAdvanced = true;
    }
    // 只有服务端不再推进原始游标才确认耗尽。保留末尾空页 apply 的 Life 延后重放语义；
    // MAX_PAGES 仍是每阶段上限，达到上限留存已确认游标供下一轮继续。
    if (!advanced) {
      total.pullComplete = true;
      break;
    }
  }

}

async function roundTransport(options:{fetchImpl?:FetchLike},signal:AbortSignal,lease?:AbortSignal){
  const { connection, token } = await withSyncConnection(signal, null, async (connection) => ({
    connection, token: await readToken(),
  }));
  if (!token) {
    throw new AppError("validation", "本机配对令牌不可用，请重新配对");
  }

  const key = await deriveSyncKey(token);
  // v2 起桌面端身份由 SPKI 指纹固定：已配对连接必须带指纹。指纹缺失
  // （手动配对未观察到 / 元数据损坏 / v1 旧记录）时拒绝同步，绝不以首用信任
  // 静默降级——否则一次未固定的连接就能让中间人取得令牌并派生同步密钥。
  // fetchImpl 为测试注入（生产代码不传），此时由注入实现负责传输安全。
  const pin = normalizeTlsFingerprint(connection.tlsFingerprint);
  if (!pin && !options.fetchImpl) {
    throw new AppError("validation", "缺少桌面端 TLS 指纹，请重新扫码配对后再同步");
  }
  const run = <T>(work: () => Promise<T>) => withSyncConnection(signal, connection, work);
  const send = options.fetchImpl ?? createSecureFetch({ pin });
  const receiptUrl=connection.baseUrl.trim().replace(/\/+$/,"")+"/v1/novel/receipts";
  const receiptRouteAllowed=()=>!signal.aborted&&!lease?.aborted&&isPrivateNovelEndpoint(connection)&&probeUnmeteredWifi();
  const client = createSyncClient({
    baseUrl: connection.baseUrl,
    token,
    deviceId: connection.deviceId,
    syncKey: key,
    fetchImpl: async (url, init) => {
      // 每次实际发送（包括退避重试）先验配对。只在队列内启动请求，等待响应时允许换配。
      const { request } = await run(async () => {
        if(url===receiptUrl&&!receiptRouteAllowed())throw new AppError("network","Draft receipt Wi-Fi route unavailable");
        return {request:send(url,init)};
      });
      return request;
    },
  });

  signal.addEventListener("abort", client.cancel);
  lease?.addEventListener("abort",client.cancel);
  const dispose=()=>{
    signal.removeEventListener("abort",client.cancel);
    lease?.removeEventListener("abort",client.cancel);
    client.cancel();
  };
  return {connection,run,client,receiptRouteAllowed,dispose};
}

type RoundTransport=Awaited<ReturnType<typeof roundTransport>>;
async function readBoundDraftReceipts(transport:RoundTransport,signal:AbortSignal,visibleCommit:(changed:number)=>void):Promise<boolean>{
  const {run,client,connection,receiptRouteAllowed}=transport;
  if(!receiptRouteAllowed())return false;
  const plan=await run(()=>buildLegacyDraftReceiptQueries(connection));
  let complete=plan.complete,version:string|null|undefined;
  const confirmed:LegacyDraftReceiptLookup[]=[];
  for(const queries of plan.batches){
    if(!receiptRouteAllowed()){complete=false;break;}
    const response=await client.novelReceipts(queries.map(q=>q.item),{singleAttempt:true});
    if(!receiptRouteAllowed())return false;
    const observed=await run(()=>{
      if(!receiptRouteAllowed())throw new AppError("validation","Receipt read cancelled",undefined,"cancelled");
      return applyLegacyDraftReceiptResults(connection,signal,queries,response,Date.now(),receiptRouteAllowed);
    });
    visibleCommit(observed.changed);
    if(!observed.complete){complete=false;break;}
    if(version===undefined)version=observed.version;
    else if(version!==observed.version)complete=false;
    confirmed.push(...queries);
  }
  if(complete&&version!==undefined&&confirmed.length>0&&receiptRouteAllowed())
    await run(()=>advanceLegacyDraftReceiptWatch(connection,signal,confirmed,version!,receiptRouteAllowed));
  return complete&&receiptRouteAllowed()&&confirmed.length>0&&version!==undefined;
}

/** Editor-only metadata read. Caller owns the exact visible chapter's
 * receipt lease. No content pull, outbox read/push, cursor or SyncLastResult. */
export function refreshDraftReceiptsForCurrentSource(signal:AbortSignal,lease:AbortSignal,
  scope:{projectId:string;chapterId:string},options:{fetchImpl?:FetchLike;observedVersion?:string|null}={}):Promise<boolean>{
  if(signal.aborted||signal!==connectionSignal()||lease.aborted)return Promise.resolve(false);
  const active=observeSyncRound(signal);
  if(active)return active.then(async()=>{
    if(signal.aborted||signal!==connectionSignal()||lease.aborted)return false;
    if(options.observedVersion!==undefined){
      const current=await withSyncConnection(signal,null,readLegacyDraftReceiptWatch);
      if(!current.hasPending||current.version!==null&&current.version!==options.observedVersion)return true;
    }
    return refreshDraftReceiptsForCurrentSource(signal,lease,scope,options);
  },()=>false).catch(()=>false);
  if(receiptOnlyFlight?.signal===signal)return receiptOnlyFlight.task;
  const task=(async()=>{
    const transport=await roundTransport(options,signal,lease);
    try{
      if(!transport.receiptRouteAllowed()||!await transport.run(()=>hasPendingLegacyDraftReceiptForChapter(transport.connection,scope.projectId,scope.chapterId)))return false;
      return await readBoundDraftReceipts(transport,signal,changed=>{
        if(changed>0&&!signal.aborted&&signal===connectionSignal())notifySyncVisibleMetadataChanged();
      });
    }catch(error){
      if(error instanceof AppError&&error.code==="unauthorized"&&!signal.aborted&&!lease.aborted)
        await reportSyncAuthInvalid(signal,transport.connection,error.message).catch(()=>false);
      return false;
    }finally{transport.dispose();}
  })().catch(()=>false).finally(()=>{if(receiptOnlyFlight?.task===task)receiptOnlyFlight=null;});
  receiptOnlyFlight={signal,task};
  return task;
}

async function execute(options:{fetchImpl?:FetchLike},signal:AbortSignal,mode:SyncMode="full"):Promise<SyncLastResult>{
  const transport=await roundTransport(options,signal);
  const {connection,run,client,receiptRouteAllowed,dispose}=transport;
  const round: SyncRound = { run, markIncomplete, visibleCommit };
  const pull = emptyPullTotals();
  const destination = novelDraftDestination(connection);
  let previousIncomplete = false;
  let incompleteMarked = false;
  let pushed = 0;
  let conflicts = 0;
  let reconciled = false;
  let dirtyView = false, dirtyMetadata = false, finished = false;
  let refreshTimer: ReturnType<typeof setTimeout> | null = null;
  // Only confirmed SQLite effects dirty the view. A hint, ACK-only progress or
  // cursor movement is not a visible change. This channel never signals sync
  // completion: paginated/annotation reads, reminders and persisted status
  // keep their normal lifecycle. A later committed page gets its own flush.
  function visibleCommit(changed: boolean, metadataChanged = false): void {
    if (!changed) return;
    dirtyView = true;
    dirtyMetadata ||= metadataChanged;
    if (refreshTimer !== null) return;
    refreshTimer = setTimeout(() => {
      refreshTimer = null;
      if (finished || signal.aborted) return;
      // Recheck the live pairing in the existing lease, after any queued
      // source switch. Leave dirty state for final flush on a local read error.
      void run(async () => flushView()).catch(() => undefined);
    }, UI_REFRESH_WINDOW_MS);
  }
  function flushView(): void {
    if (!dirtyView || finished || signal.aborted || signal !== connectionSignal()) return;
    const metadata = dirtyMetadata;
    dirtyView = dirtyMetadata = false;
    notifySyncDataChanged({ ...outcomeFor(), pullComplete: false }, metadata);
  }
  const reconcile = async () => {
    if (reconciled || (pull.applied === 0 && pull.deleted === 0)) return;
    reconciled = true;
    // 只对实际已落库的本机数据对账；通知权限等失败仍留待下次前台恢复。
    await rescheduleAllReminders().catch(() => undefined);
  };
  const outcomeFor = (error?: string): SyncLastResult => {
    const known = pull.pulled > 0 || pull.applied > 0 || pull.deleted > 0 ||
      pull.deferred > 0 || pull.rejected > 0 || pushed > 0 || conflicts > 0 ||
      round.checkpointAdvanced || previousIncomplete || incompleteMarked || Boolean(destination && round.annotationSupported);
    return {
      at: Date.now(),
      pulled: pull.pulled,
      applied: pull.applied,
      deleted: pull.deleted,
      stale: pull.stale,
      deferred: pull.deferred,
      rejected: pull.rejected,
      skipped: pull.skipped,
      pushed,
      conflicts,
      // A failed round cannot confirm end-to-end completion. Keep a partial
      // marker for real cursor/record/ACK progress or an independently advertised
      // annotation stream that still needs confirmation. A subsequent zero-progress
      // failure must not erase the same pairing's earlier incomplete evidence.
      ...(error === undefined ? { pullComplete: pull.pullComplete }
        : { error, ...(known ? { pullComplete: false } : {}) }),
    };
  };
  async function markIncomplete(): Promise<void> {
    if (previousIncomplete || incompleteMarked) return;
    // One durable checkpoint per round is enough: failures/termination retain
    // it until a successful readback or a newer source clears it. Persist the
    // actual counters known so far; this is not a completion notification.
    await run(() => saveSyncResult({ ...outcomeFor(), pullComplete: false }, connection));
    incompleteMarked = true;
  }
  try {
    previousIncomplete = (await run(loadSyncResult))?.pullComplete === false;
    await pullAll(client, round, "beforePush", pull);

    // 仅拉取模式（后台周期任务）：绝不读取或发送 outbox，也不做 push 后的二次 pull。
    if (mode === "full") {
      const pending = await run(() => buildPendingOps(connection));

      if (pending.length > 0 || round.processed) {
        for (const batch of chunkPending(pending)) {
          // 只回传桌面端下发的 traceId；无链路时 echo 缺省，字段整个省略。
          const sent = batch.map((item) => item.op);
          assertUniquePushOperationIds(sent);
          const result = await client.push(sent, { traceId: round.traceId });
          assertExactPushReceipt(result, sent);
          const draftAcknowledged = await run(() => settlePush(result, batch, connection));
          // Count a response only after the matching local settlement commits.
          pushed += result.ack.length;
          conflicts += result.conflicts.length;
          visibleCommit(result.conflicts.length > 0 || draftAcknowledged > 0, draftAcknowledged > 0);
        }
        // 从首个受阻页或已持久化的最新游标拉取。按原始页长翻页，仅统计本轮尚未处理的 seq。
        // The last phase owns pullComplete; its successful page counters add
        // to the same committed totals, even if a later page throws.
        await pullAll(client, round, "afterPush", pull);
      }
    }

    const pairingId = connection.pairingId;
    // Only the same exact verified mirror may store a capability observation.
    // An old/no-generation mirror must not enable typed sends or interrupt
    // other legitimate legacy records. A genuine source switch still cancels.
    const kindScope = async <T>(work:()=>Promise<T>):Promise<T|null> => {
      try { return await run(work); }
      catch(error) {
        if(isConnectionCancelled(error) && !signal.aborted && signal===connectionSignal()) return null;
        throw error;
      }
    };
    const recordKind = async (supported:boolean,complete=false):Promise<boolean> => {
      if (!destination || !pairingId) return false;
      const changed=await kindScope(()=>recordAnnotationKindCapability(destination,pairingId,supported,complete));
      if(changed===null)return false;
      visibleCommit(changed, changed);
      return true;
    };
    if (destination && round.annotationSupported) {
      // A previously completed general stream can already be at its current
      // cursor while this independent stream has not been read at all yet.
      await markIncomplete();
      const pullAnnotations = async () => {
        let state = pairingId ? await kindScope(()=>readAnnotationKindState(destination,pairingId)) : null;
        let allTyped=state!==null, downgraded=false, restarted=false;
        let cursor = await run(() => annotationCursor(destination));
        const visited = new Set([cursorIdentity(cursor)]);
        for (let page=0; page<MAX_PAGES; page++) {
          const response=await client.pull(cursor,PAGE_SIZE,ANNOTATION_ENTITY);
          if (!response.supportedEntities?.includes(ANNOTATION_ENTITY)) {
            await recordKind(false);
            return {complete:false,kindSupported:false};
          }
          // General pull capability or a cached observation never authorizes
          // a kind-bearing send. Require all actual pages of this source's
          // annotation stream to positively advertise the exact wire version.
          if(response.annotationKindVersion!==2){
            allTyped=false;
            if(!downgraded){await recordKind(false);downgraded=true;}
          }
          if(allTyped && pairingId && state?.hydration==="needed" && !restarted){
            // Upgrade from a legacy reader can have already advanced this
            // independent cursor after dropping kind metadata. Re-read once,
            // from zero, only after an authenticated annotation-page proof.
            // No general cursor or local/frozen operation is altered.
            const changed=await kindScope(()=>beginAnnotationKindHydration(destination,pairingId));
            if(changed===null){allTyped=false;state=null;}
            else {
              visibleCommit(changed, changed);
              state=await kindScope(()=>readAnnotationKindState(destination,pairingId));
              if(state?.hydration!=="running" && state?.hydration!=="complete")
                throw new AppError("validation","批注类型补读未准备完成");
              cursor=await run(()=>annotationCursor(destination));
              visited.clear();visited.add(cursorIdentity(cursor));
              restarted=true;
              page--; // discard exactly one probe, not a processed page.
              continue;
            }
          }
          const next=response.cursor || cursor;
          const advanced=cursorIdentity(next)!==cursorIdentity(cursor);
          if ((!advanced && response.changes.length>0) || advanced && visited.has(cursorIdentity(next)))
            throw new AppError("validation","批注同步分页游标异常");
          const changes=response.changes.filter(change=>change.entity===ANNOTATION_ENTITY);
          const applied=await run(()=>applyAnnotationPage(destination,changes,next,!advanced,{
            kindSupported:allTyped,hydrate:allTyped&&state?.hydration==="running",
          }));
          pull.applied+=applied;
          visibleCommit(applied>0);
          if (advanced) round.checkpointAdvanced = true;
          pull.pulled+=changes.length;
          cursor=next; visited.add(cursorIdentity(next));
          if (!advanced) {
            const kindSupported=allTyped && await recordKind(true,true);
            return {complete:true,kindSupported};
          }
        }
        return {complete:false,kindSupported:false};
      };
      const beforePush=await pullAnnotations();
      if (beforePush.complete && mode==="full") {
        const ops=await run(()=>buildAnnotationOps(destination,beforePush.kindSupported));
        if (ops.length) {
          assertUniquePushOperationIds(ops);
          const result=await client.push(ops,{traceId:round.traceId});
          assertExactPushReceipt(result,ops);
          const applied=await run(()=>settleAnnotationOps(destination,result,ops,beforePush.kindSupported));
          pull.applied+=applied;
          pushed+=result.ack.length; conflicts+=result.conflicts.length;
          visibleCommit(applied>0 || result.conflicts.length>0);
          if (!(await pullAnnotations()).complete) pull.pullComplete=false;
        }
      }
      if (!beforePush.complete) pull.pullComplete=false;
    } else if (destination && pull.pullComplete) {
      // A fully observed old host may not implement the annotation stream at
      // all. Retain typed work locally and do not confuse prior support with
      // current eligibility. Other entity pull/push remains unchanged.
      await recordKind(false);
    }
    // Query only locally bound original submissions, once in the ordinary
    // authenticated round. No separate sender, periodic loop or retry on an
    // unknown result. Receipt reads are independent from push acknowledgments.
    if(mode==="full"&&receiptRouteAllowed()){
      try{
        await readBoundDraftReceipts(transport,signal,changed=>visibleCommit(changed>0,changed>0));
      }catch(error){
        if(isConnectionCancelled(error)||signal.aborted||
          error instanceof AppError&&(error.code==="unauthorized"||error.code==="tls_pin_mismatch"))throw error;
        // Legacy/temporary receipt failures must not masquerade as receipt
        // success or undo actual content already committed this round.
        safeLog.warn("sync","Draft receipt readback unavailable");
      }
    }
    const outcome = outcomeFor();
    // Keep the normal successful-round reconciliation, guarded by the source.
    if (pull.applied > 0 || pull.deleted > 0) await run(reconcile);
    // 服务端在鉴权时已刷新 last_seen；本机元数据也同步更新，避免同步页还显示旧时间。
    await touchConnection(new Date().toISOString(), connection, signal);
    await clearSyncAuthInvalidAfterVerifiedSync(signal, connection);
    await run(async () => {
      await saveSyncResult(outcome, connection);
      // Publish actual committed data changes for every successful mode,
      // including background-only pull and direct/manual sync, before a
      // later empty round can hide that the visible mirror changed.
      flushView();
    });
    return outcome;
  } catch (error) {
    if (isConnectionCancelled(error)) throw error;
    let message = error instanceof Error ? error.message : String(error);
    if (error instanceof AppError && error.code === "unauthorized") {
      if (!await reportSyncAuthInvalid(signal, connection, message)) {
        message += "；授权状态保存失败（本次运行已暂停自动同步）";
      }
    }
    // 失败采集点：只记分类与结构化码，不记正文；kv 里的 result 已含完整文案。
    if (error instanceof AppError) {
      safeLog.warn("sync", "同步失败", { kind: error.kind, code: error.code ?? "" });
    } else {
      safeLog.warn("sync", "同步失败", { kind: "unknown" });
    }
    const failure = outcomeFor(message);
    await run(() => saveSyncResult(failure, connection)).catch((writeError) => {
      if (isConnectionCancelled(writeError)) throw writeError;
    });
    // Earlier committed pages are not rolled back when a later fetch fails.
    // The persisted cursor may make the next retry empty, so reconcile now.
    // A failed round must NEVER use subscribeSyncCompleted (attachment send).
    await run(async () => {
      await reconcile();
      flushView();
    }).catch((effectError) => {
      if (isConnectionCancelled(effectError)) throw effectError;
    });
    throw error;
  } finally {
    finished = true;
    if (refreshTimer !== null) clearTimeout(refreshTimer);
    dispose();
  }
}
