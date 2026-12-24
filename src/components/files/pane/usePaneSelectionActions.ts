import { useEffect } from "react";
import {
  fsStat,
  shelfAddPaths,
  type FsEntry,
  type FsStat,
} from "../../../lib/bridge";
import { errorMessage } from "../../../lib/errors";
import { FW_EVENT } from "../../../lib/filesWorkspace/events";
import { setFwClipboard } from "../../../lib/filesWorkspace/interactions";
import { samePath } from "../../../lib/filesWorkspace/pathUtils";
import type { UseLocaleResult } from "../../../hooks/useLocale";
import { useUiStore } from "../../../store/useUiStore";
import { copyBrowseText, runBrowseSystemAction } from "../browse/useBrowseActions";
import type { FileMenuSource, FileMenuTransferTarget } from "../fileContextMenu";

type ShowToast = ReturnType<typeof useUiStore.getState>["showToast"];

type UsePaneSelectionActionsArgs = {
  paneId: string;
  dirPath: string;
  selectedPaths: string[];
  selectedEntries: FsEntry[];
  visibleEntries: readonly FsEntry[];
  onEntryActivate: (entry: FsEntry) => void;
  requestDelete: (paths: string[], permanent: boolean) => unknown;
  t: UseLocaleResult["t"];
  showToast: ShowToast;
  propsRequestRef: { current: number };
  setPropsData: (stat: FsStat | null) => void;
};

/**
 * 选中项的动作集：打开、删除、剪贴板、属性、送素材架、跨窗格、复制路径、定位、
 * 预览、批量重命名与比较。
 *
 * 跨窗格操作与会话级动作一律派发面板事件，不在窗格内另造 IPC/状态；
 * 预览事件由本窗格补齐当前目录可见条目，避免面板侧因 detail.entries 为空丢弃。
 */
export function usePaneSelectionActions({
  paneId,
  dirPath,
  selectedPaths,
  selectedEntries,
  visibleEntries,
  onEntryActivate,
  requestDelete,
  t,
  showToast,
  propsRequestRef,
  setPropsData,
}: UsePaneSelectionActionsArgs) {
  const openSelected = () => {
    const entry = selectedEntries.length === 1 ? selectedEntries[0] : null;
    if (entry) onEntryActivate(entry);
  };

  const requestDeleteSelected = () => {
    // 与右键删除共用确认对话框；先快照选区，避免对话框关闭后菜单归零影响确认。
    if (!selectedPaths.length) return;
    requestDelete(selectedPaths, false);
  };

  const putSelectionOnClipboard = (mode: "copy" | "cut") => {
    if (!selectedPaths.length) return;
    setFwClipboard({ mode, paths: [...selectedPaths], sourcePaneId: paneId });
    showToast(
      t(mode === "copy" ? "fw.report.clipCopy" : "fw.report.clipCut", {
        count: selectedPaths.length,
      }),
      { kind: "info" },
    );
  };

  const closeProps = () => {
    propsRequestRef.current += 1;
    setPropsData(null);
  };

  const openProps = async (path: string) => {
    const request = ++propsRequestRef.current;
    try {
      const [stat] = await fsStat([path]);
      if (request === propsRequestRef.current) setPropsData(stat ?? null);
    } catch (e) {
      if (request === propsRequestRef.current) showToast(errorMessage(e), { kind: "error" });
    }
  };

  const sendToShelf = async (paths: string[]) => {
    try {
      const result = await shelfAddPaths(paths, "reference", "manual", null);
      showToast(t("fw.report.toShelf", { count: result.added.length }), { kind: "success" });
    } catch (e) {
      showToast(errorMessage(e), { kind: "error" });
    }
  };

  /** 选中上下文：跨窗格操作走面板统一目标选择器/冲突处理，不在窗格内另造 IPC。 */
  const requestCrossPane = (effect: "copy" | "move", paths = selectedPaths, target?: FileMenuTransferTarget, source?: FileMenuSource) => {
    if (!paths.length) return;
    window.dispatchEvent(
      new CustomEvent(FW_EVENT.requestTransfer, {
        detail: { effect, paths: [...paths], sourcePaneId: paneId, ...(target ? { target } : {}), ...(source ? { source } : {}) },
      }),
    );
  };

  const copySelectedPaths = async (paths = selectedPaths) => {
    if (!paths.length) return;
    const ok = await copyBrowseText(paths.join("\r\n"));
    showToast(ok ? t("fw.quick.pathsCopied", { count: paths.length }) : t("fw.quick.copyFailed"), {
      kind: ok ? "success" : "error",
    });
  };

  const revealSelected = async (paths = selectedPaths) => {
    if (!paths.length) return;
    try {
      await runBrowseSystemAction("reveal", paths[0]);
    } catch (e) {
      showToast(errorMessage(e), { kind: "error" });
    }
  };

  const previewSelected = (paths = selectedPaths) => {
    if (paths.length !== 1) return;
    window.dispatchEvent(
      new CustomEvent(FW_EVENT.preview, {
        detail: {
          paneId,
          path: paths[0],
          dir: dirPath,
          entries: visibleEntries.map((entry) => ({ ...entry })),
        },
      }),
    );
  };

  // Space 由面板统一识别（只在活动窗格触发），但面板不持有当前目录的可见条目；
  // 这里补齐 entries，避免预览监听器因 detail.entries 为空而丢弃事件。
  useEffect(() => {
    const onPreviewRequest = (event: Event) => {
      const detail = (event as CustomEvent<{ paneId?: string; path?: string }>).detail;
      if (!detail || detail.paneId !== paneId) return;
      const only = selectedPaths[0];
      if (selectedPaths.length !== 1 || !only || !detail.path || !samePath(only, detail.path)) return;
      window.dispatchEvent(
        new CustomEvent(FW_EVENT.preview, {
          detail: {
            paneId,
            path: selectedPaths[0],
            dir: dirPath,
            entries: visibleEntries.map((entry) => ({ ...entry })),
          },
        }),
      );
    };
    window.addEventListener(FW_EVENT.previewRequest, onPreviewRequest);
    return () => window.removeEventListener(FW_EVENT.previewRequest, onPreviewRequest);
  }, [dirPath, paneId, selectedPaths, visibleEntries]);

  const batchRenameSelected = (paths = selectedPaths) => {
    if (paths.length < 2) return;
    window.dispatchEvent(
      new CustomEvent(FW_EVENT.batchRename, { detail: { paneId, paths: [...paths] } }),
    );
  };

  const compareSelected = () => {
    window.dispatchEvent(
      new CustomEvent(FW_EVENT.compare, { detail: { paneId, paths: [...selectedPaths] } }),
    );
  };

  return {
    openSelected,
    requestDeleteSelected,
    putSelectionOnClipboard,
    closeProps,
    openProps,
    sendToShelf,
    requestCrossPane,
    copySelectedPaths,
    revealSelected,
    previewSelected,
    batchRenameSelected,
    compareSelected,
  };
}
