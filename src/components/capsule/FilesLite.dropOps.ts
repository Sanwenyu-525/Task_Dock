//! 胶囊文件面板拖入后的落盘操作：复制任务、网页图片/文件下载、暂存载荷提交。
//!
//! 只负责「把一次拖入变成后端任务并统一反馈结果」；命中、预演与冲突确认由
//! `FilesLite.useDrop.ts` 编排。命令、任务收尾与 Toast 文案与完整文件工作区一致
//! （`usePanelTransfer.ts`）：外部来源恒复制、同名由后端按决策执行、不写 store/设置。

import { useCallback } from "react";
import { useLocale } from "../../hooks/useLocale";
import { useUiStore } from "../../store/useUiStore";
import {
  dragPayloadCommitFolder,
  fsCopyJobStart,
  shelfDownloadFileToFolder,
  shelfDownloadImageToFolder,
  type FsOpReport,
} from "../../lib/bridge";
import type { FsTransferDecision } from "../../lib/contracts/models/file-workspace";
import { isLogged, startTracedOperation } from "../../lib/diagnostics";
import { errorMessage } from "../../lib/errors";
import { discardOperation } from "../../lib/fileDrop";
import { finishFileJob, registerFileJob } from "../../lib/filesWorkspace/fileJobs";
import { showFileJobOutcome, showFsOpOutcome } from "../files/fsOpFeedback";

export interface FilesDropOpsArgs {
  /** 发起时的视图键是否仍是当前目录视图。 */
  contextValid: (capturedKey: string) => boolean;
  /** 有 ok 项落地后刷新/进入目标目录（上下文已变时由调用方忽略）。 */
  afterSaved: (targetDir: string, capturedKey: string) => void;
  setBusy: (value: boolean) => void;
  setStatus: (value: string | null) => void;
}

export function useFilesDropOps({
  contextValid,
  afterSaved,
  setBusy,
  setStatus,
}: FilesDropOpsArgs) {
  const { t } = useLocale();
  const showToast = useUiStore((s) => s.showToast);

  const executeCopy = useCallback(
    async (
      paths: string[],
      targetDir: string,
      decisions: FsTransferDecision[] | undefined,
      capturedKey: string,
    ): Promise<FsOpReport | null> => {
      if (!contextValid(capturedKey)) {
        showToast(t("fw.menu.transferContextChanged"), { kind: "warning" });
        return null;
      }
      setBusy(true);
      setStatus(t("capsule.files.dropCopying", { count: paths.length }));
      const { operation: op, traceId } = startTracedOperation("file", "workspace_copy", {
        component: "文件工作区",
        metadata: { count: paths.length },
      });
      try {
        op.stage("job");
        const initial = decisions
          ? await fsCopyJobStart(paths, targetDir, "rename", op.id, traceId, decisions)
          : await fsCopyJobStart(paths, targetDir, "rename", op.id, traceId);
        if (initial.status === "failed") {
          op.fail(
            {
              code: initial.failures[0]?.code ?? "FS_OP_JOB_FAILED",
              message: initial.message ?? undefined,
            },
            { stage: "job", metadata: { total: initial.total, failed: initial.failed } },
          );
        } else if (initial.status === "cancelled" || initial.status === "cancelling") {
          op.cancel(initial.message ?? undefined);
        }
        registerFileJob(initial);
        const { job: final, report } = await finishFileJob(initial.id);
        if (!final) {
          showFileJobOutcome({ effect: "copy", job: null, t, showToast });
          return null;
        }
        if (final.status === "cancelled" || final.status === "cancelling") {
          showFileJobOutcome({ effect: "copy", job: final, t, showToast });
          return report;
        }
        if (report) {
          showFsOpOutcome({ effect: "copy", report, t, showToast });
          if (report.ok > 0) afterSaved(targetDir, capturedKey);
          return report;
        }
        showToast(
          t("fw.queue.reportUnavailable", {
            ok: final.ok,
            failed: final.failed,
            skipped: final.skipped,
            remaining: Math.max(0, final.total - final.done),
          }),
          { kind: "warning" },
        );
        return null;
      } catch (e) {
        if (!isLogged(e as object)) op.fail(e, { stage: "ipc" });
        showToast(errorMessage(e), { kind: "error" });
        return null;
      } finally {
        setBusy(false);
        setStatus(null);
      }
    },
    [afterSaved, contextValid, setBusy, setStatus, showToast, t],
  );

  const saveRemote = useCallback(
    async (
      targetDir: string,
      url: string,
      kind: "image" | "file",
      capturedKey: string,
    ): Promise<void> => {
      if (!contextValid(capturedKey)) {
        showToast(t("fw.menu.transferContextChanged"), { kind: "warning" });
        return;
      }
      setBusy(true);
      setStatus(t(kind === "image" ? "fw.flash.imageSaving" : "fw.flash.fileSaving"));
      try {
        const report =
          kind === "image"
            ? await shelfDownloadImageToFolder(targetDir, url)
            : await shelfDownloadFileToFolder(targetDir, url);
        if (report.success > 0) {
          showToast(t(kind === "image" ? "fw.flash.imageSaved" : "fw.flash.fileSaved"), {
            kind: "success",
          });
          afterSaved(targetDir, capturedKey);
          return;
        }
        const failed = report.entries?.find((e) => e.status !== "ok");
        if (failed?.reason) {
          showToast(t("fw.error.payloadDropFailed", { message: failed.reason }), {
            kind: "error",
          });
        }
      } catch (e) {
        showToast(
          t(kind === "image" ? "fw.error.imageSaveFailed" : "fw.error.fileSaveFailed", {
            message: errorMessage(e),
          }),
          { kind: "error" },
        );
      } finally {
        setBusy(false);
        setStatus(null);
      }
    },
    [afterSaved, contextValid, setBusy, setStatus, showToast, t],
  );

  const commitPayload = useCallback(
    async (
      targetDir: string,
      operationId: string,
      stagingSkipped: number,
      capturedKey: string,
    ): Promise<void> => {
      if (!contextValid(capturedKey)) {
        void discardOperation(operationId, "capsule-files-context-changed");
        showToast(t("fw.menu.transferContextChanged"), { kind: "warning" });
        return;
      }
      setBusy(true);
      setStatus(t("capsule.files.dropWriting"));
      try {
        const report = await dragPayloadCommitFolder(operationId, targetDir);
        if (report.success > 0) afterSaved(targetDir, capturedKey);
        if (stagingSkipped > 0) {
          showToast(
            t("fw.report.dragStagingPartial", {
              count: report.success,
              stagingSkipped,
              failed: report.failed,
              partial: report.partial,
              skipped: report.skipped,
            }),
            { kind: "warning" },
          );
          return;
        }
        if (report.success > 0) {
          showToast(t("fw.flash.payloadSaved", { count: report.success }), { kind: "success" });
        }
        if (report.failed > 0 || report.partial > 0) {
          const failed = report.entries?.find((e) => e.status !== "ok");
          showToast(
            failed?.reason
              ? t("fw.error.payloadDropFailed", { message: failed.reason })
              : t("fw.error.payloadDropFailedCount", {
                  count: report.failed + report.partial,
                }),
            { kind: "error" },
          );
        } else if (report.success === 0 && report.skipped > 0) {
          showToast(t("fw.report.withSkipped", { count: 0, skipped: report.skipped }), {
            kind: "info",
          });
        }
      } catch (e) {
        showToast(t("fw.error.payloadDropFailed", { message: errorMessage(e) }), {
          kind: "error",
        });
      } finally {
        setBusy(false);
        setStatus(null);
      }
    },
    [afterSaved, contextValid, setBusy, setStatus, showToast, t],
  );

  return { executeCopy, saveRemote, commitPayload };
}
