//! 规划中心（v0.7）：用户自建多项目的功能规划、开发步骤、里程碑与进度历史。
//!
//! 数据边界（与内置路线图严格分离）：
//! - Task Dock 自身的功能规划是 `lib/featureCatalog.ts` 静态目录，不入库、
//!   不被本模块读写，也不允许用户编辑覆盖；
//! - 本模块只服务「我的项目」：SQLite `planning_*` 五张表（迁移 v18）。
//!
//! 语义约定：
//! - 功能状态与步骤进度相互独立，绝不由完成率推断状态
//!   （步骤 5/5 但功能仍处于 review 是合法状态）；
//! - 每次功能状态变化在同一事务写入 `status_change` 历史；
//!   步骤勾选/重开写入 `step_done`；用户开发日志为 `note`；
//! - 无步骤的功能不产出百分比（前端显示「未拆分步骤」）；
//!   无功能的项目不产出 0% 进度（前端显示空态）；
//! - 所有写操作失败整体回滚，不留半套数据。

use rusqlite::{Connection, OptionalExtension};

use serde::{Deserialize, Serialize};

use std::sync::Arc;

use tauri::State;

use super::tasks::deserialize_optional_field;

use crate::agents::now_iso;

use crate::db::Db;

use crate::error::{AppError, AppResult};

pub const PROJECT_STATUSES: &[&str] = &["planning", "in_progress", "paused", "completed"];

pub const FEATURE_STATUSES: &[&str] = &[
    "planned",
    "in_progress",
    "review",
    "completed",
    "blocked",
    "paused",
];

pub const FEATURE_PRIORITIES: &[&str] = &["P0", "P1", "P2"];

/// 计划结构类型（`planning_milestones.kind`，v78）：
/// - `phase`：项目计划阶段（为实现项目目标而制定的执行安排）；
/// - `milestone`：阶段下的里程碑。
/// **不是**游戏研发生命周期阶段：生命周期由 `game_lifecycle_activity` 唯一维护。
pub const MILESTONE_KINDS: &[&str] = &["phase", "milestone"];

pub const ACTIVITY_KINDS: &[&str] = &["note", "status_change", "step_done"];

/// 功能 ↔ 全局任务的允许关系（v124）；语义见专题 10 号评审。
pub const FEATURE_TASK_RELATIONS: &[&str] = &["implements", "tests", "supports"];

mod types;

pub use types::*;

// ── 校验与工具 ───────────────────────────────────────────────────────

/// 乐观并发校验的唯一实现在 `project_hub::service::check_expected_revision_tx`
/// （v93 起同时服务计划行与项目根行）；此处不再持有第二份实现。
// ── 行映射 ───────────────────────────────────────────────────────────

const PROJECT_SELECT: &str = "SELECT p.id, p.name, p.description, p.status, p.archived, p.target_date,
     p.sort_order, p.created_at, p.updated_at,
     COALESCE(f.total, 0), COALESCE(f.completed, 0), COALESCE(f.in_progress, 0), COALESCE(f.blocked, 0),
     COALESCE(f.planned, 0), COALESCE(f.review, 0), COALESCE(f.paused, 0), p.revision,
     p.workspace_project_id, wp.revision
   FROM planning_projects p
   LEFT JOIN workspace_projects wp ON wp.id = p.workspace_project_id
   LEFT JOIN (
     SELECT project_id,
            COUNT(*) AS total,
            SUM(CASE WHEN status = 'completed' THEN 1 ELSE 0 END) AS completed,
            SUM(CASE WHEN status = 'in_progress' THEN 1 ELSE 0 END) AS in_progress,
            SUM(CASE WHEN status = 'blocked' THEN 1 ELSE 0 END) AS blocked,
            SUM(CASE WHEN status = 'planned' THEN 1 ELSE 0 END) AS planned,
            SUM(CASE WHEN status = 'review' THEN 1 ELSE 0 END) AS review,
            SUM(CASE WHEN status = 'paused' THEN 1 ELSE 0 END) AS paused
     FROM planning_features GROUP BY project_id
   ) f ON f.project_id = p.id";

const FEATURE_SELECT: &str = "SELECT f.id, f.project_id, f.title, f.description, f.status, f.priority,
     f.milestone_id, m.name, f.target_date, f.sort_order, f.created_at, f.updated_at, f.completed_at,
     f.acceptance_criteria, f.revision
   FROM planning_features f
   LEFT JOIN planning_milestones m ON m.id = f.milestone_id";

const MILESTONE_SELECT: &str =
    "SELECT ms.id, ms.project_id, ms.name, ms.description, ms.target_date,
     ms.kind, ms.phase_id, ms.start_date,
     ms.sort_order, ms.created_at, ms.updated_at,
     COALESCE(f.total, 0), COALESCE(f.completed, 0), ms.revision
   FROM planning_milestones ms
   LEFT JOIN (
     SELECT milestone_id,
            COUNT(*) AS total,
            SUM(CASE WHEN status = 'completed' THEN 1 ELSE 0 END) AS completed
     FROM planning_features WHERE milestone_id IS NOT NULL GROUP BY milestone_id
   ) f ON f.milestone_id = ms.id";

// ── 项目命令 ─────────────────────────────────────────────────────────
//
// 命令层是薄包装：核心逻辑放在 `*_impl(db: &Db, …)` 内核函数上，
// 单测可直接以 Db::open_in_memory 驱动完整读写路径，不经 Tauri 运行时。

#[tauri::command]
pub fn planning_list_projects(
    db: State<'_, Arc<Db>>,
    include_archived: Option<bool>,
) -> AppResult<Vec<PlanningProject>> {
    list_projects_impl(&db, include_archived)
}

#[tauri::command]
pub fn planning_create_project(
    db: State<'_, Arc<Db>>,
    input: ProjectInput,
) -> AppResult<PlanningProject> {
    create_project_impl(&db, input)
}

#[tauri::command]
pub fn planning_update_plan(
    db: State<'_, Arc<Db>>,
    id: String,
    patch: PlanPatch,
) -> AppResult<PlanningProject> {
    update_plan_impl(&db, id, patch)
}

#[tauri::command]
pub fn planning_update_project_and_plan(
    db: State<'_, Arc<Db>>,
    id: String,
    project: crate::project_hub::service::ProjectRootPatch,
    plan: PlanPatch,
) -> AppResult<ProjectAndPlanOutcome> {
    update_project_and_plan_impl(&db, id, project, plan)
}

#[tauri::command]
pub fn planning_update_project_root(
    db: State<'_, Arc<Db>>,
    id: String,
    patch: crate::project_hub::service::ProjectRootPatch,
) -> AppResult<ProjectAndPlanOutcome> {
    update_project_root_impl(&db, id, patch)
}

#[tauri::command]
pub fn planning_archive_project(
    db: State<'_, Arc<Db>>,
    id: String,
    archived: bool,
) -> AppResult<PlanningProject> {
    archive_project_impl(&db, id, archived)
}

// Sensitive plan deletion uses the same actual Workbench WebView/origin gate
// as existing destructive/receipt UI boundaries, including embedded children.
fn require_plan_delete_webview<R: tauri::Runtime>(webview: &tauri::Webview<R>) -> AppResult<()> {
    crate::development_lifecycle::links::require_receipt_webview(webview, "计划删除")
        .map_err(|_| AppError::Forbidden("计划删除仅允许可信本机工作台来源".into()))
}

#[tauri::command]
pub fn planning_delete_project<R: tauri::Runtime>(
    webview: tauri::Webview<R>, db: State<'_, Arc<Db>>, id: String,
) -> AppResult<()> {
    require_plan_delete_webview(&webview)?;
    delete_project_impl(&db, id)
}

#[tauri::command]
pub async fn planning_preview_plan_delete<R: tauri::Runtime>(
    webview: tauri::Webview<R>,
    db: State<'_, Arc<Db>>,
    project_id: String,
    plan_id: String,
) -> AppResult<crate::project_hub::service::PlanDeletePreview> {
    require_plan_delete_webview(&webview)?;
    let db = Arc::clone(db.inner());
    tauri::async_runtime::spawn_blocking(move || preview_plan_delete_impl(&db, &project_id, &plan_id))
        .await.map_err(|error| AppError::Unavailable(format!("读取删除计划影响失败：{error}")))?
}

#[tauri::command]
pub async fn planning_delete_plan_checked<R: tauri::Runtime>(
    webview: tauri::Webview<R>,
    db: State<'_, Arc<Db>>,
    confirmation: crate::project_hub::service::PlanDeleteConfirmation,
) -> AppResult<crate::project_hub::service::PlanDeleteResult> {
    require_plan_delete_webview(&webview)?;
    let db = Arc::clone(db.inner());
    tauri::async_runtime::spawn_blocking(move || delete_plan_checked_impl(&db, &confirmation))
        .await.map_err(|error| AppError::Unavailable(format!("删除计划失败：{error}")))?
}

#[tauri::command]
pub fn planning_reorder_projects(db: State<'_, Arc<Db>>, ids: Vec<String>) -> AppResult<()> {
    reorder_projects_impl(&db, ids)
}

// ── 功能命令 ─────────────────────────────────────────────────────────

#[tauri::command]
pub fn planning_list_features(
    db: State<'_, Arc<Db>>,
    project_id: String,
) -> AppResult<Vec<PlanningFeature>> {
    list_features_impl(&db, project_id)
}

const PLANNING_AGENT_LINK_SELECT: &str = "SELECT l.id, l.feature_id, f.title, f.project_id,
       p.name, l.agent_source, a.display_name, l.session_id, l.status, s.status, s.id,
       s.last_seen_at,
       (SELECT MAX(r.started_at) FROM agent_runs r WHERE r.session_id = s.id),
       p.workspace_project_id
   FROM feature_agent_links l
   JOIN planning_features f ON f.id = l.feature_id
   JOIN planning_projects p ON p.id = f.project_id
   LEFT JOIN agent_sources a ON a.id = l.agent_source
   LEFT JOIN agent_sessions s ON s.source_id = l.agent_source
       AND s.external_id = l.session_id AND s.origin = 'real'";

#[tauri::command]
pub fn planning_list_feature_agent_links(
    db: State<'_, Arc<Db>>,
    feature_id: String,
) -> AppResult<Vec<PlanningAgentFeatureLink>> {
    list_feature_agent_links_impl(&db, &feature_id)
}

#[tauri::command]
pub fn planning_list_agent_feature_links(
    db: State<'_, Arc<Db>>,
    agent_source: String,
    session_id: String,
) -> AppResult<Vec<PlanningAgentFeatureLink>> {
    let agent_source = agent_source.trim();
    let session_id = session_id.trim();
    if agent_source.is_empty() || agent_source.chars().count() > 64 {
        return Err(AppError::Validation("Agent 来源无效".into()));
    }
    if session_id.is_empty() || session_id.chars().count() > 256 {
        return Err(AppError::Validation("Agent 会话 ID 无效".into()));
    }
    db.with_read(|conn| list_agent_feature_links_inner(conn, agent_source, session_id))
}

#[tauri::command]
pub fn planning_unlink_agent_session(
    app: tauri::AppHandle,
    db: State<'_, Arc<Db>>,
    feature_id: String,
    agent_source: String,
    session_id: String,
) -> AppResult<()> {
    let project_id = unlink_agent_session_impl(&db, &feature_id, &agent_source, &session_id)?;
    let changed = crate::mcp::PlanningChanged {
        kind: "feature",
        project_id: Some(project_id),
        plan_id: None,
        feature_id: Some(feature_id),
        revision: None,
    };
    let _ = tauri::Emitter::emit(&app, crate::mcp::PLANNING_CHANGED_EVENT, &changed);
    Ok(())
}

#[tauri::command]
pub fn planning_create_feature(
    db: State<'_, Arc<Db>>,
    project_id: String,
    input: FeatureInput,
) -> AppResult<PlanningFeature> {
    create_feature_impl(&db, project_id, input)
}

#[tauri::command]
pub fn planning_update_feature(
    db: State<'_, Arc<Db>>,
    id: String,
    patch: FeaturePatch,
) -> AppResult<PlanningFeature> {
    update_feature_impl(&db, id, patch)
}

#[tauri::command]
pub fn planning_delete_feature(db: State<'_, Arc<Db>>, id: String) -> AppResult<()> {
    delete_feature_impl(&db, id)
}

#[tauri::command]
pub fn planning_reorder_features(
    db: State<'_, Arc<Db>>,
    project_id: String,
    ids: Vec<String>,
) -> AppResult<()> {
    reorder_features_impl(&db, project_id, ids)
}

// ── 步骤命令 ─────────────────────────────────────────────────────────

#[tauri::command]
pub fn planning_add_step(
    db: State<'_, Arc<Db>>,
    feature_id: String,
    title: String,
    expected_revision: Option<i64>,
) -> AppResult<PlanningFeature> {
    add_step_impl(&db, feature_id, title, expected_revision)
}

#[tauri::command]
pub fn planning_update_step(
    db: State<'_, Arc<Db>>,
    id: String,
    patch: StepPatch,
) -> AppResult<PlanningFeature> {
    update_step_impl(&db, id, patch)
}

#[tauri::command]
pub fn planning_delete_step(db: State<'_, Arc<Db>>, id: String) -> AppResult<PlanningFeature> {
    delete_step_impl(&db, id)
}

#[tauri::command]
pub fn planning_reorder_steps(
    db: State<'_, Arc<Db>>,
    feature_id: String,
    ids: Vec<String>,
) -> AppResult<PlanningFeature> {
    reorder_steps_impl(&db, feature_id, ids)
}

// ── 里程碑命令 ───────────────────────────────────────────────────────

#[tauri::command]
pub fn planning_list_milestones(
    db: State<'_, Arc<Db>>,
    project_id: String,
) -> AppResult<Vec<PlanningMilestone>> {
    list_milestones_impl(&db, project_id)
}

#[tauri::command]
pub fn planning_create_milestone(
    db: State<'_, Arc<Db>>,
    project_id: String,
    input: MilestoneInput,
) -> AppResult<PlanningMilestone> {
    create_milestone_impl(&db, project_id, input)
}

#[tauri::command]
pub fn planning_update_milestone(
    db: State<'_, Arc<Db>>,
    id: String,
    patch: MilestonePatch,
) -> AppResult<PlanningMilestone> {
    update_milestone_impl(&db, id, patch)
}

#[tauri::command]
pub fn planning_delete_milestone(
    db: State<'_, Arc<Db>>,
    id: String,
    expected_revision: Option<i64>,
) -> AppResult<()> {
    delete_milestone_checked_impl(&db, id, expected_revision)
}

// ── 进度历史命令 ─────────────────────────────────────────────────────

#[tauri::command]
pub fn planning_activity_page(
    db: State<'_, Arc<Db>>,
    project_id: String,
    feature_id: Option<String>,
    limit: Option<i64>,
    offset: Option<i64>,
) -> AppResult<ActivityPage> {
    activity_page_impl(&db, project_id, feature_id, limit, offset)
}

#[tauri::command]
pub fn planning_add_note(
    db: State<'_, Arc<Db>>,
    project_id: String,
    feature_id: Option<String>,
    message: String,
) -> AppResult<PlanningActivity> {
    add_note_impl(&db, project_id, feature_id, message)
}

#[cfg(test)]
mod tests;

mod feature_task_links;
mod features;
mod milestones;
mod projects;
mod steps;
pub mod schema;

pub use feature_task_links::*;
pub use features::*;
pub use milestones::*;
pub use projects::*;
pub use steps::*;
