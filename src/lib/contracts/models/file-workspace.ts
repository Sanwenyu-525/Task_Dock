//! 从 `models.ts` 拆出的文件工作区与回收站契约。
//!
//! 本文件只含类型，不放运行时代码；由 `models.ts` barrel 汇总，外部继续从 `contracts/models` 导入。

/** 目录条目（后端 file_workspace::FsEntry）。 */
export interface FsEntry {
  name: string;
  kind: "dir" | "file" | "link";
  ext: string;
  size: number | null;
  modifiedMs: number | null;
  hidden: boolean;
  /** folder/image/video/audio/text/doc/sheet/slide/archive/code/data/program/link/other */
  category: string;
}

export interface WindowsNewMenuListing {
  session: string;
  items: Array<{ id: number | null; label: string; disabled: boolean; iconDataUrl?: string }>;
}

export interface FsDirListing {
  path: string;
  entries: FsEntry[];
  /**
   * 本轮结束时从目录开头累计的已消费磁盘位置（磁盘原始序，含隐藏过滤项与
   * 元数据失败项）；恒 >= 入参 offset（offset 超界时等于目录条目总数且 hasMore=false）。
   * 翻页不要用本字段自行累加，一律用 `nextOffset`。
   */
  scanned: number;
  /**
   * 下一页的**绝对偏移**，显式等于 `scanned`；前端翻页一律用本字段，
   * 禁止再 `offset + scanned` 自行累加。`hasMore=true` 时必 > offset。
   */
  nextOffset: number;
  /**
   * 目录还有更多未返回的条目：仅因返回条数上限或扫描预算停止、且目录尚有未读条目
   * 时为 true；遍历到末尾必为 false。
   */
  hasMore: boolean;
  /** 本页读不到而跳过的条目数；旧后端可能不返回。与分页是否结束无关。 */
  skippedUnreadable?: number;
}

export interface FsDirSignature {
  exists: boolean;
  isDir: boolean;
  modifiedMs: number | null;
}

export interface FsPlace {
  name: string;
  path: string;
  /** fixed | removable | network | optical | ram | unknown */
  driveKind: string;
  /** folder = 系统目录；volume = 磁盘卷。旧后端可能不返回。 */
  entryKind?: "folder" | "volume";
  /** 卷稳定身份（Volume GUID / 合成 ID）。 */
  volumeId?: string;
  /** ready | not_ready | offline | access_denied | unknown */
  volumeStatus?: FsVolumeStatus;
  totalBytes?: number | null;
  availableBytes?: number | null;
  /** 卷标 / 文件系统 / 缓存态；目录项若归属某卷也可能携带。 */
  volumeLabel?: string | null;
  volumeFileSystem?: string | null;
  volumeStale?: boolean;
  /** 兼容 fs_places 数组：目录采集不完整；即使仅返回系统目录也会标记。 */
  catalogPartial?: boolean;
  catalogErrorCode?: string;
  /** 卷不可用时仍展示但禁止点击；旧后端缺省视为可用。 */
  available?: boolean;
  errorCode?: string | null;
}

export type FsKnownFolderKind =
  | "desktop"
  | "documents"
  | "downloads"
  | "pictures"
  | "music"
  | "videos"
  | "links"
  | "saved_games";

export interface FsKnownFolder {
  id: string;
  kind: FsKnownFolderKind;
  displayName: string;
  /** API 失败或不可解析时为 null；不回落到猜测路径。 */
  path: string | null;
  exists: boolean;
  available: boolean;
  source: "windows_known_folder";
  errorCode?: string | null;
  /** 未能重新验证时只保留旧路径供说明，不可据此打开目录。 */
  stale?: boolean;
  /** 已知目录数据的采集时间（毫秒）；保留旧数据时不更新。 */
  capturedAt?: number;
}

export type FsDriveType =
  | "fixed"
  | "removable"
  | "remote"
  | "optical"
  | "ramdisk"
  | "unknown";

export type FsVolumeStatus =
  | "ready"
  | "not_ready"
  | "offline"
  | "access_denied"
  | "unknown";

export interface FsVolumeCapabilities {
  canRead: boolean | null;
  /** 卷级写保护属性，不代表用户有文件或目录写权限。 */
  canWrite: boolean | null;
  /** 设备级安全移除能力；未知为 null，不等同于介质可以弹出。 */
  canEject: boolean | null;
  isRemovable: boolean;
  isRemote: boolean;
}

export interface FsVolumeSnapshot {
  /** Volume GUID、规范化 UNC 合成 ID 或不可跨重映射复用的临时 ID。 */
  id: string;
  /** 旧后端可能省略；临时身份不能推断为稳定网络卷。 */
  identityKind?: "volume_guid" | "remote_unc" | "temporary";
  label: string | null;
  fileSystem: string | null;
  driveType: FsDriveType;
  status: FsVolumeStatus;
  driveLetters: string[];
  mountPaths: string[];
  /** Current GUID mount enumeration failed; reported aliases may still be verified. */
  mountPathsErrorCode?: string;
  /** 不可读时为 null，禁止用 0 伪装空盘。 */
  totalBytes: number | null;
  availableBytes: number | null;
  capabilities: FsVolumeCapabilities;
  /** 取得这些快照数据的时间；失败回落到旧快照时不更新。 */
  capturedAt: number;
  /** 刷新未取得新详情，容量和标签等数据来自上一次快照。 */
  stale: boolean;
  errorCode?: string | null;
}

/** 卷目录的单次采集结果。部分成功时仍携带可用卷和刷新诊断。 */
export interface FsVolumeCatalogResult {
  items: FsVolumeSnapshot[];
  partial: boolean;
  errorCode: string | null;
  /** 最新完成的目录采集时间（毫秒）；卷自身时间见 item.capturedAt。 */
  capturedAt: number;
}

export interface FsEntryReport {
  source: string;
  target: string | null;
  status: "ok" | "failed" | "skipped" | "partial";
  reason: string | null;
  /** 稳定失败码（`FS_OP_*`）；成功/跳过为空。诊断聚合与界面分类都用它。 */
  code?: string | null;
  /** 失败阶段：prepare / transfer / recycle / cleanup。 */
  stage?: string | null;
}

export interface FsOpReport {
  /** 与诊断共享的操作 ID：前端 `startOperation()` 生成，后端原样沿用。 */
  operationId: string;
  attempted: number;
  ok: number;
  failed: number;
  skipped: number;
  /** 内容已落地但源未删除等「部分完成」条数。 */
  partial: number;
  entries: FsEntryReport[];
}

/** 完整发布后的归档产物；路径只通过按需查询返回，不进入任务广播。 */
export interface FsArchiveResult {
  path: string;
  entryCount: number;
  totalBytes: number;
}

export interface FsArchivePreview {
  entries: string[];
  entryCount: number;
  totalBytes: number;
  /** 确认解压时回传，拒绝预览后被同名替换或改写的 ZIP。 */
  sourceVersion: string;
}

export interface FsTransferDecision {
  source: string;
  strategy: "skip" | "rename" | "overwrite";
  targetIdentity?: string;
}

export interface FsStat {
  transferIdentity?: string;
  transferDecisionVersion?: number;
  path: string;
  exists: boolean;
  /** Absent on successful items and when using an older backend. */
  metadataError?: "notFound" | "permissionDenied" | "unreachable" | "unreadable";
  kind: "dir" | "file" | "link" | "missing";
  size: number | null;
  createdMs: number | null;
  modifiedMs: number | null;
  /** 最后访问时间；Windows 可能延迟更新，仅作参考。 */
  accessedMs: number | null;
  /** Windows 属性位的小写代码（readonly/hidden/system/...）。 */
  attributes: string[];
  readonly: boolean;
  hidden: boolean;
  childCount: number | null;
  childTruncated: boolean;
}

export interface FsBatchRenameItem {
  path: string;
  newName: string;
}

export interface FsHashEntry {
  path: string;
  size: number | null;
  hash: string | null;
  error: string | null;
}

/** 重复文件删除请求：后端会重新哈希保留项与待删项，校验失败时不删除。 */
export interface VerifiedDuplicateDeleteGroup {
  keepPath: string;
  deletePaths: string[];
  expectedSize: number;
  expectedHash: string;
}

export interface FsTextPreview {
  path: string;
  size: number;
  truncated: boolean;
  /** 实际解码口径（UTF-8 / UTF-8 BOM / UTF-16 LE / UTF-16 BE / UTF-8 (lossy)）。 */
  encoding: string;
  content: string;
}

/** 原始字节只读预览（图片原图 / PDF）；超限时只含前缀字节。 */
export interface FsBinaryPreview {
  path: string;
  size: number;
  truncated: boolean;
  mime: string;
  base64: string;
}

/**
 * conflict: skip | rename | overwrite
 *
 * `operationId` 可选：前端用 `startOperation("file", "workspace_copy").id` 传入，
 * 后端把同一 ID 写进业务诊断事件——这样「用户看到的那次失败」在诊断中心可以
 * 精确关联，而不是前后端各记一条互不相认的日志。
 */
export interface PreviewConflict {
  source: string;
  target: string;
  kind: "file" | "dir" | "link";
}

/** 只读操作预演结果；不执行任何文件写入。 */
export interface OperationPreview {
  effect: "copy" | "move";
  items: number;
  files: number;
  dirs: number;
  bytes: number;
  conflicts: PreviewConflict[];
  inaccessible: string[];
  duplicates: string[];
  warnings: string[];
  /** false = 统计触达条目/深度/读取上限，结果不完整。 */
  complete: boolean;
}

export type RecycleState = "present" | "missing_data" | "unreadable";

export interface RecycleItem {
  id: string;
  volume: string;
  name: string;
  originalPath: string;
  isDir: boolean;
  /** null = 目录或元数据未记录大小（UI 显示 —，绝不递归统计）。 */
  size: number | null;
  deletedMs: number;
  state: RecycleState;
  anomaly: string | null;
}

export interface RecycleVolumeStat {
  volume: string;
  items: number;
  files: number;
  folders: number;
  knownBytes: number;
  unknownSize: number;
  /** ok | partial | offline | error | scanning | stale */
  state: string;
  lastSyncMs: number;
  systemItems: number | null;
  systemBytes: number | null;
  systemCheckedMs: number | null;
  errorCode: string | null;
}

export interface RecycleStats {
  items: number;
  files: number;
  folders: number;
  knownBytes: number;
  unknownSize: number;
  volumes: RecycleVolumeStat[];
  lastSyncMs: number;
  /** empty | ready | scanning | partial | offline | error */
  state: string;
  /** index（本地索引） | system（Shell 口径） */
  source: string;
  indexedAtMs: number;
  /** >0 表示后台正在同步的卷数量。 */
  syncing: number;
}

export interface RecycleQuery {
  search?: string;
  volume?: string | null;
  kind?: "all" | "file" | "folder";
  state?: "present" | "missing" | "unreadable" | null;
  minSize?: number | null;
  maxSize?: number | null;
  deletedAfterMs?: number | null;
  deletedBeforeMs?: number | null;
  sort?: "deleted" | "name" | "size" | "path" | "volume";
  dir?: "asc" | "desc";
  offset?: number;
  limit?: number;
  /** 是否附带全表统计（10 万级为两次全表扫描，只在首页/刷新时请求）。 */
  includeStats?: boolean;
}

export interface RecyclePage {
  items: RecycleItem[];
  total: number;
  offset: number;
  limit: number;
  /** 仅首页/刷新请求统计；翻页时后端返回 null，避免每次翻页做全表聚合。 */
  stats: RecycleStats | null;
  /** 后端实测查询耗时（供性能验收记录）。 */
  queryMs: number;
}

export interface RecycleSyncStatus {
  running: boolean;
  startedMs: number;
  finishedMs: number;
  volumesDone: number;
  volumesTotal: number;
  cancelRequested: boolean;
  lastError: string | null;
}

export interface RecycleSyncVolumeOutcome {
  volume: string;
  state: string;
  items: number;
  added: number;
  updated: number;
  removed: number;
  durationMs: number;
  errorCode: string | null;
}

export interface RecycleSyncSummary {
  startedMs: number;
  finishedMs: number;
  durationMs: number;
  cancelled: boolean;
  volumes: RecycleSyncVolumeOutcome[];
  error: string | null;
}

export interface RecycleScanProgress {
  volume: string;
  phase: "enumerating" | "reading" | "writing" | "verifying" | "done";
  done: number;
  total: number;
  added: number;
  updated: number;
  removed: number;
}

export interface FileJobEntry {
  label: string;
  status: "ok" | "failed" | "skipped" | "partial";
  code: string | null;
  message: string | null;
}

export interface FileJobSnapshot {
  retryRequiresReview?: boolean;
  canUndoDelete?: boolean;
  id: string;
  /** 统一任务类型：复制/移动/重命名/删除/恢复/清空/压缩/解压。 */
  kind:
    | "copy"
    | "move"
    | "rename"
    | "delete"
    | "delete_permanent"
    | "delete_duplicates"
    | "restore"
    | "purge"
    | "empty"
    | "compress"
    | "extract";
  /**
   * pending | running | paused | cancelling | completed | partial | failed | cancelled
   * `pending` 表示已入队未开始（可安全取消）；`paused` 表示运行中任务已暂停，
   * worker 会在当前条目/批次边界等待继续；`cancelling` 表示取消已受理。
   */
  status:
    | "pending"
    | "running"
    | "paused"
    | "cancelling"
    | "completed"
    | "partial"
    | "failed"
    | "cancelled";
  total: number;
  done: number;
  ok: number;
  failed: number;
  /** 内容已落地但源未删除等「部分完成」条数。 */
  partial: number;
  skipped: number;
  /** queued | executing | verifying | done */
  phase: string;
  cancelable: boolean;
  cancelRequested: boolean;
  startedMs: number;
  finishedMs: number;
  failures: FileJobEntry[];
  message: string | null;
  /** 系统操作成功但回收站索引写入失败的条数（已标记该卷需要重新对账）。 */
  indexPending?: number;
  /** 已处理字节数（仅需读内容的任务：哈希 / 复制；其余为 0）。 */
  bytesDone?: number;
  /** 本次任务的字节总量；0 表示该任务不提供字节进度。 */
  bytesTotal?: number;
}
