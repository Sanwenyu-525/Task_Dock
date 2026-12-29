//! 任务接续只组合项目范围和 Agent Access。交接、报告与全局任务各自保有原状态。
pub mod git_review;
mod query;
mod write;

use super::sql;
use crate::commands::development_workspace::ensure_development_project;
use crate::db::Db;
use crate::error::{AppError, AppResult};
use rusqlite::{params, Connection, OptionalExtension};
use std::sync::Arc;
use tauri::State;

pub use query::{query, TaskExecutionPage, TaskExecutionQuery};
pub use write::{read_receipt, write, HistoricalTaskExecutionReceipt, TaskExecutionAction, TaskExecutionReceipt,
    TaskExecutionReceiptObservation, TaskExecutionWrite};

struct TaskState {
    title: String,
    status: String,
    revision: String,
    read_only: bool,
}

impl TaskState {
    fn can_assign(&self) -> bool {
        !self.read_only && matches!(self.status.as_str(), "pending" | "in_progress")
    }
}

// 和统一详情共用三种项目任务来源与计划归属。多计划任务仅在来源计划全部归档时只读。
fn task_state(conn: &Connection, root: &str, task: &str) -> AppResult<TaskState> {
    let (_, status) = ensure_development_project(conn, root, false)?;
    let statement = format!(
        "{} SELECT title,status,revision,
           (SELECT MIN(p.archived) FROM task_memberships m JOIN owned_plans p ON p.id=m.plan_id
            WHERE m.task_id=w.id)
         FROM work_items w WHERE w.id=?4",
        sql::for_sources(&["task"])
    );
    conn.query_row(&statement, params![root, "[]", 0, task], |row| {
        Ok(TaskState {
            title: row.get(0)?,
            status: row.get(1)?,
            revision: row.get(2)?,
            read_only: status != "active" || row.get::<_, Option<bool>>(3)?.unwrap_or(false),
        })
    })
    .optional()?
    .ok_or_else(|| AppError::NotFound("任务不存在或已离开当前开发项目".into()))
}

pub(crate) fn check_writable_task(
    conn: &Connection,
    root: &str,
    task: &str,
    require_open: bool,
) -> AppResult<()> {
    let state = task_state(conn, root, task)?;
    if state.read_only {
        return Err(AppError::Forbidden(
            "开发项目或任务来源计划已归档，交接只能查看".into(),
        ));
    }
    if require_open && !state.can_assign() {
        return Err(AppError::Conflict(
            "该任务当前不能交接或领取，请刷新后核对".into(),
        ));
    }
    if require_open {
        let mut stmt = conn.prepare(
            "SELECT DISTINCT l.feature_id FROM planning_feature_task_links l
             JOIN planning_features f ON f.id=l.feature_id
             JOIN planning_projects p ON p.id=f.project_id AND p.workspace_project_id=?1 AND p.archived=0
             WHERE l.workspace_project_id=?1 AND l.task_id=?2",
        )?;
        for id in stmt.query_map(params![root, task], |r| r.get::<_, String>(0))? {
            super::feature_design::review::ensure_approved(conn, root, &id?)?;
        }
    }
    Ok(())
}

#[tauri::command]
pub fn development_lifecycle_task_execution<R: tauri::Runtime>(
    webview: tauri::Webview<R>,
    db: State<'_, Arc<Db>>,
    request: TaskExecutionQuery,
) -> AppResult<TaskExecutionPage> {
    // The execution page exposes reports and Agent identity in the local
    // workbench, not in an embedded browser or preview WebView.
    super::links::require_receipt_webview(&webview, "任务交接")?;
    query(&db, &request)
}

#[tauri::command]
pub fn development_lifecycle_write_task_execution<R: tauri::Runtime>(
    webview: tauri::Webview<R>,
    db: State<'_, Arc<Db>>,
    request: TaskExecutionWrite,
) -> AppResult<TaskExecutionReceipt> {
    super::links::require_receipt_webview(&webview, "任务交接")?;
    write(&db, &request)
}

/// Same trusted local workbench boundary as the other historical receipts.
#[tauri::command]
pub fn development_lifecycle_task_execution_receipt<R: tauri::Runtime>(
    webview: tauri::Webview<R>,
    db: State<'_, Arc<Db>>,
    original: TaskExecutionWrite,
) -> AppResult<TaskExecutionReceiptObservation> {
    super::links::require_receipt_webview(&webview, "任务交接")?;
    read_receipt(&db, &crate::collab::actor::Actor::ui(), &original)
}
