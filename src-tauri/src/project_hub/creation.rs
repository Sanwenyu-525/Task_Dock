//! 统一项目创建服务（Project Creation Service）。
//!
//! 这是 UI（快速/高级）、CLI、MCP、REST **唯一**的项目创建实现：
//! 参数清洗 → 幂等判定 → 目录初始化 → 单事务写入项目根与初始计划 → 目录出清/补偿。
//!
//! 边界与不变量：
//! - 项目根 = `workspace_projects`，初始计划 = `planning_projects`（`workspace_project_id` + `is_active=1`）；
//! - 项目根与初始计划、阶段、里程碑、功能、任务、目标、能力需求必须在**同一事务**内落库，
//!   不允许「有项目无计划」或「有计划无项目」；
//! - 幂等优先于任何副作用：命中 `clientRequestId` 即返回既有结果，不建目录、不跑恢复；
//! - 文件系统没有事务：`create_new` 先写恢复日志（pending）再建目录（created）再进事务，
//!   事务失败只回滚**本次创建的空目录**；恢复日志按操作身份（opId）定位，不按路径批量清理；
//! - 幂等摘要必须覆盖所有影响持久化结果的字段；新增字段用 `requestDigestV2` 追加，
//!   旧事件只有 `requestDigest`，重放时两者任一命中都视为同一请求。
//!
//! 禁止：在入口层重复实现创建 SQL；把「目录不存在」当成「创建新目录」；默认执行 `git init`。

pub(crate) use std::collections::HashSet;
pub(crate) use std::io::ErrorKind;
pub(crate) use std::path::Path;
pub(crate) use std::sync::{Mutex, OnceLock};
pub(crate) use std::time::{SystemTime, UNIX_EPOCH};

pub(crate) use rusqlite::{params, Connection, OptionalExtension};
pub(crate) use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};

pub(crate) use crate::agents::now_iso;
pub(crate) use crate::db::Db;
pub(crate) use crate::error::{AppError, AppResult};

pub(crate) use super::service::{
    clean_create, clean_enum, clean_root_path, clean_text, insert_project_root_tx,
    load_plan_summary, load_summary, path_key, request_digest, same_path, CleanCreate,
    CreateCapabilityInput, CreateFeatureInput, CreateGoalInput, CreatePhaseInput,
    CreateProjectInput, CreateProjectRootInput, CreateTaskInput, ProjectPlanSummary,
    ProjectSummary, MAX_DESCRIPTION, MAX_NAME,
};

/// 计划执行状态的合法取值（与 `commands::planning::PROJECT_STATUSES` 一致）。
const PLAN_STATUSES: &[&str] = &["planning", "in_progress", "paused", "completed"];

// ── 请求 / 结果 ─────────────────────────────────────────────────────

mod directory;
mod journal;
mod plan;
mod prepare;
mod replay;
mod types;

pub use directory::recover_pending;
pub(crate) use directory::*;
pub(crate) use journal::*;
pub(crate) use plan::*;
pub(crate) use prepare::*;
pub use replay::create;
pub(crate) use replay::*;
pub use types::*;

#[cfg(test)]
mod tests;
