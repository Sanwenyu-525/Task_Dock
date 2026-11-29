//! 从 `models.ts` 拆出的剪贴板投递、导出与 Agent 目标契约。
//!
//! 本文件只含类型，不放运行时代码；由 `models.ts` barrel 汇总，外部继续从 `contracts/models` 导入。

/** 逐项状态行（数据库持久化事实，任务中断后仍可查询） */
export interface PasteItemState {
  job_id: string;
  position: number;
  item_id: string;
  kind: string;
  state: string;
  error_message: string;
  started_at: string | null;
  finished_at: string | null;
  key_sent: boolean;
  confirmed: boolean;
  retry_safe: boolean;
}

export interface ClipboardProbe {
  readable: boolean;
  kind?: string;
  bytes?: number;
  hasImage?: boolean;
  fileCount?: number;
  reason?: string;
}

export interface AgentCapability {
  supported: boolean;
  evidence: string;
  note: string;
}

export interface AgentClipboardTarget {
  source_id: string;
  display_name: string;
  installed: boolean;
  window_present: boolean;
  /** exe-found / window-present / not-installed */
  evidence: string;
  note: string;
  direct_send: AgentCapability;
  file_import: AgentCapability;
  desktop_paste: AgentCapability;
  export: AgentCapability;
  /** direct / import / paste / export / none */
  recommended: string;
}

/**
 * 一次探测结果。`probed_at_ms` 是快照**真实扫描完成时间**（Unix 毫秒）；
 * 命中 5 分钟缓存时它就是旧快照时间，`cached=true` 表示本次没有重新扫描。
 */
export interface AgentTargetsSnapshot {
  targets: AgentClipboardTarget[];
  probed_at_ms: number;
  cached: boolean;
}

export interface ExportPackage {
  dir: string;
  markdown_path: string;
  manifest_path: string;
  files: string[];
  item_count: number;
  summary: string;
  warnings: string[];
}

/** 导出前确认：只读统计 + 单次有效的确认 token；不含正文。 */
export interface ClipboardExportPreview {
  items: number;
  images: number;
  bytes: number;
  kinds: string[];
  includesTaskContext: boolean;
  confirmationToken: string;
  expiresInSeconds: number;
}

/** Agent 导出目录清理结果：只含计数，不回传具体路径。 */
export interface ExportPurgeReport {
  removed: number;
  skipped: number;
  failed: number;
  bytes: number;
}
