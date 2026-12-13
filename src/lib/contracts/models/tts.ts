//! 从 `models.ts` 拆出的音频通知、语音资产与绑定契约。
//!
//! 本文件只含类型，不放运行时代码；由 `models.ts` barrel 汇总，外部继续从 `contracts/models` 导入。

export interface TtsVoiceInfo {
  id: string;
  name: string;
  language: string;
  gender: "male" | "female" | "unknown";
  /** 合成引擎 ID：系统语音固定 `system`；高品质引擎为其模型 ID */
  engine: string;
  available: boolean;
}

/**
 * 引擎元数据：`available=false` 时 UI 必须如实展示原因，
 * 不得伪造音色、不得静默回退（后端同样拒绝不可用引擎的合成请求）。
 */
export interface TtsEngineInfo {
  id: string;
  name: string;
  available: boolean;
  /** not_integrated | unsupported_platform；可用时为空 */
  reason: string;
  detail: string;
  requiresDownload: boolean;
}

export interface TtsVoicesReport {
  ok: boolean;
  code: string;
  message: string;
  voices: TtsVoiceInfo[];
  engines: TtsEngineInfo[];
  hasChineseMale: boolean;
  hasChineseFemale: boolean;
  platform: string;
}

export interface TtsSynthesisReport {
  ok: boolean;
  code: string;
  message: string;
  dataUrl?: string;
  contentType?: string;
  voiceId?: string;
  voiceName?: string;
  language?: string;
  gender?: string;
  requestedVoiceId?: string;
  /** 请求语音不可用、系统实际回退到另一语音（UI 应如实提示，不伪装） */
  voiceFallback: boolean;
  /** 来自持久化缓存（未重新合成） */
  cached: boolean;
  persisted: boolean;
  bytes: number;
  latencyMs: number;
}

export interface TtsCacheReport {
  ok: boolean;
  enabled: boolean;
  bytes: number;
  files: number;
  maxBytes: number;
  hits: number;
  misses: number;
  writes: number;
  evictions: number;
  memoryHits: number;
  failedFiles?: number;
  skippedFiles?: number;
  status?: "ready" | "partial" | "unavailable";
  errorCode?: string;
  errorMessage?: string;
}

export interface TtsCacheClearReport {
  ok: boolean;
  freedBytes: number;
  removedFiles: number;
  failedFiles?: number;
  skippedFiles?: number;
  status?: "success" | "partial" | "failed";
  errorCode?: string;
  errorMessage?: string;
}

export type VoiceEventKind =
  | "agent_started"
  | "agent_done"
  | "agent_done_multiple"
  | "agent_waiting"
  | "agent_failed"
  | "agent_disconnected"
  | "task_due"
  | "reminder";

export type VoiceRouteMode = "auto" | "system" | "custom";

export interface VoiceAsset {
  id: string;
  displayName: string;
  mediaType: "audio/mpeg" | "audio/wav";
  durationMs: number;
  sizeBytes: number;
}

export interface VoiceBinding {
  eventKind: VoiceEventKind;
  assetId: string;
}

export interface VoicePack {
  id: string;
  name: string;
  storageBytes: number;
  assets: VoiceAsset[];
  bindings: VoiceBinding[];
}

export interface VoiceClip {
  assetId: string;
  mediaType: VoiceAsset["mediaType"];
  durationMs: number;
}

export interface VoiceAssetImportResult {
  ok: boolean;
  code: string;
  asset?: VoiceAsset;
  /** 超过建议时长但未超过硬上限时为 true。 */
  durationWarning?: boolean;
}

export interface VoiceDeleteResult {
  /** 数据库删除已提交成功。 */
  deleted: boolean;
  /** 仍有孤儿文件待后续重试清理。 */
  cleanupPending: boolean;
  /** 清理警告代码，成功清理时为 null。 */
  cleanupWarning?: string | null;
  /** 本次实际解除引用的资源数。 */
  removedAssets: number;
  /** 本次实际确认释放的字节。 */
  freedBytes: number;
}

export type ResourceCleanupCategory = "temporary" | "tts" | "orphan_thumbnails";

export type ResourceAvailability = "ready" | "partial" | "unavailable";

export type ResourceCleanupStatus = "success" | "partial" | "failed" | "skipped";

/** 进程状态只表达可解释的观察结果，不构成「应该结束」的建议。 */
export type ResourceProcessStatus = "normal" | "high_usage" | "exited" | "unknown";

/** 归属分级：名称匹配只作线索，不作为所有权证明。 */
export type ResourceProcessAssociation =
  | "self"
  | "managed_child"
  | "project_dev"
  | "external_tool"
  | "unknown_owner";

export type ResourceProcessBasis =
  | "self"
  | "parent_chain"
  | "image_path"
  | "name_and_path"
  | "unverified";

export interface ResourceProcessSnapshot {
  pid: number;
  name: string;
  cpuPercent: number | null;
  cpuWindowMs: number;
  workingSetBytes: number | null;
  privateBytes: number | null;
  uptimeSecs: number | null;
  status: ResourceProcessStatus;
}

export interface ResourceProcessRow extends ResourceProcessSnapshot {
  association: ResourceProcessAssociation;
  associationBasis: ResourceProcessBasis;
}

export interface ResourceProcessDiagnostics {
  sampledAt: string;
  cpuWindowMs: number;
  supported: boolean;
  truncated: boolean;
  /** 名称匹配但归属未确认、被折叠未展示的外部工具数量。 */
  omittedExternal: number;
  /** 归属不明、被折叠未展示的进程数量。 */
  omittedUnknown: number;
  processes: ResourceProcessRow[];
}

export interface ResourceSnapshot {
  sampledAt: string;
  application: {
    knownCacheBytes: number | null;
    knownCacheFiles: number | null;
    status: ResourceAvailability;
  };
  memory: {
    totalBytes: number | null;
    availableBytes: number | null;
  };
  /** Optional for older snapshots; never treat unavailable as a successful empty inventory. */
  diskCatalogStatus?: "ready" | "partial" | "unavailable";
  diskCatalogErrorCode?: string | null;
  /** 只读枚举的全部逻辑卷；数据目录所在卷排首位（界面据此显示主盘）。 */
  disks: Array<{
    volume: string;
    kind: "fixed" | "removable" | "remote" | "ramdisk" | "optical" | "unknown";
    totalBytes: number | null;
    availableBytes: number | null;
    stale?: boolean;
  }>;
  process: ResourceProcessSnapshot;
}

export interface ResourceCleanupCategoryPreview {
  category: ResourceCleanupCategory;
  status: ResourceAvailability | "incomplete";
  candidates: number;
  estimatedBytes: number;
  protectedFiles: number;
  skippedFiles: number;
  errorCode?: string;
  errorMessage?: string;
}

export interface ResourceCleanupPreview {
  previewId: string;
  createdAt: string;
  expiresAt: string;
  categories: ResourceCleanupCategoryPreview[];
  totalCandidates: number;
  totalEstimatedBytes: number;
}

export interface ResourceCleanupCategoryResult {
  category: ResourceCleanupCategory;
  status: ResourceCleanupStatus;
  candidates: number;
  estimatedBytes: number;
  freedBytes: number;
  deletedFiles: number;
  skippedFiles: number;
  failedFiles: number;
  errorCode?: string;
  errorMessage?: string;
}

export interface ResourceCleanupExecutionReport {
  jobId: string;
  startedAt: string;
  finishedAt: string;
  status: ResourceCleanupStatus;
  totalFreedBytes: number;
  totalDeletedFiles: number;
  categories: ResourceCleanupCategoryResult[];
}

/** 应用数据目录的只读占用分布（只扫描应用自有目录，有界、不跟随链接）。 */
export interface ResourceStorageEntry {
  /** 稳定类别 ID（文案按 ID 映射）。 */
  id: string;
  bytes: number;
  files: number;
  kind: "regenerable" | "persistent";
  status: "ready" | "missing" | "partial";
}

export interface ResourceStorageBreakdown {
  sampledAt: string;
  entries: ResourceStorageEntry[];
  totalBytes: number;
  truncated: boolean;
}

/** 应用自身可回收内存缓存（只读目录）。 */
export interface ResourceMemorySource {
  id: string;
  entries: number;
  bytes: number;
  status: "available" | "empty";
}

export interface ResourceMemoryCatalog {
  sampledAt: string;
  sources: ResourceMemorySource[];
  totalBytes: number;
}

export interface ResourceMemoryReleaseReport {
  sampledAt: string;
  releasedBytes: number;
  sources: Array<{ id: string; entries: number; bytes: number }>;
}

/** 只读空间分析：指定目录的直接子目录占用与最大文件（不删除、不写盘）。 */
export interface ResourceDiskScanFolder {
  name: string;
  path: string;
  /** null = 达到上限未扫描；不是 0 B。 */
  bytes: number | null;
  files: number | null;
}

export interface ResourceDiskScanFile {
  name: string;
  path: string;
  bytes: number;
}

export interface ResourceDiskScanReport {
  /** 实际分析的目录（已规范化）。 */
  path: string;
  /** 上一级目录；盘符根为 null。 */
  parent: string | null;
  sampledAt: string;
  totalBytes: number;
  totalFiles: number;
  totalDirs: number;
  /** 扫描根下直接存放的文件（如 pagefile.sys）。 */
  rootFilesBytes: number;
  rootFiles: number;
  /** 未跟随的符号链接 / reparse point。 */
  skippedLinks: number;
  /** 无法读取的目录或项。 */
  skippedErrors: number;
  /** 达到条目/时间/深度上限，结果为已扫描部分。 */
  truncated: boolean;
  /** 用户取消；保留取消前的部分统计。旧后端/夹具可能不含此字段。 */
  cancelled?: boolean;
  /** 已排除应用数据目录；不返回保护树的名称和规模。 */
  excludedProtected?: number;
  elapsedMs: number;
  folders: ResourceDiskScanFolder[];
  files: ResourceDiskScanFile[];
}

/**
 * 用户级磁盘垃圾清理：回收站 / 用户临时文件 / Windows 临时文件 / 崩溃转储。
 * 与应用缓存清理相互独立；扫描根由后端从系统环境变量推导，前端不传路径。
 */
export type ResourceJunkCategory =
  | "recycle_bin"
  | "user_temp"
  | "system_temp"
  | "crash_dumps";

export interface ResourceJunkCategoryPreview {
  category: ResourceJunkCategory;
  status: ResourceAvailability;
  /** 文件类为候选文件数；回收站为 Shell 报告的项数。 */
  candidates: number;
  estimatedBytes: number;
  /** 未满保留年龄、被保护的文件数（仅文件类）。 */
  protectedFiles: number;
  skippedFiles: number;
  /** 数据来源：index（本地回收站索引缓存）/ filesystem（有界实时遍历）/ live（本次实时扫描）。 */
  source?: "index" | "filesystem" | "live";
  /** 数据对应时间（毫秒）；0 表示未知。回收站索引命中时为该卷最后同步时间。 */
  dataAsOfMs?: number;
  errorCode?: string;
  errorMessage?: string;
}

export interface ResourceJunkPreview {
  previewId: string;
  createdAt: string;
  expiresAt: string;
  /** 临时类候选的最短年龄（小时）。 */
  minimumAgeHours: number;
  categories: ResourceJunkCategoryPreview[];
  totalCandidates: number;
  totalEstimatedBytes: number;
}

export interface ResourceJunkCategoryResult {
  category: ResourceJunkCategory;
  status: ResourceCleanupStatus | "unavailable";
  candidates: number;
  estimatedBytes: number;
  /** 实际释放量：文件类为成功删除文件大小之和；回收站为清空前后统计差。 */
  freedBytes: number;
  deletedFiles: number;
  skippedFiles: number;
  failedFiles: number;
  errorCode?: string;
  errorMessage?: string;
}

export interface ResourceJunkExecutionReport {
  jobId: string;
  startedAt: string;
  finishedAt: string;
  status: ResourceCleanupStatus;
  totalFreedBytes: number;
  totalDeletedFiles: number;
  categories: ResourceJunkCategoryResult[];
}

/** 后端音频事件：来自真实 Agent 通知记录 / 任务提醒，eventId 用于去重。 */
export interface AudioEventItem {
  eventId: string;
  kind: string;
  sourceName?: string | null;
  taskTitle?: string | null;
}

export interface AudioEventPayload {
  items: AudioEventItem[];
}

/** 停靠显示器恢复信息（P2-4）：旧记录的这些字段全部缺失，必须保持可选。 */
export interface SnapDisplayInfo {
  name?: string | null;
  bounds?: { x: number; y: number; w: number; h: number };
  workArea?: { x: number; y: number; w: number; h: number };
  scaleFactor?: number;
}

export interface SnapStateExtra {
  /** 沿边中心在显示器可用区内的相对比例（0–1），用于分辨率变化后重算绝对坐标。 */
  centerRatio?: number | null;
  display?: SnapDisplayInfo | null;
  /** 显示形态：`capsule`（轨道/面板）或 `tab`（Edge Tab）；旧记录缺失按胶囊恢复。 */
  form?: "capsule" | "tab" | null;
}
