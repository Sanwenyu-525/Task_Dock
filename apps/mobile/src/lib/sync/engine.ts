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
import { safeLog } from "../safeLog";

import { createSyncClient, type FetchLike, type SyncClient } from "./client";
import { deriveSyncKey } from "./crypto";
import { normalizeTlsFingerprint } from "./pairing";
import { createSecureFetch } from "./secureFetch";

const PAGE_SIZE = 500;
/** 单次同步最多翻 10 页，防止异常服务端让客户端死循环。 */
const MAX_PAGES = 10;
/** 单批 push 上限：条数与 UTF-8 体积都要控制，长笔记会显著放大请求体。 */
const MAX_BATCH_OPS = 50;
/** 服务端请求体上限 1MB，客户端留出信封与 JSON 结构的余量。 */
const MAX_BATCH_BYTES = 700 * 1024;

let inFlight: { signal: AbortSignal; task: Promise<SyncLastResult> } | null = null;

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

function runSyncRound(options: { fetchImpl?: FetchLike }, mode: SyncMode): Promise<SyncLastResult> {
  const signal = connectionSignal();
  if (inFlight?.signal === signal) return inFlight.task;
  const task = execute(options, signal, mode).finally(() => {
    if (inFlight?.task === task) inFlight = null;
  });
  inFlight = { signal, task };
  return task;
}

interface PullTotals extends PullApplyResult {
  pulled: number;
}

interface SyncRound {
  run<T>(work: () => Promise<T>): Promise<T>;
  /** 由桌面端 pull 响应下发，移动端只回传。 */
  traceId?: string;
  /** 从首个待重放页起已经处理的 sync_changes.seq，最多 10 × 500 个，不保存正文。 */
  processed?: Set<number>;
}

function emptyPullTotals(): PullTotals {
  return { pulled: 0, applied: 0, deleted: 0, stale: 0, deferred: 0, rejected: 0, skipped: 0 };
}

async function pullAll(
  client: SyncClient,
  round: SyncRound,
  phase: "beforePush" | "afterPush",
): Promise<PullTotals> {
  let cursor = await round.run(loadSyncCursor);
  const total = emptyPullTotals();

  for (let page = 0; page < MAX_PAGES; page += 1) {
    const result = await client.pull(cursor, PAGE_SIZE);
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
    cursor = result.cursor || cursor;
    // 桌面已提交但回执丢失时，幂等重试只返回 ACK，不再新增日志。首轮仍处理后续页，
    // 持久游标停在受阻页之前，即使某个 push 批次失败或进程退出也能从这里重放。
    if (blocked && (blocked.size > 0 || round.processed)) {
      round.processed ??= new Set<number>();
      for (const change of changes) {
        if (!blocked.has(change.rev)) round.processed.add(change.rev);
      }
    } else {
      await round.run(() => saveSyncCursor(cursor));
    }
    if (result.changes.length < PAGE_SIZE) break;
  }

  return total;
}

async function execute(
  options: { fetchImpl?: FetchLike },
  signal: AbortSignal,
  mode: SyncMode = "full",
): Promise<SyncLastResult> {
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
  const client = createSyncClient({
    baseUrl: connection.baseUrl,
    token,
    deviceId: connection.deviceId,
    syncKey: key,
    fetchImpl: async (url, init) => {
      // 每次实际发送（包括退避重试）先验配对。只在队列内启动请求，等待响应时允许换配。
      const { request } = await run(async () => ({ request: send(url, init) }));
      return request;
    },
  });

  signal.addEventListener("abort", client.cancel);
  try {
    const round: SyncRound = { run };
    const pull = await pullAll(client, round, "beforePush");
    let pushed = 0;
    let conflicts = 0;

    // 仅拉取模式（后台周期任务）：绝不读取或发送 outbox，也不做 push 后的二次 pull。
    if (mode === "full") {
      const pending = await run(buildPendingOps);

      if (pending.length > 0 || round.processed) {
        for (const batch of chunkPending(pending)) {
          // 只回传桌面端下发的 traceId；无链路时 echo 缺省，字段整个省略。
          const result = await client.push(batch.map((item) => item.op), { traceId: round.traceId });
          pushed += result.ack.length;
          conflicts += result.conflicts.length;
          await run(() => settlePush(result, batch));
        }
        // 从首个受阻页或已持久化的最新游标拉取。按原始页长翻页，仅统计本轮尚未处理的 seq。
        const afterPush = await pullAll(client, round, "afterPush");
        pull.pulled += afterPush.pulled;
        pull.applied += afterPush.applied;
        pull.deleted += afterPush.deleted;
        pull.stale += afterPush.stale;
        pull.deferred += afterPush.deferred;
        pull.rejected += afterPush.rejected;
        pull.skipped += afterPush.skipped;
      }
    }

    const outcome: SyncLastResult = {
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
    };
    // pull 落地了新变更：桌面端可能改了/删了提醒时间，触发一次系统通知对账。
    // 对账失败（权限被撤等）不应让整轮同步报错，只留下次启动/前台恢复再对账。
    if (pull.applied > 0 || pull.deleted > 0) {
      await rescheduleAllReminders().catch(() => undefined);
    }
    // 服务端在鉴权时已刷新 last_seen；本机元数据也同步更新，避免同步页还显示旧时间。
    await touchConnection(new Date().toISOString(), connection, signal);
    await run(() => saveSyncResult(outcome));
    return outcome;
  } catch (error) {
    if (isConnectionCancelled(error)) throw error;
    const message = error instanceof Error ? error.message : String(error);
    // 失败采集点：只记分类与结构化码，不记正文；kv 里的 result 已含完整文案。
    if (error instanceof AppError) {
      safeLog.warn("sync", "同步失败", { kind: error.kind, code: error.code ?? "" });
    } else {
      safeLog.warn("sync", "同步失败", { kind: "unknown" });
    }
    await run(() => saveSyncResult({
      at: Date.now(),
      pulled: 0,
      applied: 0,
      deleted: 0,
      stale: 0,
      deferred: 0,
      rejected: 0,
      skipped: 0,
      pushed: 0,
      conflicts: 0,
      error: message,
    })).catch((writeError) => {
      if (isConnectionCancelled(writeError)) throw writeError;
    });
    throw error;
  } finally {
    signal.removeEventListener("abort", client.cancel);
    client.cancel();
  }
}
