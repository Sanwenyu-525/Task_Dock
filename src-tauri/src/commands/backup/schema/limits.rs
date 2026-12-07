//! 备份容器格式、恢复标记、分块尺寸和快速备份保留上限。

pub const BUNDLE_FORMAT: &str = "taskdock-bundle";
/// 恢复提交标记：与业务数据同事务写入，用于崩溃恢复判定。
pub const RESTORE_COMMIT_KEY: &str = "restore_commit_id";
/// 剪贴板段加密记录类型名（需备份口令才能恢复）。
pub const CLIPBOARD_SEALED_RECORD: &str = "clipboard_sealed";
pub const BUNDLE_VERSION: i64 = 1;
pub const MANIFEST_VERSION: i64 = 3;
pub const CHUNK_ROWS: usize = 500;
pub const ARCHIVE_CHUNK_BYTES: usize = 1024 * 1024;
pub const ASSET_CHUNK_BYTES: usize = 512 * 1024;
pub const MAX_LINE_BYTES: usize = 16 * 1024 * 1024;

pub const QUICK_EVENT_LIMIT: i64 = 20_000;
pub const QUICK_NOTIFICATION_LIMIT: i64 = 500;
pub const QUICK_NAV_LOG_LIMIT: i64 = 500;
pub const QUICK_CLIPBOARD_ITEM_LIMIT: i64 = 2_000;
pub const QUICK_CLIPBOARD_PASTE_LIMIT: i64 = 500;
/// 工作流运行历史：快速备份保留最近 20 次运行（与库内 50 条/工作流的保留策略独立，
/// 备份取更保守值）；工作流定义与步骤在快速备份中全量保存。
pub const QUICK_WORKFLOW_RUN_LIMIT: i64 = 20;
pub const QUICK_EXTENDED_LOG_LIMIT: i64 = 500;
