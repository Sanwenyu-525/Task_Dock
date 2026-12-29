//! External source ingestion DTOs; exact public shapes from the tested bridge.

export interface NovelSourceLimits {
  maxFileBytes: number;
  maxFiles: number;
  maxSections: number;
  maxImportFiles: number;
  maxImportTotalBytes: number;
  maxImportSections: number;
  maxDepth: number;
}

export interface NovelSourceAutoScanState {
  active: boolean;
  projectId: string | null;
  rootCount: number;
}

export interface NovelSourceScanChangedEvent {
  projectId: string;
  rootId: string;
  scanId: string;
  trigger: "auto" | "manual";
  phase: "started" | "settled";
}

export type NovelSourceParseStatus =
  | "pending"
  | "parsed"
  | "unsupported"
  | "too_large"
  | "unreadable"
  | "missing"
  | "duplicate";

export interface NovelSourceRoot {
  id: string;
  projectId: string;
  folderPath: string;
  sourceKind: "project_root" | "project_folder";
  role: "source" | "reference" | "documents";
  enabled: boolean;
  recursive: boolean;
  maxDepth: number;
  includeHidden: boolean;
  includeExtensions: string[];
  excludePatterns: string[];
  status: "unbound" | "disabled" | "ready" | "missing" | "permission_denied";
  lastScanAt: string | null;
  lastScanId: string | null;
  fileCount: number;
  readyCount: number;
  createdAt: string;
  updatedAt: string;
}

export interface NovelSourceRootDraft {
  rootId?: string | null;
  folderPath: string;
  role?: "source" | "reference" | "documents";
  enabled?: boolean;
  recursive?: boolean;
  maxDepth?: number;
  includeHidden?: boolean;
  includeExtensions?: string[];
  excludePatterns?: string[];
}

export type NovelSourceScanStatus =
  | "queued"
  | "running"
  | "succeeded"
  | "partial"
  | "failed"
  | "cancelled";

export interface NovelSourceScanRun {
  id: string;
  projectId: string;
  rootId: string;
  mode: "full" | "incremental" | "verify";
  status: NovelSourceScanStatus;
  startedAt: string;
  finishedAt: string | null;
  filesSeen: number;
  filesParsed: number;
  filesSkipped: number;
  filesFailed: number;
  filesNew: number;
  filesChanged: number;
  filesUnchanged: number;
  filesMissing: number;
  filesDuplicate: number;
  bytesRead: number;
  budgetExceeded: boolean;
  errorCode: string | null;
  errorMessage: string | null;
}

export type NovelSourceMaterialKind = "chapter" | "setting" | "outline" | "other" | "unknown";
export type NovelSourceManualKind = Exclude<NovelSourceMaterialKind, "unknown">;
export type NovelSourceMaterialSource = "manual" | "auto" | "unknown";

export interface NovelSourceFile {
  id: string;
  projectId: string;
  rootId: string;
  relativePath: string;
  fileName: string;
  ext: string;
  sizeBytes: number;
  modifiedMs: number | null;
  contentHash: string | null;
  parseStatus: NovelSourceParseStatus;
  sectionCount: number;
  importedChapterCount: number;
  lastScanId: string | null;
  lastSeenAt: string;
  errorCode: string | null;
  materialKind: NovelSourceMaterialKind;
  materialSource: NovelSourceMaterialSource;
  candidateKind: NovelSourceMaterialKind;
  candidateReason: string;
  manualKind: NovelSourceManualKind | null;
}

export interface NovelSourceSection {
  key: string;
  title: string;
  level: number;
  ordinal: number;
  startScalar: number;
  endScalar: number;
  startUtf16: number;
  endUtf16: number;
  startLine: number;
  endLine: number;
  charCount: number;
  contentHash: string;
  excerpt: string;
  confidence: number;
  materialKind: NovelSourceMaterialKind;
  materialSource: NovelSourceMaterialSource;
  candidateKind: NovelSourceMaterialKind;
  candidateReason: string;
  manualKind: NovelSourceManualKind | null;
}

export interface NovelSourceSectionKindResult {
  fileId: string;
  sectionKey: string;
  manualKind: NovelSourceManualKind | null;
  materialKind: NovelSourceMaterialKind;
  materialSource: NovelSourceMaterialSource;
}

export interface NovelSourceDefaultSections {
  fileId: string;
  keys: string[];
  total: number;
}

export interface NovelSourceFilePreview {
  file: NovelSourceFile;
  encoding: string;
  hasBom: boolean;
  charCount: number;
  lineCount: number;
  splitMethod: string;
  sections: NovelSourceSection[];
  textPreview: string;
  truncated: boolean;
}

export interface NovelImportSelection {
  fileId: string;
  sectionKeys?: string[] | null;
}

export type NovelImportMode = "new_chapters" | "chapter_files";

export interface NovelImportPreviewRequest {
  selections: NovelImportSelection[];
  targetVolumeId?: string | null;
  mode?: NovelImportMode;
}

export type NovelImportAction = "create" | "update" | "link" | "skip" | "conflict";

export interface NovelImportPlanItem {
  key: string;
  fileId: string;
  relativePath: string;
  sectionKey: string;
  title: string;
  ordinal: number;
  action: NovelImportAction;
  matchKind: string;
  chapterId: string | null;
  chapterTitle: string | null;
  sourceHash: string;
  localHash: string | null;
  baseSourceHash: string | null;
  baseLocalHash: string | null;
  charCount: number;
  reason: string | null;
}

export interface NovelImportPlan {
  planId: string;
  planHash: string;
  projectId: string;
  mode: string;
  targetVolumeId: string | null;
  createdAt: string;
  expiresAt: string;
  files: Array<{
    fileId: string;
    relativePath: string;
    fileName: string;
    contentHash: string;
    encoding: string;
    sectionCount: number;
  }>;
  items: NovelImportPlanItem[];
  summary: {
    total: number;
    create: number;
    update: number;
    link: number;
    skip: number;
    conflict: number;
  };
}

export interface NovelImportResult {
  planId: string;
  appliedAt: string;
  created: number;
  updated: number;
  linked: number;
  skipped: number;
  conflicts: number;
  chapters: Array<{ chapterId: string; title: string; action: NovelImportAction }>;
}

export interface NovelImportConflict {
  id: string;
  projectId: string;
  chapterId: string | null;
  chapterTitle: string | null;
  provenanceId: string | null;
  relativePath: string | null;
  sectionKey: string | null;
  kind: "source_changed_local_changed" | "source_missing" | "source_moved" | "chapter_missing";
  status: "open" | "resolved" | "dismissed";
  resolution: "keep_local" | "use_source" | "merge" | "unlink" | null;
  sourceHash: string | null;
  localHash: string | null;
  baseSourceHash: string | null;
  baseLocalHash: string | null;
  detail: string;
  detectedAt: string;
  resolvedAt: string | null;
}
