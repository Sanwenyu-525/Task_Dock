import { fsCreateDir, fsCreateFile, fsRename } from "../../../lib/bridge";
import { errorMessage } from "../../../lib/errors";
import type { FwEventDetailMap } from "../../../lib/filesWorkspace/events";
import { joinPath, parentOf, samePath } from "../../../lib/filesWorkspace/pathUtils";
import type { UseLocaleResult } from "../../../hooks/useLocale";
import { useFilesWorkspaceStore } from "../../../store/useFilesWorkspaceStore";
import { useUiStore } from "../../../store/useUiStore";
import type { PendingOp } from "./paneTypes";

type DropSaved = FwEventDetailMap["dropSaved"] & {
  workspaceScope: string;
  projectIdentity: string;
  createEpoch?: number;
};

type ShowToast = ReturnType<typeof useUiStore.getState>["showToast"];

type SubmitNameDialogDeps = {
  dialog: PendingOp | null;
  input: string;
  t: UseLocaleResult["t"];
  showToast: ShowToast;
  projectIdentityRef: { current: string };
  menuAvailableRef: { current: boolean };
  createRevealEpoch: { current: number };
  dialogBusyRef: { current: boolean };
  setDialog: (updater: (value: PendingOp | null) => PendingOp | null) => void;
  setDialogBusy: (busy: boolean) => void;
  setDialogError: (error: string | null) => void;
  refreshBoth: (targets: string[]) => void;
  enqueueSavedPathFeedback: (receipt: DropSaved) => void;
};

/**
 * 新建文件夹 / 新建文件 / 重命名的提交。
 *
 * 提交前确认作用域仍成立（项目身份、目录、标签未变），执行期间持续监听以防中途
 * 切走再切回；只有全程留在原作用域才高亮并定位新文件。失败保留原始输入与目标，
 * 允许改名重试；重命名成功后只在原作用域仍有效时重映射标签路径。
 */
export async function submitPaneNameDialog({
  dialog,
  input,
  t,
  showToast,
  projectIdentityRef,
  menuAvailableRef,
  createRevealEpoch,
  dialogBusyRef,
  setDialog,
  setDialogBusy,
  setDialogError,
  refreshBoth,
  enqueueSavedPathFeedback,
}: SubmitNameDialogDeps): Promise<void> {
  const store = useFilesWorkspaceStore;
  if (!dialog || dialog.kind === "delete" || dialogBusyRef.current) return;
  const name = input.trim();
  if (!name) return;
  const pending = dialog;
  const source = pending.source;
  const current = store.getState();
  const sourceTab = source && current.panes[source.paneId]?.tabs.find((item) => item.tabId === source.tabId);
  if (!source || pending.projectIdentity !== projectIdentityRef.current || current.stateKey !== source.stateKey || !sourceTab || !samePath(sourceTab.path, source.dir)) {
    setDialogError(t("fw.menu.transferContextChanged"));
    return;
  }
  dialogBusyRef.current = true;
  setDialogBusy(true);
  setDialogError(null);
  const epochAtSubmit = createRevealEpoch.current;
  const staysInSource = (state: ReturnType<typeof store.getState>) => {
    const currentPane = state.panes[source.paneId];
    const activeTab = currentPane?.tabs.find((item) => item.tabId === currentPane.activeTabId);
    return state.stateKey === source.stateKey && state.activePaneId === source.paneId &&
      activeTab?.tabId === source.tabId && samePath(activeTab.path, source.dir);
  };
  let leftSource = pending.kind === "newFile" && !staysInSource(current);
  // Track intermediate tab/directory changes too; comparing only the final path misses away/back.
  const stopWatchingCreate = pending.kind === "newFile"
    ? store.subscribe((state) => { leftSource ||= !staysInSource(state); })
    : undefined;
  try {
    let createdPath: string | undefined;
    if (pending.kind === "newDir") await fsCreateDir(source.dir, name);
    else if (pending.kind === "newFile") createdPath = await fsCreateFile(source.dir, name);
    else if (pending.path) {
      await fsRename(pending.path, name);
      // 原作用域仍有效才重映射标签，避免把后台完成结果写进后来打开的项目。
      if (store.getState().stateKey === source.stateKey) {
        store.getState().remapTabPaths(pending.path, joinPath(parentOf(pending.path) ?? "", name));
        store.getState().clearSelection(source.paneId);
      }
    }
    refreshBoth([pending.kind === "rename" ? parentOf(pending.path ?? "") ?? source.dir : source.dir]);
    if (createdPath && !leftSource && staysInSource(store.getState()) && menuAvailableRef.current &&
        createRevealEpoch.current === epochAtSubmit && pending.projectIdentity === projectIdentityRef.current &&
        samePath(parentOf(createdPath) ?? "", source.dir)) {
      enqueueSavedPathFeedback({
        paneId: source.paneId, tabId: source.tabId, dir: source.dir, paths: [createdPath],
        workspaceScope: source.stateKey, projectIdentity: pending.projectIdentity, createEpoch: epochAtSubmit,
      });
    }
    setDialog((value) => value === pending ? null : value);
    showToast(t(pending.kind === "rename" ? "fw.report.renamed" : "fw.report.created", { name }), { kind: "success" });
  } catch (e) {
    // 失败保留原始输入与目标，允许用户修改名称后重试。
    setDialogError(errorMessage(e));
  } finally {
    stopWatchingCreate?.();
    dialogBusyRef.current = false;
    setDialogBusy(false);
  }
}
