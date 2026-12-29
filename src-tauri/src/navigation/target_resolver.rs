//! 导航目标持久化：navigation_targets / task_navigation_targets / navigation_log。
//!
//! 关键语义：
//! - 目标行是「用户确认过的可信配置」，保存时全部过安全校验；
//! - 同一身份（app_key / url / 路径 / source+session）只存一行，重复保存即更新；
//! - 执行时（router）还会再次校验（安装路径可能已变化）；
//! - 与 task_agent_links 并存：旧表只服务 Agent 会话关联，新表覆盖全部目标类型；
//! - 旧表同步有**所有权语义**（v5 迁移 origin 列）：nav 关联自动补写的兼容行
//!   `origin='auto'`，随其导航关联一同解除；用户手工关联 `origin='user'`，
//!   任何自动逻辑都不得删除。

use rusqlite::OptionalExtension;
use serde::{Deserialize, Serialize};

use super::window_manager::{MemoryOrigin, WindowInfo, WindowMemory};
use super::{
    validate_aumid, validate_exe_path, validate_launch_args, validate_local_path, validate_url,
};
use crate::agents::now_iso;
use crate::db::Db;
use crate::error::{AppError, AppResult};


mod rows;
mod targets;
mod targets_update;
mod task_links;
mod task_queries;

pub use rows::{NavTargetRow, TargetInput, TaskNavLinkRow, NavLogRow};
use rows::{TARGET_COLS, row_to_target, validate_browser_target_conn, validate_input};
pub use targets::{save_target, save_window_shortcut, get_target, list_targets, running_states_by_id, close_windows_for_target, kill_target_processes, quit_target_processes};
pub(crate) use targets::list_targets_conn;
use targets::{get_target_conn, effective_running_state};
pub use targets_update::{TargetPatch, update_target, update_url, delete_target, bump_use};
pub use task_links::{link_task, unlink_task, update_task_link, task_window_config, set_task_window, link_task_window, set_task_window_fallback};
pub use task_queries::{task_targets, all_task_links, write_log, recent_logs, prune_logs};

#[cfg(test)]
mod tests;
