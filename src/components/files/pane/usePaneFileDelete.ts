import { useCallback, useEffect } from "react";
import { isLogged, startOperation } from "../../../lib/diagnostics";
import { FW_EVENT, type FwEventDetailMap } from "../../../lib/filesWorkspace/events";
import { finishFileJob, registerFileJob } from "../../../lib/filesWorkspace/fileJobs";
import { parentOf, samePath } from "../../../lib/filesWorkspace/pathUtils";
import { useFilesWorkspaceStore } from "../../../store/useFilesWorkspaceStore";
import { useUiStore } from "../../../store/useUiStore";
import { fsDeleteJobStart } from "../../../lib/bridge";
import type { UseLocaleResult } from "../../../hooks/useLocale";
import { showDeleteJobOutcome, showFileJobReceiptIssue, type FileJobReceiptPhase } from "../fsOpFeedback";
import { useUndoFileDelete } from "../useUndoFileDelete";
import type { PendingOp } from "./paneTypes";

type ShowToast = ReturnType<typeof useUiStore.getState>["showToast"];

type UsePaneFileDeleteArgs = {
  paneId: string;
  dirPath: string;
  tabId: string | null;
  projectIdentity: string;
  pageActive: boolean;
  layoutEditMode: boolean;
  t: UseLocaleResult["t"];
  showToast: ShowToast;
  setDialog: (value: PendingOp | null | ((prev: PendingOp | null) => PendingOp | null)) => void;
};

/**
 * 删除链路：确认入口、跨窗格请求接线、作用域失效即关闭确认、执行与撤销登记。
 *
 * 删除任务必须等终态并读逐项报告：没有报告就无法确认哪些路径真的成功，因此绝不按
 * “任务结束”清空整个选择集合，只移除报告明确成功且仍属于原请求的路径。
 */
export function usePaneFileDelete({
  paneId,
  dirPath,
  tabId,
  projectIdentity,
  pageActive,
  layoutEditMode,
  t,
  showToast,
  setDialog,
}: UsePaneFileDeleteArgs) {
  const store = useFilesWorkspaceStore;

  const refreshBoth = useCallback((targets: string[]) => {
    useFilesWorkspaceStore.getState().notifyDirsChanged(targets);
  }, []);

  const deleteScope = JSON.stringify([store.getState().stateKey, projectIdentity, paneId, tabId, dirPath]);
  const { remember: rememberUndoDelete, canUndo: canUndoDelete, undo: undoDelete } = useUndoFileDelete(
    paneId, deleteScope, pageActive && !layoutEditMode, refreshBoth,
  );

  const requestDelete = useCallback((paths: string[], permanent: boolean, preview?: PendingOp["deletePreview"]) => {
    if (!paths.length || !pageActive || layoutEditMode || !dirPath || (preview && !samePath(preview.dir, dirPath))) {
      return false;
    }
    setDialog({ kind: "delete", paths: [...paths], permanent, deleteScope, deletePreview: preview });
    return true;
  }, [pageActive, layoutEditMode, dirPath, deleteScope, setDialog]);
  useEffect(() => {
    if (!pageActive || layoutEditMode) return;
    const onRequest = (event: Event) => {
      const detail = (event as CustomEvent<FwEventDetailMap["requestDelete"]>).detail;
      if (detail?.paneId !== paneId || store.getState().activePaneId !== paneId) return;
      if (requestDelete(detail.paths, detail.permanent, detail.preview)) event.preventDefault();
    };
    window.addEventListener(FW_EVENT.requestDelete, onRequest);
    return () => window.removeEventListener(FW_EVENT.requestDelete, onRequest);
  }, [pageActive, layoutEditMode, paneId, requestDelete, store]);
  useEffect(() => {
    setDialog((value) => value?.kind === "delete" && (value.deleteScope !== deleteScope || !pageActive || layoutEditMode)
      ? null : value);
  }, [deleteScope, pageActive, layoutEditMode, setDialog]);

  const doDelete = useCallback(
    async (paths: string[], permanent: boolean) => {
      const op = startOperation("file", "workspace_delete", {
        component: "文件工作区",
        metadata: { count: paths.length },
      });
      let phase: FileJobReceiptPhase = "before";
      const affectedDirs = [...new Set(paths.map((p) => parentOf(p) ?? "").filter(Boolean))];
      const refreshAffected = () => refreshBoth(affectedDirs);
      try {
        op.stage("job");
        // 删除走统一任务服务：IPC 立即返回任务快照，进度/取消由
        // `OperationQueueBar` 展示；这里等待终态只为刷新缓存与给出一句结果。
        phase = "start";
        const job = await fsDeleteJobStart(paths, permanent, op.id);
        phase = "finish";
        registerFileJob(job);
        // 删除任务必须等终态并读取逐项报告：没有报告就无法确认哪些路径真的成功，
        // 因而绝不按「任务结束」清空整个选择集合。
        const { job: final, report } = await finishFileJob(job.id);
        phase = "settled";
        if (!final) {
          showFileJobReceiptIssue({ phase: "finish", refresh: refreshAffected, t, showToast });
          op.fail({ code: "FS_OP_JOB_UNCONFIRMED", message: t("fw.queue.outcomeUnconfirmed") },
            { stage: "job", severity: "WARN" });
          return [];
        }
        refreshAffected();
        const { outcome, succeeded } = showDeleteJobOutcome({
          effect: permanent ? "deletePermanent" : "deleteRecycle",
          job: final,
          report,
          requestedPaths: paths,
          t,
          showToast,
        });
        // 三个删除入口共用同一规则：只移除报告明确成功、且仍属于原请求的路径。
        store.getState().removePathsFromSelections(succeeded);
        if (!permanent && succeeded.length > 0) {
          const directories = [...new Set(succeeded.map((path) => parentOf(path) ?? ""))].filter(Boolean);
          if (directories.some((directory) => samePath(directory, dirPath))) rememberUndoDelete(final, directories);
        }
        if (outcome === "ok") {
          op.success({ metadata: { total: job.total } });
        } else {
          op.fail(
            { code: final?.failures[0]?.code ?? "FS_OP_CANCELLED", message: t("fw.queue.unfinished") },
            { stage: "job", severity: "WARN" },
          );
        }
        return succeeded;
      } catch (e) {
        if (!isLogged(e as object)) op.fail(e, { stage: "ipc" });
        showFileJobReceiptIssue({ phase, cause: e, refresh: refreshAffected, t, showToast });
        return [];
      }
    },
    [dirPath, refreshBoth, rememberUndoDelete, showToast, store, t],
  );

  return { refreshBoth, deleteScope, requestDelete, doDelete, rememberUndoDelete, canUndoDelete, undoDelete };
}
