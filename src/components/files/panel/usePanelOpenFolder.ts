//! 「打开文件夹」：原生选择器 + 多种落点（新标签 / 替换 / 四方向分栏）。
//! 选择器返回前若现场键或发起作用域已变（切项目、换工具栏作用域、重复发起），
//! 结果一律丢弃，不把用户已经离开的目录塞回窗格。

import { useLocale } from "../../../hooks/useLocale";
import type { WorkspaceProject } from "../../../lib/bridge";
import type { FwEventDetailMap } from "../../../lib/filesWorkspace/events";
import { MAX_TABS_PER_PANE, type SplitDirection } from "../../../lib/filesWorkspace/model";
import { pickFolder, validateFolderPath, type PickFolderResult } from "../../../lib/filesWorkspace/folderPicker";
import { useFilesWorkspaceStore } from "../../../store/useFilesWorkspaceStore";
import { useUiStore } from "../../../store/useUiStore";
import { useMenuTransfer } from "../useMenuTransfer";
import type { OpenFolderMode } from "./panelTypes";
import type { RequestTransfer } from "./panelTransferTypes";
import type { TransferEffect, TransferTarget } from "../../../lib/filesWorkspace/transfer";

export interface PanelOpenFolderDeps {
  pageActive: boolean;
  source: "files" | "recycle";
  project: WorkspaceProject | null;
  openFolder: { paneId: string; mode: OpenFolderMode } | null;
  setOpenFolder: (value: { paneId: string; mode: OpenFolderMode } | null) => void;
  openFolderPath: string;
  setFolderPath: (value: string) => void;
  pickBusy: boolean;
  setPickBusy: (value: boolean) => void;
  setPickError: (value: string | null) => void;
  pickFailureText: (result: Extract<PickFolderResult, { status: "invalid" }>) => string;
  openTransferPicker: (pending: Pick<FwEventDetailMap["requestTransfer"], "paths" | "sourcePaneId"> & { effect: TransferEffect }) => void;
  requestTransfer: RequestTransfer;
  folderDialogRequest: { current: number };
  toolbarFolderScope: { current: number };
  paneTargets: TransferTarget[];
}

export function usePanelOpenFolder({
  pageActive,
  source,
  project,
  openFolder,
  setOpenFolder,
  openFolderPath,
  setFolderPath,
  pickBusy,
  setPickBusy,
  setPickError,
  pickFailureText,
  openTransferPicker,
  requestTransfer,
  folderDialogRequest,
  toolbarFolderScope,
  paneTargets,
}: PanelOpenFolderDeps) {
  const store = useFilesWorkspaceStore;
  const { t } = useLocale();
  const showToast = useUiStore((s) => s.showToast);
  void openFolderPath;
  void paneTargets;

  useMenuTransfer(pageActive && source === "files", project?.id, openTransferPicker, requestTransfer, pickFailureText);

  const reportPickFailure = (result: Extract<PickFolderResult, { status: "invalid" }>) => {
    setPickError(pickFailureText(result));
  };

  const openFolderAt = (
    paneId: string,
    path: string,
    mode: OpenFolderMode,
    onError = (message: string) => showToast(message, { kind: "warning" }),
  ): boolean => {
    const s = store.getState();
    if (mode === "replace" || mode === "newTab") {
      const ok = s.openInPane(paneId, path, mode);
      if (!ok) onError(t("fw.pane.tabLimit", { max: MAX_TABS_PER_PANE }));
      return ok;
    }
    const direction: SplitDirection = mode === "left" || mode === "right" ? "horizontal" : "vertical";
    const side = mode === "left" || mode === "top" ? "before" : "after";
    if (s.splitPane(paneId, direction, path, side)) return true;
    onError(t("fw.pick.splitFailed"));
    return false;
  };

  const openFolderFromDialog = (path: string) => {
    if (!openFolder || !openFolderAt(openFolder.paneId, path, openFolder.mode, setPickError)) return;
    setFolderPath("");
    setPickError(null);
    setOpenFolder(null);
  };

  const browseFolder = async (paneId: string, mode: OpenFolderMode, fromDialog = false) => {
    if (pickBusy) return;
    setPickBusy(true);
    setPickError(null);
    const stateKey = store.getState().stateKey;
    const dialogRequest = fromDialog ? ++folderDialogRequest.current : null;
    const toolbarScope = toolbarFolderScope.current;
    try {
      const current =
        store.getState().panes[paneId]?.tabs.find(
          (x) => x.tabId === store.getState().panes[paneId]?.activeTabId,
        )?.path ?? "";
      const result = await pickFolder({ title: t("fw.dialog.openFolder"), defaultPath: current || project?.rootPath || undefined });
      if (store.getState().stateKey !== stateKey) return;
      if (dialogRequest !== null
        ? dialogRequest !== folderDialogRequest.current
        : toolbarScope !== toolbarFolderScope.current) return;
      if (result.status === "cancelled") return; // 取消：保持当前标签与布局不变
      if (result.status === "invalid") {
        reportPickFailure(result);
        showToast(pickFailureText(result), { kind: "error" });
        return;
      }
      if (fromDialog) openFolderFromDialog(result.path);
      else openFolderAt(paneId, result.path, mode);
    } finally {
      setPickBusy(false);
    }
  };

  const submitOpenFolder = async () => {
    if (!openFolder) return;
    const typed = openFolderPath.trim();
    if (!typed) return;
    const stateKey = store.getState().stateKey;
    const request = ++folderDialogRequest.current;
    const result = await validateFolderPath(typed);
    if (request !== folderDialogRequest.current || store.getState().stateKey !== stateKey) return;
    if (result.status === "invalid") {
      reportPickFailure(result);
      return;
    }
    if (result.status !== "ok") return;
    openFolderFromDialog(result.path);
  };


  return {
    reportPickFailure,
    openFolderAt,
    openFolderFromDialog,
    browseFolder,
    submitOpenFolder,
  };
}
