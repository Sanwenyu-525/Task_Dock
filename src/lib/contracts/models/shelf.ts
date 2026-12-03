//! 从 `models.ts` 拆出的文件暂存架契约。
//!
//! 本文件只含类型，不放运行时代码；由 `models.ts` barrel 汇总，外部继续从 `contracts/models` 导入。

/** 条目内容类型：file=普通文件 / folder=文件夹 / image=图片 / link=网页链接 / text=文本片段。 */
export type ShelfKind = "file" | "folder" | "image" | "link" | "text";

/** 存储模式：reference=路径引用（不复制）/ managed=托管副本 / link=链接。 */
export type ShelfStorageMode = "reference" | "managed" | "link";

/** 来源：picker=文件选择器 / drag=拖入 / clipboard=从剪贴板添加 / url=手动输入链接 / manual=手动文本。 */
export type ShelfSourceKind = "picker" | "drag" | "clipboard" | "url" | "manual";

export interface ShelfItem {
  id: string;
  kind: ShelfKind;
  display_name: string;
  source_kind: ShelfSourceKind;
  storage_mode: ShelfStorageMode;
  /** 细粒度来源：`"mobile_capture"` = 手机采集导入；null/缺省 = 其他既有来源。 */
  origin?: string | null;
  /** 引用模式：原文件路径；托管模式：来源路径（可空） */
  original_path: string | null;
  /** 托管文件相对 shelf 目录的路径（files|images/thumbs 前缀） */
  managed_path: string | null;
  /** link=URL；text=正文。列表载荷不含（shelf_read_text 单独拉取） */
  content: string | null;
  byte_size: number;
  file_ext: string | null;
  favorite: boolean;
  pinned: boolean;
  /** 最近一次存在性检查：ok / missing / unknown */
  exists_state: "ok" | "missing" | "unknown";
  group_id: string | null;
  /** 场景工作区软关联预留（接口稳定前恒为 null） */
  scene_id: string | null;
  note: string;
  expire_at: string | null;
  created_at: string;
  updated_at: string;
}

export interface ShelfGroup {
  id: string;
  name: string;
  builtin: boolean;
  sort_order: number;
  item_count: number;
  /** 分区图标语义键（白名单由后端校验）。 */
  icon_key: "folder" | "inbox" | "briefcase" | "image" | "link" | "star" | "archive" | "tag" | "bookmark";
  /** 分区颜色语义键，映射到主题 token，不持久化具体色值。 */
  color_token: "neutral" | "accent" | "green" | "amber" | "red" | "blue";
  /** 非文件夹条目数（文件 / 图片 / 链接 / 文本）。 */
  file_count: number;
  /** 文件夹条目数；文件夹固定显示在「固定文件夹」区。 */
  folder_count: number;
}

export interface ShelfPage {
  items: ShelfItem[];
  total: number;
}

export interface ShelfStats {
  total: number;
  file_count: number;
  image_count: number;
  folder_count: number;
  link_count: number;
  text_count: number;
  managed_bytes: number;
  disk_bytes: number;
  quota_mb: number;
}

export interface ShelfFailedEntry {
  path: string;
  reason: string;
  /** 稳定错误码（后端 `AppError::code`）；旧后端/未知类型时缺省。 */
  code?: string | null;
  /** 稳定错误分类（后端 `AppError::category`）；旧后端时缺省。 */
  category?: string | null;
}

export interface ShelfAddReport {
  added: ShelfItem[];
  failed: ShelfFailedEntry[];
}

/**
 * 主动粘贴当前剪贴板的结果协议。
 *
 * `success=false` 表示没有产生条目（空/占用/不支持/全部失败），不是 IPC 错误；
 * `partial=true` 表示有成功也有失败或跳过。`operation_id` 是后端本次粘贴的稳定
 * 会话标识，前端诊断另用 `startOperation` 的 id 关联，不混用。
 */
export interface ShelfPasteReport {
  operation_id: string;
  source: "clipboard-current";
  content_kind: "file" | "files" | "image" | "link" | "text" | "html" | "html-link" | "none";
  added: ShelfItem[];
  added_ids: string[];
  failed: ShelfFailedEntry[];
  skipped: number;
  /** 与已有条目同路径/同正文的条数；只提示，不阻止本次保存。 */
  duplicates: number;
  success: boolean;
  partial: boolean;
  requires_user_action: boolean;
  code?: string | null;
  retryable: boolean;
}

/** 全局收集热键 / 资源管理器「发送到」完成事件：只带计数与稳定码。 */
export interface ShelfCollectedEvent {
  operationId: string;
  source: "clipboard-current" | "sendto";
  contentKind: string;
  success: boolean;
  partial: boolean;
  added: number;
  failed: number;
  skipped: number;
  duplicates?: number;
  code?: string | null;
  retryable: boolean;
}

export interface ShelfDeleteReport {
  deleted: number;
  skipped: number;
  freed_bytes: number;
  failed_files: number;
}

/** 软删除（回收站）：托管副本在保留期内保留，batch_id 用于撤销。 */
export interface ShelfTrashDeleteReport {
  batch_id: string;
  removed: number;
  skipped_protected: number;
  managed_retained: number;
}

export interface ShelfTrashRestoreReport {
  batch_id: string;
  restored: number;
  conflicts: number;
  restored_relations: number;
}

export interface ShelfTrashPurgeReport {
  batches: number;
  items: number;
  freed_bytes: number;
  failed_files: number;
}

/** 外部真实文件删除预览：status=blocked 的条目绝不会被删除。 */
export interface ShelfRecycleEntry {
  path: string;
  name: string;
  is_dir: boolean;
  byte_size: number;
  modified_ms: number;
  status: "ready" | "blocked";
  reason: string | null;
}

export interface ShelfRecyclePreview {
  entries: ShelfRecycleEntry[];
  ready: number;
  blocked: number;
  has_dirs: boolean;
  total_bytes: number;
}

/** 确认时的文件指纹：执行前重新比对，变化即跳过（不删）。 */
export interface ShelfRecycleExpectation {
  path: string;
  is_dir: boolean;
  byte_size: number;
  modified_ms: number;
}

export interface ShelfRecycleReportEntry {
  path: string;
  name: string;
  status: "ok" | "skipped" | "failed";
  reason: string | null;
}

export interface ShelfRecycleReport {
  deleted: number;
  skipped: number;
  failed: number;
  entries: ShelfRecycleReportEntry[];
}

export interface ShelfCleanupReport {
  dry_run: boolean;
  candidates: number;
  skipped_protected: number;
  temporary_files_skipped: number;
  freed_bytes: number;
  failed_files: number;
  orphan_files_removed: number;
}

export interface ShelfTaskLink {
  task_id: string;
  item_id: string;
  task_title: string;
  created_at: string;
}

export interface ShelfUpdatePatch {
  display_name?: string;
  favorite?: boolean;
  pinned?: boolean;
  /** 具体分组 id 或 "none"（未分组）；缺省不修改 */
  group_id?: string;
  note?: string;
  expire_at?: string | null;
}

/** 资源管理器右键「发送到 Task Dock」的 HKCU 动词状态。 */
export interface ShelfSendToStatus {
  enabled: boolean;
  exe: string;
  command?: string | null;
  stale: boolean;
}

/** 系统级拖出结果：effect 为目标应用实际接受的放置效果。 */
export interface ShelfDragOutResult {
  effect: "copy" | "move" | "none";
  count: number;
  /** move 后目标应用已搬走的源条目。 */
  missing_ids: string[];
}

/** 暂存条目 ↔ 工作空间项目直接关联（只存关系，不复制项目/条目）。 */
export interface ShelfProjectLink {
  project_id: string;
  item_id: string;
  project_name: string;
  created_at: string;
}

/** 批量关联报告：条目级失败不影响其余条目，重复关联幂等。 */
export interface ShelfBatchLinkFailure {
  item_id: string;
  code: string;
  reason: string;
}

export interface ShelfBatchLinkReport {
  target: "project" | "task";
  target_id: string;
  target_name: string;
  linked: number;
  duplicates: number;
  failed: ShelfBatchLinkFailure[];
  success: boolean;
  partial: boolean;
  code: string | null;
}

/** 批量归组的被拒绝条目：文件夹不参与分区归组，必须逐项说明原因。 */
export interface GroupAssignRejection {
  id: string;
  reason: string;
}

/**
 * 批量归组报告。普通文件/图片/链接/文本正常归组；文件夹与失效条目被拒绝，
 * 混合选择不整体失败，也不静默忽略。
 */
export interface GroupAssignReport {
  assigned: number;
  rejected: GroupAssignRejection[];
}

/** 分区级投递预览的逐项判定；reason 只给稳定原因，不回显敏感正文。 */
export interface GroupDeliveryPreviewEntry {
  id: string;
  display_name: string;
  kind: string;
  /** reference / managed */
  storage_mode: string;
  eligible: boolean;
  reason: string | null;
}

/**
 * 分区级投递预览。目标目录只由后端按 target_id 解析，前端拿不到可写回的路径。
 * `over_batch_limit=true` 时整批拒绝，不做静默截断。
 */
export interface GroupDeliveryPreview {
  group_id: string;
  group_name: string;
  target_id: string;
  target_name: string;
  /** 仅用于界面展示「目标目录」，执行时后端会重新解析。 */
  target_path: string;
  available: boolean;
  operation: "copy" | "move";
  conflict_strategy: "skip" | "rename";
  total: number;
  eligible: number;
  unsupported: number;
  missing: number;
  managed_move_blocked: number;
  over_batch_limit: boolean;
  max_batch: number;
  entries: GroupDeliveryPreviewEntry[];
}

/** 未分组区域的真实统计（不从全局第一页推算）。 */
export interface ShelfGroupCounts {
  total: number;
  file_count: number;
  folder_count: number;
}
