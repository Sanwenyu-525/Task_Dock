//! 桌面层与桌面舱共用的文件任务终态契约；后端既有 JobSnapshot 仍是唯一事实来源。
import type { MessageKey, MessageParams } from "../i18n";
import type { FileJobSnapshot } from "../lib/contracts/models/file-workspace";
import { errorMessage, normalizeError } from "../lib/errors";
import { finishFileJob, refreshFileJobs, registerFileJob } from "../lib/filesWorkspace/fileJobs";

type T = (key: MessageKey, params?: MessageParams) => string;
const terminal = (job: FileJobSnapshot) =>
  ["completed", "partial", "failed", "cancelled"].includes(job.status);

/** 执行一次，不推断失败没有副作用，也不自动重复物理任务。无回执时只重读任务队列和文件。 */
export async function settleDesktopFileJob(
  start: () => Promise<FileJobSnapshot>,
  refresh: () => void,
  t: T,
): Promise<FileJobSnapshot> {
  try {
    let started: FileJobSnapshot;
    try {
      started = await start();
    } catch (cause) {
      // 明确的前置校验拒绝保留原错误；传输/服务错误等不能证明任务未入队。
      const err = normalizeError(cause);
      if (["VALIDATION_ERROR", "PERMISSION_DENIED", "PERMISSION_REQUIRED", "NOT_FOUND",
        "CONFLICT", "UNSUPPORTED"].includes(err.code)) throw cause;
      throw new Error(t("desktopLayer.fileJob.unconfirmedReason", { reason: err.message }), { cause });
    }
    registerFileJob(started);
    let job: FileJobSnapshot | null;
    try {
      ({ job } = await finishFileJob(started.id));
    } catch (cause) {
      throw new Error(t("desktopLayer.fileJob.unconfirmedReason", { reason: errorMessage(cause) }), { cause });
    }
    if (!job || !terminal(job)) throw new Error(t("desktopLayer.fileJob.unconfirmed"));
    return job;
  } catch (cause) {
    // 失去提交或完成回执并不代表任务不存在；刷新现有队列，不重新提交。
    void refreshFileJobs().catch(() => {});
    throw cause;
  } finally {
    refresh();
  }
}

/** 只有全部成功的 complete 回执才进入既有成功 Toast；其他终态保留全部真实计数。 */
export function desktopFileJobAttention(job: FileJobSnapshot, t: T): { text: string; kind: "warning" | "error" } | null {
  if (job.status === "completed" && job.total > 0 && job.done === job.total && job.ok === job.total &&
      job.failed === 0 && job.partial === 0 && job.skipped === 0) return null;
  if (!terminal(job)) return { text: t("desktopLayer.fileJob.unconfirmed"), kind: "warning" };
  const key = job.status === "cancelled" ? "desktopLayer.fileJob.cancelled"
    : job.status === "failed" ? "desktopLayer.fileJob.failed" : "desktopLayer.fileJob.partial";
  return { text: t(key, {
    ok: job.ok, partial: job.partial, failed: job.failed, skipped: job.skipped,
    remaining: Math.max(0, job.total - job.done),
  }), kind: job.status === "failed" ? "error" : "warning" };
}
