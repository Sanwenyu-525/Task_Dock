//! 恢复状态、日志与结果类型。

use super::*;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum RestoreState {
    Preparing,
    Validated,
    ReadyToCommit,
    Committing,
    Completed,
    RollbackRequired,
    RollingBack,
    RolledBack,
    FailedUnrecovered,
    /// 数据库尚未改动就中止（校验失败、用户拒绝部分备份等）。
    Aborted,
}

impl RestoreState {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Preparing => "preparing",
            Self::Validated => "validated",
            Self::ReadyToCommit => "ready_to_commit",
            Self::Committing => "committing",
            Self::Completed => "completed",
            Self::RollbackRequired => "rollback_required",
            Self::RollingBack => "rolling_back",
            Self::RolledBack => "rolled_back",
            Self::FailedUnrecovered => "failed_unrecovered",
            Self::Aborted => "aborted",
        }
    }
}

/// 一条待提交的磁盘文件（剪贴板资产或事件归档）。
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct PlannedFile {
    /// asset | archive
    pub kind: String,
    /// 资产为 `images/xxx.png`，归档为文件名
    pub rel: String,
    pub staged: String,
    pub dest: String,
    pub vault: String,
    pub existed: bool,
    pub size: u64,
    /// 恢复包内文件的 SHA-256（提交后目标必须与之一致）
    pub sha256: String,
    /// 恢复前原文件的 SHA-256（回滚后校验用；原文件不存在时为 None）
    #[serde(default)]
    pub vault_sha256: Option<String>,
    #[serde(default)]
    pub vault_size: Option<u64>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct RestoreJournal {
    pub version: i64,
    pub session_id: String,
    pub state: RestoreState,
    pub phase: String,
    pub source: String,
    /// bundle | legacy-json
    pub source_kind: String,
    pub backup_kind: String,
    pub partial: bool,
    pub created_at: String,
    pub updated_at: String,
    pub pre_backup: Option<String>,
    #[serde(default)]
    pub plan: Vec<PlannedFile>,
    pub error: Option<String>,
    /// 本次备份携带的用户配置（快捷键/语言/微件）；旧备份/旧日志为 None。
    #[serde(default)]
    pub config: Option<crate::user_preferences::BundleConfig>,
    /// 配置是否已应用。崩溃续跑时据此避免重复应用；应用本身是幂等的。
    #[serde(default)]
    pub config_applied: bool,
}

#[derive(Debug, Clone, Default, Serialize)]
pub struct RestoreConfigSummary {
    pub included: bool,
    pub locale: Option<String>,
    pub widgets: usize,
    pub hotkeys_applied: usize,
    pub hotkeys_disabled: usize,
    pub hotkeys_pending: bool,
}

#[derive(Debug, Clone, Serialize)]
pub struct RestoreOutcome {
    pub session_id: String,
    pub state: RestoreState,
    pub source_kind: String,
    pub backup_kind: String,
    pub partial: bool,
    pub assets: usize,
    pub archives: usize,
    pub pre_backup: Option<String>,
    /// 旧备份不携带扩展模块时为 true（库内剪贴板/工作现场/行动中心数据被保留）。
    pub extended_preserved: bool,
    pub recovered: bool,
    pub message: String,
    /// 本次恢复携带的用户配置摘要；None = 备份不含配置（本机配置保持不变）。
    pub config: Option<RestoreConfigSummary>,
    /// 配置归一化/快捷键注册/偏好写入等非致命问题，供 UI 逐条展示。
    pub warnings: Vec<String>,
}

#[derive(Debug, Clone, Serialize)]
pub struct RecoveryOutcome {
    pub session_id: String,
    pub state: RestoreState,
    pub action: String,
    pub message: String,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum IoFault {
    PermissionDenied,
    StorageFull,
    FileLocked,
}

impl IoFault {
    pub(crate) fn label(self) -> &'static str {
        match self {
            Self::PermissionDenied => "权限不足",
            Self::StorageFull => "磁盘空间不足",
            Self::FileLocked => "文件被其他进程占用",
        }
    }
}

/// 故障注入：只用于自动化验收，正常运行全部为默认 false/None。
#[derive(Debug, Clone, Default)]
pub struct RestoreFaults {
    pub fail_pre_backup: bool,
    pub fail_before_db_commit: bool,
    pub fail_after_db_commit: bool,
    /// 第 N 个剪贴板资产提交时注入 IO 错误（0 起）
    pub fail_asset_at: Option<usize>,
    /// 第 N 个归档提交时注入 IO 错误（0 起）
    pub fail_archive_at: Option<usize>,
    pub io_error: Option<IoFault>,
    /// 数据库提交后模拟进程死亡：不写后续状态、不回滚
    pub crash_after_db_commit: bool,
    /// 第 N 个磁盘文件提交后模拟进程死亡（全局序号，0 起）
    pub crash_after_file: Option<usize>,
    /// 恢复完成但提交标记清理失败（模拟首次启动前的崩溃）
    pub fail_marker_clear: bool,
}

#[derive(Debug, Clone, Default)]
pub struct RestoreOptions {
    /// 快速/部分备份必须由用户显式确认后才允许恢复
    pub allow_partial: bool,
    /// 备份含加密剪贴板段时的备份口令；旧备份或未加密备份为 None
    pub clipboard_secret: Option<String>,
    /// 口令不可用时改用恢复密钥文本（创建备份时展示一次）
    pub clipboard_recovery: Option<String>,
    pub faults: RestoreFaults,
}
