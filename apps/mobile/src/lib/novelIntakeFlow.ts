// 把本机刚保存的摘录 / 想法登记为手机批注提交，并加入发往当前配对电脑的 outbox。
// 预登记与入队由 db/novelIntakeSubmissions 负责事务与门禁；这里只编排两步并收口反馈，
// 让阅读页的保存成功不被收件箱投递失败反向误判为「未保存」。
import { describeError } from "./errors";
import { notifyLocalSyncPending } from "./sync/localChange";
import type { NovelProgressPermit } from "../db/novelProgress";
import {
  listNovelIntakeSubmissions,
  prepareNovelIntakeSubmission,
  queueNovelIntakeSubmission,
  type NovelIntakeInput,
  type NovelIntakeReceiptStatus,
} from "../db/novelIntakeSubmissions";

export type NovelIntakeSubmitResult =
  | { status: "queued"; submissionId: string }
  | { status: "skipped" }
  | { status: "failed"; message: string };

export type ExistingIntakeSendResult =
  | { status: "queued"; submissionId: string }
  | { status: "already"; deliveryState: "queued" | "delivered"; receiptStatus: NovelIntakeReceiptStatus | null }
  | { status: "unpaired" }
  | { status: "failed"; message: string };

export async function submitNovelIntakeToComputer(
  input: NovelIntakeInput,
  permit: NovelProgressPermit | null | undefined,
): Promise<NovelIntakeSubmitResult> {
  // 未配对 / 仅本机的摘录仍按原路径保存在本机，不生成永远无法入队的 local_only 记录。
  if (!permit) return { status: "skipped" };
  try {
    const prepared = await prepareNovelIntakeSubmission(input);
    await queueNovelIntakeSubmission(prepared.id, permit);
    // 只调度发送，不把阅读镜像当成过期内容重新拉取。
    notifyLocalSyncPending();
    return { status: "queued", submissionId: prepared.id };
  } catch (error) {
    return { status: "failed", message: describeError(error) };
  }
}

/**
 * 摘录列表的显式「发到电脑」：同一内容已有在途/已送达提交时只返回状态，避免重复创建；
 * 已有 local_only 记录直接复用入队，过期配对等历史记录则新建一次提交。
 */
export async function sendExistingAnnotationToComputer(
  input: NovelIntakeInput,
  permit: NovelProgressPermit | null | undefined,
): Promise<ExistingIntakeSendResult> {
  if (!permit) return { status: "unpaired" };
  try {
    const existing = (await listNovelIntakeSubmissions({
      projectId: input.projectId,
      chapterId: input.chapterId,
      paragraphIndex: input.paragraphIndex,
    })).filter((item) => item.patch.excerpt === input.excerpt && item.patch.idea === input.idea);
    const latest = existing[existing.length - 1];
    if (latest && (latest.deliveryState === "queued" || latest.deliveryState === "delivered")) {
      return { status: "already", deliveryState: latest.deliveryState, receiptStatus: latest.receipt?.status ?? null };
    }
    let submissionId: string;
    if (latest && latest.deliveryState === "local_only") {
      submissionId = (await queueNovelIntakeSubmission(latest.id, permit)).id;
    } else {
      const prepared = await prepareNovelIntakeSubmission(input);
      submissionId = (await queueNovelIntakeSubmission(prepared.id, permit)).id;
    }
    notifyLocalSyncPending();
    return { status: "queued", submissionId };
  } catch (error) {
    return { status: "failed", message: describeError(error) };
  }
}