//! 文件操作队列条：统一展示「后端任务」与「前端 IPC 批次」两种来源。
//!
//! - 后端任务（`fsops`）有真实 `pending/running/cancelling/…` 与 `done/total`，
//!   可安全取消时提供取消按钮；
//! - 前端 IPC 批次（复制/移动/重命名）只有开始/结束两态、执行期不可取消，
//!   如实标注「后端无安全取消通道」。
//!
//! 两类条目共用同一组件与同一位置，不再为文件操作另建独立页面。

import { useEffect, useMemo, useRef, useState } from "react";
import { AlertTriangle, ChevronDown, ChevronUp, Loader2, Pause, Play, RotateCcw, X } from "lucide-react";
import { useLocale } from "../../hooks/useLocale";
import {
  QUEUE_CANCEL_SUPPORTED,
  subscribeQueue,
  type FileQueueEntry,
  type QueueEffect,
} from "../../lib/filesWorkspace/operationQueue";
import {
  cancelFileJob,
  currentFileJobs,
  pauseFileJob,
  resumeFileJob,
  retryFileJob,
  subscribeFileJobs,
} from "../../lib/filesWorkspace/fileJobs";
import { errorMessage } from "../../lib/errors";
import {
  deriveByteProgress,
  formatBytes,
  formatEtaDuration,
} from "../../lib/filesWorkspace/operationProgress";
import { isFileJobTerminal, type FileJobSnapshot } from "../../lib/bridge";

const EFFECT_KEY = {
  copy: "fw.queue.copy",
  move: "fw.queue.move",
  delete: "fw.queue.delete",
  deletePermanent: "fw.queue.deletePermanent",
  rename: "fw.queue.rename",
} as const satisfies Record<QueueEffect, string>;

const JOB_KIND_KEY = {
  copy: "fw.queue.copy",
  move: "fw.queue.move",
  rename: "fw.queue.rename",
  delete: "fw.queue.delete",
  delete_permanent: "fw.queue.deletePermanent",
  delete_duplicates: "fw.queue.deleteDuplicates",
  restore: "fw.queue.restore",
  purge: "fw.queue.purge",
  empty: "fw.queue.empty",
  compress: "fw.queue.compress",
  extract: "fw.queue.extract",
} as const satisfies Record<FileJobSnapshot["kind"], string>;

/**
 * 任务结果语义配色类（2026-11-29 验收）：进行中=中性、成功=success、失败=error、
 * 跳过/部分=warning；取消结束保持中性。只决定类名，颜色由 CSS 语义 Token 给出。
 */
function jobTone(job: FileJobSnapshot): string {
  if (!isFileJobTerminal(job)) return " is-running";
  if (job.status === "cancelled") return "";
  if (job.status === "failed" || job.failed > 0) return " has-error";
  if (job.status === "partial" || job.partial > 0 || job.skipped > 0) return " has-warning";
  return " has-success";
}

/** 前端 IPC 批次同语义：running=中性、有失败=error、有跳过/部分=warning、完成=success。 */
function localEntryTone(entry: FileQueueEntry): string {
  if (entry.status === "running") return " is-running";
  if (entry.failed > 0 || entry.status === "failed") return " has-error";
  if (entry.skipped > 0 || entry.partial > 0) return " has-warning";
  return " has-success";
}

export interface OperationQueueBarProps {
  /** A matching in-progress empty job already has controls in the current view. */
  inlineEmptyJobId?: string | null;
  /** Suppress or defer the toast without hiding the job and its controls. */
  deferJobResultNotice?: (job: FileJobSnapshot) => boolean;
  /** 控制/重试等动作的反馈出口；缺省时保持静默（测试/嵌入场景不弹 toast）。 */
  onNotice?: (message: string, kind: "success" | "warning" | "error") => void;
}

export default function OperationQueueBar({ onNotice, deferJobResultNotice, inlineEmptyJobId }: OperationQueueBarProps = {}) {
  const { t } = useLocale();
  const [entries, setEntries] = useState<FileQueueEntry[]>([]);
  const [jobs, setJobs] = useState<FileJobSnapshot[]>([]);
  const [retryingId, setRetryingId] = useState<string | null>(null);
  /** 正在等待 IPC 返回的控制动作；同一任务的所有控制按钮在此期间禁用。 */
  const [actionBusy, setActionBusy] = useState(false);
  /** state 更新前的同步闸门：同一事件循环内连点两次也只发一次 IPC。 */
  const actionBusyRef = useRef(false);
  /** IPC 已接受、但后端状态尚未回传的动作；防重复点击，状态变化后自动解除。 */
  const [pendingAction, setPendingAction] = useState<{
    id: string;
    kind: "pause" | "resume" | "cancel";
  } | null>(null);
  const [expanded, setExpanded] = useState(false);
  // 只隐藏面板里的结果，保留作业/历史；同一 ID 的迟到快照不会重新出现。
  const [dismissedIds, setDismissedIds] = useState<ReadonlySet<string>>(() => new Set());
  const dismissResult = (id: string) => {
    setDismissedIds((ids) => (ids.has(id) ? ids : new Set(ids).add(id)));
  };
  /** 已用全局 toast 播报过结果的 id：成功/取消只播一次；失败类留在面板里处理。 */
  const announcedRef = useRef<Set<string>>(new Set());

  useEffect(() => subscribeQueue(setEntries), []);
  useEffect(() => subscribeFileJobs(setJobs), []);

  /**
   * 同一任务 ID 只能展示一次：后端 JobSnapshot 是 job-backed 操作的唯一权威，
   * 历史遗留的本地队列条目若与某个任务同 ID，必须让位给后端快照。
   */
  const jobIds = useMemo(() => new Set(jobs.map((job) => job.id)), [jobs]);

  // 结果提示统一走全局 toast（`useUiStore.showToast` → 视觉中心上方的浮动胶囊，
  // 4s/8s 自动消失、悬停暂停、可关闭）：本面板只在还有「进行中」或「失败待处理」
  // 任务时出现，成功完成后立即收起，不再自建一套结果条样式（2026-11-29 用户反馈）。
  useEffect(() => {
    if (!onNotice) return;
    const fresh: Array<{ id: string; text: string; kind: "success" | "warning" }> = [];
    for (const job of jobs) {
      if (!isFileJobTerminal(job) || dismissedIds.has(job.id) || announcedRef.current.has(job.id)) continue;
      if (deferJobResultNotice?.(job)) continue;
      // 归档结果由入口按实际产物路径播报，避免只报一个作业完成并重复提示。
      if (job.kind === "compress" || job.kind === "extract") continue;
      const failed =
        job.status === "failed" ||
        job.status === "partial" ||
        job.failed > 0 ||
        job.partial > 0 ||
        job.skipped > 0;
      // A cancelled job may already have skipped conflicts before cancellation.
      if (failed && job.status !== "cancelled") continue;
      announcedRef.current.add(job.id);
      const name = t(JOB_KIND_KEY[job.kind]);
      fresh.push(
        job.status === "cancelled"
          ? { id: job.id, text: t("fw.queue.toastCancelled", { name }), kind: "warning" }
          : {
              id: job.id,
              text: t("fw.queue.toastDone", { name, completed: job.done, total: job.total }),
              kind: "success",
            },
      );
    }
    for (const entry of entries) {
      if (jobIds.has(entry.id) || dismissedIds.has(entry.id)) continue;
      if (entry.status === "running" || announcedRef.current.has(entry.id)) continue;
      if (entry.status === "failed" || entry.failed > 0 || entry.skipped > 0 || entry.partial > 0) {
        continue;
      }
      announcedRef.current.add(entry.id);
      const completed = entry.ok + entry.failed + entry.skipped + entry.partial;
      fresh.push({
        id: entry.id,
        text: t("fw.queue.toastDone", {
          name: t(EFFECT_KEY[entry.effect]),
          completed,
          total: entry.total,
        }),
        kind: "success",
      });
    }
    // 一次变更最多播报 3 条，避免批量操作刷屏。
    const individualCount = fresh.length > 3 ? 2 : fresh.length;
    for (const item of fresh.slice(0, individualCount)) onNotice(item.text, item.kind);
    if (fresh.length > individualCount) {
      const remaining = fresh.slice(individualCount);
      const cancelled = remaining.filter((item) => item.kind === "warning").length;
      onNotice(
        t("fw.queue.toastBatch", { completed: remaining.length - cancelled, cancelled }),
        cancelled > 0 ? "warning" : "success",
      );
    }
  }, [jobs, entries, jobIds, dismissedIds, onNotice, deferJobResultNotice, t]);

  // 后端的暂停/继续/取消状态回传后解除 pending；任务结束也解除。
  useEffect(() => {
    if (!pendingAction) return;
    const job = jobs.find((item) => item.id === pendingAction.id);
    if (!job) {
      setPendingAction(null);
      return;
    }
    if (pendingAction.kind === "pause" && job.status === "paused") setPendingAction(null);
    if (pendingAction.kind === "resume" && job.status !== "paused") setPendingAction(null);
    if (pendingAction.kind === "cancel" && (job.cancelRequested || job.status === "cancelling" || isFileJobTerminal(job))) {
      setPendingAction(null);
    }
  }, [jobs, pendingAction]);

  // 字节任务的进度事件可能稀疏；有活动字节任务时每秒重算速度/剩余时间。
  const hasActiveBytes = jobs.some(
    (job) => !isFileJobTerminal(job) && (job.bytesTotal ?? 0) > 0,
  );
  const [, setTick] = useState(0);
  useEffect(() => {
    if (!hasActiveBytes) return;
    const timer = setInterval(() => setTick((tick) => tick + 1), 1000);
    return () => clearInterval(timer);
  }, [hasActiveBytes]);

  // 面板只展示「进行中」与「失败/跳过待处理」：成功完成的结果由全局 toast 呈现，
  // 不再常驻占据面板（2026-11-29 用户反馈：结果条一直摆着占位置）。
  const active = jobs.filter((job) => !dismissedIds.has(job.id) && !isFileJobTerminal(job)
    && !(job.kind === "empty" && job.id === inlineEmptyJobId));
  const recent = jobs.filter(
    (job) =>
      !dismissedIds.has(job.id) &&
      isFileJobTerminal(job) &&
      (job.status === "failed" ||
        job.status === "partial" ||
        job.failed > 0 ||
        job.partial > 0 ||
        job.skipped > 0),
  ).slice(0, 20);
  const allJobs = [...active, ...recent];
  const visibleJobs = expanded ? allJobs : allJobs.slice(0, 2);
  const attentionEntries = entries.filter(
    (entry) =>
      !jobIds.has(entry.id) &&
      !dismissedIds.has(entry.id) &&
      (entry.status === "running" ||
        entry.status === "failed" ||
        entry.failed > 0 ||
        entry.skipped > 0 ||
        entry.partial > 0),
  );
  const visibleLocal = expanded
    ? [...attentionEntries].reverse()
    : attentionEntries.slice(-1).reverse();
  const hiddenCount =
    Math.max(0, allJobs.length - visibleJobs.length) +
    (expanded ? 0 : Math.max(0, attentionEntries.length - visibleLocal.length));
  if (!visibleJobs.length && !visibleLocal.length) return null;

  const handleRetry = async (job: FileJobSnapshot) => {
    setRetryingId(job.id);
    try {
      await retryFileJob(job.id, `workspace_retry_${job.id}_${Date.now()}`);
      onNotice?.(t("fw.queue.retryStarted"), "success");
    } catch (error) {
      onNotice?.(t("fw.queue.retryFailed", { error: errorMessage(error) }), "error");
    } finally {
      setRetryingId(null);
    }
  };

  /**
   * 暂停/继续/取消统一出口：成功、拒绝、异常都有一次明确反馈，且永远 await，
   * 不产生 unhandled rejection；动作进行中禁用同一任务的按钮，后端状态回传前不解除。
   */
  const handleControl = async (
    job: FileJobSnapshot,
    kind: "pause" | "resume" | "cancel",
  ) => {
    if (actionBusyRef.current || (pendingAction?.id === job.id && pendingAction.kind === kind)) return;
    actionBusyRef.current = true;
    setActionBusy(true);
    const latest = currentFileJobs().find((item) => item.id === job.id) ?? job;
    if (isFileJobTerminal(latest)) {
      onNotice?.(t("fw.queue.actionEnded"), "warning");
      actionBusyRef.current = false;
      setActionBusy(false);
      return;
    }
    if (kind === "cancel" && (latest.cancelRequested || latest.status === "cancelling")) {
      onNotice?.(t("fw.queue.actionInProgress"), "warning");
      actionBusyRef.current = false;
      setActionBusy(false);
      return;
    }
    try {
      const accepted =
        kind === "pause"
          ? await pauseFileJob(job.id)
          : kind === "resume"
            ? await resumeFileJob(job.id)
            : await cancelFileJob(job.id);
      if (!accepted) {
        const now = currentFileJobs().find((item) => item.id === job.id);
        onNotice?.(
          t(now && isFileJobTerminal(now) ? "fw.queue.actionEnded" : "fw.queue.actionRejected"),
          "warning",
        );
        return;
      }
      setPendingAction({ id: job.id, kind });
      onNotice?.(
        t(
          kind === "pause"
            ? "fw.queue.actionPauseOk"
            : kind === "resume"
              ? "fw.queue.actionResumeOk"
              : "fw.queue.actionCancelOk",
        ),
        "success",
      );
    } catch (error) {
      onNotice?.(t("fw.queue.actionFailed", { error: errorMessage(error) }), "error");
    } finally {
      actionBusyRef.current = false;
      setActionBusy(false);
    }
  };

  const dismissLabel = t("fw.queue.dismissResult");
  const renderDismiss = (id: string) => (
    <button type="button" className="fw-op-cancel fw-op-dismiss"
      aria-label={dismissLabel} data-tip={dismissLabel} onClick={() => dismissResult(id)}>
      <X size={12} aria-hidden="true" />
    </button>
  );

  return (
    <div className="fw-op-queue" role="status" aria-label={t("fw.queue.title")}>
      {/* 展开/收起切换在顶部（2026-11-29 验收）：「另有 N 个任务」或「收起任务列表」
          是第一条真实布局行，展开的任务列表直接出现在按钮正下方，不遮挡 footer 与文件末行。 */}
      {hiddenCount > 0 || expanded ? (
        <button
          type="button"
          className="fw-op-more"
          aria-expanded={expanded}
          onClick={() => setExpanded((value) => !value)}
        >
          {expanded ? (
            <ChevronUp size={12} aria-hidden="true" />
          ) : (
            <ChevronDown size={12} aria-hidden="true" />
          )}
          <span>
            {expanded
              ? t("fw.queue.collapse")
              : t("fw.queue.more", { count: hiddenCount })}
          </span>
        </button>
      ) : null}
      {visibleJobs.map((job) => {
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
              <Loader2 size={12} className="fw-op-spinner" aria-hidden="true" />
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
                onClick={() => void handleControl(job, "pause")}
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
                onClick={() => void handleControl(job, "resume")}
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
                onClick={() => void handleControl(job, "cancel")}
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
                onClick={() => void handleRetry(job)}
              >
                <RotateCcw size={12} aria-hidden="true" />
              </button>
            ) : null}
            {terminal ? renderDismiss(job.id) : null}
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
      {visibleLocal.map((entry) => {
        const completed = entry.ok + entry.failed + entry.skipped + entry.partial;
        const remaining = Math.max(0, entry.total - completed);
        return (
          <div key={entry.id} className={`fw-op-queue-item${localEntryTone(entry)}`}>
            {entry.status === "running" ? (
              <Loader2 size={12} className="fw-op-spinner" aria-hidden="true" />
            ) : entry.failed > 0 || entry.status === "failed" ? (
              <AlertTriangle size={12} aria-hidden="true" />
            ) : null}
            <span className="fw-op-name">{t(EFFECT_KEY[entry.effect])}</span>
            <span className="fw-op-count">
              {t("fw.queue.progress", {
                completed: entry.status === "running" ? 0 : completed,
                total: entry.total,
              })}
            </span>
            <span className="fw-op-detail">
              {t("fw.queue.detail", {
                failed: entry.failed,
                skipped: entry.skipped,
                remaining: entry.status === "running" ? remaining : 0,
              })}
            </span>
            {entry.status !== "running" ? renderDismiss(entry.id) : null}
            {entry.status === "running" && !QUEUE_CANCEL_SUPPORTED && (
              <span className="fw-op-no-cancel">{t("fw.queue.cancelUnsupported")}</span>
            )}
          </div>
        );
      })}
    </div>
  );
}
