//! 统一业务服务层：CLI / MCP / REST / 文件 四个入口的读写都经过这里。
//!
//! 为什么这一层存在：四个入口不允许各自实现业务 SQL。任务/规划/知识直接复用既有
//! `*_impl`（同一校验、同一事务、同一活动流），本模块只补：
//! - 统一的项目视图（规划中心 + 项目工作空间）；
//! - 版本读取/推进与冲突拒绝（`agent_resource_revisions` + 业务 `updated_at`）；
//! - 审计（成功写 `agent_activity_logs`）；
//! - 面向 Agent 的 snake_case 输出（知识库既有结构是 camelCase，这里显式映射）。

use std::path::PathBuf;

use rusqlite::OptionalExtension;

use serde::{Deserialize, Serialize};

use serde_json::{json, Value};

use crate::capability::knowledge as kb;

use crate::commands::planning::{
    activity_page_impl, list_features_impl, list_milestones_impl, list_projects_impl,
    load_project_tx, PlanningActivity, PlanningFeature, PlanningMilestone, PlanningProject,
};

use crate::commands::project_workspace::{
    workspace_item_list_impl, workspace_project_get_impl, workspace_project_list_impl,
    workspace_task_link_list_impl, WorkspaceProject,
};

use crate::commands::tasks::{
    create_task_tx, get_task, get_task_in_conn, list_tasks_inner, toggle_task_inner,
    update_task_in_conn, TaskFilter, TaskInput,
};

use crate::db::{Db, Task};

use crate::error::{AppError, AppResult};

use crate::mcp::permissions::Capability;

use super::permissions as perms;

use super::{missing_arg, store, validation, Page, Principal};

// ── 项目 ─────────────────────────────────────────────────────────

// ── 任务 ─────────────────────────────────────────────────────────

// ── 规划 ─────────────────────────────────────────────────────────

// ── 知识库 ───────────────────────────────────────────────────────

// ── 统一授权查询（v82）────────────────────────────────────────────
//
// 四个入口不允许再直接调用 `store::list_*` / `store::get_*`。所有读取都在这里
// 完成「身份 → 能力 → 资源真实归属」判定，并返回已过滤结果或明确的 FORBIDDEN。
// 1) 认证通过但未授权 = FORBIDDEN，不返回空列表让调用方猜；
// 2) 未知项目/资源不回退全局授权；
// 3) 过滤在服务端 SQL 完成，分页与 total 同步正确，不依赖前端。

const AGENT_INBOX_BASE: &str = "Agent Inbox";

// ── 跨类型搜索 ───────────────────────────────────────────────────

// ── 系统状态 ─────────────────────────────────────────────────────

mod part_01;
mod part_02;
mod part_03;

pub use part_01::*;
pub use part_02::*;
pub use part_03::*;

pub mod workspace_items;
