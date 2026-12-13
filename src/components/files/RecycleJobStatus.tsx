//! 回收站任务条：恢复/永久删除/清空的进度、终态说明、取消入口与失败摘要。
//!
//! 只读展示；「任务是否还在跑」「能否取消」全部由调用方判定后传入，避免这里再算一遍
//! 与轮询状态机不一致的布尔。

import type { FileJobSnapshot } from "../../lib/bridge";
import { isFileJobTerminal } from "../../lib/bridge";
import { useLocale } from "../../hooks/useLocale";

import { jobProgressLabel } from "./recycleMeta";

export interface RecycleJobStatusProps {
  job: FileJobSnapshot | null;
  jobTrackingLost: boolean;
  jobBusy: boolean;
  jobCancelBusy: boolean;
  onCancel: () => void;
}

export default function RecycleJobStatus({
  job,
  jobTrackingLost,
  jobBusy,
  jobCancelBusy,
  onCancel,
}: RecycleJobStatusProps) {
  const { t } = useLocale();
  return (
    <>
      {job && (
        <div
          className={`rc-job${
            job.status === "failed"
              ? " is-failed"
              : job.status === "partial"
                ? " is-warning"
                : job.status === "cancelled"
                  ? " is-cancelled"
                  : ""
          }`}
          role="status"
        >
          <span className="rc-job-text" data-tip={isFileJobTerminal(job) ? job.message ?? undefined : undefined}>
            {job.kind === "restore"
              ? t("fw.recycle.jobRestore")
              : job.kind === "purge"
                ? t("fw.recycle.jobPurge")
                : t("fw.recycle.jobEmpty")} ·{" "}
            {jobTrackingLost ? t("fw.queue.jobLost") : jobProgressLabel(job, t)}
            {/* 取消/部分完成/失败必须带出任务级说明：清空在启动后取消时，
                「部分项目已永久删除」不能被读成「已回滚」。 */}
            {isFileJobTerminal(job) && job.status !== "completed" && job.message
              ? ` · ${job.message}`
              : ""}
          </span>
          {job.indexPending ? (
            <span className="rc-job-index" title={job.message ?? undefined}>
              {t("fw.recycle.indexPending", { count: job.indexPending })}
            </span>
          ) : null}
          {!jobTrackingLost && jobBusy && job.cancelable && !job.cancelRequested && job.status !== "cancelling" && (
            <button type="button" className="btn sm" disabled={jobCancelBusy} onClick={onCancel}>
              {job.status === "pending" ? t("fw.recycle.cancelQueuedJob") : t("fw.recycle.cancelJob")}
            </button>
          )}
          {job.failures.length > 0 && (
            <span className="rc-job-failures" data-tip={job.failures.slice(0, 12).map((f) => `${f.label}: ${f.code ?? f.status}`).join("\n")}>
              {t("fw.recycle.failures", { count: job.failures.length })}
            </span>
          )}
        </div>
      )}
    </>
  );
}
