// 小说摘录提交回执客户端：向电脑端查询已送达提交的处理结果并写回本机记录。
//
// 边界：
// - 与 pull/push 同一加密信封（AAD = taskdock-sync-v1|POST|/v1/novel/receipts）、TLS 指纹固定与令牌；
// - 旧桌面端 404/405 或响应没有 receipts：按「不支持」返回 { supported:false }，不抛错、不动游标；
// - 网络与鉴权失败沿用同步引擎的 AppError；回执落库在连接门内、数据库锁外，网络等待不持有锁。
import { AppError } from "../errors";
import {
  NOVEL_INTAKE_KIND, persistNovelReceipts,
  type NovelIntakeReceipt, type NovelIntakeReceiptStatus,
} from "../../db/novelIntakeSubmissions";
import { connectionSignal, readToken, withSyncConnection, type PairedConnection } from "../../db/syncConnection";
import { createSyncClient, type FetchLike } from "./client";
import { deriveSyncKey } from "./crypto";
import { normalizeTlsFingerprint } from "./pairing";
import { createSecureFetch } from "./secureFetch";

/** 协议单次请求上限：1..100 条。 */
export const NOVEL_RECEIPTS_BATCH = 100;

export type NovelReceiptsOutcome = { supported: true; receipts: NovelIntakeReceipt[] } | { supported: false };

const RECEIPT_STATUSES: readonly NovelIntakeReceiptStatus[] = ["pending", "materialized", "ignored", "unavailable"];

/** 时间字段：字符串原样，数字按 epoch ms 转字符串；其余按缺失处理。 */
function optionalText(value: unknown): string | null {
  if (typeof value === "string") return value;
  return typeof value === "number" && Number.isFinite(value) ? String(value) : null;
}

/** 解析单条回执；缺 id、状态未知或已确认回执缺 revision 时返回 null（不猜测）。 */
export function parseNovelReceipt(value: unknown): NovelIntakeReceipt | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const record = value as Record<string, unknown>;
  const status = record.status;
  if (typeof record.id !== "string" || !record.id ||
      typeof status !== "string" || !(RECEIPT_STATUSES as readonly string[]).includes(status)) return null;
  if (status === "unavailable") {
    return { id: record.id, status, revision: null, receivedAt: null, resolvedAt: null, targetKind: null, targetId: null, reason: null };
  }
  if (typeof record.revision !== "number" || !Number.isSafeInteger(record.revision) || record.revision < 0) return null;
  const target = record.target && typeof record.target === "object" && !Array.isArray(record.target)
    ? (record.target as Record<string, unknown>)
    : {};
  return {
    id: record.id,
    status: status as NovelIntakeReceiptStatus,
    revision: record.revision,
    receivedAt: optionalText(record.receivedAt),
    resolvedAt: typeof record.resolvedAt === "string" ? record.resolvedAt : null,
    targetKind: typeof target.kind === "string" ? target.kind : null,
    targetId: typeof target.id === "string" ? target.id : null,
    reason: typeof record.resolutionReason === "string" ? record.resolutionReason : null,
  };
}

/** 防御性解析整份响应：形状未知（缺 version / receipts）返回 null，按不支持处理。 */
export function parseNovelReceiptsResponse(body: unknown): NovelIntakeReceipt[] | null {
  if (!body || typeof body !== "object" || Array.isArray(body)) return null;
  const record = body as { version?: unknown; receipts?: unknown };
  if (record.version !== 1 || !Array.isArray(record.receipts)) return null;
  return record.receipts.map(parseNovelReceipt).filter((receipt): receipt is NovelIntakeReceipt => receipt !== null);
}

/**
 * 查询一批提交 id 的处理回执并写回记录（≤100 条/请求，按顺序切批，id 去重）。
 * `connection` 缺省或为 null 时使用当前配对；传入时必须仍是当前配对，否则按取消处理。
 * unsupported 不抛错；回执逐批在连接门内落库，后续批次失败不影响已落库的批次。
 */
export async function fetchNovelReceipts(
  ids: readonly string[],
  connection?: PairedConnection | null,
  options: { fetchImpl?: FetchLike } = {},
): Promise<NovelReceiptsOutcome> {
  const unique = [...new Set(ids.filter((id) => typeof id === "string" && id))];
  if (!unique.length) return { supported: true, receipts: [] };
  const signal = connectionSignal();
  // 入口核对当前配对并读取令牌（与引擎一致）；网络等待不入连接门。
  const { connection: current, token } = await withSyncConnection(signal, connection ?? null, async (paired) => ({
    connection: paired, token: await readToken(),
  }));
  if (!token) throw new AppError("validation", "本机配对令牌不可用，请重新配对");
  // 已配对连接必须带指纹；fetchImpl 仅供测试注入。
  const pin = normalizeTlsFingerprint(current.tlsFingerprint);
  if (!pin && !options.fetchImpl) throw new AppError("validation", "缺少桌面端 TLS 指纹，请重新扫码配对后再同步");
  const run = <T>(work: () => Promise<T>) => withSyncConnection(signal, current, work);
  const send = options.fetchImpl ?? createSecureFetch({ pin });
  const client = createSyncClient({
    baseUrl: current.baseUrl,
    token,
    deviceId: current.deviceId,
    syncKey: await deriveSyncKey(token),
    // 每次实际发送（含退避重试）先复核配对。
    fetchImpl: async (url, init) => {
      const { request } = await run(async () => ({ request: send(url, init) }));
      return request;
    },
  });
  signal.addEventListener("abort", client.cancel);
  try {
    const receipts: NovelIntakeReceipt[] = [];
    for (let index = 0; index < unique.length; index += NOVEL_RECEIPTS_BATCH) {
      const chunk = unique.slice(index, index + NOVEL_RECEIPTS_BATCH);
      const parsed = parseNovelReceiptsResponse(
        await client.novelReceipts(chunk.map((id) => ({ kind: NOVEL_INTAKE_KIND, id }))),
      );
      if (!parsed) return { supported: false };
      // 只接受本次请求过的 id：服务端多回的条目不落到无关记录上。
      const requested = new Set(chunk);
      const accepted = parsed.filter((receipt) => requested.has(receipt.id));
      if (accepted.length) await run(() => persistNovelReceipts(accepted));
      receipts.push(...accepted);
    }
    return { supported: true, receipts };
  } finally {
    signal.removeEventListener("abort", client.cancel);
    client.cancel();
  }
}
