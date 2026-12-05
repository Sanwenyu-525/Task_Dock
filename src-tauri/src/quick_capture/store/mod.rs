//! 全局快速捕获（v0.7）：收集箱与草稿的 SQLite 存储层。
//!
//! 约束（对应 PLAN 第 3–5 节）：
//! - **单事务幂等提交**：`client_id` 唯一索引 + 事务内查重，重复提交只返回已有
//!   记录，绝不重复建任务；task/todo 的任务与收集箱条目同事务写入，任何一步
//!   失败整体回滚（不留孤儿任务，也不丢草稿）。
//! - **正文只存库**：错误信息、日志都不回显捕获正文，长度校验只报上限。
//! - 时间统一 UTC RFC3339（`crate::agents::now_iso`），列表按 `created_at DESC`。
//! - `source` 记录入口来源（当前固定 `capture`），供后续统计/排查，不含身份信息。

use chrono::Utc;
use rusqlite::{params, OptionalExtension, Transaction};
use serde::{Deserialize, Serialize};

use super::attachments::{self, CaptureAttachment, CaptureFiles};
use crate::agents::now_iso;
use crate::commands::tasks::{create_task_tx, TaskInput};
use crate::db::Db;
use crate::error::{AppError, AppResult};
use crate::nlp;

/// 合法捕获类型（与迁移 v17 的 CHECK、settings 白名单保持一致）。
pub const KINDS: &[&str] = &["task", "idea", "text", "todo", "link"];
/// 合法收集箱状态。
pub const STATUSES: &[&str] = &["inbox", "handled", "converted"];
/// 默认类型（设置缺失/非法时的回退值）。
pub const DEFAULT_KIND: &str = "task";
/// 设置键：上次选择的捕获类型。
pub const SETTING_LAST_TYPE: &str = "quick_capture_last_type";

/// 正文上限（trim 后字符数）。
pub const MAX_CONTENT: usize = 4000;
/// 链接上限。
pub const MAX_URL: usize = 2048;
/// 备注上限。
pub const MAX_NOTE: usize = 2000;
/// `client_id` 上限（前端 uuid，留足余量）。
pub const MAX_CLIENT_ID: usize = 128;
/// 任务标题上限（与 tasks::check_title 一致）。
pub const MAX_TITLE: usize = 200;
/// 任务描述上限（超出截断；标题绝不截断）。
pub const MAX_DESCRIPTION: usize = 1000;
/// 列表默认条数与上限。
pub const DEFAULT_LIST_LIMIT: u32 = 50;
pub const MAX_LIST_LIMIT: u32 = 200;
/// 收集箱搜索词上限；与全局搜索输入约束保持一致。
pub const MAX_SEARCH_CHARS: usize = 200;
/// 入口来源标记。
const SOURCE_CAPTURE: &str = "capture";

const ITEM_COLUMNS: &str =
    "id, client_id, kind, content, url, note, status, task_id, source, created_at, updated_at";

mod batch;
mod list;
mod models;
mod mutate;
mod query;
mod state;
mod submit;
mod validation;

pub use batch::*;
pub use list::*;
pub use models::*;
pub use mutate::*;
pub use query::*;
pub use state::*;
pub use submit::*;
pub use validation::*;

#[cfg(test)]
mod tests;
