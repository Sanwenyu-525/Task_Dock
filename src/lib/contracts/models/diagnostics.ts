//! 从 `models.ts` 拆出的诊断日志、安全审计与功能生命周期契约。
//!
//! 本文件只含类型，不放运行时代码；由 `models.ts` barrel 汇总，外部继续从 `contracts/models` 导入。

export interface CloseTraceFields {
  attemptId?: string | null;
  windowLabel?: string | null;
  route?: string | null;
  module?: string | null;
  duplicate?: boolean;
  durationMs?: number;
  result?: string | null;
  /** 短标签（如 `chapter=a1b2c3d4`）；禁止正文。 */
  detail?: string | null;
}

export type DiagnosticLevel = "TRACE" | "DEBUG" | "INFO" | "WARN" | "ERROR" | "CRITICAL";

export type DiagnosticStatusValue =
  | "started"
  | "success"
  | "failed"
  | "cancelled"
  | "recovered";

export interface DiagnosticEventRecord {
  timestamp: string;
  level: DiagnosticLevel;
  module: string;
  action: string;
  event: string;
  session_id: string;
  operation_id?: string;
  /** 跨前端与 Rust 的诊断链标识；旧日志可缺省。 */
  trace_id?: string;
  window_id?: string;
  component?: string;
  stage?: string;
  status?: DiagnosticStatusValue;
  error_code?: string;
  error_category?: string;
  duration_ms?: number;
  retry_count?: number;
  message?: string;
  metadata?: Record<string, unknown>;
  source: "rust" | "frontend" | "system";
  /** 本行代表的重复次数（聚合摘要行 > 1）。 */
  count: number;
}

export interface DiagnosticQuery {
  levels?: DiagnosticLevel[];
  modules?: string[];
  errorCodes?: string[];
  statuses?: DiagnosticStatusValue[];
  windowIds?: string[];
  operationId?: string;
  /** 精确匹配 trace_id；不限制事件来源或级别。 */
  traceId?: string;
  text?: string;
  /** RFC3339（含时区） */
  since?: string;
  until?: string;
  limit?: number;
  offset?: number;
  /** 只统计 WARN 及以上（摘要/导出默认视图） */
  anomaliesOnly?: boolean;
}

export interface DiagnosticPage {
  items: DiagnosticEventRecord[];
  matched: number;
  scanned: number;
  truncated: boolean;
  files: number;
  skipped: number;
}

export interface DiagnosticCountItem {
  key: string;
  count: number;
}

export interface DiagnosticSummaryGroup {
  module: string;
  action: string;
  errorCode?: string;
  level: DiagnosticLevel;
  count: number;
  firstSeen: string;
  lastSeen: string;
  lastStatus?: DiagnosticStatusValue;
  recovered: boolean;
  sampleMessage?: string;
  sampleOperationId?: string;
}

export interface DiagnosticSummary {
  total: number;
  errors: number;
  warnings: number;
  infos: number;
  groups: DiagnosticSummaryGroup[];
  byModule: DiagnosticCountItem[];
  byCode: DiagnosticCountItem[];
  truncated: boolean;
  scanned: number;
  skipped: number;
  files: number;
  generatedAt: string;
  since?: string;
  until?: string;
}

export interface DiagnosticLogFile {
  name: string;
  bytes: number;
  modifiedAt?: string;
  active: boolean;
}

export interface DiagnosticsStatus {
  sessionId: string;
  startedAt: string;
  logDir: string;
  mode: "normal" | "verbose";
  verboseRemainingMs: number;
  files: DiagnosticLogFile[];
  totalBytes: number;
  maxFileBytes: number;
  maxTotalBytes: number;
  maxArchiveFiles: number;
  written: number;
  dropped: number;
  queueFull: number;
  aggregated: number;
  rotations: number;
  failures: number;
  skippedLines: number;
  degraded: boolean;
  lastError?: string;
  /**
   * 最近一次写失败的分类：
   * `disk_full` / `permission_denied` / `file_locked` / `unknown`。
   * 三种可处置故障需要用户做不同的事（清盘 / 改目录权限 / 关掉占用进程）。
   */
  lastFailureKind?: string | null;
}

export interface DiagnosticExportResult {
  path: string;
  bytes: number;
  records: number;
  /** 扫描/条数上限截断：报告只包含部分事件 */
  truncated: boolean;
  /** 导出前是否确认刷盘成功（false = 可能有更新的日志未进入报告） */
  flushed: boolean;
  /** 刷盘降级原因：`timeout` / `queue_full` / `not_flushed`；正常为 undefined */
  flushIssue?: string;
  /** 报告内容是否完整可信（flushed && !truncated） */
  complete: boolean;
  /** 本次导出是否包含安全审计事件（默认不含，须用户显式授权）。 */
  includesSecurityAudit?: boolean;
}

/** 审计来源（与 Rust `security_audit::adapter::AuditSource` 一一对应）。 */
export type SecurityAuditSource = "securityAuditLog" | "mcpAuditLog" | "vault" | "personalHub";

/** 统一分类（跨来源展示分区；未归类的来源事件落 `other`）。 */
export type SecurityAuditCategory =
  | "pairing"
  | "auth"
  | "deviceRevoke"
  | "mcp"
  | "clipboard"
  | "vault"
  | "personalHub"
  | "other";

export interface SecurityAuditEvent {
  /** 前端去重/选中用：`<source>:<raw id>`；不是任何物理表的 id。 */
  id: string;
  source: SecurityAuditSource;
  /** 原始存储中的事件类型（保留原语义，不跨源改名）。 */
  eventType: string;
  category: SecurityAuditCategory;
  /** 主体：设备 UUID / 代理 ID / 最小化网段；不含密钥。 */
  subject?: string | null;
  action: string;
  /** `ok` | `denied` | `failed` | `unknown` */
  result: string;
  reasonCode?: string | null;
  /** 关联诊断链路（仅 securityAuditLog / mcp 来源可能有值；绝不参与鉴权）。 */
  traceId?: string | null;
  createdAt: string;
}

/** 来源覆盖状态：未接入/不可读必须显式显示，不能伪装成「没有事件」。 */
export interface SecurityAuditSourceStatus {
  source: SecurityAuditSource;
  status: "available" | "empty" | "locked" | "notWired" | "error";
  /** 该源可读总条数；不可读时为 null。 */
  total?: number | null;
  /** 人类可读说明（如「保险库未解锁」）。 */
  note?: string;
}

export interface SecurityAuditPage {
  items: SecurityAuditEvent[];
  /** 当前过滤条件下合并视图的真实总条数（source 过滤参与收窄）。 */
  total: number;
  offset: number;
  limit: number;
  /** `offset + limit < total`：还有下一页且下一页必非空；旧后端缺省时回退 total 判断。 */
  hasMore?: boolean;
  /** 至少一个来源取数触达单次上限，结果可能不完整；前端须提示已达查询上限。 */
  truncated?: boolean;
  sources: SecurityAuditSourceStatus[];
}

export interface SecurityAuditFilter {
  source?: SecurityAuditSource;
  category?: SecurityAuditCategory;
  eventType?: string;
  /** `ok` | `denied` | `failed` */
  result?: string;
  /** 主体过滤（设备 UUID / 代理 ID 精确匹配，或最小化网段前缀）。 */
  device?: string;
  /** RFC3339 */
  from?: string;
  /** RFC3339 */
  to?: string;
  limit?: number;
  offset?: number;
}

export interface SecurityAuditPruneOptions {
  /** 元数据保留天数（7..=3650，默认 90） */
  metadataDays?: number;
  /** reason_code 明细保留天数（1..=metadataDays，默认 30） */
  detailDays?: number;
}

export interface SecurityAuditPruneReport {
  clearedReasonCodes: number;
  deletedRows: number;
  remainingRows: number;
  metadataCutoff: string;
  detailCutoff: string;
}

export interface DiagnosticsMetricsEntry {
  module: string;
  action: string;
  count: number;
  failures: number;
  slowCount: number;
  avgMs: number;
  maxMs: number;
  p95Ms: number;
}

export interface DiagnosticsMetricsSummary {
  /** 数据窗口：`process` = 进程启动以来累计 */
  window: "process";
  /** 聚合起始时刻（RFC3339） */
  startedAt: string;
  generatedAt: string;
  fingerprints: number;
  entries: DiagnosticsMetricsEntry[];
  /** 因容量淘汰丢失的指纹数 */
  evicted: number;
}

export interface DiagnosticsExportPreview {
  /** 预览覆盖的时间范围（来自筛选；未设时为 null） */
  since?: string | null;
  until?: string | null;
  /** 将包含的事件条数 */
  records: number;
  errors: number;
  warnings: number;
  /** 涉及模块（最多 20 个，按事件数降序） */
  modules: string[];
  /** 导出文件大小估算（字节） */
  estimatedBytes: number;
  /** 是否包含安全审计（需用户显式勾选，默认 false） */
  includesSecurityAudit: boolean;
  /** 是否包含设备诊断（日志/状态） */
  includesDeviceDiagnostics: boolean;
  /** 脱敏状态：导出前强制脱敏，恒为 `applied` */
  redaction: "applied";
  /** 预估是否触发截断 */
  truncated: boolean;
}

export interface DiagnosticClearResult {
  removedBytes: number;
  /** 是否真正执行完成；false = 超时/取消，日志未被删除 */
  completed: boolean;
  status: DiagnosticsStatus;
}

export type LifecycleState =
  | "running"
  | "pausing"
  | "stopping"
  | "paused"
  | "stopped"
  | "idle"
  | "error"
  | "unsupported";

export type LifecycleCategory = "resident" | "task" | "ondemand" | "shared";

export interface ModuleRuntimeStatus {
  id: string;
  category: LifecycleCategory;
  state: LifecycleState;
  intent: "running" | "paused" | "stopped";
  controllable: boolean;
  /** 实际存在的后台活动标记（如 clipboard-monitor / shelf-auto-cleanup） */
  background: string[];
  detail: Record<string, unknown>;
  error: string | null;
}
