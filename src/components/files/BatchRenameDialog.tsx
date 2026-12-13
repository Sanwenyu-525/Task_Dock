//! 批量重命名对话框：实时预览 -> 非法名/重复/已存在目标拦截 -> 后端逐项执行。

import { useEffect, useMemo, useRef, useState } from "react";
import { AlertTriangle } from "lucide-react";
import { Dialog } from "../ui/Dialog";
import { useLocale } from "../../hooks/useLocale";
import { useUiStore } from "../../store/useUiStore";
import {
  buildBatchRenamePreview,
  DEFAULT_BATCH_RENAME_OPTIONS,
  type BatchRenameOptions,
} from "../../lib/filesWorkspace/batchRename";
import {
  fsBatchRenameJobStart,
  fsStat,
  isFileJobTerminal,
  type FileJobSnapshot,
  type FsOpReport,
} from "../../lib/bridge";
import { invalidateDirs } from "../../lib/filesWorkspace/dirCache";
import { parentOf } from "../../lib/filesWorkspace/pathUtils";
import { remainingSourcesAfterTransfer } from "../../lib/filesWorkspace/transfer";
import {
  cancelFileJob,
  finishFileJob,
  registerFileJob,
} from "../../lib/filesWorkspace/fileJobs";
import BatchRenameFields from "./BatchRenameFields";
import BatchRenamePreviewTable from "./BatchRenamePreviewTable";
import BatchRenameResult from "./BatchRenameResult";
import { startOperation } from "../../lib/diagnostics";
import { errorMessage } from "../../lib/errors";

export interface BatchRenameRequest {
  paneId: string;
  paths: string[];
}

interface Props {
  request: BatchRenameRequest | null;
  onClose: () => void;
}

export default function BatchRenameDialog({ request, onClose }: Props) {
  const { t } = useLocale();
  const showToast = useUiStore((s) => s.showToast);
  const [options, setOptions] = useState<BatchRenameOptions>(DEFAULT_BATCH_RENAME_OPTIONS);
  const [preflight, setPreflight] = useState<{
    request: BatchRenameRequest;
    paths: string[];
    options: BatchRenameOptions;
    existing: string[];
  } | null>(null);
  const [running, setRunning] = useState(false);
  const [result, setResult] = useState<FsOpReport | null>(null);
  /** 仍需处理的原始路径：只移除报告明确成功的项；取消/失败的项留在编辑列表。 */
  const [pendingPaths, setPendingPaths] = useState<string[]>([]);
  /** 本次实际提交的路径（展示「未处理」需要原始清单）。 */
  const [attemptedPaths, setAttemptedPaths] = useState<string[]>([]);
  const [job, setJob] = useState<FileJobSnapshot | null>(null);
  const [cancelBusy, setCancelBusy] = useState(false);
  const executionSeq = useRef(0);

  useEffect(() => {
    if (request) {
      setOptions(DEFAULT_BATCH_RENAME_OPTIONS);
      setPreflight(null);
      setRunning(false);
      setResult(null);
      setPendingPaths([...request.paths]);
      setAttemptedPaths([]);
      setJob(null);
      setCancelBusy(false);
    }
    return () => { executionSeq.current += 1; };
  }, [request]);

  // 旧方案的同名检查不能授权新方案。用本次输入快照绑定结果，渲染时即可拦住执行。
  const checked = preflight && preflight.request === request && preflight.options === options && preflight.paths === pendingPaths
    ? preflight.existing
    : null;
  const checking = request !== null && pendingPaths.length > 0 && checked === null;
  const basePreview = useMemo(
    () => (request ? buildBatchRenamePreview(pendingPaths, options, checked ?? []) : []),
    [request, pendingPaths, options, checked],
  );

  useEffect(() => {
    if (!request || pendingPaths.length === 0) return;
    let cancelled = false;
    const targets = buildBatchRenamePreview(pendingPaths, options, []).map((item) => item.target);
    const timer = window.setTimeout(() => {
      void (async () => {
        const found: string[] = [];
        try {
          for (let index = 0; index < targets.length && index < 500; index += 100) {
            const batch = targets.slice(index, index + 100);
            const stats = await fsStat(batch);
            for (const stat of stats) if (stat.exists) found.push(stat.path);
          }
        } catch {
          // 预检失败时保留已查到的冲突；未确认的目标仍由后端执行时重新校验。
        } finally {
          if (!cancelled) setPreflight({ request, paths: pendingPaths, options, existing: found });
        }
      })();
    }, 220);
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [request, pendingPaths, options]);

  if (!request) return null;

  const invalid = basePreview.filter((item) => item.status === "invalid");
  const conflicts = basePreview.filter((item) => item.status === "conflict");
  const unchanged = basePreview.filter((item) => item.status === "unchanged");
  const executable = basePreview.filter((item) => item.status === "ok");
  const blocked = checking || invalid.length > 0 || conflicts.length > 0 || pendingPaths.length > 500;
  const previewLimited = basePreview.slice(0, 200);

  const update = (patch: Partial<BatchRenameOptions>) => setOptions((prev) => ({ ...prev, ...patch }));

  const execute = async () => {
    if (blocked || !executable.length || running) return;
    const execution = ++executionSeq.current;
    setCancelBusy(false);
    const allPaths = [...pendingPaths];
    const targets = executable.map((item) => item.path);
    setAttemptedPaths(targets);
    setRunning(true);
    setResult(null);
    setJob(null);
    const op = startOperation("file", "workspace_batch_rename", {
      component: "文件工作区",
      metadata: { count: executable.length },
    });
    try {
      op.stage("job");
      // 后端 fsops 任务自带 2 个 worker 的真实并发约束；不再套只包 IPC 的前端槽。
      const initial = await fsBatchRenameJobStart(
        executable.map((item) => ({ path: item.path, newName: item.newName })),
        op.id,
      );
      registerFileJob(initial);
      setJob(initial);
      const { job: final, report } = await finishFileJob(initial.id);
      if (final) setJob(final);
      const dirs = [...new Set(executable.map((item) => parentOf(item.path) ?? "").filter(Boolean))];
      invalidateDirs(dirs);
      if (!final) {
        showToast(t("fw.queue.jobLost"), { kind: "warning" });
        return;
      }
      if (final.status === "cancelled" || final.status === "cancelling") {
        // 取消后只移除报告明确成功的项；未处理/失败项仍留在编辑列表。
        const remaining = remainingSourcesAfterTransfer(report, allPaths);
        if (report) setResult(report);
        setPendingPaths(remaining);
        showToast(t("fw.batch.cancelled", { ok: final.ok, remaining: remaining.length }), {
          kind: "warning",
        });
        return;
      }
      if (!report) {
        // 计数已确认但逐项结果不可读：不移除任何行，避免把未执行项当成成功。
        showToast(t("fw.batch.reportUnavailable", {
          ok: final.ok,
          failed: final.failed,
          skipped: final.skipped,
        }), { kind: "warning" });
        return;
      }
      setResult(report);
      // 无需改名的路径未提交，不能因为回执里没有它而把整批标为未完成。
      const remaining = remainingSourcesAfterTransfer(report, targets);
      const attempted = new Set(targets);
      const unconfirmed = new Set(remaining);
      setPendingPaths(allPaths.filter((path) => !attempted.has(path) || unconfirmed.has(path)));
      const incomplete = report.failed > 0 || report.partial > 0 || report.skipped > 0 || remaining.length > 0;
      showToast(
        t("fw.batch.result", { ok: report.ok, failed: report.failed, skipped: report.skipped }),
        { kind: incomplete ? "warning" : "success" },
      );
      if (!incomplete) onClose();
    } catch (e) {
      showToast(errorMessage(e), { kind: "error" });
    } finally {
      if (executionSeq.current === execution) {
        executionSeq.current += 1;
        setCancelBusy(false);
      }
      setRunning(false);
    }
  };

  const requestCancel = async () => {
    if (!job || isFileJobTerminal(job) || job.cancelRequested || cancelBusy) return;
    const execution = executionSeq.current;
    const jobId = job.id;
    setCancelBusy(true);
    try {
      const effective = await cancelFileJob(jobId);
      // 前一轮的回执可能晚于任务结束，不能修改或提示新一轮。
      if (executionSeq.current !== execution) return;
      if (!effective) {
        showToast(t("fw.queue.cancelNotEffective"), { kind: "warning" });
      } else {
        setJob((prev) => prev?.id === jobId ? { ...prev, cancelRequested: true } : prev);
      }
    } catch (e) {
      if (executionSeq.current === execution) showToast(errorMessage(e), { kind: "error" });
    } finally {
      if (executionSeq.current === execution) setCancelBusy(false);
    }
  };


  return (
    <Dialog
      open
      onClose={() => {
        if (!running) onClose();
      }}
      title={t("fw.batch.title", { count: pendingPaths.length })}
      size="lg"
      ariaLabel={t("fw.batch.title", { count: pendingPaths.length })}
      footer={
        <>
          {running && job && !isFileJobTerminal(job) && job.cancelable && !job.cancelRequested && (
            <button
              type="button"
              className="btn"
              disabled={cancelBusy}
              onClick={() => void requestCancel()}
            >
              {t("fw.batch.cancelJob")}
            </button>
          )}
          <button type="button" className="btn primary" disabled={blocked || running || executable.length === 0} onClick={() => void execute()}>
            {running ? t("fw.batch.running") : t("fw.batch.execute", { count: executable.length })}
          </button>
          <button type="button" className="btn" disabled={running} onClick={onClose}>
            {t("common.cancel")}
          </button>
        </>
      }
    >
      <BatchRenameFields options={options} onChange={update} />

      {(invalid.length > 0 || conflicts.length > 0) && (
        <div className="fw-batch-alert" role="alert">
          <AlertTriangle size={13} aria-hidden="true" />
          <span>
            {t("fw.batch.blocked", {
              invalid: invalid.length,
              conflicts: conflicts.length,
            })}
          </span>
        </div>
      )}

      <div className="fw-batch-summary" role="status">
        <span>{t("fw.batch.summary", { ready: executable.length, unchanged: unchanged.length })}</span>
        {checking && <span>{t("fw.batch.checking")}</span>}
      </div>

      {result && <BatchRenameResult result={result} attemptedPaths={attemptedPaths} />}

      <BatchRenamePreviewTable basePreview={basePreview} previewLimited={previewLimited} />
    </Dialog>
  );
}
