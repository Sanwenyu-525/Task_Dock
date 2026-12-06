//! 项目上下文：绑定知识库 / Skill / 外部 MCP 工具 / 任务，并装配成有来源、有上限的上下文包。
//!
//! 设计约束：
//! - 装配结果**不落库**，每次按当前真实数据计算；
//! - 只包含用户显式绑定的资源，绝不把整个知识库/全部 Skill 一次性塞入；
//! - 有总字符上限与逐项截断，返回来源清单，供 Agent 引用与用户核对。

use rusqlite::{params, Connection, OptionalExtension};
use serde::{Deserialize, Serialize};

use crate::db::Db;
use crate::error::{AppError, AppResult};

use super::{check_project, check_text, now_iso, truncate_chars};
pub(crate) use super::{external_mcp, knowledge, skills};

pub(crate) const MAX_KB_IDS: usize = 50;
pub(crate) const MAX_SKILL_IDS: usize = 50;
pub(crate) const MAX_MCP_TOOLS: usize = 50;
pub(crate) const MAX_TASK_IDS: usize = 50;
pub(crate) const MAX_RULES_CHARS: usize = 4000;
pub(crate) const MAX_CONTEXT_CHARS_LIMIT: usize = 40_000;

mod assemble;
mod picker;
mod store;
mod task;
mod types;

pub use assemble::assemble_impl;
pub(crate) use assemble::read_context_optional;
pub use picker::{picker_options_impl, preview_impl};
pub use store::{
    delete_impl, duplicate_impl, get_impl, list_impl, orphan_to_global_impl, save_impl,
    set_default_impl, task_binding_get_impl, task_binding_set_impl,
};
pub(crate) use store::{read_context, validate_config, CONTEXT_COLUMNS};
pub(crate) use task::resolve_task_context;
pub use task::task_preview_impl;
pub use types::*;

#[cfg(test)]
mod tests;
