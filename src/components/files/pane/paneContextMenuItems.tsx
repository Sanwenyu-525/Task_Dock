import {
  fsOpenWith,
} from "../../../lib/bridge";
import { FW_EVENT } from "../../../lib/filesWorkspace/events";
import { clearFwClipboard, setFwClipboard } from "../../../lib/filesWorkspace/interactions";
import { joinPath } from "../../../lib/filesWorkspace/pathUtils";
import { supportsExplorerFileExport } from "../../../lib/filesWorkspace/systemFileClipboard";
import type { UseLocaleResult } from "../../../hooks/useLocale";
import { useFilesWorkspaceStore, type FolderTab } from "../../../store/useFilesWorkspaceStore";
import { useUiStore } from "../../../store/useUiStore";
import type { DropdownMenuItem } from "../../ui/DropdownMenu";
import { FULL_BROWSE } from "../browse/capabilities";
import { copyBrowseText, runBrowseSystemAction } from "../browse/useBrowseActions";
import {
  buildFileContextMenu,
  type FileMenuContext,
  type FileMenuSource,
  type NewFileTemplate,
} from "../fileContextMenu";

type BuildInput = Parameters<typeof buildFileContextMenu>[0];
type Actions = BuildInput["actions"];
type ShowToast = ReturnType<typeof useUiStore.getState>["showToast"];

export type PaneMenuItemsDeps = {
  context: FileMenuContext;
  tab: FolderTab;
  t: UseLocaleResult["t"];
  paneId: string;
  pasteEnabled: boolean;
  fwClipboard: { mode: "copy" | "cut"; paths: string[] } | null;
  /** 系统剪贴板导出进行中的标记；导出期间菜单项置灰，避免并发写入。 */
  exportingSystemFiles: { current: boolean };
  totalPanes: number;
  canUndoDelete: boolean;
  archiveMenuItems: (paths: string[], source: FileMenuSource | null, file: boolean) => DropdownMenuItem[];
  windowsNewItems: BuildInput["windowsNewItems"];
  windowsNewStatus: BuildInput["windowsNewStatus"];
  menuIsCurrent: (context: FileMenuContext) => boolean;
  setMenu: (menu: FileMenuContext | null) => void;
  showToast: ShowToast;
  undoDelete: () => unknown;
  runFileSystemAction: (actionName: string, action: () => Promise<unknown>) => void;
  previewSelected: (paths: string[]) => void;
  exportSystemFiles: (paths: string[]) => Promise<unknown>;
  requestCrossPane: (
    effect: "copy" | "move",
    paths: string[],
    target: Parameters<Actions["transfer"]>[1],
    source: FileMenuSource,
  ) => void;
  openNameDialog: (kind: "newDir" | "newFile" | "rename", name: string, path?: string, source?: FileMenuSource | null) => void;
  batchRenameSelected: (paths: string[]) => void;
  sendToShelf: (paths: string[]) => Promise<unknown>;
  launchTerminalAt: (target: string, kind?: Parameters<Actions["terminal"]>[0]) => Promise<unknown>;
  openProps: (path: string) => Promise<unknown>;
  requestDelete: (paths: string[], permanent: boolean) => unknown;
  createFromTemplate: (template: NewFileTemplate, source: FileMenuSource) => void;
  refreshActiveDir: () => Promise<unknown>;
};

/**
 * 文件/目录右键菜单项构造。
 *
 * 菜单打开时冻结的上下文在这里转成动作：每个动作执行前都先确认上下文仍成立
 * （目录、选区、项目身份、跨窗格目标未变），否则关闭菜单并提示“上下文已变化”，
 * 避免在过期目录/选区上执行删除、跨窗格复制这类不可撤销操作。
 */
export function buildPaneMenuItems({
  context,
  tab,
  t,
  paneId,
  pasteEnabled,
  fwClipboard,
  exportingSystemFiles,
  totalPanes,
  canUndoDelete,
  archiveMenuItems,
  windowsNewItems,
  windowsNewStatus,
  menuIsCurrent,
  setMenu,
  showToast,
  undoDelete,
  runFileSystemAction,
  previewSelected,
  exportSystemFiles,
  requestCrossPane,
  openNameDialog,
  batchRenameSelected,
  sendToShelf,
  launchTerminalAt,
  openProps,
  requestDelete,
  createFromTemplate,
  refreshActiveDir,
}: PaneMenuItemsDeps): DropdownMenuItem[] {
  const store = useFilesWorkspaceStore;
  const paths = [...context.selection];
  const source = context.source;
  const entryPath = context.entry ? joinPath(source.dir, context.entry.name) : source.dir;
  const target = context.entry?.kind === "dir" ? entryPath : source.dir;
  const guard = (action: () => unknown) => () => {
    if (!menuIsCurrent(context)) {
      setMenu(null);
      showToast(t("fw.menu.transferContextChanged"), { kind: "warning" });
      return;
    }
    action();
  };
  return buildFileContextMenu({
    context, tab, t, pasteEnabled,
    capabilities: FULL_BROWSE,
    cutCount: fwClipboard?.mode === "cut" ? fwClipboard.paths.length : 0,
    systemExportSupported: supportsExplorerFileExport(), systemExportBusy: exportingSystemFiles.current,
    compareEnabled: totalPanes > 1,
    canUndoDelete,
    archiveItems: archiveMenuItems(paths, source, context.entry?.kind === "file"),
    windowsNewItems,
    windowsNewStatus,
    actions: {
      undoDelete: guard(undoDelete),
      open: guard(() => context.entry?.kind === "dir" ? store.getState().openInPane(paneId, entryPath, "replace")
        : runFileSystemAction(t("fw.menu.open"), () => runBrowseSystemAction("open", entryPath))),
      openWith: guard(() => runFileSystemAction(t("fw.menu.openWith"), () => fsOpenWith(entryPath))),
      preview: guard(() => previewSelected(paths)),
      clipboard: (mode) => guard(() => {
        setFwClipboard({ mode, paths, sourcePaneId: source.paneId });
        showToast(t(mode === "copy" ? "fw.report.clipCopy" : "fw.report.clipCut", { count: paths.length }), { kind: "info" });
      })(),
      exportSystem: guard(() => void exportSystemFiles(paths)),
      copyText: (text) => guard(() => void copyBrowseText(text).then((ok) => showToast(ok
        ? t("fw.menu.copyTextSuccess", { count: context.entry ? paths.length : 1 }) : t("fw.quick.copyFailed"), { kind: ok ? "success" : "error" })))(),
      transfer: (effect, destination) => guard(() => requestCrossPane(effect, paths, destination, source))(),
      rename: guard(() => openNameDialog("rename", context.entry?.name ?? "", entryPath, source)),
      batchRename: guard(() => batchRenameSelected(paths)),
      compare: guard(() => window.dispatchEvent(new CustomEvent(FW_EVENT.compare, { detail: { paneId: source.paneId, paths } }))),
      shelf: guard(() => void sendToShelf(paths)),
      terminal: (kind) => guard(() => void launchTerminalAt(target, kind))(),
      reveal: guard(() => runFileSystemAction(t("fw.menu.reveal"), () => runBrowseSystemAction("reveal", entryPath))),
      details: guard(() => void openProps(entryPath)),
      nativeProps: guard(() => runFileSystemAction(t("fw.menu.nativeProps"), () => runBrowseSystemAction("properties", entryPath))),
      delete: (permanent) => guard(() => requestDelete(paths, permanent))(),
      paste: guard(() => window.dispatchEvent(new CustomEvent(FW_EVENT.transferTo, { detail: { targetDir: context.entry ? entryPath : source.dir } }))),
      cancelCut: guard(clearFwClipboard),
      create: (template) => guard(() => createFromTemplate(template, source))(),
      refresh: guard(() => void refreshActiveDir()),
      patchTab: (patch) => guard(() => store.getState().patchTab(source.paneId, source.tabId, patch))(),
    },
  });
}
