//! 应用内拖拽与外发文件的真实操作层：复制/移动任务、冲突决策、快速传输、
//! 粘贴来源解析、拖出系统、网络载荷落盘。
//! 只做「把意图变成后端任务」，布局与呈现仍由面板本身承担；外部来源恒为复制语义。

import { useCallback, useEffect} from "react";
import { useLocale } from "../../../hooks/useLocale";
import { errorMessage } from "../../../lib/errors";
import { startOperation } from "../../../lib/diagnostics";
import { showDeleteJobOutcome, showFileJobReceiptIssue, type FileJobReceiptPhase } from "../fsOpFeedback";
import {
  fsDragOut,
  fsDeleteJobStart,
} from "../../../lib/bridge";
import { finishFileJob, registerFileJob } from "../../../lib/filesWorkspace/fileJobs";
import { invalidateDirs } from "../../../lib/filesWorkspace/dirCache";
import { type SplitDirection } from "../../../lib/filesWorkspace/model";
import {
  cancelFwDrag,
  finishFwDrag,
  getFwDragState,
  isFwDragging,
  moveFwDrag,
  sameZone,
  resolveEffect,
  type FwDropZone,
} from "../../../lib/filesWorkspace/interactions";
import { useFilesWorkspaceStore } from "../../../store/useFilesWorkspaceStore";
import { useUiStore } from "../../../store/useUiStore";
import { parentOf } from "../../../lib/filesWorkspace/pathUtils";
import type { PickFolderResult } from "../../../lib/filesWorkspace/folderPicker";

import type { PanelDragExportDeps } from "./panelTransferTypes";

export function usePanelDragExport(deps: PanelDragExportDeps) {
  const store = useFilesWorkspaceStore;
  const { t } = useLocale();
  const showToast = useUiStore((s) => s.showToast);

  const { hoverZoneRef, setDropHint, requestTransfer, nativeDragOut } = deps;

  const recycleDroppedFiles = useCallback(
    (paths: string[]) => {
      const unique = [...new Set(paths.filter(Boolean))];
      if (!unique.length) return;
      void (async () => {
        const op = startOperation("file", "workspace_delete",{
          component: "文件工作区",
          metadata: { count: unique.length, permanent: false, via: "trash-drop" },
        });
        let phase: FileJobReceiptPhase = "before";
        const affectedDirs = [...new Set(unique.map((path) => parentOf(path) ?? "").filter(Boolean))];
        const refreshAffected = () => invalidateDirs(affectedDirs);
        try {
          op.stage("job");
          phase = "start";
          const job = await fsDeleteJobStart(unique, false, op.id);
          phase = "finish";
          registerFileJob(job);
          const { job: final, report } = await finishFileJob(job.id);
          phase = "settled";
          if (!final) {
            showFileJobReceiptIssue({ phase: "finish", refresh: refreshAffected, t, showToast });
            op.fail({ code: "FS_OP_JOB_UNCONFIRMED", message: t("fw.queue.outcomeUnconfirmed") },
              { stage: "job", severity: "WARN" });
            return;
          }
          refreshAffected();
          const { outcome, succeeded } = showDeleteJobOutcome({
            effect: "deleteRecycle",
            job: final,
            report,
            requestedPaths: unique,
            t,
            showToast,
          });
          // 垃圾桶与右键/键盘同一收尾：取消、部分失败、报告缺失都保留失败项选择。
          store.getState().removePathsFromSelections(succeeded);
          if (outcome === "ok") op.success({ metadata: { total: job.total } });
          else {
            op.fail(
              {
                code: final?.failures[0]?.code ?? "FS_OP_CANCELLED",
                message: t("fw.queue.unfinished"),
              },
              { stage: "job", severity: "WARN" },
            );
          }
        } catch (e) {
          showFileJobReceiptIssue({ phase, cause: e, refresh: refreshAffected, t, showToast });
          op.fail(e,{ stage: "job", severity: "ERROR" });
        }
      })();
    },
    [showToast, store, t],
  );



  useEffect(() => {
    const clearHints = () => {
      hoverZoneRef.current = null;
      setDropHint(null);
    };
    const onMove = (e: PointerEvent) => {
      // WebView2 在松开左键前保留鼠标捕获，pointerleave 可能来得太晚。
      if (e.clientX < 0 || e.clientY < 0 || e.clientX >= window.innerWidth || e.clientY >= window.innerHeight) {
        startNativeDragOut(e);
        return;
      }
      // 协调器唯一坐标入口（P0：旧实现坐标只在拖拽起点写入，hover 永远冻结）。
      moveFwDrag(e.clientX, e.clientY, e);
    };
    const onUp = () => {
      if (!isFwDragging()) return;
      const st = getFwDragState();
      const zone = st.hover;
      const payload = st.payload;
      finishFwDrag();
      clearHints();
      if (!zone || !payload) return;
      const s = store.getState();
      if (payload.kind === "pane") {
        // 布局编辑模式：区域交换就是两个叶节点换位置——不新建窗格、不搬标签、
        // 不触发任何文件系统操作（标签仍属于原窗格 ID，导航状态原样保留）。
        if (zone.type === "pane-swap" && zone.paneId !== payload.fromPaneId) {
          if (s.swapPanes(payload.fromPaneId, zone.paneId)) {
            showToast(t("fw.drag.swapped"),{ kind: "success" });
          }
        }
        return;
      }
      if (payload.kind === "tabs") {
        if (zone.type === "edge") {
          // 四方向分栏：左/上 = 前侧插入（树顺序必须与视觉一致，P0）。
          const direction: SplitDirection = zone.edge === "left" || zone.edge === "right" ? "horizontal" : "vertical";
          const side = zone.edge === "left" || zone.edge === "top" ? "before" : "after";
          if (!s.extractTabToPane(payload.tabIds[0], payload.fromPaneId, zone.paneId, direction, side)) {
            showToast(t("fw.drag.failed"),{ kind: "warning" });
          }
        } else if (zone.type === "center") {
          if (zone.paneId === payload.fromPaneId) return;
          s.moveTabToPane(payload.tabIds[0], payload.fromPaneId, zone.paneId);
        } else if (zone.type === "tabbar") {
          if (zone.paneId === payload.fromPaneId) {
            const tabs = s.panes[payload.fromPaneId]?.tabs ?? [];
            const curIdx = tabs.findIndex((x) => x.tabId === payload.tabIds[0]);
            let to = zone.index;
            if (curIdx >= 0 && to > curIdx) to -= 1;
            if (curIdx >= 0 && to !== curIdx) s.reorderTab(payload.fromPaneId, curIdx, to);
          } else {
            s.moveTabToPane(payload.tabIds[0], payload.fromPaneId, zone.paneId, zone.index);
          }
        }
        return;
      }
      // files：垃圾桶只接受文件拖拽，直接走回收站删除任务，不进入目录复制/移动。
      if (zone.type === "trash") {
        recycleDroppedFiles(payload.paths);
        return;
      }
      // files：center 自带 dir（组件层已按最新坐标解析）。
      const targetDir =
        zone.type === "folder"
          ? zone.path
          : zone.type === "center"
            ? zone.dir
            : null;
      if (!targetDir) return;
      const effect = resolveEffect(payload, targetDir, st.modifiers);
      void requestTransfer(payload.paths, targetDir, effect === "copy" ? "copy" : "move");
    };
    // 取消通道：Escape / pointercancel / 窗口失焦 / 卸载。
    // 取消绝不执行文件操作（P0：防误移动）。
    const onCancel = () => {
      if (!isFwDragging()) return;
      cancelFwDrag();
      clearHints();
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape" && isFwDragging()) {
        e.preventDefault();
        // 拖拽取消必须先消费 Escape：主键盘处理器还在同一 window 上监听，
        // 否则会继续执行「Escape 清空选择」，把取消拖拽误当成取消选择。
        e.stopImmediatePropagation();
        onCancel();
        return;
      }
      // 按住不动按 Ctrl/Shift 也要即时刷新效果（Explorer 语义）。
      if (isFwDragging() && (e.key === "Control" || e.key === "Shift")) {
        moveFwDrag(undefined, undefined, e);
      }
    };
    const onKeyUp = (e: KeyboardEvent) => {
      if (isFwDragging() && (e.key === "Control" || e.key === "Shift")) {
        moveFwDrag(undefined, undefined, e);
      }
    };
    const startNativeDragOut = (e: PointerEvent) => {
      if (!isFwDragging()) return;
      const { payload } = getFwDragState();
      onCancel();
      if (payload?.kind !== "files" || e.pointerType !== "mouse" || !(e.buttons & 1) || nativeDragOut.current) return;
      nativeDragOut.current = true;
      void fsDragOut(payload.paths)
        .catch((error) => showToast(errorMessage(error),{ kind: "error" }))
        .finally(() => { nativeDragOut.current = false; });
    };
    const onLeaveDoc = (e: PointerEvent) => {
      if (!e.relatedTarget) startNativeDragOut(e);
    };
    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", onUp);
    window.addEventListener("pointercancel", onCancel);
    window.addEventListener("blur", onCancel);
    window.addEventListener("keydown", onKey);
    window.addEventListener("keyup", onKeyUp);
    document.addEventListener("pointerleave", onLeaveDoc);
    return () => {
      if (isFwDragging()) cancelFwDrag();
      clearHints();
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onUp);
      window.removeEventListener("pointercancel", onCancel);
      window.removeEventListener("blur", onCancel);
      window.removeEventListener("keydown", onKey);
      window.removeEventListener("keyup", onKeyUp);
      document.removeEventListener("pointerleave", onLeaveDoc);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [recycleDroppedFiles, requestTransfer, store]);

  // hover zone 上报（来自各 Pane）：仅变化时 setState（拖拽中每帧 emit 不再牵动整树）。
  const onHoverZone = useCallback((zone: FwDropZone | null) => {
    if (sameZone(zone, hoverZoneRef.current)) return;
    hoverZoneRef.current = zone;
    setDropHint(zone);
  }, []);

  /** 目录校验失败 → 同一份可读文案（对话框行内与 toast 共用，R2 增加分类原因）。 */
  const pickFailureText = useCallback((result: Extract<PickFolderResult,{ status: "invalid" }>): string => {
    switch (result.reason) {
      case "notFound":
        return t("fw.pick.notFound",{ path: result.path });
      case "notDir":
        return t("fw.pick.notDir",{ path: result.path });
      case "denied":
        return t("fw.pick.denied",{ path: result.path });
      case "unreachable":
        return t("fw.pick.unreachable",{ path: result.path });
      case "invalid":
        return t("fw.pick.invalidPath",{ path: result.path });
      default:
        return t("fw.pick.unreadable",{ path: result.path, error: result.message ?? "" });
    }
  }, [t]);

  return {
    recycleDroppedFiles,
    onHoverZone,
    pickFailureText,
  };
}
