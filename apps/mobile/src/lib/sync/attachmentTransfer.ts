// 采集附件 → 桌面端：复用既有「文件互传」通道（/v1/files），不新建协议。
//
// 为什么独立于同步：同步协议只传 task/note/capture 字段，附件是二进制；
// 两者生命周期不同（文本可能已同步而附件仍在途，反之亦然），状态必须分开表达。
//
// 安全边界：
// - 传输走 secureFetch（SPKI 指纹固定），缺少指纹直接 fail-closed，绝不以首用信任发令牌；
// - 只在用户显式「发送到电脑」或开启「自动传送附件」后执行，不在后台偷偷上传；
// - 每个附件单独状态：pending → uploading → sent / failed；失败保留本地文件可重试。
//
// 并发治理（任务 E）：
// - 自动同步收尾、同步页手动发送、采集页「保存并发送」共用本模块的协调器：
//   同一附件同时只允许一个上传任务，后来的调用把它计入 skipped 而不是再传一遍；
// - 数据库层再兜一层：只有 pending/failed 能进入 uploading，sent 永远不会被打回；
// - 远端创建幂等：创建后立刻记录 remote_file_id；重试时先对账，已 ready 直接结算，
//   半成品先删除再重建，避免桌面端堆积重复文件。
import { File } from "expo-file-system";

import {
  beginAttachmentUpload,
  getAttachmentsByIds,
  listAttachmentsForTransfer,
  markAttachmentFailed,
  markAttachmentSent,
  recordAttachmentRemoteFile,
} from "../../db/attachments";
import {
  connectionSignal, isConnectionCancelled, readToken, withSyncConnection,
} from "../../db/syncConnection";
import type { Attachment } from "../../domain/types";
import { AppError, describeError } from "../errors";
import { safeLog } from "../safeLog";

import { deriveSyncKey } from "./crypto";
import { createFileClient, type FileClient, type RemoteFile } from "./files";
import { uploadLocalFile } from "./fileIo";
import { normalizeTlsFingerprint } from "./pairing";
import { loadAutoSyncSettings, loadSyncStatus } from "./autoSync";
import { createSecureFetch } from "./secureFetch";

/** 单次最多处理的附件数：避免一次同步/保存把几十个文件排在网络里 */
export const TRANSFER_BATCH_LIMIT = 5;

export interface AttachmentTransferOutcome {
  sent: number;
  failed: number;
  /** 同一附件已有上传任务在途，本次跳过（不是失败） */
  skipped: number;
  /** 未具备传输条件或本次配对已失效时为 true */
  unavailable: boolean;
  message?: string;
  errors: string[];
  /** 实际处理过的附件 id（调用方可按 id 展示逐项结果） */
  handledIds: string[];
  /** 本批中已成功送达的附件 id */
  sentIds: string[];
  /** 因在途被跳过的附件 id */
  skippedIds: string[];
}

export function emptyTransferOutcome(): AttachmentTransferOutcome {
  return {
    sent: 0,
    failed: 0,
    skipped: 0,
    unavailable: false,
    errors: [],
    handledIds: [],
    sentIds: [],
    skippedIds: [],
  };
}

/**
 * 进程内上传协调器：key 是附件 id。
 *
 * 只保存「正在上传」的 id，不保存 Promise/结果——调用方不需要等待别人的传输，
 * 直接跳过并在结果里报告 skipped 即可（等待会让手动发送被自动同步阻塞）。
 */
const activeAttachmentIds = new Set<string>();

/** 供 UI/测试观察：该附件当前是否已有上传任务。 */
export function isAttachmentTransferInFlight(id: string): boolean {
  return activeAttachmentIds.has(id);
}

const CANCELLED = "配对已变更，本次附件发送已取消";

/**
 * 抢占一个附件的上传权。
 *
 * 先占内存集合（同进程并发立即互斥），再抢数据库状态（跨进程/重启用状态兜底）。
 * 任一失败都必须释放内存占位，否则该附件会永远被跳过。
 */
async function claimAttachment(item: Attachment): Promise<boolean> {
  if (activeAttachmentIds.has(item.id)) return false;
  activeAttachmentIds.add(item.id);
  const claimed = await beginAttachmentUpload(item.id).catch(() => false);
  if (!claimed) {
    activeAttachmentIds.delete(item.id);
    return false;
  }
  return true;
}

/**
 * 远端幂等对账：上一次尝试可能在 create 之后、complete 之前中断。
 * - 已 ready：说明内容完整，直接复用，不再上传；
 * - 仍 pending：删除半成品后重新创建（complete 需要全部分块，无法续传）；
 * - 列表读取失败/不存在：按“没有远端文件”处理，继续正常上传。
 */
async function reconcileRemoteFile(
  client: FileClient,
  remoteFileId: string | null,
): Promise<RemoteFile | null> {
  if (!remoteFileId) return null;
  try {
    const files = await client.list();
    const found = files.find((file) => file.id === remoteFileId);
    if (!found) return null;
    if (found.status === "ready") return found;
    await client.remove(found.id).catch(() => undefined);
    return null;
  } catch (error) {
    if (isConnectionCancelled(error)) throw error;
    return null;
  }
}

/** 只在本轮配对下发送和确认，复用的已完成副本不参与失败清理。 */
async function sendAttachment(
  item: Attachment,
  client: FileClient,
  signal: AbortSignal,
  run: <T>(work: () => Promise<T>) => Promise<T>,
): Promise<void> {
  const existing = await reconcileRemoteFile(client, item.remoteFileId);
  let remote = existing;
  if (!remote) {
    const file = new File(item.localUri);
    if (!file.exists) throw new AppError("storage", "本机文件已缺失，请重新采集");
    remote = await uploadLocalFile(
      client,
      file,
      () => undefined,
      () => signal.aborted,
      undefined,
      // 创建成功立刻落库，进程中断后可据此对账。配对取消不能被存储兜底吞掉。
      (created) => run(() => recordAttachmentRemoteFile(item.id, created.id).catch(() => undefined)),
    );
  }
  const remoteId = remote.id;
  try {
    if (!(await run(() => markAttachmentSent(item.id, remoteId)))) {
      throw new AppError("storage", "本地传输状态已被其他任务更新，本轮结果未采纳");
    }
  } catch (error) {
    // 仅清理本次新建且未能在本机结算的副本。换配后不再访问旧桌面。
    if (!existing && !signal.aborted && !isConnectionCancelled(error)) {
      await client.remove(remoteId).catch(() => undefined);
    }
    throw error;
  }
}

/** 串行传输给定附件；单条失败不影响后续，配对失效则结束整批。 */
async function transferAttachments(
  signal: AbortSignal,
  target: { ids: readonly string[] } | { limit: number },
): Promise<AttachmentTransferOutcome> {
  const outcome = emptyTransferOutcome();
  const unavailable = (message: string) => ({ ...outcome, unavailable: true, message });
  if ("ids" in target && !target.ids.length) return outcome;

  // 读凭据、列附件、上传和结算共用入口捕获的配对，批量发送仍须在空队列前提示未配对。
  let transport;
  try {
    transport = await withSyncConnection(signal, null, async (connection) => ({
      connection, token: await readToken(),
    }));
  } catch (error) {
    if (isConnectionCancelled(error)) return unavailable(CANCELLED);
    if (error instanceof AppError && error.kind === "validation") return unavailable(error.message);
    throw error;
  }
  if (signal.aborted) return unavailable(CANCELLED);
  const { connection, token } = transport;
  if (!token) return unavailable("本机配对令牌不可用，请重新配对");
  const pin = normalizeTlsFingerprint(connection.tlsFingerprint);
  if (!pin) return unavailable("缺少桌面端 TLS 指纹，请重新扫码配对");
  const items = "ids" in target
    ? await getAttachmentsByIds(target.ids)
    : await listAttachmentsForTransfer(target.limit);
  if (signal.aborted) return unavailable(CANCELLED);
  if (!items.length) return outcome;

  const run = <T>(work: () => Promise<T>) => withSyncConnection(signal, connection, work);
  const send = createSecureFetch({ pin });
  const client = createFileClient({
    baseUrl: connection.baseUrl,
    token,
    syncKey: await deriveSyncKey(token),
    // 退避重试、分块及清理请求也要复核配对；等待网络响应时允许解除或换配。
    fetchImpl: async (url, init) => {
      const { request } = await run(async () => ({ request: send(url, init) }));
      return request;
    },
  });

  signal.addEventListener("abort", client.cancel);
  try {
    for (const item of items) {
      if (item.transferState === "sent") continue;
      if (!(await run(() => claimAttachment(item)))) {
        // 另一个自动/手动任务正在传这一条：跳过而不是制造第二个远程文件
        outcome.skipped += 1;
        outcome.skippedIds.push(item.id);
        continue;
      }
      try {
        await sendAttachment(item, client, signal, run);
        outcome.sent += 1;
        outcome.sentIds.push(item.id);
        // 传输结果采集：只记类型/大小/结果，绝不记文件名正文或路径。
        safeLog.info("transfer", "附件已发送", { kind: item.kind, bytes: item.size });
      } catch (error) {
        if (signal.aborted || isConnectionCancelled(error)) {
          // 只释放本次抢占的 uploading。旧桌面的迟到结果不再写为成功，也不启动下一项。
          await markAttachmentFailed(item.id, CANCELLED);
          return unavailable(CANCELLED);
        }
        const message = describeError(error);
        await markAttachmentFailed(item.id, message).catch(() => undefined);
        outcome.failed += 1;
        outcome.errors.push(`${item.name || item.kind}：${message}`);
        safeLog.warn("transfer", "附件发送失败", {
          kind: item.kind,
          bytes: item.size,
          code: error instanceof AppError ? error.code ?? "" : "",
        });
      } finally {
        activeAttachmentIds.delete(item.id);
        outcome.handledIds.push(item.id);
      }
    }
  } catch (error) {
    if (isConnectionCancelled(error)) return unavailable(CANCELLED);
    throw error;
  } finally {
    signal.removeEventListener("abort", client.cancel);
    client.cancel();
    if (!signal.aborted) await loadSyncStatus().catch(() => undefined);
  }

  return outcome;
}

/**
 * 发送「本次采集」的附件：按显式 id 精确选择，绝不读取全局时间队列。
 *
 * 这是「保存并发送到电脑」的唯一入口：用户刚拍的两张照片必须优先于历史积压的
 * 10 个待传附件；历史积压留给后台批量与同步页。
 */
export async function transferAttachmentsByIds(
  ids: readonly string[],
  options: { limit?: number } = {},
): Promise<AttachmentTransferOutcome> {
  const signal = connectionSignal();
  const limit = Math.max(1, Math.min(options.limit ?? ids.length, 20));
  return transferAttachments(signal, { ids: ids.slice(0, limit) });
}

/**
 * 发送待传送附件（pending + failed，按时间取最早一批）。同步页/自动传送用。
 * 未配对/缺指纹/令牌不可用时不做任何请求，返回 unavailable 让 UI 解释原因。
 */
export async function transferPendingAttachments(
  options: { limit?: number } = {},
): Promise<AttachmentTransferOutcome> {
  const signal = connectionSignal();
  const limit = Math.max(1, Math.min(options.limit ?? TRANSFER_BATCH_LIMIT, 20));
  return transferAttachments(signal, { limit });
}

/** 自动同步完成后，读取开关期间若已换配，本次同步不再触发附件发送。 */
export async function transferAfterSync(): Promise<void> {
  const signal = connectionSignal();
  const settings = await loadAutoSyncSettings();
  if (!signal.aborted && settings.autoTransferAttachments) await transferPendingAttachments();
}
