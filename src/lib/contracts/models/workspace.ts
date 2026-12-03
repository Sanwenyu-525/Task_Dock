//! 从 `models.ts` 拆出的工作现场、快速捕获与事件订阅契约。
//!
//! 本文件只含类型，不放运行时代码；由 `models.ts` barrel 汇总，外部继续从 `contracts/models` 导入。

import type { ActionItem } from "./actions";
import type { ClipboardTaskLink } from "./clipboard-core";
import type { Task } from "./tasks";
import type { TaskNavLink } from "../navigation";

/** 屏幕矩形（物理像素，虚拟屏幕坐标） */
export interface GeometryRect {
  x: number;
  y: number;
  w: number;
  h: number;
}

/** 捕获的窗口几何：矩形 + 显示器设备名/DPI 元数据（不含 HWND，句柄绝不落库） */
export interface WindowGeometry {
  rect: GeometryRect;
  monitor: string;
  monitor_rect: GeometryRect;
  scale: number;
}

export interface SnapshotSummary {
  id: string;
  task_id: string | null;
  task_title: string | null;
  name: string;
  note: string;
  source: "manual" | "task";
  item_count: number;
  created_at: string;
  updated_at: string;
  last_restored_at: string | null;
  restore_count: number;
}

export interface SnapshotItem {
  id: string;
  snapshot_id: string;
  display_order: number;
  item_kind: "application" | "url" | "file" | "directory" | "agent_session";
  display_name: string;
  target_id: string | null;
  app_key: string;
  exe_path: string;
  launch_args: string;
  working_dir: string;
  app_user_model_id: string;
  url: string;
  path: string;
  agent_source_id: string;
  agent_session_id: string;
  window_title_hint: string;
  window_class: string;
  window_title: string;
  /** 捕获到的窗口几何；缺省 = 无几何数据（旧快照/捕获时最小化），恢复时不摆位 */
  window_geometry?: WindowGeometry;
  restore_note: string;
  last_result: string;
  last_verification: string;
  last_restored_at: string | null;
}

export interface SnapshotDetail extends SnapshotSummary {
  items: SnapshotItem[];
  /** 超过保留上限且受任务保护时由后端给出明确说明 */
  capacity_warning?: string | null;
}

export interface SnapshotItemInput {
  item_kind: SnapshotItem["item_kind"];
  display_name: string;
  target_id?: string | null;
  exe_path?: string;
  launch_args?: string;
  working_dir?: string;
  app_user_model_id?: string;
  url?: string;
  path?: string;
  agent_source_id?: string;
  agent_session_id?: string;
  window_title_hint?: string;
  window_class?: string;
  window_title?: string;
  restore_note?: string;
}

export interface CaptureInput {
  task_id?: string | null;
  name: string;
  note?: string;
  source?: "manual" | "task";
  items?: SnapshotItemInput[];
  /** 勾选的当前窗口句柄（仅本次解析，不落库） */
  window_hwnds?: number[];
}

export interface CaptureWindow {
  hwnd: number;
  title: string;
  class_name: string;
  exe_path: string | null;
  is_minimized: boolean;
}

/** 单条目窗口几何恢复状态；缺省 = 无几何数据，UI 不展示几何行 */
export type GeometryRestoreState = "applied" | "converged" | "skipped" | "failed";

export interface RestoreItemResult {
  item_id: string;
  display_name: string;
  item_kind: string;
  outcome: "restored" | "skipped" | "failed" | "cancelled";
  action: string | null;
  verification_level: string;
  fallback_used: boolean;
  reason: string | null;
  /** 窗口几何恢复状态（随原因文案一起反馈） */
  geometry?: GeometryRestoreState;
}

export interface RestoreSummary {
  snapshot_id: string;
  total: number;
  restored: number;
  failed: number;
  skipped: number;
  cancelled: number;
  items: RestoreItemResult[];
}

export interface RestoreStatus {
  running: boolean;
  snapshot_id: string | null;
  /** 当前持有恢复槽的操作 ID；旧操作不得清除新操作状态 */
  operation_id?: string | null;
  cancel_requested: boolean;
}

export interface PruneReport {
  removed: number;
  protected: number;
  remaining: number;
  over_capacity: boolean;
  warning: string | null;
}

export interface ContextAgent {
  link_id: string | null;
  source_id: string;
  source_name: string;
  session_external_id: string;
  title: string;
  state: string;
  last_seen_at: string | null;
  origin: "user" | "auto" | "nav";
}

export interface TaskContext {
  task: Task;
  agents: ContextAgent[];
  navigation: TaskNavLink[];
  clipboard: ClipboardTaskLink[];
  snapshots: SnapshotSummary[];
  actions: ActionItem[];
}

export interface ClipboardSnapshotLink {
  id: string;
  snapshot_id: string;
  target_type: "item" | "group";
  target_id: string;
  created_at: string;
  label: string;
  kind: string;
}

/** 联动目标类型：workspace=工作现场快照 / scene=场景工作区。 */
export type ReminderLinkKind = "workspace" | "scene";

/** 已解析的联动（后端只返回目标仍存在的条目；label 为目标当前名称）。 */
export interface TaskReminderLink {
  taskId: string;
  targetKind: ReminderLinkKind;
  targetId: string;
  label: string;
  updatedAt: string;
}

/** 五种捕获类型：任务 / 想法 / 文字 / 待办 / 链接。 */
export type CaptureKind = "task" | "idea" | "text" | "todo" | "link";

/** 草稿（单行表 active）：窗口隐藏/退出后可恢复。 */
/**
 * 快速捕获图片附件（元数据）。图片本体在应用数据目录
 * `capture-attachments/{images,thumbs}`，数据库只存路径与尺寸；
 * 前端拿到的显示 URL 都是按需读取的 data URL。
 */
export interface CaptureAttachment {
  id: string;
  mime: string;
  byte_size: number;
  width: number | null;
  height: number | null;
  /** 粘贴顺序（0 起） */
  position: number;
}

export interface CaptureDraft {
  kind: CaptureKind;
  content: string;
  updated_at: string;
  /** 草稿期间粘贴的图片；正文为空但有附件时草稿仍然有效。 */
  attachments: CaptureAttachment[];
}

/** 捕获窗口初始状态：草稿 + 上次类型 + 未处理条目数。 */
export interface CaptureState {
  draft: CaptureDraft | null;
  /** 后端 Settings.quick_capture_last_type；前端仍需归一兜底 */
  last_type: CaptureKind;
  inbox_count: number;
  /**
   * 收集箱全部条目数（含已处理/已转任务）。
   * 列表分页加载，前端不得用已加载条数冒充总数；旧后端可能没有该字段。
   */
  total_count?: number;
}

/**
 * 收集箱条目。status：inbox 未处理 / handled 已标记处理 / converted 已转任务。
 * 字段与后端 serde 一致（snake_case）；url/note 只在链接等类型上有值。
 */
export interface CaptureItem {
  id: string;
  client_id: string;
  kind: CaptureKind;
  content: string;
  url: string | null;
  note: string | null;
  status: "inbox" | "handled" | "converted";
  task_id: string | null;
  source: string | null;
  created_at: string;
  updated_at: string;
  /** 图片附件（按粘贴顺序）；旧记录为空数组。 */
  attachments: CaptureAttachment[];
}

/** 专注处理页：keyset 分页；`session_token` 只在同一轮筛选/翻页中回传。 */
export interface CaptureFocusPage {
  items: CaptureItem[];
  total: number;
  next_cursor: string | null;
  has_more: boolean;
  session_token: string;
}

export interface CaptureBatchFailure {
  id: string;
  error: string;
}

/** 批量操作报告：逐项成功/跳过/失败，不静默截断。 */
export interface CaptureBatchReport {
  requested: number;
  succeeded: number;
  skipped: number;
  succeeded_ids: string[];
  failed: CaptureBatchFailure[];
  /** 批量转任务：本次真正新建的任务数（其余 succeeded 为已存在任务）。 */
  created?: number;
  /** 批量转任务：命中已有任务、只补标记的条数。 */
  existing?: number;
}

/** 收集箱 → 暂存分区投递：同一条目 + 分区幂等。 */
export interface CaptureShelfDelivery {
  capture_id: string;
  group_id: string;
  shelf_item_id: string;
  delivery_count: number;
  duplicate: boolean;
}

/** 批量投递的单条结果：成功项与已投递项分开，失败项保留原因可单独重试。 */
export interface CaptureBatchDeliveryItem {
  capture_id: string;
  /** delivered（新建暂存条目）/ duplicate（已投递过）/ failed / skipped */
  status: "delivered" | "duplicate" | "failed" | "skipped";
  /** 目标暂存分区 id；失败项也回填请求的分区，便于重试。 */
  target_id: string;
  reason: string | null;
  shelf_item_id: string | null;
}

export interface CaptureBatchDeliveryReport {
  requested: number;
  delivered: number;
  duplicate: number;
  failed: number;
  items: CaptureBatchDeliveryItem[];
}

/** 提交载荷：client_id 供后端幂等去重（失败重试必须复用同一个）。 */
export interface SubmitCaptureInput {
  client_id: string;
  kind: CaptureKind;
  content: string;
  url?: string;
  note?: string;
  /** 草稿附件 ID：与正文同事务转成条目附件（失败整体回滚，图片不丢）。 */
  attachment_ids?: string[];
}

export interface SubmitCaptureResult {
  id: string;
  kind: CaptureKind;
  status: string;
  task_id: string | null;
  duplicate: boolean;
  created_at: string;
}

/** quick_capture_save_draft 返回值：返回即视为已落库。 */
export interface CaptureDraftSaved {
  saved_at: string;
}

/** 隐藏快速捕获窗口的结果：already_hidden 表示重复关闭/本来就不可见。 */
export interface QuickCaptureHideResult {
  hidden: boolean;
  already_hidden: boolean;
}

/** 打开快速捕获窗口（已打开时只聚焦，不切换为隐藏）。 */
export interface QuickCaptureShowResult {
  visible: boolean;
  focused: boolean;
  /** 窗口已显示但系统前台锁拒绝聚焦时的原因；不是打开失败。 */
  focusError: string | null;
}

/** 语音输入启动结果：language 是实际使用的识别语言（BCP-47，回退时为系统语音语言）。 */
export interface CaptureVoiceStartResult {
  language: string;
}

/**
 * 后端批量聚合后的 Agent 变化事件（一批一次，不随事件数量线性增长）。
 * 正常批量事件与 stale 清理事件（`stale_cleanup`）共用同一契约：
 * `sources` 为受影响来源列表，缺失 `sources` 时按 `source_id` 兜底，
 * 两者均缺失时视为全局刷新（空 `sources`）。
 */
export interface AgentChangedEvent {
  source_id: string;
  sources: string[];
  session_id: string;
  run_id?: string | null;
  state?: string | null;
  states: Record<string, number>;
  batch: number;
  changed: boolean;
  deduplicated: boolean;
  late: boolean;
  stale_cleanup?: number;
}

export interface NotificationNavigatePayload {
  tab: string;
  sourceId?: string;
  sessionId?: string;
  refId?: string;
}

export interface WorkspaceRestoreProgress {
  snapshot_id: string;
  /** 本次恢复的操作 ID（2026-11-29 增量字段；前端按「执行实例 + refId」精确关联事件）。 */
  operation_id?: string;
  index: number;
  total: number;
  phase: "started" | "running" | "item-done" | "done" | "error";
  item_id?: string | null;
  display_name?: string;
  result?: RestoreItemResult;
  summary?: RestoreSummary;
  error?: string;
}

/** 新捕获产生（提交或转任务成功后）：kind/id/task_id/status，非任务类型 task_id 为 null。 */
export interface QuickCaptureCreatedEvent {
  kind: CaptureKind;
  id: string;
  task_id: string | null;
  status: string;
}

/** 语音事件载荷：识别正文只走事件，不进日志。 */
export interface CaptureVoiceText {
  text: string;
}

/** 语音会话状态：idle = 自然结束/静音超时；error = 需要用户处理。 */
export interface CaptureVoiceStatus {
  status: "idle" | "error";
  code: string;
  message: string | null;
}
