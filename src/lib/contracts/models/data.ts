//! 从 `models.ts` 拆出的数据导入导出与备份契约。
//!
//! 本文件只含类型，不放运行时代码；由 `models.ts` barrel 汇总，外部继续从 `contracts/models` 导入。

export interface BackupEntry {
  name: string;
  size: number;
  modified: string;
  /** quick / full；旧版单文件备份为 null */
  kind?: string | null;
  /** 快速备份为 true（事件/通知按上限截断，不含归档） */
  partial?: boolean | null;
  partial_reasons?: string[] | null;
  totals?: Record<string, number> | null;
  /** 被截断的数据表（partial 时非空） */
  truncated_tables?: string[] | null;
  /** 是否携带剪贴板/工作现场/行动中心扩展模块 */
  extended_modules?: boolean | null;
  /** 是否携带可选用户配置（快捷键/语言/微件布局） */
  config_included?: boolean | null;
}

/** 导入前读取的备份头信息（不解析正文）。 */
export interface BackupMeta {
  format: string;
  kind: string;
  partial: boolean;
  partial_reasons?: string[] | null;
  truncated_tables?: string[] | null;
  extended_modules?: boolean;
  manifest_version?: number;
  exported_at?: string | null;
  preserved_modules?: string[] | null;
  counts?: Record<string, number> | null;
  /** 是否携带可选用户配置（快捷键/语言/微件布局）；旧备份为 false/缺省。 */
  config_included?: boolean;
  /** 剪贴板段是否已加密：true 时恢复必须提供备份口令。 */
  clipboard_sealed?: boolean;
  /** 信封是否带恢复密钥槽位：口令丢失时可用一次性恢复密钥恢复。 */
  clipboard_recovery_slot?: boolean;
  /** 剪贴板图片资产是否已随备份加密：true 时恢复自动解密，备份文件不含明文 PNG。 */
  clipboard_assets_sealed?: boolean;
  /**
   * 旧明文剪贴板备份：恢复时先读出，再按目标机加密设置一次性迁移入库；
   * 原备份文件不会被改写。为 true 时界面必须提示用户。
   */
  clipboard_migration_required?: boolean;
}

/** 加密备份结果：`recovery_code` 只在本次返回中出现一次，需用户自行保管。 */
export interface EncryptedBackupResult {
  path: string;
  recovery_code?: string | null;
}

/** 备份内的单个微件偏好（与 src/lib/widgets/model.ts 的 WidgetItem 同形）。 */
export interface UserWidgetPreference {
  widget_id: string;
  type: string;
  enabled: boolean;
  config: { maxItems?: number };
  size: string;
  sort_order: number;
}

/** 用户偏好镜像（preferences.json）与恢复标记的读取结果。 */
export interface UserPreferencesView {
  version: number;
  locale: string | null;
  widgets: UserWidgetPreference[] | null;
  /** 应用网格手动顺序（含加号伪项）；null = 从未手动排序。 */
  app_grid_order: string[] | null;
  warnings: string[];
  /** true = 刚恢复过配置：前端必须以文件为准覆盖本机 localStorage。 */
  apply_restore: boolean;
  restore_id: string | null;
}

/** 恢复后配置应用摘要（供 UI 提示，不参与成功/失败判定）。 */
export interface RestoreConfigSummary {
  included: boolean;
  locale: string | null;
  widgets: number;
  hotkeys_applied: number;
  hotkeys_disabled: number;
  hotkeys_pending: boolean;
}

export interface RestoreOutcome {
  session_id: string;
  state: string;
  source_kind: string;
  backup_kind: string;
  partial: boolean;
  assets: number;
  archives: number;
  pre_backup: string | null;
  extended_preserved: boolean;
  recovered: boolean;
  message: string;
  /** None = 备份不含用户配置，本机快捷键/语言/微件保持不变。 */
  config: RestoreConfigSummary | null;
  /** 配置归一化/快捷键注册/偏好写入等非致命问题。 */
  warnings: string[];
}

export interface AuditTableCounts {
  events: number;
  sessions: number;
  runs: number;
  instances: number;
  notifications: number;
}

export interface AuditOriginBucket {
  origin: string;
  counts: AuditTableCounts;
  sources: string[];
}

export interface AuditUncertainItem {
  kind: string;
  detail: string;
  count: number;
  samples: string[];
}

export interface TestDataAudit {
  dry_run: boolean;
  generated_at: string;
  real: AuditTableCounts;
  provable: AuditOriginBucket[];
  provable_total: AuditTableCounts;
  uncertain: AuditUncertainItem[];
  backup_path: string | null;
  deleted: AuditTableCounts | null;
  fk_violations: number;
  notes: string[];
}

/** 应用退出前的工作台正文保存握手；requestId 由 Rust 生成。 */
export type AppExitRequest = { requestId: number };

/** 胶囊区域模式：off = 整窗；rail = 只露分类轨道；panel = 轨道 ∪ 功能面板。 */
export type CapsuleRegionMode = "off" | "rail" | "panel" | "tab";
