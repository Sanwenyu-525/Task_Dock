import { useState } from "react";
import type { RefObject } from "react";
import { pickFolder, validateFolderPath, type PickFolderResult } from "../../../lib/filesWorkspace/folderPicker";
import { MAX_TABS_PER_PANE } from "../../../lib/filesWorkspace/model";
import { samePath } from "../../../lib/filesWorkspace/pathUtils";
import { useFilesWorkspaceStore, type FolderTab } from "../../../store/useFilesWorkspaceStore";
import { useUiStore } from "../../../store/useUiStore";
import type { UseLocaleResult } from "../../../hooks/useLocale";
import type { FileMenuSource } from "../fileContextMenu";

/** 关闭区域被容量阻止时，列出待安置标签，让用户明确选择而不是静默丢弃。 */
export type PaneClosePrompt = {
  tabs: FolderTab[];
  unplaced: FolderTab[];
  targetPaneId?: string;
  capacity: number;
};

type ShowToast = ReturnType<typeof useUiStore.getState>["showToast"];

type UsePaneFolderOpenArgs = {
  paneId: string;
  t: UseLocaleResult["t"];
  showToast: ShowToast;
  namingSource: () => FileMenuSource | null;
  projectRoot?: string | null;
  addressEditTokenRef: RefObject<number>;
  recentNavigationRef: RefObject<number>;
  cancelBrowseRef: RefObject<(() => void) | null>;
  menuAvailableRef: RefObject<boolean>;
};

/**
 * 打开文件夹（原生选择器 / 最近 / 路径）与关闭窗格。
 *
 * 原生选择器在途期间监听 store：目录、标签或项目一旦被切走就立即取消结果落地，
 * 避免把用户已经放弃的选择写回当前标签；最近目录同样用请求号 + 地址编辑令牌双校验。
 */
export function usePaneFolderOpen({
  paneId,
  t,
  showToast,
  namingSource,
  projectRoot,
  addressEditTokenRef,
  recentNavigationRef,
  cancelBrowseRef,
  menuAvailableRef,
}: UsePaneFolderOpenArgs) {
  const store = useFilesWorkspaceStore;
  const [closePrompt, setClosePrompt] = useState<PaneClosePrompt | null>(null);

  const reportPickFailure = (result: Extract<PickFolderResult, { status: "invalid" }>) => {
    switch (result.reason) {
      case "notFound":
        showToast(t("fw.pick.notFound", { path: result.path }), { kind: "error" });
        break;
      case "notDir":
        showToast(t("fw.pick.notDir", { path: result.path }), { kind: "error" });
        break;
      case "denied":
        showToast(t("fw.pick.denied", { path: result.path }), { kind: "error" });
        break;
      case "unreachable":
        showToast(t("fw.pick.unreachable", { path: result.path }), { kind: "error" });
        break;
      case "invalid":
        showToast(t("fw.pick.invalidPath", { path: result.path }), { kind: "error" });
        break;
      default:
        showToast(
          t("fw.pick.unreadable", { path: result.path, error: result.message ?? "" }),
          { kind: "error" },
        );
    }
  };

  const openIntoPane = (path: string, mode: "newTab" | "replace" = "newTab") => {
    const ok = store.getState().openInPane(paneId, path, mode);
    if (!ok) {
      showToast(t("fw.pane.tabLimit", { max: MAX_TABS_PER_PANE }), { kind: "warning" });
    }
    return ok;
  };

  const openRecentDirectory = async (path: string) => {
    const source = namingSource();
    if (!source) return;
    const request = ++recentNavigationRef.current;
    const addressToken = addressEditTokenRef.current;
    const result = await validateFolderPath(path);
    if (request !== recentNavigationRef.current || addressToken !== addressEditTokenRef.current) return;
    const current = namingSource();
    if (!current || current.stateKey !== source.stateKey || current.tabId !== source.tabId
      || !samePath(current.dir, source.dir)) return;
    if (result.status === "invalid") {
      reportPickFailure(result);
    } else if (result.status === "ok") {
      openIntoPane(result.path, "replace");
    }
  };

  const browseAndOpen = async () => {
    const initial = store.getState();
    const sourcePane = initial.panes[paneId];
    if (!menuAvailableRef.current || !sourcePane) return;
    const sourceTabId = sourcePane.activeTabId;
    const sourcePath = sourcePane.tabs.find((item) => item.tabId === sourceTabId)?.path ?? "";
    cancelBrowseRef.current?.();

    // 监听在途切换，而不只比较最终值：切走再切回也不能恢复旧选择。
    const unsubscribe = store.subscribe((state) => {
      const nextPane = state.panes[paneId];
      const nextPath = nextPane?.tabs.find((item) => item.tabId === sourceTabId)?.path ?? "";
      if (state.stateKey !== initial.stateKey || !nextPane ||
          nextPane.activeTabId !== sourceTabId || nextPath !== sourcePath) {
        cancel();
      }
    });
    const cancel = () => {
      unsubscribe();
      if (cancelBrowseRef.current === cancel) cancelBrowseRef.current = null;
    };
    cancelBrowseRef.current = cancel;
    let result: Awaited<ReturnType<typeof pickFolder>>;
    try {
      result = await pickFolder({
        title: t("fw.dialog.openFolder"),
        defaultPath: sourcePath || projectRoot || undefined,
      });
      if (cancelBrowseRef.current !== cancel) return;
    } finally {
      cancel();
    }
    if (result.status === "cancelled") return; // 取消：不改标签、不改布局
    if (result.status === "invalid") {
      reportPickFailure(result);
      return;
    }
    openIntoPane(result.path, "newTab");
  };

  const requestClosePane = () => {
    const result = store.getState().closePane(paneId);
    if (result.status === "closed") return;
    if (result.reason === "capacity" || result.reason === "structure") {
      const s = store.getState();
      setClosePrompt({
        tabs: s.panes[paneId]?.tabs ?? [],
        unplaced: result.tabs,
        targetPaneId: result.targetPaneId,
        capacity: result.capacity,
      });
      return;
    }
    showToast(
      result.reason === "lastPane" ? t("fw.pane.closeLast") : t("fw.pane.closeFailed"),
      { kind: "warning" },
    );
  };

  const resolveClosePrompt = (mode: "stash" | "discard") => {
    const result = store.getState().closePane(paneId, { mode });
    setClosePrompt(null);
    if (result.status === "closed") {
      if (result.stashedTabs > 0) {
        showToast(t("fw.pane.closeStashed", { count: result.stashedTabs }), { kind: "info" });
      }
      return;
    }
    showToast(t("fw.pane.closeFailed"), { kind: "error" });
  };

  return {
    openIntoPane,
    openRecentDirectory,
    browseAndOpen,
    requestClosePane,
    resolveClosePrompt,
    closePrompt,
    dismissClosePrompt: () => setClosePrompt(null),
  };
}
