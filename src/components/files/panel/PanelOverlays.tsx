//! 面板末尾浮层：冲突确认、操作预览、批量重命名、目录比较、快速预览、搜索/文件夹/查重、
//! 操作队列条与拖影。只做装配与转发，动作实现仍由主组件与 hook 持有。

import type { useLocale } from "../../../hooks/useLocale";
import type { FsOpReport, OperationPreview } from "../../../lib/bridge";
import type { TransferConflict, TransferEffect } from "../../../lib/filesWorkspace/transfer";
import BatchRenameDialog from "../BatchRenameDialog";
import DuplicateFinderDialog from "../DuplicateFinderDialog";
import FolderCompareDialog from "../FolderCompareDialog";
import OperationPreviewDialog from "../OperationPreviewDialog";
import OperationQueueBar from "../OperationQueueBar";
import QuickPreviewDialog from "../QuickPreviewDialog";
import { TransferConflictDialog } from "../TransferConflictDialog";
import WorkspaceFoldersDialog from "../WorkspaceFoldersDialog";
import WorkspaceSearchDialog from "../WorkspaceSearchDialog";
import { FwCutBanner, FwDragGhost } from "./panelChrome";
import type { OpenFolderMode } from "./panelTypes";
import type { usePanelTransfer } from "./usePanelTransfer";

type ToastKind = "info" | "success" | "warning" | "error";
type ShowToast = (message: string, options?: { kind?: ToastKind }) => void;
type Ref<T> = { current: T };

type ConflictPending = {
  effect: TransferEffect;
  paths: string[];
  targetDir: string;
  conflicts: TransferConflict[];
  after?: (report: FsOpReport | null) => void;
  validateContext?: () => boolean;
};
type OperationPreviewPending = {
  preview: OperationPreview;
  paths: string[];
  targetDir: string;
  effect: TransferEffect;
  after?: (report: FsOpReport | null) => void;
  validateContext?: () => boolean;
};

export interface PanelOverlaysProps {
  t: ReturnType<typeof useLocale>["t"];
  showToast: ShowToast;
  source: "files" | "recycle";
  conflictPending: ConflictPending | null;
  setConflictPending: React.Dispatch<React.SetStateAction<ConflictPending | null>>;
  applyFileDrop: ReturnType<typeof usePanelTransfer>["applyFileDrop"];
  previewPending: OperationPreviewPending | null;
  setPreviewPending: React.Dispatch<React.SetStateAction<OperationPreviewPending | null>>;
  confirmPreview: () => void;
  batchRenameRequest: React.ComponentProps<typeof BatchRenameDialog>["request"];
  setBatchRenameRequest: React.Dispatch<
    React.SetStateAction<React.ComponentProps<typeof BatchRenameDialog>["request"]>
  >;
  compareRequest: React.ComponentProps<typeof FolderCompareDialog>["request"];
  setCompareRequest: React.Dispatch<
    React.SetStateAction<React.ComponentProps<typeof FolderCompareDialog>["request"]>
  >;
  previewRequest: React.ComponentProps<typeof QuickPreviewDialog>["request"];
  closePreview: React.ComponentProps<typeof QuickPreviewDialog>["onClose"];
  editPreview: React.ComponentProps<typeof QuickPreviewDialog>["onEdit"];
  previewFromPanel: boolean;
  returnPreviewToPanel: React.ComponentProps<typeof QuickPreviewDialog>["onReturnToPanel"];
  workspaceSearchOpen: boolean;
  setWorkspaceSearchOpen: (value: boolean) => void;
  workspaceSearchSources: React.ComponentProps<typeof WorkspaceSearchDialog>["sources"];
  revealSearchHit: React.ComponentProps<typeof WorkspaceSearchDialog>["onReveal"];
  workspaceFoldersOpen: boolean;
  setWorkspaceFoldersOpen: (value: boolean) => void;
  activeDir: string;
  openFolderAt: (paneId: string, path: string, mode: OpenFolderMode) => boolean;
  activePaneId: string;
  duplicateOpen: boolean;
  setDuplicateOpen: (value: boolean) => void;
  searchSources: React.ComponentProps<typeof DuplicateFinderDialog>["sources"];
  deleteDuplicatePaths: React.ComponentProps<typeof DuplicateFinderDialog>["onDelete"];
  inlineRecycleJobId: string | null;
  activeTransferNotices: Ref<Set<string>>;
  recentTransferNotices: Ref<Set<string>>;
  unboundTransferStarts: Ref<number>;
}

export function PanelOverlays({
  t,
  showToast,
  source,
  conflictPending,
  setConflictPending,
  applyFileDrop,
  previewPending,
  setPreviewPending,
  confirmPreview,
  batchRenameRequest,
  setBatchRenameRequest,
  compareRequest,
  setCompareRequest,
  previewRequest,
  closePreview,
  editPreview,
  previewFromPanel,
  returnPreviewToPanel,
  workspaceSearchOpen,
  setWorkspaceSearchOpen,
  workspaceSearchSources,
  revealSearchHit,
  workspaceFoldersOpen,
  setWorkspaceFoldersOpen,
  activeDir,
  openFolderAt,
  activePaneId,
  duplicateOpen,
  setDuplicateOpen,
  searchSources,
  deleteDuplicatePaths,
  inlineRecycleJobId,
  activeTransferNotices,
  recentTransferNotices,
  unboundTransferStarts,
}: PanelOverlaysProps) {
  return (
    <>
    {conflictPending && (
      <TransferConflictDialog
        targetDir={conflictPending.targetDir}
        conflicts={conflictPending.conflicts}
        t={t}
        onCancel={() => setConflictPending(null)}
        onConfirm={(decisions) => {
          const pending = conflictPending;
          setConflictPending(null);
          if (pending.validateContext && !pending.validateContext()) {
            showToast(t("fw.menu.transferContextChanged"), { kind: "warning" });
            return;
          }
          void applyFileDrop(pending.paths, pending.targetDir, pending.effect, "rename", decisions)
            .then(report => pending.after?.(report));
        }}
      />
    )}

    <OperationPreviewDialog
      request={
        previewPending
          ? {
              preview: previewPending.preview,
              onConfirm: confirmPreview,
              onCancel: () => setPreviewPending(null),
            }
          : null
      }
    />
    <BatchRenameDialog request={batchRenameRequest} onClose={() => setBatchRenameRequest(null)} />
    <FolderCompareDialog
      request={compareRequest}
      onClose={() => setCompareRequest(null)}
      onCopy={(paths, targetDir) => applyFileDrop(paths, targetDir, "copy", "skip")}
    />
    <QuickPreviewDialog
      request={previewRequest}
      onClose={closePreview}
      onEdit={editPreview}
      onReturnToPanel={previewFromPanel ? returnPreviewToPanel : undefined}
    />
    <WorkspaceSearchDialog
      open={workspaceSearchOpen}
      sources={workspaceSearchSources}
      onClose={() => setWorkspaceSearchOpen(false)}
      onReveal={revealSearchHit}
    />
    <WorkspaceFoldersDialog
      open={workspaceFoldersOpen}
      currentPath={activeDir}
      onClose={() => setWorkspaceFoldersOpen(false)}
      onOpenPath={(path) => openFolderAt(activePaneId, path, "newTab")}
      onNotice={(message, kind) => showToast(message, { kind: kind ?? "info" })}
    />
    <DuplicateFinderDialog
      open={duplicateOpen}
      sources={searchSources}
      onClose={() => setDuplicateOpen(false)}
      onReveal={revealSearchHit}
      onDelete={deleteDuplicatePaths}
    />
    <OperationQueueBar
      inlineEmptyJobId={source === "recycle" ? inlineRecycleJobId : null}
      deferJobResultNotice={(job) =>
        activeTransferNotices.current.has(job.id) ||
        recentTransferNotices.current.has(job.id) ||
        (unboundTransferStarts.current > 0 && (job.kind === "copy" || job.kind === "move"))
      }
      onNotice={(message, kind) => showToast(message, { kind })}
    />
    {source === "files" && <FwCutBanner />}
    <FwDragGhost />
    </>
  );
}
