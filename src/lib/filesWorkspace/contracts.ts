//! Phase 1B 契约冻结（2026-11-27）。
//!
//! 本文件只放**跨 Owner 的共享类型与服务签名**，不放实现：
//! - 前端 Store / bridge / 组件按这里的字段与语义编码；
//! - Rust 命令的 JSON 字段必须与这里 camelCase 一一对应；
//! - 新增字段只能追加可选字段，不得改既有字段含义（公开契约，兼容旧数据）。
//!
//! 归属：主 Agent（共享枢纽）。Owner A–D 只读引用，不直接改本文件；
//! 需要变更时先提契约修订，由主 Agent 串行落。

import type { FsEntry, FsStat } from "../contracts/models";

/** 目录角色。与 `project_folders.role` 的 CHECK 列表保持同一枚举。 */
export const FOLDER_ROLES = [
  "source",
  "assets",
  "documents",
  "build",
  "export",
  "reference",
  "cache",
  "custom",
] as const;
export type FolderRole = (typeof FOLDER_ROLES)[number];

/**
 * 工作区目录注册项（`file_workspace_folders` 一行）。
 *
 * 用户级、跨项目；删除项目不影响本表。`path` 为规范化绝对路径，
 * 数据库侧 `COLLATE NOCASE UNIQUE`，前端比较统一走 `pathUtils`。
 */
export interface WorkspaceFolder {
  id: string;
  path: string;
  label: string;
  role: FolderRole;
  sortOrder: number;
  createdAt: string;
}

/** 只更新给出的字段；未出现的字段保持原值，label 不允许清空。 */
export interface WorkspaceFolderPatch {
  label?: string;
  role?: FolderRole;
  sortOrder?: number;
}

/**
 * 项目目录绑定（`project_folders` 一行）。
 *
 * 项目级；`projectId` 外键到 `workspace_projects` 并随项目删除级联。
 * `folderId` 只是对 `WorkspaceFolder.id` 的可选软引用，可为 null，**不做外键级联**，
 * 也不参与权限判定；`path` 才是事实源。
 */
export interface ProjectFolderBinding {
  projectId: string;
  folderId: string | null;
  path: string;
  role: FolderRole;
  sortOrder: number;
  createdAt: string;
}

/** 工作区目录 CRUD；对应 `file_workspace_folders`，不是磁盘目录。 */
export interface WorkspaceFolderService {
  list(): Promise<WorkspaceFolder[]>;
  add(input: { path: string; label?: string; role?: FolderRole }): Promise<WorkspaceFolder>;
  update(
    id: string,
    patch: Partial<Pick<WorkspaceFolder, "label" | "role" | "sortOrder">>,
  ): Promise<WorkspaceFolder>;
  remove(id: string): Promise<void>;
}

/** 项目多目录最小依赖切片（供 `FW-SEARCH-001` 的项目来源使用）。 */
export interface ProjectFolderService {
  list(projectId: string): Promise<ProjectFolderBinding[]>;
  bind(input: {
    projectId: string;
    path: string;
    role?: FolderRole;
    folderId?: string | null;
  }): Promise<ProjectFolderBinding>;
  unbind(projectId: string, path: string): Promise<void>;
}

/** 文件操作进度状态；`paused` 只由显式暂停进入，运行中不得回退。 */
export const FILE_OPERATION_STATUSES = [
  "pending",
  "running",
  "paused",
  "cancelling",
  "completed",
  "partial",
  "failed",
  "cancelled",
] as const;
export type FileOperationStatus = (typeof FILE_OPERATION_STATUSES)[number];

/**
 * 操作进度快照（`FW-OPS-002`）。
 *
 * 字节/速度/ETA 是**可选能力**：不提供时统一为 null，UI 不得用 0 冒充“已完成 0 字节”。
 * `currentItem` 只放展示名或完整路径，不含正文；终态后不得再变化。
 */
export interface FileOperationProgress {
  operationId: string;
  status: FileOperationStatus;
  totalItems: number;
  doneItems: number;
  /** null = 该任务不提供字节进度（不是 0）。 */
  totalBytes: number | null;
  completedBytes: number | null;
  speedBytesPerSecond: number | null;
  estimatedRemainingMs: number | null;
  currentItem: string | null;
  cancelable: boolean;
  paused: boolean;
  updatedAtMs: number;
}

/** 暂停/继续/重试只通过显式调用；不可取消时 `cancelable=false`，UI 不显示假取消。 */
export interface OperationProgressService {
  get(operationId: string): Promise<FileOperationProgress | null>;
  pause(operationId: string): Promise<void>;
  resume(operationId: string): Promise<void>;
  retry(operationId: string): Promise<string>;
}

/** 与 Rust `parse_conflict` 的允许值一致；`rename` 即“保留两者（自动重命名）”。 */
export const FILE_CONFLICT_RESOLUTIONS = ["skip", "overwrite", "rename"] as const;
export type FileConflictResolution = (typeof FILE_CONFLICT_RESOLUTIONS)[number];

/** 决策作用域：只影响当前冲突，或对本任务剩余冲突生效。 */
export type ConflictApplyScope = "item" | "remaining";

export interface FileConflict {
  /** 任务内稳定 ID；重新预演后不得复用。 */
  id: string;
  source: string;
  target: string;
  targetKind: "dir" | "file" | "link" | "missing";
}

export interface FileConflictDecision {
  conflictId: string;
  resolution: FileConflictResolution;
  applyTo: ConflictApplyScope;
}

/** 逐项冲突决策；默认不静默覆盖，取消必须保持目标不变。 */
export interface FileConflictService {
  list(operationId: string): Promise<FileConflict[]>;
  resolve(operationId: string, decision: FileConflictDecision): Promise<void>;
  resolveAll(operationId: string, resolution: FileConflictResolution): Promise<void>;
}

export interface SearchSource {
  paneId: string;
  label: string;
  path: string;
}

export interface SearchHit {
  paneId: string;
  paneLabel: string;
  dirPath: string;
  entry: FsEntry;
  /** 完整路径，供定位与哈希使用。 */
  path: string;
}

export interface SearchOptions {
  query: string;
  /** 不带点的小写扩展名；空 = 不限。 */
  extensions: string[];
  /** 文件类别（folder/image/video/audio/text/doc/sheet/slide/archive/code/data/program/link/other）。 */
  category: string | null;
  modifiedWithinDays: number | null;
  /** 文件字节下限/上限；null/缺省 = 不限。目录不参与大小过滤。 */
  minSize?: number | null;
  maxSize?: number | null;
  /** 是否包含 Windows 隐藏项；缺省 false。 */
  includeHidden?: boolean;
  maxDepth: number;
  maxResults: number;
  /** 硬上限：最多进入多少个目录，避免误选大目录后长时间扫描。 */
  maxDirs: number;
}

export interface SearchProgress {
  dirsVisited: number;
  filesScanned: number;
  hits: number;
  currentDir: string;
}

export interface SearchResult {
  hits: SearchHit[];
  dirsVisited: number;
  filesScanned: number;
  /**
   * 因结果数上限、目录数上限、扫描预算耗尽或分页停滞而未读全。
   * 普通中间页 `hasMore=true` 是正常分页，**不**置 truncated。
   */
  truncated: boolean;
  failedDirs: number;
  cancelled: boolean;
  /**
   * 完整读完所有选中目录：未命中任何上限、未取消、无读取失败目录、无分页停滞。
   * `truncated`/`cancelled`/`failedDirs` 字段保持对外兼容，本字段是合并后的完整性结论。
   */
  complete: boolean;
}

/** 搜索会话状态；`incomplete` 表示有上限/失败目录，不是失败。 */
export const FILE_SEARCH_STATUSES = [
  "idle",
  "running",
  "cancelling",
  "completed",
  "cancelled",
  "incomplete",
  "failed",
] as const;
export type FileSearchStatus = (typeof FILE_SEARCH_STATUSES)[number];

/**
 * 搜索会话（`FW-SEARCH-003`）。
 *
 * `generation` 单调递增：a→ab→abc 只允许最后一代回写；取消后晚到的结果按代际丢弃。
 */
export interface FileSearchSession {
  id: string;
  generation: number;
  status: FileSearchStatus;
  options: SearchOptions;
  progress: SearchProgress | null;
  result: SearchResult | null;
  startedAtMs: number;
  finishedAtMs: number | null;
  error: string | null;
}

/** 搜索会话 API；前端防抖与代际由实现层负责，调用方只看状态。 */
export interface SearchSessionService {
  start(options: SearchOptions): Promise<FileSearchSession>;
  update(sessionId: string, options: SearchOptions): Promise<FileSearchSession>;
  cancel(sessionId: string): Promise<void>;
  get(sessionId: string): Promise<FileSearchSession | null>;
}

/**
 * 单文件详细信息（`FW-INFO-001`）。
 *
 * 直接扩展 `FsStat`：`name/ext` 由前端从 path 派生但显式返回，避免各语言路径分隔符差异。
 * `accessedMs` 在 Windows 上可能延迟更新，UI 必须标注“仅供参考”。
 */
export interface FileMetadata extends FsStat {
  name: string;
  ext: string;
}

/** 多选摘要；`unknownSizeCount` 让“总大小”不把未知项当 0。 */
export interface SelectionMetadata {
  count: number;
  files: number;
  dirs: number;
  totalBytes: number;
  unknownSizeCount: number;
  byCategory: Record<string, number>;
}

export interface FileMetadataService {
  get(path: string): Promise<FileMetadata>;
  getSelection(paths: string[]): Promise<SelectionMetadata>;
}

/** 系统动作；`openWith` 必须带 `appId`，其余不得携带。 */
export const SYSTEM_ACTION_KINDS = [
  "openDefault",
  "openWith",
  "reveal",
  "openTerminal",
  "showProperties",
] as const;
export type SystemActionKind = (typeof SYSTEM_ACTION_KINDS)[number];

export interface SystemActionRequest {
  kind: SystemActionKind;
  path: string;
  appId?: string | null;
}

export interface SystemActionResult {
  kind: SystemActionKind;
  path: string;
  ok: boolean;
  /** 失败时必须给可读原因；成功为 null。 */
  error: string | null;
}

/** `FW-SYS-001`：失败不吞异常，统一返回结果并由 UI 转 toast。 */
export interface SystemActionService {
  run(request: SystemActionRequest): Promise<SystemActionResult>;
}

export function isFolderRole(value: unknown): value is FolderRole {
  return typeof value === "string" && (FOLDER_ROLES as readonly string[]).includes(value);
}

export function isFileConflictResolution(
  value: unknown,
): value is FileConflictResolution {
  return (
    typeof value === "string" &&
    (FILE_CONFLICT_RESOLUTIONS as readonly string[]).includes(value)
  );
}

export function isSystemActionKind(value: unknown): value is SystemActionKind {
  return (
    typeof value === "string" &&
    (SYSTEM_ACTION_KINDS as readonly string[]).includes(value)
  );
}

/**
 * 系统动作请求的静态校验；返回 null 表示可执行。
 *
 * 这里只校验契约形状，不判断路径是否存在（存在性由 Rust 侧 `fs_*` 命令负责）。
 */
export function validateSystemActionRequest(
  request: SystemActionRequest,
): string | null {
  if (!isSystemActionKind(request.kind)) return "unknown_kind";
  if (!request.path) return "empty_path";
  if (request.kind === "openWith" && !request.appId) return "missing_app_id";
  if (request.kind !== "openWith" && request.appId) return "unexpected_app_id";
  return null;
}
