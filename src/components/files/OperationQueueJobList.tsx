//! 后端任务行：真实进度、控制按钮与失败详情；只展示，动作交给容器。

import { AlertTriangle, Pause, Play, RotateCcw, X } from "lucide-react";
import { useLocale } from "../../hooks/useLocale";
import {
  deriveByteProgress,
  formatBytes,
  formatEtaDuration,
} from "../../lib/filesWorkspace/operationProgress";
import { isFileJobTerminal, type FileJobSnapshot } from "../../lib/bridge";
import Spinner from "../ui/Spinner";
import { JOB_KIND_KEY, jobTone } from "./operationQueueTones";

interface Props {
  jobs: FileJobSnapshot[];
  actionBusy: boolean;
  pendingAction: { id: string; kind: "pause" | "resume" | "cancel" } | null;
  retryingId: string | null;
  onControl: (job: FileJobSnapshot, kind: "pause" | "resume" | "cancel") => void;
  onRetry: (job: FileJobSnapshot) => void;
  onDismiss: (id: string) => void;
}

export default function OperationQueueJobList(props: Props) {
  const { jobs, actionBusy, pendingAction, retryingId, onControl, onRetry, onDismiss } = props;
  const { t } = useLocale();

  return (
    <>
      {jobs.map((job) => {
        const remaining = Math.max(0, job.total - job.done);
        const terminal = isFileJobTerminal(job);
        const canRetry =
          terminal &&
          !job.retryRequiresReview &&
          (job.kind === "copy" ||
            job.kind === "move" ||
            job.kind === "delete" ||
            job.kind === "delete_permanent") &&
          (job.failed > 0 || job.partial > 0);
        const firstFailure = job.failures.find((entry) => entry.status !== "skipped");
        const byteProgress = deriveByteProgress(job, Date.now());
        const byteDetail = byteProgress
          ? [
              t("fw.queue.bytes", {
                done: formatBytes(byteProgress.doneBytes),
                total: formatBytes(byteProgress.totalBytes),
                percent: byteProgress.percent.toFixed(1),
              }),
              !terminal && job.status !== "paused" && byteProgress.speedBytesPerSecond !== null
                ? t("fw.queue.speed", {
                    speed: `${formatBytes(byteProgress.speedBytesPerSecond)}/s`,
                  })
                : null,
              !terminal &&
              job.status !== "paused" &&
              byteProgress.estimatedRemainingMs !== null &&
              byteProgress.estimatedRemainingMs > 0
                ? t("fw.queue.eta", {
                    duration: formatEtaDuration(byteProgress.estimatedRemainingMs),
                  })
                : null,
            ]
              .filter(Boolean)
              .join(" · ")
          : null;
        const statusText =
          job.status === "cancelling"
            ? t("fw.queue.cancelling")
            : job.status === "pending"
              ? t("fw.queue.pending")
              : job.status === "paused"
                ? t("fw.queue.paused")
                : null;
        return (
          <div key={job.id} className={`fw-op-queue-item${jobTone(job)}`}>
            {job.status === "paused" ? (
              <Pause size={12} aria-hidden="true" />
            ) : !terminal && job.status !== "cancelling" ? (
              <Spinner size={12} aria-hidden="true" />
            ) : job.status === "failed" || job.status === "partial" ? (
              <AlertTriangle
                size={12}
                aria-hidden="true"
                {...(firstFailure?.message
                  ? { "data-tip": firstFailure.message }
                  : {})}
              />
            ) : null}
            <span className="fw-op-name">{t(JOB_KIND_KEY[job.kind])}</span>
            <span className="fw-op-count">
              {t("fw.queue.progress", { completed: job.done, total: job.total })}
            </span>
            <span className="fw-op-detail" {...(byteDetail ? { "data-tip": byteDetail } : {})}>
              {byteDetail ??
                (job.partial > 0
                  ? t("fw.queue.detailPartial", {
                      failed: job.failed,
                      partial: job.partial,
                      skipped: job.skipped,
                      remaining,
                    })
                  : t("fw.queue.detail", {
                      failed: job.failed,
                      skipped: job.skipped,
                      remaining,
                    }))}
            </span>
            {statusText && <span className="fw-op-state">{statusText}</span>}
            {job.kind !== "empty" && job.status === "running" && job.cancelable && !job.cancelRequested ? (
              <button
                type="button"
                className="fw-op-cancel"
                aria-label={t("fw.queue.pause")}
                data-tip={t("fw.queue.pause")}
                disabled={actionBusy || pendingAction?.id === job.id}
                onClick={() => onControl(job, "pause")}
              >
                <Pause size={12} aria-hidden="true" />
              </button>
            ) : null}
            {job.kind !== "empty" && job.status === "paused" ? (
              <button
                type="button"
                className="fw-op-cancel"
                aria-label={t("fw.queue.resume")}
                data-tip={t("fw.queue.resume")}
                disabled={actionBusy || pendingAction?.id === job.id}
                onClick={() => onControl(job, "resume")}
              >
                <Play size={12} aria-hidden="true" />
              </button>
            ) : null}
            {!terminal && job.cancelable && !job.cancelRequested && job.status !== "cancelling" ? (
              <button
                type="button"
                className="fw-op-cancel"
                aria-label={t("fw.queue.cancel")}
                data-tip={t("fw.queue.cancel")}
                disabled={actionBusy || pendingAction?.id === job.id}
                onClick={() => onControl(job, "cancel")}
              >
                <X size={12} aria-hidden="true" />
              </button>
            ) : null}
            {terminal && job.retryRequiresReview && (job.failed > 0 || job.partial > 0) ? (
              <span className="fw-op-no-cancel">{t("fw.queue.retryRequiresReview")}</span>
            ) : null}
            {canRetry ? (
              <button
                type="button"
                className="fw-op-cancel"
                aria-label={t("fw.queue.retry")}
                data-tip={t("fw.queue.retry")}
                disabled={retryingId === job.id}
                onClick={() => onRetry(job)}
              >
                <RotateCcw size={12} aria-hidden="true" />
              </button>
            ) : null}
            {terminal ? (
              <button type="button" className="fw-op-cancel fw-op-dismiss"
                aria-label={t("fw.queue.dismissResult")} data-tip={t("fw.queue.dismissResult")}
                onClick={() => onDismiss(job.id)}>
                <X size={12} aria-hidden="true" />
              </button>
            ) : null}
            {!terminal && (!job.cancelable || job.cancelRequested || job.status === "cancelling") ? (
              <span className="fw-op-no-cancel">
                {job.status === "cancelling" || job.cancelRequested
                  ? t("fw.queue.cancelling")
                  : t("fw.queue.cancelUnsupported")}
              </span>
            ) : null}
          </div>
        );
      })}
    </>
  );
}
