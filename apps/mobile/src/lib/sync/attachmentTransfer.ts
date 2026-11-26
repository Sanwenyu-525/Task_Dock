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
import { loadConnection, readToken } from "../../db/syncConnection";
import type { Attachment } from "../../domain/types";
import { AppError, describeError } from "../errors";
import { safeLog } from "../safeLog";

import { deriveSyncKey } from "./crypto";
import { createFileClient, type FileClient, type RemoteFile } from "./files";
import { uploadLocalFile } from "./fileIo";
import { normalizeTlsFingerprint } from "./pairing";
import { loadSyncStatus } from "./autoSync";

/** 单次最多处理的附件数：避免一次同步/保存把几十个文件排在网络里 */
export const TRANSFER_BATCH_LIMIT = 5;

export interface AttachmentTransferOutcome {
  sent: number;
  failed: number;
  /** 同一附件已有上传任务在途，本次跳过（不是失败） */
  skipped: number;
  /** 未具备传输条件（未配对 / 缺指纹 / 无令牌）时为 true */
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

interface TransferTarget {
  items: Attachment[];
}

/** 读连接元数据并做 fail-closed 判定；不具备条件时直接返回原因。 */
async function resolveTransport(outcome: AttachmentTransferOutcome): Promise<{
  ready: false;
  outcome: AttachmentTransferOutcome;
} | {
  ready: true;
  baseUrl: string;
  token: string;
  pin: string;
}> {
  const [connection, token] = await Promise.all([loadConnection(), readToken()]);
  if (!connection) {
    return { ready: false, outcome: { ...outcome, unavailable: true, message: "尚未配对桌面端" } };
  }
  if (!token) {
    return {
      ready: false,
      outcome: { ...outcome, unavailable: true, message: "本机配对令牌不可用，请重新配对" },
    };
  }
  const pin = normalizeTlsFingerprint(connection.tlsFingerprint);
  if (!pin) {
    // v1 遗留连接 / 元数据损坏：与同步一致 fail-closed，不发送任何字节
    return {
      ready: false,
      outcome: { ...outcome, unavailable: true, message: "缺少桌面端 TLS 指纹，请重新扫码配对" },
    };
  }
  return { ready: true, baseUrl: connection.baseUrl, token, pin };
}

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
  } catch {
    return null;
  }
}

/** 串行传输给定附件；单条失败不影响后续。 */
async function transferAttachments(target: TransferTarget): Promise<AttachmentTransferOutcome> {
  const outcome = emptyTransferOutcome();
  if (target.items.length === 0) return outcome;

  const transport = await resolveTransport(outcome);
  if (!transport.ready) return transport.outcome;

  const client = createFileClient({
    baseUrl: transport.baseUrl,
    token: transport.token,
    syncKey: await deriveSyncKey(transport.token),
  });

  try {
    for (const item of target.items) {
      if (item.transferState === "sent") continue;
      if (!(await claimAttachment(item))) {
        // 另一个自动/手动任务正在传这一条：跳过而不是制造第二个远程文件
        outcome.skipped += 1;
        outcome.skippedIds.push(item.id);
        continue;
      }
      try {
        const existing = await reconcileRemoteFile(client, item.remoteFileId);
        // 只有本轮新建的远端文件才能在本地状态失败时删除；复用的已 ready 文件属于
        // 上一次成功上传的结果，删掉会让用户丢掉已经在电脑上的副本。
        let createdThisRound = false;
        const remote =
          existing ??
          (await (async () => {
            const file = new File(item.localUri);
            if (!file.exists) {
              throw new AppError("storage", "本机文件已缺失，请重新采集");
            }
            return uploadLocalFile(
              client,
              file,
              () => undefined,
              undefined,
              undefined,
              // 创建成功立刻落库：即使随后进程被杀，重试也能对账而不是再建一份
              (created) => {
                createdThisRound = true;
                void recordAttachmentRemoteFile(item.id, created.id).catch(() => undefined);
              },
            );
          })());

        let marked = false;
        try {
          marked = await markAttachmentSent(item.id, remote.id);
        } catch (localError) {
          // 本地状态写不进去时，本轮新建的远端副本会变成孤儿；删掉它避免用户重试产生重复
          if (createdThisRound) {
            await client.remove(remote.id).catch(() => undefined);
          }
          throw localError;
        }
        if (!marked) {
          // 状态已被其它任务结算（例如已 sent / 行被删除）：不覆盖，清理本轮新建的远端文件
          if (createdThisRound) {
            await client.remove(remote.id).catch(() => undefined);
          }
          throw new AppError("storage", "本地传输状态已被其他任务更新，本轮结果未采纳");
        }

        outcome.sent += 1;
        outcome.sentIds.push(item.id);
        // 传输结果采集：只记类型/大小/结果，绝不记文件名正文或路径。
        safeLog.info("transfer", "附件已发送", { kind: item.kind, bytes: item.size });
      } catch (error) {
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
  } finally {
    client.cancel();
    await loadSyncStatus().catch(() => undefined);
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
  const limit = Math.max(1, Math.min(options.limit ?? ids.length, 20));
  const items = await getAttachmentsByIds(ids.slice(0, limit));
  return transferAttachments({ items });
}

/**
 * 发送待传送附件（pending + failed，按时间取最早一批）。同步页/自动传送用。
 * 未配对/缺指纹/令牌不可用时不做任何请求，返回 unavailable 让 UI 解释原因。
 */
export async function transferPendingAttachments(
  options: { limit?: number } = {},
): Promise<AttachmentTransferOutcome> {
  const limit = Math.max(1, Math.min(options.limit ?? TRANSFER_BATCH_LIMIT, 20));
  const outcome = emptyTransferOutcome();
  // 先做传输条件预检，避免把「未配对」误显示成 0 个失败
  const transport = await resolveTransport(outcome);
  if (!transport.ready) return transport.outcome;
  const items = await listAttachmentsForTransfer(limit);
  return transferAttachments({ items });
}
