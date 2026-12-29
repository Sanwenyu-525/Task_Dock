//! 开发项目的跨域查询、显式关系、逐项人工验收与版本交付。原业务对象仍由所属领域服务写入。

pub(crate) mod agent_projection;
pub mod artifact_tests;
pub mod build_reviews;
pub mod capability_gaps;
pub mod capability_issue;
pub mod capability_links;
pub(crate) mod completion;
mod detail;
pub mod evidence;
pub mod evidence_detail;
pub mod feature_design;
pub mod feature_task;
pub mod feature_task_create;
pub mod graph;
pub mod import;
pub mod item_write;
pub mod issue_pool;
pub mod issue_work;
pub mod intake;
pub mod item_quality;
pub mod links;
mod projection;
pub mod quality;
pub mod quality_queue;
mod query;
mod release_manifest;
pub mod release_candidates;
pub mod releases;
mod requirement_trace;
pub mod requirement_close;
pub mod roadmap;
mod scope;
mod sql;
pub mod task_execution;
pub(crate) mod triage;
mod types;

pub use types::*;

use crate::db::Db;
use crate::error::AppResult;
use std::sync::Arc;
use tauri::State;

pub fn list_items(db: &Db, request: &LifecycleRequest) -> AppResult<LifecyclePage> {
    db.with_read(|conn| {
        let tx = conn.unchecked_transaction()?;
        let page = query::list_items(&tx, request)?;
        tx.commit()?;
        Ok(page)
    })
}

pub fn get_object(db: &Db, request: &LifecycleObjectRequest) -> AppResult<LifecycleDetail> {
    db.with_read(|conn| {
        let tx = conn.unchecked_transaction()?;
        let detail = detail::get_object(&tx, request)?;
        tx.commit()?;
        Ok(detail)
    })
}

/// Authorize the scoped Task source against the same project/plan projection as detail.
/// A weak DWS reference may reveal the Task itself, but not Agent sessions.
pub(crate) fn task_source_has_formal_link(
    conn: &rusqlite::Connection,
    target: &EntityRef,
) -> AppResult<bool> {
    let scope = scope::resolve(conn, &LifecycleRequest {
        workspace_project_id: target.workspace_project_id.clone(),
        plan_scope: Some("history".into()),
        ..Default::default()
    })?;
    detail::project_item(conn, &scope, target, &chrono::Utc::now().to_rfc3339())?;
    has_formal_task_link(conn, target)
}

pub(super) fn has_formal_task_link(
    conn: &rusqlite::Connection,
    target: &EntityRef,
) -> AppResult<bool> {
    Ok(conn.query_row(
        "SELECT EXISTS(SELECT 1 FROM workspace_task_links WHERE project_id=?1 AND task_id=?2)
             OR EXISTS(SELECT 1 FROM task_plan_links l
               JOIN planning_milestones m ON m.id=l.phase_id OR m.id=l.milestone_id
               JOIN planning_projects p ON p.id=m.project_id AND p.workspace_project_id=?1
               WHERE l.project_id=?1 AND l.task_id=?2 AND (?3 IS NULL OR p.id=?3))",
        rusqlite::params![target.workspace_project_id, target.id, target.planning_project_id],
        |row| row.get(0),
    )?)
}

#[tauri::command]
pub fn development_lifecycle_items(
    db: State<'_, Arc<Db>>,
    request: LifecycleRequest,
) -> AppResult<LifecyclePage> {
    list_items(&db, &request)
}

#[tauri::command]
pub fn development_lifecycle_object(
    db: State<'_, Arc<Db>>,
    request: LifecycleObjectRequest,
) -> AppResult<LifecycleDetail> {
    get_object(&db, &request)
}
