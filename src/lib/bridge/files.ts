//! files 域的 IPC 封装：文件工作区、编辑器读写与回收站。
//!
//! 2026-12-13（P0-5）自 `src/lib/bridge.ts` 按域拆出：只搬位置，不导出名与命令，
//! 调用方仍从 `lib/bridge` 导入同一批符号。文件内统一经 `../errors` 的 invokeCommand，
//! 不直连 `@tauri-apps/api/core`。

import { invokeCommand as invoke } from "../errors";
import { listen } from "@tauri-apps/api/event";
import type { UnlistenFn } from "@tauri-apps/api/event";
import type { FolderRole, WorkspaceFolder, WorkspaceFolderPatch } from "../filesWorkspace/contracts";
import type { FsDirListing, FsDirSignature, FsPlace, FsKnownFolder, FsVolumeCatalogResult, FsArchivePreview, FsArchiveResult, FsOpReport, FsStat, FsBatchRenameItem, FsHashEntry, VerifiedDuplicateDeleteGroup, FsBinaryPreview, FsTextPreview, OperationPreview, RecycleStats, RecycleQuery, RecyclePage, RecycleSyncStatus, RecycleSyncSummary, RecycleScanProgress, FileJobSnapshot } from "../contracts/models";
export const fsListDir = (path: string, showHidden: boolean, offset = 0) =>
  invoke<FsDirListing>("fs_list_dir", { path, showHidden, offset });

export const fsDirSignature = (path: string) =>
  invoke<FsDirSignature>("fs_dir_signature", { path });

export const fsPlaces = () => invoke<FsPlace[]>("fs_places");

export const fsKnownFoldersList = () =>
  invoke<FsKnownFolder[]>("fs_known_folders_list");

export const fsVolumeCatalogGet = (force = false) =>
  invoke<FsVolumeCatalogResult>("fs_volume_catalog_get", { force });

export const fsVolumeCatalogRefresh = (afterDriveChange = false) =>
  afterDriveChange
    ? invoke<FsVolumeCatalogResult>("fs_volume_catalog_refresh", { afterDriveChange })
    : invoke<FsVolumeCatalogResult>("fs_volume_catalog_refresh");

export const fsMapNetworkDrive = () =>
  invoke<"completed" | "cancelled">("fs_map_network_drive");

export const fsDisconnectNetworkDrive = (root: string, volumeId: string) =>
  invoke<"completed" | "cancelled">("fs_disconnect_network_drive", { root, volumeId });

export const fsCreateDir = (parent: string, name: string) =>
  invoke<string>("fs_create_dir", { parent, name });

export const fsCreateFile = (parent: string, name: string) =>
  invoke<string>("fs_create_file", { parent, name });

export const fsWindowsNewMenuList = (parent: string) =>
  invoke<import("../contracts/models/file-workspace").WindowsNewMenuListing>("fs_windows_new_menu_list", { parent });

export const fsWindowsNewMenuCreate = (session: string, id: number) =>
  invoke<void>("fs_windows_new_menu_create", { session, id });

export const fsWindowsNewMenuDismiss = (session: string) =>
  invoke<void>("fs_windows_new_menu_dismiss", { session });

export const fsPreviewZip = (path: string) => invoke<FsArchivePreview>("fs_archive_preview", { path });

export const fsCompressJobStart = (paths: string[], operationId?: string) =>
  invoke<FileJobSnapshot>("fs_compress_job_start", { paths, operationId });

export const fsExtractJobStart = (path: string, targetParent: string | undefined, expectedVersion: string, operationId?: string) =>
  invoke<FileJobSnapshot>("fs_extract_job_start", { path, targetParent, expectedVersion, operationId });

export const fsArchiveJobResult = (jobId: string) =>
  invoke<FsArchiveResult | null>("fs_archive_job_result", { jobId });

export const fsRename = (path: string, newName: string) =>
  invoke<string>("fs_rename", { path, newName });

/** 批量重命名：后端逐项校验/执行，返回真实 ok/failed/skipped 与失败原因。 */
export const fsBatchRename = (items: FsBatchRenameItem[], operationId?: string) =>
  invoke<FsOpReport>("fs_batch_rename", { items, operationId });

export const fsHashFiles = (paths: string[]) => invoke<FsHashEntry[]>("fs_hash_files", { paths });

/** 真实卷键：Volume GUID / 卷挂载根；null 表示无法判定，调用方按跨卷安全复制。 */
export const fsVolumeKeys = (paths: string[]) =>
  invoke<Array<string | null>>("fs_volume_keys", { paths });

/** 大图预览（按需解码，不写 256px 缩略图缓存）。 */
export const fsPreviewImage = (path: string) =>
  invoke<string | null>("fs_preview_image", { path });

/** 文本/代码只读预览（最多 2 MiB，二进制拒绝）。 */
export const fsReadText = (path: string, maxBytes?: number) =>
  invoke<FsTextPreview>("fs_read_text", { path, maxBytes });

/** 原始字节只读预览（图片原图 / PDF；默认 32 MiB，上限 64 MiB）。 */
export const fsReadBinary = (path: string, maxBytes?: number) =>
  invoke<FsBinaryPreview>("fs_read_binary", { path, maxBytes });

/** 视频/音频预览 URL（短期 token + 自定义协议，支持 Range）。 */
export const fsPreviewMediaUrl = (path: string) =>
  invoke<string>("fs_preview_media_url", { path });

/** 关闭/切换预览时释放媒体 token，避免短期 token 槽位积压。 */
export const fsReleasePreviewUrl = (url: string) =>
  invoke<void>("fs_release_preview_url", { url });

export const fsPreviewOperation = (
  paths: string[],
  targetDir: string,
  effect: "copy" | "move",
) => invoke<OperationPreview>("fs_preview_operation", { paths, targetDir, effect });

export const fsCopyPaths = (paths: string[], targetDir: string, conflict: string, operationId?: string) =>
  invoke<FsOpReport>("fs_copy_paths", { paths, targetDir, conflict, operationId });

/** conflict: skip | rename | overwrite */
export const fsMovePaths = (paths: string[], targetDir: string, conflict: string, operationId?: string) =>
  invoke<FsOpReport>("fs_move_paths", { paths, targetDir, conflict, operationId });

export const fsDeletePaths = (paths: string[], permanent: boolean, operationId?: string) =>
  invoke<FsOpReport>("fs_delete_paths", { paths, permanent, operationId });

/** 重复文件专用删除：每个组必须保留一项，后端重新 SHA-256 后才进回收站。 */
export const fsDeleteVerifiedDuplicates = (
  groups: VerifiedDuplicateDeleteGroup[],
  operationId?: string,
) => invoke<FileJobSnapshot>("fs_delete_verified_duplicates", { groups, operationId });

export const fsStat = (paths: string[], includeTransferIdentity?: boolean) =>
  invoke<FsStat[]>("fs_stat", { paths, ...(includeTransferIdentity ? { includeTransferIdentity } : {}) });

/** 目录可用性只读探测：用于地址栏提交前的分类校验（不存在/非目录/无权限/网络不可达）。 */
export type FsDirProbeStatus =
  | "ok"
  | "notFound"
  | "notDir"
  | "denied"
  | "unreachable"
  | "unreadable"
  | "invalid";

export type FsDirProbe = { path: string; status: FsDirProbeStatus; message?: string };

export const fsProbeDirectory = (path: string) =>
  invoke<FsDirProbe>("fs_probe_directory", { path });

export const fsOpen = (path: string) => invoke<void>("fs_open", { path });

export const fsReveal = (path: string) => invoke<void>("fs_reveal", { path });

/** Windows「打开方式」选择器（Shell openas 动词）。 */
export const fsOpenWith = (path: string) => invoke<void>("fs_open_with", { path });

/** Windows 原生属性页（与内部只读属性对话框区分）。 */
export const fsShowProperties = (path: string) => invoke<void>("fs_show_properties", { path });

/** 可显式选择的终端；不传时 Rust 侧保持「Windows Terminal 优先、CMD 回退」。 */
export type FsTerminalKind = "cmd" | "powershell" | "pwsh" | "wt";

/** 在终端中打开：目录直接打开；文件打开其父目录（可选终端类型）。 */
export const fsOpenTerminal = (path: string, terminalKind?: FsTerminalKind) =>
  invoke<void>("fs_open_terminal", { path, ...(terminalKind ? { terminalKind } : {}) });

/** 缩略图（PNG data URL）；无处理器返回 null，由前端回落类型图标。 */
export const fsThumbnail = (path: string, maxPx: number, iconFallback = false) =>
  invoke<string | null>("fs_thumbnail", { path, maxPx, iconFallback });

// 目录注册表（v111）：用户级目录与项目级绑定分表。参数 camelCase 对齐 Rust。
export const fileWorkspaceFoldersList = () =>
  invoke<WorkspaceFolder[]>("file_workspace_folders_list");

export const fileWorkspaceFolderAdd = (path: string, label?: string, role?: FolderRole) =>
  invoke<WorkspaceFolder>("file_workspace_folder_add", { path, label, role });

export const fileWorkspaceFolderUpdate = (id: string, patch: WorkspaceFolderPatch) =>
  invoke<WorkspaceFolder>("file_workspace_folder_update", { id, patch });

export const fileWorkspaceFolderRemove = (id: string) =>
  invoke<void>("file_workspace_folder_remove", { id });

/** 任务是否已结束（前端不得把末态任务继续当运行中轮询）。 */
export const isFileJobTerminal = (job: FileJobSnapshot): boolean =>
  job.status === "completed" ||
  job.status === "partial" ||
  job.status === "failed" ||
  job.status === "cancelled";

export const recycleStats = () => invoke<RecycleStats>("recycle_stats");

export const recycleList = (query: RecycleQuery) => invoke<RecyclePage>("recycle_list", { query });

export const recycleSync = (force = false) =>
  invoke<RecycleSyncStatus>("recycle_sync", { force });

export const recycleSyncStatus = () => invoke<RecycleSyncStatus>("recycle_sync_status");

export const recycleSyncCancel = () => invoke<void>("recycle_sync_cancel");

export const recycleRestore = (ids: string[], conflict: "skip" | "rename", operationId?: string) =>
  invoke<FileJobSnapshot>("recycle_restore", { ids, conflict, operationId });

export const recyclePurge = (ids: string[], operationId?: string) =>
  invoke<FileJobSnapshot>("recycle_purge", { ids, operationId });

export const recycleEmpty = (volumes: string[] | null, operationId?: string) =>
  invoke<FileJobSnapshot>("recycle_empty", { volumes, operationId });

export const fsDeleteJobStart = (paths: string[], permanent: boolean, operationId?: string) =>
  invoke<FileJobSnapshot>("fs_delete_job_start", { paths, permanent, operationId });

export const fsUndoDeleteJobStart = (jobId: string) =>
  invoke<FileJobSnapshot>("fs_undo_delete_job_start", { jobId });

/** 批量复制任务：立即返回任务快照，进度经 `recycle:job-progress` 推送。
 * `traceId` 可选诊断链路标识：只做诊断关联（异步 worker 显式传参），不参与鉴权。 */
export const fsCopyJobStart = (
  paths: string[],
  targetDir: string,
  conflict: "skip" | "rename" | "overwrite" = "rename",
  operationId?: string,
  traceId?: string | null,
  decisions?: import("../contracts/models/file-workspace").FsTransferDecision[],
) =>
  invoke<FileJobSnapshot>("fs_copy_job_start", {
    paths,
    targetDir,
    conflict,
    operationId,
    traceId: traceId ?? null,
    ...(decisions ? { decisions } : {}),
  });

/** 批量移动任务：语义同复制，在顶层条目间取消，当前文件/目录需先完成。 */
export const fsMoveJobStart = (
  paths: string[],
  targetDir: string,
  conflict: "skip" | "rename" | "overwrite" = "rename",
  operationId?: string,
  traceId?: string | null,
  decisions?: import("../contracts/models/file-workspace").FsTransferDecision[],
) =>
  invoke<FileJobSnapshot>("fs_move_job_start", {
    paths,
    targetDir,
    conflict,
    operationId,
    traceId: traceId ?? null,
    ...(decisions ? { decisions } : {}),
  });

export const fsJobStatus = (jobId: string) => invoke<FileJobSnapshot>("fs_job_status", { jobId });

export const fsDragOut = (paths: string[]) => invoke<void>("fs_drag_out", { paths });

/** 按需读取复制/移动/重命名完整逐项结果；null 表示尚无报告，任务过期会拒绝。 */
export const fsJobReport = (jobId: string) => invoke<FsOpReport | null>("fs_job_report", { jobId });

export const fsBatchRenameJobStart = (items: FsBatchRenameItem[], operationId?: string) =>
  invoke<FileJobSnapshot>("fs_batch_rename_job_start", { items, operationId });

export const fsJobCancel = (jobId: string) => invoke<boolean>("fs_job_cancel", { jobId });

export const fsJobPause = (jobId: string) => invoke<boolean>("fs_job_pause", { jobId });

export const fsJobResume = (jobId: string) => invoke<boolean>("fs_job_resume", { jobId });

export const fsJobRetry = (jobId: string, operationId?: string) =>
  invoke<FileJobSnapshot>("fs_job_retry", { jobId, operationId });

export const fsJobs = () => invoke<FileJobSnapshot[]>("fs_jobs");

export const onRecycleJobProgress = (cb: (snapshot: FileJobSnapshot) => void): Promise<UnlistenFn> =>
  listen<FileJobSnapshot>("recycle:job-progress", (event) => cb(event.payload));

export const onRecycleSyncProgress = (cb: (progress: RecycleScanProgress) => void): Promise<UnlistenFn> =>
  listen<RecycleScanProgress>("recycle:sync-progress", (event) => cb(event.payload));

export const onRecycleSyncDone = (cb: (summary: RecycleSyncSummary) => void): Promise<UnlistenFn> =>
  listen<RecycleSyncSummary>("recycle:sync-done", (event) => cb(event.payload));
