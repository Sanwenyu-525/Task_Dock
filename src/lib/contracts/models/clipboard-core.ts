//! 从 `models.ts` 拆出的剪贴板条目、分组与状态契约。
//!
//! 本文件只含类型，不放运行时代码；由 `models.ts` barrel 汇总，外部继续从 `contracts/models` 导入。

/** 条目类型；与后端 KIND_* 一致。 */
export type ClipboardKind = "text" | "url" | "html" | "image" | "files";

export interface ClipboardItem {
  id: string;
  kind: ClipboardKind | string;
  /** 列表接口只返回预览；详情接口返回完整正文 */
  text: string;
  /** 列表接口为空；详情接口返回完整 HTML */
  html: string;
  preview: string;
  /** 展示标题：自动生成（≤30 字符）或手动编辑（≤80）；空串时回退 preview */
  title: string;
  /** none（旧记录）/ auto / manual */
  title_source: string;
  byte_size: number;
  source_app: string;
  source_title: string;
  /** owner / foreground / unknown；旧记录为 ''（未记录） */
  source_kind?: string;
  image_width: number | null;
  image_height: number | null;
  file_paths: string[];
  favorite: boolean;
  pinned: boolean;
  copy_count: number;
  created_at: string;
  last_seen_at: string;
  has_image: boolean;
  has_thumb: boolean;
}

/**
 * 本地 OCR 结果。状态与短原因分开：
 * ok / empty / unavailable / busy / cancelled / error / too_large。
 * text 为识别与规范化后的文字（可能被后端截断到上限），不含图片内容。
 */
export interface ClipboardOcrReport {
  status: "ok" | "empty" | "unavailable" | "busy" | "cancelled" | "error" | "too_large";
  /** 机器可读原因：not_image / missing_image / engine_unavailable / busy / … */
  code: string;
  text: string;
  reason: string | null;
  durationMs: number;
  cached: boolean;
  lines: number;
  chars: number;
  width: number;
  height: number;
  engine: string | null;
  suggestedTitle: string | null;
}

/** 组内各内容类型的数量（html 计入文本展示，但仍单独给出）。 */
export interface ClipboardGroupKindCounts {
  image: number;
  text: number;
  html: number;
  url: number;
  files: number;
}

export interface ClipboardGroup {
  id: string;
  name: string;
  /** auto | manual */
  mode: string;
  /** collecting | closed */
  status: string;
  favorite: boolean;
  pinned: boolean;
  created_at: string;
  updated_at: string;
  closed_at: string | null;
  item_count: number;
  image_count: number;
  preview: string;
  /**
   * 列表接口即填充；旧数据/旧后端可能缺失，前端按 item_count/image_count 兜底。
   */
  kind_counts?: ClipboardGroupKindCounts;
  /** 图片组的代表缩略图（最多 3 条，只含图片元数据，不含正文）。 */
  cover_items?: ClipboardItem[];
  /** 仅详情接口填充 */
  items: ClipboardItem[];
}

/**
 * 截图组有界分页结果（`clipboard_group_page`）：只下发请求范围内的条目，
 * 不整组返回。`totalCount` / `imageCount` 是组内真实总数，不是到手条目数；
 * `revision` 是后端内容版本（计数 + 组更新时间 + 组内最近变更），用于前端缓存键。
 */
export interface ClipboardGroupPage {
  groupId: string;
  items: ClipboardItem[];
  totalCount: number;
  imageCount: number;
  offset: number;
  limit: number;
  revision: string;
}

export interface ClipboardStats {
  items: number;
  groups: number;
  images: number;
  files: number;
  favorites: number;
  /**
   * 收藏或置顶的条目数（favorite=1 OR pinned=1 并集）：自动清理与主动清空都豁免；
   * 清空确认框用它显示「将保留 N 条」。旧后端不返回，按 0 兼容。
   */
  protected_items?: number;
  bytes: number;
  asset_bytes: number;
  max_items: number;
  max_storage_bytes: number;
  enabled: boolean;
  paused: boolean;
  auto_group: boolean;
}

export interface ClipboardView {
  items: ClipboardItem[];
  groups: ClipboardGroup[];
  stats: ClipboardStats;
  total_items: number;
}

/** 迁移前安全备份的可核对信息（路径与哈希，不含正文）。 */
export interface ClipboardMigrationBackup {
  dir: string;
  dbSha256: string;
  dbBytes: number;
  items: number;
  assets: number;
  createdAt: string;
}

/** 加密现有历史的计数结果（与 Rust `MigrationSummary` 对齐）。 */
export interface ClipboardMigrationSummary {
  pendingBefore: number;
  encryptedItems: number;
  verifiedItems: number;
  leftovers: number;
  walCheckpointed: boolean;
}

/** 加密现有历史的结果：备份信息 + 正文/资产计数 + 预览缓存清理数。 */
export interface ClipboardMigrationOutcome {
  report: ClipboardMigrationSummary;
  backup: ClipboardMigrationBackup;
  assetsEncrypted: number;
  assetsSkipped: number;
  previewCachePurged: number;
}

/** 列表筛选（后端 ClipboardFilter 为 camelCase）。 */
export interface ClipboardFilter {
  kind?: string;
  search?: string;
  favorite?: boolean;
  groupId?: string;
  taskId?: string;
  /** 项目关联筛选：只返回关联该项目（直接关联或所属分组关联）的条目/分组。 */
  projectId?: string;
  /** true = 只看未关联任何项目的条目/分组；与 projectId 同传时以 projectId 为准。 */
  projectUnlinked?: boolean;
  /** 精确匹配来源进程（如 chrome.exe）；展示名由 UI 换算。 */
  sourceApp?: string;
  /** 最近 N 天；不传/0 表示不限。 */
  recentDays?: number;
  /** recent（默认）| most_used */
  sort?: "recent" | "most_used";
  limit?: number;
  offset?: number;
}

export interface ClipboardSourceOption {
  app: string;
  count: number;
}

export interface CopyReport {
  /** text | html | image | files */
  mode: string;
  bytes: number;
  /** 仅真失败/格式降级/内容缺失/统计失败。 */
  warnings: string[];
  /** 兼容性提醒、操作建议、目标应用限制；不影响成功/部分成功判定。 */
  notices?: string[];
  sequence: number;
  item_count: number;
  /**
   * 使用次数是否已落库。`false` 表示剪贴板写入成功但统计持久化失败：
   * 前端显示「部分成功」，且不得本地累加使用次数。
   * 后端旧版本/预览夹具可能缺省该字段，按 `true` 兼容。
   */
  stats_recorded?: boolean;
  /**
   * 分组复制补充字段（2026-11-29 additive）：complete | partial。
   * 旧后端不返回，前端按 warnings/stats_recorded 兼容判定。
   */
  outcome?: "complete" | "partial";
  /** 本次内容类型计数（图片按条目数，不按内嵌成功数）。 */
  kind_counts?: ClipboardGroupKindCounts;
  /** 图片条目总数。 */
  image_total?: number;
  /** 真实写入富文本 HTML 的图片数；纯文本占位符不计入。 */
  image_copied?: number;
  /** 未能真实复制的图片数。 */
  image_failed?: number;
  /** 平台层未能写入的辅助格式名（如 HTML）。 */
  degraded_formats?: string[];
  /** 组内顺序是否按原始 position 保持。 */
  order_preserved?: boolean;
}

export interface DeleteReport {
  deleted: number;
  freed_bytes: number;
  retained_shared: number;
  /** 实际删除的分组数；0 表示分组不存在（delete_items 恒为 0） */
  groups_deleted: number;
  /** 本次立即删除的 640 派生预览缓存数（可重建的缓存，不是历史内容）。 */
  cache_removed?: number;
  /** 预览缓存删除失败数；孤儿扫描会在下一轮维护重试，不能当作已清理。 */
  cache_failed?: number;
}

export interface CleanupReport {
  items_deleted: number;
  groups_closed: number;
  bytes_freed: number;
  orphan_files_removed: number;
}

/** 一键清空历史的结果；`failed_files` 为数据库已清空但缓存文件未删除的数量。 */
export interface ClearReport {
  items: number;
  groups: number;
  freed_bytes: number;
  failed_files: number;
  /**
   * 因收藏/置顶豁免而保留的条目数（2026-11-29 additive）。
   * 旧后端不返回该字段，前端按 0 兼容。
   */
  items_retained?: number;
}

export interface ClipboardTaskLink {
  id: string;
  task_id: string;
  target_type: "item" | "group" | string;
  target_id: string;
  created_at: string;
  label: string;
  kind: string;
}

/** 条目/分组与项目根的关联（v98）；只存引用，不复制正文，也不是 Agent 授权。 */
export interface ClipboardProjectLink {
  projectId: string;
  targetType: "item" | "group" | string;
  targetId: string;
  createdAt: string;
}

export interface PasteTarget {
  hwnd: number;
  pid: number;
  title: string;
  exe_path: string;
}

export interface PasteIntervals {
  text_ms: number;
  html_ms: number;
  image_ms: number;
  files_ms: number;
}

export interface PasteStartReport {
  job_id: string;
  target: PasteTarget;
  total: number;
  interval_ms: number;
  intervals: PasteIntervals;
}

export interface PasteJob {
  id: string;
  group_id: string;
  target_title: string;
  target_exe: string;
  status: string;
  total: number;
  sent: number;
  /** 持久化逐项状态中的跳过数；旧后端可能省略。 */
  skipped?: number;
  started_at: string;
  ended_at: string | null;
  message: string;
  remaining_items: string[];
  /** 按键可能已发出、结果不可证明的条目：不会被自动重发 */
  uncertain_items: string[];
  restored: boolean;
}

export interface ClipboardMonitorStats {
  observed_events: number;
  merged_events: number;
  captured: number;
  recorded: number;
  duplicates: number;
  /** 策略性跳过：自写、配置拒绝、超限等 */
  skipped: number;
  /** 打开剪贴板重试后仍失败（被其他程序独占） */
  read_failed: number;
  /** 监听线程被看门狗重启的次数 */
  monitor_restarts: number;
  superseded_events: number;
  self_write_events: number;
  empty_events: number;
  cleared_stale_events: number;
  cleared_stale_contents: number;
  /** WM_CLIPBOARDUPDATE 到达但监听未就绪（启动/看门狗重启盲区）——诊断计数 */
  unobserved_events: number;
  dropped_events: number;
  dropped_contents: number;
  failed: number;
  peak_event_queue: number;
  peak_content_queue: number;
  max_capture_latency_ms: number;
  max_process_latency_ms: number;
  event_queue_capacity: number;
  content_queue_capacity: number;
  content_queue_max_bytes: number;
}

export interface ClipboardConfigError {
  /** database | json | type | range */
  kind: string;
  /** 仅键名，不含任何设置值 */
  keys: string[];
  message: string;
}

export interface ClipboardStatus {
  enabled: boolean;
  paused: boolean;
  monitoring: boolean;
  /** 看门狗/过期清理维护线程是否仍在运行（暂停后用于区分 paused / pausing） */
  maintenance?: boolean;
  /** 采集实例是否正在异步回收（与 maintenance 一起决定是否仍为 pausing） */
  draining?: boolean;
  activeJob: string | null;
  platform: string;
  configError?: ClipboardConfigError | null;
  configOrigin?: string | null;
  captureAllowed?: boolean;
  monitor?: ClipboardMonitorStats;
  /** 未完成隐私授权（含授权记录缺失/损坏）：采集被后端强制停止，粘贴与历史仍可用。 */
  unauthorized?: boolean;
  /** 采集状态机（后端权威）：unauthorized / config_error / disabled / paused / active / not_running */
  captureState?: string;
  /** 版本化授权快照；缺失时后端返回 state="invalid"。 */
  consent?: ClipboardConsentSnapshot;
}

export type ClipboardConsentState =
  | "pending_new"
  | "pending_upgrade"
  | "granted"
  | "declined"
  | "revoked"
  | "invalid";

export interface ClipboardConsentScopes {
  text: boolean;
  images: boolean;
  html: boolean;
  files: boolean;
}

export interface ClipboardConsentPrior {
  enabled: boolean;
  paused: boolean;
  scopes: ClipboardConsentScopes;
}

export interface ClipboardConsentSnapshot {
  state: ClipboardConsentState;
  version: number;
  requiredVersion: number;
  scopes: ClipboardConsentScopes;
  decidedAt?: string | null;
  source?: string | null;
  needsDecision: boolean;
  upgradeReview: boolean;
  /** 升级前采集偏好（只含开关），用于确认界面预填「恢复原有偏好」。 */
  prior?: ClipboardConsentPrior | null;
}

/** 剪贴板静态加密状态（只含信封元数据，不含密钥材料）。 */
export interface ClipboardCryptoStatus {
  envelopeExists: boolean;
  envelopeUsable: boolean;
  roundtripOk: boolean;
  kek: string;
  version: number;
  createdAt?: string | null;
  /** 最近一次生成可迁移恢复材料的时间；只记时间戳，密钥文本从不持久化。 */
  recoveryIssuedAt?: string | null;
  /** 用户已确认「仅本机 DPAPI 保护、换机不可恢复」风险的时间。 */
  recoveryRiskAckedAt?: string | null;
  /** dpapi-current-windows-user：与当前 Windows 用户绑定。 */
  scope: string;
}

export interface ClipboardPasteEvent {
  jobId: string;
  status: string;
  sent: number;
  total: number;
  pending: number;
  message?: string;
  restored?: boolean;
  itemId?: string;
  itemIndex?: number;
  itemState?: string;
  userTookOver?: boolean;
  confirmed?: number;
  unverified?: number;
  /** paused 时的原因：user_switched / target_closed / hwnd_reused / focus_denied */
  pauseReason?: string | null;
  reasonCode?: string | null;
  uncertain?: number;
}
