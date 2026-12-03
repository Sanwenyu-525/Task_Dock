//! MCP 工具集语义实现。
//!
//! 结构（2026-11 扩展后）：
//! - 本文件保留原始 18 个规划工具的**唯一实现**与调度、审计、幂等封装；
//! - 任务 / 笔记 / 工作流 / 文件工作区的工具分别在 `task_tools.rs`、
//!   `note_tools.rs`、`workflow_tools.rs`、`workspace_tools.rs`，通过
//!   [`tool_defs`] 注册、通过 [`call`] 分发，**不复制**授权与审计逻辑；
//! - 所有写工具仍走同一事务：业务写入 + 审计 + planning-changed 广播同事务提交。
//!
//! 分层约束：
//! - 所有实体读写都走 `commands/planning.rs` 的 `*_impl`（同一校验、同一事务、
//!   同一 activity 留痕），绝不直接拼 SQL 写 planning 表；
//! - 写工具**强制** `expected_revision`（乐观并发，防止多客户端后写无声覆盖），
//!   冲突返回明确错误（携带当前 revision）；
//! - 授权：`readonly` 与 `project_rw` 读取项目私有数据都 require 项目 Grant；
//!   readonly 只限制写，不构成跨项目读取例外。项目清单另需 `projects.read`，
//!   且只返回已授权的项目根（create_project 例外：创建后自动授予该项目）；
//! - disabled/revoked 身份在 `run_tool_call` 入口统一拒绝，不再依赖各工具自查；
//! - `taskdock_update_feature` 拒绝 status='completed'（验收完成由用户判定）；
//!   `taskdock_submit_for_review` 只能置 'review'；
//! - 有意偏离说明：`taskdock_add_progress_note` 与 link/unlink 只追加 activity
//!   与关联表，不修改项目/功能内容，不存在丢失更新风险，因此不要求也不消耗
//!   expected_revision（其余全部写工具强制）。
//! - 项目身份契约（双聚合契约）：projectId = 项目根 `workspace_projects.id`，planId =
//!   计划 `planning_projects.id`。list/get/update_project 走项目根聚合
//!   （根 revision），get/update_plan 走计划聚合（计划 revision）。

use rusqlite::OptionalExtension;

use serde_json::{json, Value};

use crate::commands::planning::{
    list_features_impl, list_milestones_impl, load_feature_tx, load_project_tx, FeatureInput,
    FeaturePatch, StepPatch,
};

use crate::db::Db;

use crate::error::{AppError, AppResult};

use crate::mcp::audit::{self, AuditEntry};

use crate::mcp::auth::{self, McpAgentRow};

use crate::mcp::{PlanningChanged, PLANNING_CHANGED_EVENT};

use crate::agent_access::{operations, Principal, Source};

const DATE_DESC: &str = "目标日期 YYYY-MM-DD；null 表示清除";

// ── 参数读取辅助 ─────────────────────────────────────────────────────

// ── 授权辅助 ─────────────────────────────────────────────────────────

// ── 工具实现 ─────────────────────────────────────────────────────────

// ── MCP results 封装 + 审计/幂等 ────────────────────────────────────

/// `planning-changed` 事件名（与前端 bridge.ts 契约一致）。
pub const EVENT_NAME: &str = PLANNING_CHANGED_EVENT;

mod part_01;
mod part_02;
mod part_03;

pub use part_01::*;
pub use part_02::*;
pub use part_03::*;
