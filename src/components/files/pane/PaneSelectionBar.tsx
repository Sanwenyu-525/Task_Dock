import type { FsEntry } from "../../../lib/bridge";
import type { UseLocaleResult } from "../../../hooks/useLocale";
import { joinPath } from "../../../lib/filesWorkspace/pathUtils";
import { useFilesWorkspaceStore } from "../../../store/useFilesWorkspaceStore";
import DropdownMenu from "../../ui/DropdownMenu";
import { MoreHorizontal, X } from "lucide-react";
import type { FileMenuSource } from "../fileContextMenu";
import type { FileEditorRequest, FileEditorTarget } from "../editor/FileEditorDialog";
import { fileEditKind } from "../editor/fileEditKind";
import type { useFileArchiveActions } from "../useFileArchiveActions";
import PaneSelectionActions from "./PaneSelectionActions";
import { buildSelectionMoreMenu } from "./paneSelectionMoreMenu";
import type { usePaneSelectionActions } from "./usePaneSelectionActions";
import type { usePaneSystemActions } from "./usePaneSystemActions";

type SelActions = ReturnType<typeof usePaneSelectionActions>;
type SysActions = ReturnType<typeof usePaneSystemActions>;
type MoreMenuArgs = Parameters<typeof buildSelectionMoreMenu>[0];

type PaneSelectionBarProps = {
  t: UseLocaleResult["t"];
  paneId: string;
  dirPath: string;
  selectedPaths: string[];
  selectedEntries: FsEntry[];
  visibleEntries: readonly FsEntry[];
  editKind: ReturnType<typeof fileEditKind>;
  editEntry: FsEntry | null | undefined;
  hideOpenPreview: boolean;
  totalPanes: number;
  namingSource: () => FileMenuSource | null;
  archiveMenuItems: ReturnType<typeof useFileArchiveActions>["menuItems"];
  onEntryActivate: (entry: FsEntry) => void;
  setEditorRequest: (request: FileEditorRequest) => void;
  setFocusedPath: (path: string | null) => void;
  openSelected: SelActions["openSelected"];
  previewSelected: SelActions["previewSelected"];
  revealSelected: SelActions["revealSelected"];
  copySelectedPaths: SelActions["copySelectedPaths"];
  sendToShelf: SelActions["sendToShelf"];
  putSelectionOnClipboard: SelActions["putSelectionOnClipboard"];
  requestCrossPane: SelActions["requestCrossPane"];
  requestDeleteSelected: SelActions["requestDeleteSelected"];
  batchRenameSelected: SelActions["batchRenameSelected"];
  compareSelected: SelActions["compareSelected"];
  openProps: SelActions["openProps"];
  openNameDialog: MoreMenuArgs["openNameDialog"];
  runFileSystemAction: SysActions["runFileSystemAction"];
  launchTerminalAt: SysActions["launchTerminalAt"];
};

/**
 * 选中操作条：pane-body 与底部状态条之间的真实布局行，不绝对定位、不覆盖最后一行文件。
 *
 * 无选择时不渲染（由父级 intersect），选中改变时列表可用高度真实收缩/恢复。
 */
export default function PaneSelectionBar({
  t,
  paneId,
  dirPath,
  selectedPaths,
  selectedEntries,
  visibleEntries,
  editKind,
  editEntry,
  hideOpenPreview,
  totalPanes,
  namingSource,
  archiveMenuItems,
  onEntryActivate,
  setEditorRequest,
  setFocusedPath,
  openSelected,
  previewSelected,
  revealSelected,
  copySelectedPaths,
  sendToShelf,
  putSelectionOnClipboard,
  requestCrossPane,
  requestDeleteSelected,
  batchRenameSelected,
  compareSelected,
  openProps,
  openNameDialog,
  runFileSystemAction,
  launchTerminalAt,
}: PaneSelectionBarProps) {
  const store = useFilesWorkspaceStore;

  return (
    <div className="fw-selection-bar" role="toolbar" aria-label={t("fw.selection.aria")}>
      <span className="fw-selection-count">
        {t("fw.status.selected", { count: selectedPaths.length })}
      </span>
      <span className="fw-selection-divider" aria-hidden="true" />
      <PaneSelectionActions
        editKind={editKind}
        hasEditableEntry={Boolean(editEntry)}
        single={selectedPaths.length === 1}
        multiple={selectedPaths.length > 1}
        singleIsDir={selectedEntries[0]?.kind === "dir"}
        hideOpenPreview={hideOpenPreview}
        totalPanes={totalPanes}
        onEdit={() => {
          if (editKind === "external") {
            if (editEntry) onEntryActivate(editEntry);
            return;
          }
          const files = visibleEntries.flatMap<FileEditorTarget>((entry) => {
            const kind = fileEditKind(entry);
            return kind === "text" || kind === "docx" ? [{ path: joinPath(dirPath, entry.name), kind }] : [];
          });
          setEditorRequest({ requestId: crypto.randomUUID(), path: selectedPaths[0], kind: editKind === "docx" ? "docx" : "text", files });
        }}
        onOpen={openSelected}
        onPreview={() => previewSelected()}
        onReveal={() => void revealSelected()}
        onCopyPath={() => void copySelectedPaths()}
        onSendToShelf={() => void sendToShelf(selectedPaths)}
        onPutClipboard={(mode) => putSelectionOnClipboard(mode)}
        onCrossPane={(mode) => requestCrossPane(mode)}
        onDeleteSelected={requestDeleteSelected}
        onBatchRename={() => batchRenameSelected()}
      />

      <span className="fw-selection-spacer" aria-hidden="true" />

      <DropdownMenu
        menuLabel={t("fw.action.more")}
        placement="bottom-end"
        trigger={({ ref, expanded, onClick, onKeyDown }) => (
          <button
            ref={ref}
            type="button"
            className="fw-selection-btn"
            aria-haspopup="menu"
            aria-expanded={expanded}
            aria-label={t("fw.action.more")}
            data-tip={t("fw.action.more")}
            onClick={onClick}
            onKeyDown={onKeyDown}
          >
            <MoreHorizontal size={13} aria-hidden="true" />
            <span>{t("fw.action.more")}</span>
          </button>
        )}
        items={buildSelectionMoreMenu({
          t,
          dirPath,
          selectedPaths,
          selectedEntries,
          totalPanes,
          namingSource,
          archiveMenuItems,
          putSelectionOnClipboard,
          requestCrossPane: (effect) => requestCrossPane(effect),
          compareSelected,
          copySelectedPaths: () => copySelectedPaths(),
          openNameDialog,
          runFileSystemAction,
          launchTerminalAt,
          openProps,
          requestDeleteSelected,
        })}
      />

      <button
        type="button"
        className="fw-selection-btn fw-selection-clear"
        aria-label={t("fw.action.clearSelection")}
        data-tip={t("fw.action.clearSelection")}
        onClick={() => {
          store.getState().clearSelection(paneId);
          setFocusedPath(null);
        }}
      >
        <X size={13} aria-hidden="true" />
        <span>{t("fw.action.clearSelection")}</span>
      </button>
    </div>
  );
}
