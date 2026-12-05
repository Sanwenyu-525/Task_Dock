//! 快速笔记数据层：新建、编辑（乐观并发）、自动保存目标、置顶/收藏、搜索、
//! 任务 / 工作现场弱关联、删除、收集箱转笔记。
//!
//! 边界与约束：
//! - 纯文本 + 简单 Markdown 原文存储，不做富文本 / 双向链接 / 知识图谱；
//! - 正文只存库，错误信息不回显正文，长度校验只报上限；
//! - 时间统一 UTC RFC3339（`crate::agents::now_iso`），列表按置顶 + 最近更新；
//! - 「收集箱转笔记」只读取原条目，绝不修改原条目，靠 `source_capture_id` 唯一
//!   索引保证重试幂等；
//! - 自动保存的并发检测靠 `revision`：携带 `expected_revision` 不匹配时返回
//!   `CONFLICT`，前端保留草稿并允许显式覆盖。
//!
//! 本模块不修改 `db/mod.rs`：表结构由集成会话追加迁移，草稿见
//! `tmp/acceptance/quick-notes/schema.sql`（与 [`schema::NOTES_SCHEMA`] 一致）。

use rusqlite::{params, params_from_iter, types::Value, Connection, OptionalExtension, Row};
use serde::{Deserialize, Serialize};

use crate::agents::now_iso;
use crate::db::Db;
use crate::error::{AppError, AppResult};

/// 标题上限（字符数）。
pub const MAX_TITLE: usize = 200;
/// 正文上限（字符数）。纯文本长期记录，留足长文空间。
pub const MAX_CONTENT: usize = 200_000;
/// 列表默认条数与上限。
pub const DEFAULT_LIST_LIMIT: u32 = 50;
pub const MAX_LIST_LIMIT: u32 = 200;
/// 标签约束：每个笔记最多 20 个，每个最多 32 字符；比较与去重忽略大小写。
pub const MAX_TAGS_PER_NOTE: usize = 20;
pub const MAX_TAG_CHARS: usize = 32;
/// 分类名上限（与暂存分区同名约束，便于 UI 复用输入框）。
pub const MAX_CATEGORY_NAME: usize = 40;
/// 追加收集来源的上限与来源正文上限。
pub const MAX_APPEND_CAPTURES: usize = 20;

const SUMMARY_COLUMNS: &str = "id, title, pinned, favorite, task_id, workspace_id, \
     source_capture_id, revision, created_at, updated_at, length(content), substr(content, 1, 240), \
     category_id, (SELECT group_concat(tag, char(31)) FROM note_tags WHERE note_id = notes.id)";
const NOTE_COLUMNS: &str = "id, title, content, pinned, favorite, task_id, workspace_id, \
     source_capture_id, revision, created_at, updated_at, category_id, \
     (SELECT group_concat(tag, char(31)) FROM note_tags WHERE note_id = notes.id)";


mod models;
mod util;
mod query;
mod categories;
mod write;
mod captures;
mod capture_append;
mod templates;

pub use models::*;
pub(crate) use util::*;
pub use query::*;
pub use categories::*;
pub use write::*;
pub use captures::*;
pub use capture_append::*;
pub use templates::*;

#[cfg(test)]
mod tests;
