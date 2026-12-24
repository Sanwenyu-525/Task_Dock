import { fsCreateFile } from "../../../lib/bridge";
import { errorMessage } from "../../../lib/errors";
import type { FwEventDetailMap } from "../../../lib/filesWorkspace/events";
import { parentOf, samePath } from "../../../lib/filesWorkspace/pathUtils";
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
 * 新建文件对话框（仅 newFile）提交。
 *
 * 新建文件夹 / 重命名已改走与胶囊共用的行内编辑状态机（`useEntryNameEdit` +
 * `useBrowseWriteOps`），本函数不再处理这两类；对话框触发时也只会是 `newFile`。
 *
 * 提交前确认作用域仍成立（项目身份、目录、标签未变），执行期间持续监听以防中途
 * 切走再切回；只有全程留在原作用域才高亮并定位新文件。失败保留原始输入与目标，
 * 允许改名重试。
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
  if (!dialog || dialog.kind !== "newFile" || dialogBusyRef.current) return;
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
  let leftSource = !staysInSource(current);
  // Track intermediate tab/directory changes too; comparing only the final path misses away/back.
  const stopWatchingCreate = store.subscribe((state) => { leftSource ||= !staysInSource(state); });
  try {
    let createdPath: string | undefined;
    createdPath = await fsCreateFile(source.dir, name);
    refreshBoth([source.dir]);
    if (createdPath && !leftSource && staysInSource(store.getState()) && menuAvailableRef.current &&
        createRevealEpoch.current === epochAtSubmit && pending.projectIdentity === projectIdentityRef.current &&
        samePath(parentOf(createdPath) ?? "", source.dir)) {
      enqueueSavedPathFeedback({
        paneId: source.paneId, tabId: source.tabId, dir: source.dir, paths: [createdPath],
        workspaceScope: source.stateKey, projectIdentity: pending.projectIdentity, createEpoch: epochAtSubmit,
      });
    }
    setDialog((value) => value === pending ? null : value);
    showToast(t("fw.report.created", { name }), { kind: "success" });
  } catch (e) {
    // 失败保留原始输入与目标，允许用户修改名称后重试。
    setDialogError(errorMessage(e));
  } finally {
    stopWatchingCreate?.();
    dialogBusyRef.current = false;
    setDialogBusy(false);
  }
}