//! 文件操作队列条：统一展示「后端任务」与「前端 IPC 批次」两种来源。
//!
//! - 后端任务（`fsops`）有真实 `pending/running/cancelling/…` 与 `done/total`，
//!   可安全取消时提供取消按钮；
//! - 前端 IPC 批次（复制/移动/重命名）只有开始/结束两态、执行期不可取消，
//!   如实标注「后端无安全取消通道」。
//!
//! 两类条目共用同一组件与同一位置，不再为文件操作另建独立页面。
import { useEffect, useMemo, useRef, useState } from "react";
import { ChevronDown, ChevronUp } from "lucide-react";
import OperationQueueJobList from "./OperationQueueJobList";
import OperationQueueLocalList from "./OperationQueueLocalList";
import { EFFECT_KEY, JOB_KIND_KEY } from "./operationQueueTones";
import { useLocale } from "../../hooks/useLocale";
import { subscribeQueue, type FileQueueEntry } from "../../lib/filesWorkspace/operationQueue";
import {
  cancelFileJob,
  currentFileJobs,
  pauseFileJob,
  resumeFileJob,
  retryFileJob,
  subscribeFileJobs,
} from "../../lib/filesWorkspace/fileJobs";
import { errorMessage } from "../../lib/errors";
import { isFileJobTerminal, type FileJobSnapshot } from "../../lib/bridge";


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
      <OperationQueueJobList
        jobs={visibleJobs}
        actionBusy={actionBusy}
        pendingAction={pendingAction}
        retryingId={retryingId}
        onControl={(job, kind) => void handleControl(job, kind)}
        onRetry={(job) => void handleRetry(job)}
        onDismiss={dismissResult}
      />
      <OperationQueueLocalList entries={visibleLocal} onDismiss={dismissResult} />
    </div>
  );
}
