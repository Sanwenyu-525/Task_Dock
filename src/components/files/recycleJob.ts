//! 回收站任务状态机：启动回执、进度事件、兜底轮询、取消与诊断结算。
//!
//! 启动回包、事件与轮询没有顺序保证，所以终态不可回退、已受理的取消不可撤销、同 ID 的
//! 进度只按「已做条目不减少」推进；后端明确 NotFound 连续两次才算失去跟踪，网络抖动不算。

import { useCallback, useEffect, useRef, useState } from "react";

import { fsJobCancel, fsJobStatus, isFileJobTerminal, onRecycleJobProgress, type FileJobSnapshot } from "../../lib/bridge";
import { normalizeError } from "../../lib/errors";
import { startOperation } from "../../lib/diagnostics";
import { useLocale } from "../../hooks/useLocale";
import { useUiStore } from "../../store/useUiStore";

export interface UseRecycleJobOptions {
  /** 只在 `recycle_empty` 在途时接管内联任务条；离开页面/终态/失去跟踪即交还队列。 */
  onInlineJobChange?: (id: string | null) => void;
}

export interface RecycleJobApi {
  job: FileJobSnapshot | null;
  jobBusy: boolean;
  actionsBusy: boolean;
  inlineJobId: string | null;
  jobTrackingLost: boolean;
  jobCancelBusy: boolean;
  submitJob: (
    action: "recycle_restore" | "recycle_purge" | "recycle_empty",
    metadata: Record<string, string | number>,
    submit: (operationId: string) => Promise<FileJobSnapshot>,
  ) => Promise<void>;
  requestJobCancel: () => Promise<void>;
}

export function useRecycleJob({ onInlineJobChange }: UseRecycleJobOptions): RecycleJobApi {
  const { t } = useLocale();
  const showToast = useUiStore((s) => s.showToast);

  const [job, setJob] = useState<FileJobSnapshot | null>(null);
  const jobRef = useRef<FileJobSnapshot | null>(null);
  const jobOpRef = useRef<{ id: string; op: ReturnType<typeof startOperation> } | null>(null);
  const jobPollMissesRef = useRef(0);
  const [jobTrackingLost, setJobTrackingLost] = useState(false);
  const [jobCancelBusy, setJobCancelBusy] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const jobBusy = Boolean(job && !isFileJobTerminal(job) && !jobTrackingLost);
  const actionsBusy = submitting || jobBusy;
  const inlineJobId = jobBusy && job?.kind === "empty" ? job.id : null;

  // 只接管本页可见的同一清空任务；离开页面、终态或失去跟踪即交还队列。
  useEffect(() => {
    onInlineJobChange?.(inlineJobId);
  }, [inlineJobId, onInlineJobChange]);
  useEffect(() => () => onInlineJobChange?.(null), [onInlineJobChange]);

  /** 任务终态同时结束诊断操作；pending/running/cancelling 继续等待真实事件。 */
  const settleJobOp = useCallback(
    (snapshot: FileJobSnapshot) => {
      const tracked = jobOpRef.current;
      if (tracked?.id !== snapshot.id || !isFileJobTerminal(snapshot)) return;
      const { op } = tracked;
      jobOpRef.current = null;
      const remaining = Math.max(0, snapshot.total - snapshot.done);
      if (snapshot.status === "cancelled") {
        op.cancel(t("fw.recycle.jobCancelled", { ok: snapshot.ok, remaining }));
      } else if (snapshot.status === "failed") {
        op.fail(new Error(snapshot.message ?? t("fw.recycle.jobFailed")));
      } else if (snapshot.status === "partial") {
        op.fail(
          { code: "FS_OP_PARTIAL", message: t("fw.recycle.jobFinishedPartial", { ok: snapshot.ok, failed: snapshot.failed, skipped: snapshot.skipped }) },
          { stage: "job", severity: "WARN" },
        );
      } else {
        op.success({
          message: t("fw.recycle.jobDone", { ok: snapshot.ok, failed: snapshot.failed }),
          metadata: {
            total: snapshot.total,
            ok: snapshot.ok,
            failed: snapshot.failed,
            skipped: snapshot.skipped,
          },
        });
      }
    },
    [t],
  );

  const applyJob = useCallback(
    (snapshot: FileJobSnapshot) => {
      const current = jobRef.current;
      let next = snapshot;
      if (current?.id === snapshot.id) {
        // 启动回包、轮询和进度事件没有顺序保证。终态不可回退，已受理取消也不能撤销。
        if (isFileJobTerminal(current)) return;
        if (!isFileJobTerminal(snapshot)) {
          if (snapshot.done < current.done || (snapshot.status === "pending" && current.status !== "pending")) return;
          if (current.cancelRequested || current.status === "cancelling") {
            next = { ...snapshot, status: "cancelling", cancelRequested: true };
          }
        }
      } else {
        setJobCancelBusy(false);
      }
      jobPollMissesRef.current = 0;
      setJobTrackingLost(false);
      jobRef.current = next;
      setJob(next);
      settleJobOp(next);
    },
    [settleJobOp],
  );

  const requestJobCancel = useCallback(async () => {
    const current = jobRef.current;
    if (
      !current ||
      isFileJobTerminal(current) ||
      !current.cancelable ||
      current.cancelRequested ||
      current.status === "cancelling" ||
      jobCancelBusy
    ) {
      return;
    }
    setJobCancelBusy(true);
    try {
      const effective = await fsJobCancel(current.id);
      const latest = jobRef.current;
      if (latest?.id !== current.id || isFileJobTerminal(latest)) return;
      if (!effective) {
        showToast(t("fw.queue.cancelNotEffective"), { kind: "warning" });
      } else {
        applyJob({ ...latest, status: "cancelling", cancelRequested: true });
      }
    } catch (e) {
      const latest = jobRef.current;
      if (latest?.id === current.id && !isFileJobTerminal(latest)) {
        showToast(e instanceof Error ? e.message : String(e), { kind: "error" });
      }
    } finally {
      if (jobRef.current?.id === current.id) setJobCancelBusy(false);
    }
  }, [applyJob, jobCancelBusy, showToast, t]);


  // 任务进度事件：同一视图同时只跟一个任务，别的窗口/视图的事件不能覆盖当前在途任务。
  useEffect(() => {
    let alive = true;
    const unlisten = onRecycleJobProgress((snapshot) => {
      if (!alive) return;
      if (snapshot.kind !== "restore" && snapshot.kind !== "purge" && snapshot.kind !== "empty") return;
      const current = jobRef.current;
      if (current && current.id !== snapshot.id && !isFileJobTerminal(current)) return;
      applyJob(snapshot);
    });
    return () => {
      alive = false;
      void unlisten.then((fn) => (fn as () => void)?.());
    };
  }, [applyJob]);

  // 任务兜底轮询：pending/running/cancelling 都轮询，终态后立即停止。
  useEffect(() => {
    if (!job || isFileJobTerminal(job) || jobTrackingLost) return;
    let alive = true;
    let polling = false;
    const timer = setInterval(() => {
      if (polling) return;
      const atPoll = jobRef.current;
      if (atPoll?.id !== job.id || isFileJobTerminal(atPoll)) return;
      polling = true;
      void fsJobStatus(job.id)
        .then((next) => {
          if (!alive || next.id !== job.id || jobRef.current?.id !== job.id) return;
          if (atPoll !== jobRef.current && !isFileJobTerminal(next)) return;
          applyJob(next);
        })
        .catch((err) => {
          if (!alive || atPoll !== jobRef.current) return;
          // 只有后端明确 NotFound 才计入“任务不存在”；网络/服务抖动不算。
          const error = normalizeError(err);
          if (error.code === "NOT_FOUND" || error.category === "not_found") {
            jobPollMissesRef.current += 1;
            if (jobPollMissesRef.current >= 2) {
              setJobTrackingLost(true);
              showToast(t("fw.queue.jobLost"), { kind: "warning" });
            }
          } else {
            jobPollMissesRef.current = 0;
          }
        })
        .finally(() => {
          polling = false;
        });
    }, 700);
    return () => {
      alive = false;
      clearInterval(timer);
    };
  }, [applyJob, job?.id, job?.status, jobTrackingLost, showToast, t]);

  const submitJob = async (
    action: "recycle_restore" | "recycle_purge" | "recycle_empty",
    metadata: Record<string, string | number>,
    submit: (operationId: string) => Promise<FileJobSnapshot>,
  ) => {
    if (actionsBusy) return;
    setSubmitting(true);
    const op = startOperation("file", action, { component: "回收站", metadata });
    try {
      op.stage("job");
      const snapshot = await submit(op.id);
      jobOpRef.current = { id: snapshot.id, op };
      // 事件可早于启动回包。以同 ID 已收到的进度为准，不能重新变成排队中。
      const current = jobRef.current;
      if (current?.id === snapshot.id && (!isFileJobTerminal(snapshot) || isFileJobTerminal(current))) {
        settleJobOp(current);
      } else {
        applyJob(snapshot);
      }
    } catch (e) {
      op.fail(e);
      showToast(e instanceof Error ? e.message : String(e), { kind: "error" });
    } finally {
      setSubmitting(false);
    }
  };


  return {
    job,
    jobBusy,
    actionsBusy,
    inlineJobId,
    jobTrackingLost,
    jobCancelBusy,
    submitJob,
    requestJobCancel,
  };
}
