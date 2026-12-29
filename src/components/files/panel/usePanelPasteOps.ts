//! 应用内拖拽与外发文件的真实操作层：复制/移动任务、冲突决策、快速传输、
//! 粘贴来源解析、拖出系统、网络载荷落盘。
//! 只做「把意图变成后端任务」，布局与呈现仍由面板本身承担；外部来源恒为复制语义。

import { useCallback, useEffect, useRef } from "react";
import { useLocale } from "../../../hooks/useLocale";
import { errorMessage } from "../../../lib/errors";
import { isLogged, startOperation} from "../../../lib/diagnostics";
import { showDeleteJobOutcome } from "../fsOpFeedback";
import {
  fsDeleteVerifiedDuplicates,
  fsStat,
  type VerifiedDuplicateDeleteGroup,
} from "../../../lib/bridge";
import { claimCutPaste, resolveClipboardPasteSource, type CutPasteLease } from "../../../lib/filesWorkspace/clipboardPaste";
import { finishFileJob, registerFileJob } from "../../../lib/filesWorkspace/fileJobs";
import { FW_EVENT } from "../../../lib/filesWorkspace/events";
import { invalidateDirs } from "../../../lib/filesWorkspace/dirCache";
import { hasPane} from "../../../lib/filesWorkspace/model";
import { getFwClipboard } from "../../../lib/filesWorkspace/interactions";
import { useFilesWorkspaceStore } from "../../../store/useFilesWorkspaceStore";
import { useUiStore } from "../../../store/useUiStore";
import { parentOf, basename,  samePath } from "../../../lib/filesWorkspace/pathUtils";
import {
  pickAutomaticTarget,
  type TransferEffect,
} from "../../../lib/filesWorkspace/transfer";
import type { DuplicateDeleteOutcome } from "../DuplicateFinderDialog";

import type { PanelPasteOpsDeps } from "./panelTransferTypes";

export function usePanelPasteOps(deps: PanelPasteOpsDeps) {
  const store = useFilesWorkspaceStore;
  const { t } = useLocale();
  const showToast = useUiStore((s) => s.showToast);

  const { pageActive, hydrated, paneTargets, requestTransfer, previewSelectionRef, setTransferPicker, fileActionContextEpoch, lastTransferTargetRef, dropPaneEpochs } = deps;

  const pendingCutLease = useRef<CutPasteLease | null>(null);
  // 卸载/切换页面只放弃未提交意图；已接受和结果未知的剪切不能因视图变化重放。
  useEffect(() => () => pendingCutLease.current?.abandon(), [pageActive, hydrated]);

  const resolvePasteSource = useCallback(
    async (targetDir: string, validateContext?: () => boolean): Promise<boolean> => {
      if (!targetDir || (validateContext && !validateContext())) return false;
      // 来源判定共享内核（系统剪贴板读取/归一 + 内部剪贴板优先级），与胶囊粘贴同一份实现。
      // 先占原剪切意图，再异步判定系统来源：同一批次不能因后发剪贴板读取先返回而抢走原目标。
      // 系统新文件若胜出仍可独立复制，立即放弃本次尚未提交的内部占用。
      const captured = getFwClipboard();
      const context = () => !validateContext || validateContext();
      const reservation = captured?.mode === "cut"
        ? claimCutPaste({ kind: "internal", ...captured }, context)
        : null;
      const reservedLease = reservation?.kind === "claimed" ? reservation.lease : undefined;
      if (reservedLease) pendingCutLease.current = reservedLease;
      const source = await resolveClipboardPasteSource();
      if (!context() || !source) { reservedLease?.abandon(); return false; }
      if (source.kind === "system") {
        reservedLease?.abandon();
        await requestTransfer(source.files, targetDir, "copy", undefined, validateContext);
        return true;
      }
      const clip = source;
      if (clip.mode === "copy") {
        reservedLease?.abandon();
        await requestTransfer(clip.paths, targetDir, "copy", undefined, validateContext);
        return true;
      }
      if (captured?.paths !== clip.paths) reservedLease?.abandon();
      const claim = captured?.paths === clip.paths && reservation
        ? reservation : claimCutPaste(clip, context);
      if (claim.kind !== "claimed") {
        if (claim.kind !== "stale") showToast(t(claim.kind === "busy" ? "fw.paste.cutBusy" : "fw.paste.cutUnconfirmed"),
          { kind: "warning" });
        return true;
      }
      const lease = claim.lease;
      pendingCutLease.current = lease;
      try {
        await requestTransfer(clip.paths, targetDir, "move", undefined, lease.canProceed, lease);
      } catch (error) {
        lease.abandon(); // 仅能释放尚未提交；提交后的异常保守锁住原批次。
        throw error;
      }
      return true;
    },
    [requestTransfer, showToast, t],
  );

  /**
   * Ctrl+V 粘贴目标（FW-FILE-003 扩展）：恰好选中一个文件夹 → 该文件夹完整路径；
   * 否则当前标签目录。不从未知多选推测目标。
   */
  const pasteTargetDir = useCallback(
    async (paneId: string, tabPath: string, selection: readonly string[]): Promise<string | null> => {
      if (selection.length === 1) {
        const path = selection[0];
        const snapshot = previewSelectionRef.current;
        const expectedDirectory = snapshot?.paneId === paneId && samePath(snapshot.dir, tabPath) &&
          snapshot.entries.some((entry) => entry.name === basename(path) && entry.kind === "dir");
        const [stat] = await fsStat([path]).catch(() => []);
        // 失效/不可读的选中项不能当成普通文件，尤其不能把剪切改投父目录。
        if (!stat?.exists || (expectedDirectory && stat.kind !== "dir")) return null;
        if (stat.kind === "dir") return path;
      }
      return tabPath;
    },
    [],
  );

  const openTransferPicker = useCallback((pending: { effect: TransferEffect; paths: string[]; sourcePaneId: string }) => {
    setTransferPicker({ ...pending, epoch: fileActionContextEpoch.current });
  }, []);

  // 窗格空白/文件夹「粘贴」只派发目标目录；来源决策、执行、进度与剪切板收尾
  // 统一留在面板，不让 FilePane 维护第二套复制/移动 IPC 流程。
  useEffect(() => {
    const onTransferTo = (e: Event) => {
      const detail = (e as CustomEvent<{ targetDir?: string }>).detail;
      if (!pageActive || !hydrated || !detail?.targetDir) return;
      const epoch = fileActionContextEpoch.current;
      void resolvePasteSource(detail.targetDir, () => fileActionContextEpoch.current === epoch);
    };
    window.addEventListener(FW_EVENT.transferTo, onTransferTo);
    return () => window.removeEventListener(FW_EVENT.transferTo, onTransferTo);
  }, [hydrated, pageActive, resolvePasteSource]);

  const revealSearchHit = useCallback(
    (paneId: string, dirPath: string, filePath: string) => {
      const s = store.getState();
      // 项目/收藏来源不是真实窗格：定位时落到当前活动窗格，绝不新建窗格或伪造 ID。
      const targetPaneId = hasPane(s.tree, paneId) ? paneId : s.activePaneId;
      s.setActivePane(targetPaneId);
      const opened = s.openInPane(targetPaneId, dirPath, "replace");
      if (opened) s.setSelection(targetPaneId, [filePath]);
      else showToast(t("fw.search.revealFailed"),{ kind: "error" });
    },
    [showToast, store, t],
  );

  /** 重复文件对话框的删除出口：只在服务端重新哈希通过后走回收站。 */
  const deleteDuplicatePaths = useCallback(
    async (groups: VerifiedDuplicateDeleteGroup[]): Promise<DuplicateDeleteOutcome> => {
      const paths = groups.flatMap((group) => group.deletePaths);
      if (!paths.length) return { ok: 0, failed: 0, failedPaths: [] };
      const dirs = [...new Set(paths.map((path) => parentOf(path)).filter(Boolean))] as string[];
      const op = startOperation("file", "workspace_delete_duplicates",{
        component: "文件工作区",
        metadata: { groups: groups.length, count: paths.length },
      });
      try {
        op.stage("ipc");
        // 后端是标准 fsops 任务：唯一权威状态与逐项报告都来自 JobRegistry。
        // 不再写本地队列（否则同一任务会在任务条重复出现），也不再套前端并发槽。
        const snapshot = await fsDeleteVerifiedDuplicates(groups, op.id);
        registerFileJob(snapshot);
        const { job, report } = await finishFileJob(snapshot.id);
        invalidateDirs(dirs);
        // 与右键/键盘/垃圾桶同一结果语义：成功判定、失败原因与剩余项口径一致。
        const { outcome, succeeded } = showDeleteJobOutcome({
          effect: "deleteRecycle",
          job,
          report,
          requestedPaths: paths,
          t,
          showToast,
        });
        const failedPaths = paths.filter((path) => !succeeded.includes(path));
        if (outcome === "ok") op.success({ metadata: { total: snapshot.total } });
        else {
          op.fail(
            {
              code: job?.failures[0]?.code ?? "FS_OP_CANCELLED",
              message: t("fw.queue.unfinished"),
            },
            { stage: "job", severity: "WARN" },
          );
        }
        return { ok: succeeded.length, failed: failedPaths.length, failedPaths };
      } catch (e) {
        if (!isLogged(e as object)) op.fail(e,{ stage: "ipc" });
        showToast(errorMessage(e),{ kind: "error" });
        return { ok: 0, failed: paths.length, failedPaths: paths };
      }
    },
    [showToast, t],
  );

  /** F5/F6 与快速按钮共用：两窗格直接另一个；多窗格优先上次目标；否则弹选择器。 */
  const quickTransfer = useCallback(
    (effect: TransferEffect) => {
      const s = store.getState();
      const paneId = s.activePaneId;
      const selection = s.selection[paneId]?.paths ?? [];
      if (!selection.length) {
        showToast(t("fw.quick.noSelection"),{ kind: "info" });
        return;
      }
      const targets = paneTargets.filter((target) => target.paneId !== paneId);
      if (!targets.length) {
        showToast(t("fw.quick.noTarget"),{ kind: "info" });
        return;
      }
      const decided = pickAutomaticTarget({
        sourcePaneId: paneId,
        paneIds: targets.map((target) => target.paneId),
        lastTargetPaneId: lastTransferTargetRef.current,
      });
      if (decided.needsPicker || !decided.paneId) {
        openTransferPicker({ effect, paths: [...selection], sourcePaneId: paneId });
        return;
      }
      const target = targets.find((item) => item.paneId === decided.paneId);
      if (!target) {
        openTransferPicker({ effect, paths: [...selection], sourcePaneId: paneId });
        return;
      }
      const epoch = fileActionContextEpoch.current;
      const targetEpoch = dropPaneEpochs.current.get(target.paneId);
      const targetTabId = s.panes[target.paneId]?.activeTabId;
      const isCurrent = () => {
        const pane = store.getState().panes[target.paneId];
        const tab = pane?.tabs.find((item) => item.tabId === pane.activeTabId);
        return fileActionContextEpoch.current === epoch &&
          dropPaneEpochs.current.get(target.paneId) === targetEpoch &&
          Boolean(tab && tab.tabId === targetTabId && samePath(tab.path, target.dir));
      };
      if (!isCurrent()) return;
      lastTransferTargetRef.current = target.paneId;
      void requestTransfer(selection, target.dir, effect, undefined, isCurrent);
    },
    [openTransferPicker, paneTargets, requestTransfer, showToast, store, t],
  );

  /** 垃圾桶落点：与右键/工具栏删除同一任务服务，语义固定为「移入回收站」。 */

  return {
    resolvePasteSource,
    pasteTargetDir,
    quickTransfer,
    openTransferPicker,
    revealSearchHit,
    deleteDuplicatePaths,
  };
}
