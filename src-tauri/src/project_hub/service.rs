//! 项目中枢读模型与“自然语言草案落地”写入服务。
//!
//! 设计边界：
//! - 读模型只返回事实，不返回不透明百分比；准备度/进度由前端已测试的领域函数计算。
//! - 创建走单事务；项目根是 `workspace_projects`，计划是 `planning_projects`，阶段复用
//!   `planning_milestones(kind='phase')`，任务复用 `tasks` + `task_plan_links`。
//! - 不在本层推断用户未提供的截止时间/预算；空值保持空值。
//! - `client_request_id` 幂等：同一请求重复提交返回已创建项目，不重复建项目/任务。

pub(crate) use rusqlite::{params, Connection, OptionalExtension};
pub(crate) use serde::{Deserialize, Serialize};
pub(crate) use sha2::{Digest, Sha256};

pub(crate) use crate::agents::now_iso;
pub(crate) use crate::commands::planning::PROJECT_STATUSES as PLAN_STATUSES;
pub(crate) use crate::commands::project_workspace::{
    PROJECT_KINDS, PROJECT_STATUSES as WORKSPACE_PROJECT_STATUSES,
};
pub(crate) use crate::db::Db;
pub(crate) use crate::error::{AppError, AppResult};

pub(crate) const MAX_NAME: usize = 120;
pub(crate) const MAX_DESCRIPTION: usize = 4000;
pub(crate) const MAX_GOAL: usize = 2000;
pub(crate) const MAX_TASK_TITLE: usize = 240;
pub(crate) const MAX_PHASES: usize = 50;
pub(crate) const MAX_FEATURES: usize = 2000;
pub(crate) const MAX_TASKS: usize = 300;
pub(crate) const MAX_CAPABILITIES: usize = 100;
pub(crate) const MAX_GOALS: usize = 100;
/// `planning_features.priority` 的合法取值（CHECK 约束）。
pub(crate) const FEATURE_PRIORITIES: &[&str] = &["P0", "P1", "P2"];

mod integrity;
mod maintenance;
mod plan_delete_impact;
mod plan_ops;
mod plans;
mod projects;
mod snapshot;
mod types;
mod validation;

pub use integrity::*;
pub use maintenance::*;
pub use plan_delete_impact::{PlanDeleteConfirmation, PlanDeleteImpactCount, PlanDeletePreview, PlanDeleteResult};
pub use plan_ops::*;
pub use plans::*;
pub use projects::*;
pub use snapshot::*;
pub use types::*;
pub use validation::*;
