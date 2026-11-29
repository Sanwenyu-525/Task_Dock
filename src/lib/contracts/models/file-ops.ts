//! 从 `models.ts` 拆出的文件标签、重复检测、收集规则与投递目标契约。
//!
//! 本文件只含类型，不放运行时代码；由 `models.ts` barrel 汇总，外部继续从 `contracts/models` 导入。

export interface ShelfTagFailure {
  item_id: string;
  code: string;
  reason: string;
}

export interface ShelfTagChangeReport {
  tags: string[];
  items: number;
  changed: number;
  skipped: number;
  failed: ShelfTagFailure[];
  success: boolean;
  partial: boolean;
  code: string | null;
}

export interface ShelfRecentTag {
  tag: string;
  count: number;
  last_used_at: string;
}

export interface ShelfDedupItem {
  id: string;
  display_name: string;
  kind: string;
  byte_size: number;
  original_path: string | null;
  content_hash: string | null;
}

export interface ShelfDedupGroup {
  kind: "exact" | "same_path" | "similar_image" | "same_name";
  key: string;
  items: ShelfDedupItem[];
}

export interface ShelfDedupFailure {
  item_id: string;
  code: string;
  reason: string;
}

export interface ShelfDedupReport {
  scanned: number;
  hashed: number;
  groups: ShelfDedupGroup[];
  unreadable: ShelfDedupFailure[];
  truncated: boolean;
}

export interface ShelfRuleMatch {
  kinds?: string[];
  exts?: string[];
  name_contains?: string;
  source_kinds?: string[];
}

export interface ShelfRuleAction {
  type: "add_tag" | "assign_group";
  value: string;
}

export interface ShelfRule {
  id: string;
  name: string;
  enabled: boolean;
  priority: number;
  match: ShelfRuleMatch;
  action: ShelfRuleAction;
}

export interface ShelfRuleSet {
  version: number;
  rules: ShelfRule[];
}

export interface ShelfRulePreviewMatch {
  rule_id: string;
  rule_name: string;
  item_id: string;
  item_name: string;
  action_type: string;
  action_value: string;
}

export interface ShelfRulePreviewConflict {
  item_id: string;
  item_name: string;
  rule_ids: string[];
  rule_names: string[];
}

export interface ShelfRuleCount {
  rule_id: string;
  rule_name: string;
  matched: number;
}

export interface ShelfRulePreview {
  evaluated_items: number;
  matched_items: number;
  matches: ShelfRulePreviewMatch[];
  conflicts: ShelfRulePreviewConflict[];
  per_rule: ShelfRuleCount[];
  truncated: boolean;
}

export interface ShelfRuleApplyEntry {
  item_id: string;
  item_name: string;
  rule_id: string;
  action_type: string;
  action_value: string;
  applied: boolean;
  reason: string | null;
}

export interface ShelfRuleApplyReport {
  evaluated_items: number;
  applied: number;
  tagged: number;
  grouped: number;
  skipped: number;
  entries: ShelfRuleApplyEntry[];
  truncated: boolean;
}

export type ShelfConflictStrategy = "skip" | "rename";

export interface ShelfOpEntry {
  id: string;
  display_name: string;
  source: string | null;
  target: string | null;
  /** partial：目标已完整写入，但源清理或记录更新未完成 */
  status: "ok" | "skipped" | "failed" | "partial";
  reason: string | null;
  /** 部分完成时建议的恢复动作 */
  recovery?: string | null;
  /** 部分完成时仍残留的源路径 */
  residual_source?: string | null;
}

export interface ShelfOpReport {
  success: number;
  skipped: number;
  failed: number;
  /** 文件操作成功但源清理/记录更新未完成的数量 */
  partial?: number;
  /** 按用户选择从暂存架移除的记录数 */
  removed: number;
  /** 托管文件删除失败数；后端结果模型演进期按 0 兜底 */
  remove_failed_files?: number;
  /** 文件操作成功但移除暂存记录失败的数量 */
  record_cleanup_failed?: number;
  /** 记录清理失败的原因摘要 */
  record_cleanup_error?: string | null;
  /** 逐项结果；缺失时按空列表兜底，面板仍展示汇总 */
  entries?: ShelfOpEntry[];
}

export interface ShelfRecentDir {
  path: string;
  pinned: boolean;
  last_used_at: string;
  available: boolean;
}

/** copy=复制（默认，保留源文件）；move=移动（删除源文件，有更严格的安全流程）。 */
export type DropTargetOpMode = "copy" | "move";

export interface ShelfDropTarget {
  id: string;
  name: string;
  path: string;
  sort_order: number;
  /** 是否出现在工具面板（胶囊）「文件投递」子页 */
  show_in_capsule: boolean;
  op_mode: DropTargetOpMode;
  conflict: ShelfConflictStrategy;
  /** 读取时探测的目录可用性；false 时前端禁止投递 */
  available: boolean;
  /** 最近一次成功投递时间；旧后端缺省 */
  last_used_at?: string;
  created_at: string;
  updated_at: string;
}

export interface ShelfDropTargetPatch {
  name?: string;
  path?: string;
  show_in_capsule?: boolean;
  op_mode?: DropTargetOpMode;
  conflict?: ShelfConflictStrategy;
}

export interface ShelfDropEntry {
  source: string;
  display_name: string;
  target?: string | null;
  /** ok / skipped / failed / partial */
  status: "ok" | "skipped" | "failed" | "partial";
  reason?: string | null;
  recovery?: string | null;
  residual_source?: string | null;
  /** 稳定失败分类（诊断聚合用），如 SHELF_DROP_DB_SCHEMA_INCOMPATIBLE */
  code?: string | null;
  /** 失败阶段：prepare/resolve/journal/commit/copy/cleanup/rewrite */
  stage?: string | null;
}

export interface ShelfDropReport {
  batch_id: string;
  target_id: string;
  target_path: string;
  op: DropTargetOpMode;
  total: number;
  success: number;
  skipped: number;
  failed: number;
  partial: number;
  /** 逐项结果；缺失时按空列表兜底（与 ShelfOpReport 同口径） */
  entries?: ShelfDropEntry[];
}
