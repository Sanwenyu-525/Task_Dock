//! Typed external-source IPC, kept out of the large shared bridge.
import { invokeCommand as invoke } from "./errors";
import type {
  NovelSourceLimits,
  NovelSourceAutoScanState,
  NovelSourceManualKind,
  NovelSourceMaterialKind,
  NovelSourceParseStatus,
  NovelSourceRoot,
  NovelSourceRootDraft,
  NovelSourceScanRun,
  NovelSourceFile,
  NovelSourceFilePreview,
  NovelSourceDefaultSections,
  NovelSourceSectionKindResult,
  NovelImportPreviewRequest,
  NovelImportPlan,
  NovelImportResult,
  NovelImportConflict,
} from "./contracts/models/novel-sources";

export const novelSourceLimits = () => invoke<NovelSourceLimits>("novel_source_limits");

export const novelSourceRootList = (projectId: string) =>
  invoke<{ items: NovelSourceRoot[]; total: number }>("novel_source_root_list", { projectId });

export const novelSourceRootSave = (projectId: string, draft: NovelSourceRootDraft) =>
  invoke<NovelSourceRoot>("novel_source_root_save", { projectId, draft });

export const novelSourceRootDelete = (projectId: string, rootId: string) =>
  invoke<boolean>("novel_source_root_delete", { projectId, rootId });

export const novelSourceAutoScanActivate = (projectId: string, workspaceRootPath?: string | null) =>
  invoke<NovelSourceAutoScanState>("novel_source_auto_scan_activate", {
    projectId,
    workspaceRootPath: workspaceRootPath?.trim() || null,
  });

export const novelSourceAutoScanDeactivate = (projectId: string) =>
  invoke<boolean>("novel_source_auto_scan_deactivate", { projectId });

export const novelSourceScanStart = (
  projectId: string,
  rootId: string,
  mode: "full" | "incremental" | "verify" = "incremental",
) =>
  invoke<{ scan: NovelSourceScanRun }>("novel_source_scan_start", {
    projectId,
    rootId,
    mode,
  });

export const novelSourceScanStatus = (projectId: string, scanId: string) =>
  invoke<NovelSourceScanRun>("novel_source_scan_status", { projectId, scanId });

export const novelSourceScanList = (projectId: string, limit = 20) =>
  invoke<{ items: NovelSourceScanRun[] }>("novel_source_scan_list", { projectId, limit });

export const novelSourceScanCancel = (projectId: string, scanId: string) =>
  invoke<NovelSourceScanRun>("novel_source_scan_cancel", { projectId, scanId });

export const novelSourceFileList = (input: {
  projectId: string;
  rootId?: string | null;
  status?: NovelSourceParseStatus | null;
  kind?: NovelSourceMaterialKind | null;
  query?: string | null;
  limit?: number;
  offset?: number;
}) =>
  invoke<{ items: NovelSourceFile[]; total: number; truncated: boolean }>(
    "novel_source_file_list",
    {
      projectId: input.projectId,
      rootId: input.rootId ?? null,
      status: input.status ?? null,
      kind: input.kind ?? null,
      query: input.query ?? null,
      limit: input.limit ?? 200,
      offset: input.offset ?? 0,
    },
  );

export const novelSourceFilePreview = (projectId: string, fileId: string) =>
  invoke<NovelSourceFilePreview>("novel_source_file_preview", { projectId, fileId });

export const novelSourceFileSetKind = (
  projectId: string,
  fileId: string,
  kind: NovelSourceManualKind | null,
) => invoke<NovelSourceFile>("novel_source_file_set_kind", { projectId, fileId, kind });

export const novelSourceSectionSetKind = (
  projectId: string,
  fileId: string,
  sectionKey: string,
  kind: NovelSourceManualKind | null,
) =>
  invoke<NovelSourceSectionKindResult>("novel_source_section_set_kind", {
    projectId,
    fileId,
    sectionKey,
    kind,
  });

export const novelSourceDefaultSectionKeys = (projectId: string, fileIds: string[]) =>
  invoke<NovelSourceDefaultSections[]>("novel_source_default_section_keys", {
    projectId,
    fileIds,
  });

export const novelImportPreview = (
  projectId: string,
  request: NovelImportPreviewRequest,
) =>
  invoke<NovelImportPlan>("novel_import_preview", {
    projectId,
    request: {
      selections: request.selections,
      targetVolumeId: request.targetVolumeId ?? null,
      mode: request.mode ?? "new_chapters",
    },
  });

export const novelImportApply = (projectId: string, planId: string) =>
  invoke<NovelImportResult>("novel_import_apply", { projectId, planId });

export const novelImportConflictList = (
  projectId: string,
  status?: "open" | "resolved" | "dismissed" | "closed" | null,
  limit = 100,
) =>
  invoke<{ items: NovelImportConflict[]; total: number }>("novel_import_conflict_list", {
    projectId,
    status: status ?? null,
    limit,
  });

/** A dismissal closes only a stale reminder; it is not a persisted merge resolution. */
export type NovelImportConflictDecision = "keep_local" | "use_source" | "unlink" | "dismiss_stale";
export const novelImportConflictResolve = (
  projectId: string,
  conflictId: string,
  resolution: NovelImportConflictDecision,
) =>
  invoke<{ conflict: NovelImportConflict; chapterId: string | null; action: string }>(
    "novel_import_conflict_resolve",
    { projectId, conflictId, resolution },
  );
