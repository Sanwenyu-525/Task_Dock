use super::links::{guard, operation_replay, record_operation, request_digest};
use crate::{
    collab::actor::Actor,
    commands::planning::add_feature_task_link_inner,
    db::Db,
    error::{AppError, AppResult},
    project_hub::service::append_project_event,
};
use rusqlite::{params, Connection, OptionalExtension};
use serde::{Deserialize, Serialize};
use serde_json::json;
use std::sync::Arc;
use tauri::State;

#[derive(Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct FeatureTaskRequest {
    pub workspace_project_id: String,
    pub feature_id: String,
    pub task_id: String,
    pub relation: String,
    pub expected_feature_revision: i64,
    pub expected_task_revision: String,
    pub operation_id: String,
    pub remove_link_id: Option<String>,
}

pub fn write(db: &Db, request: &FeatureTaskRequest) -> AppResult<String> {
    db.with_transaction(|conn| write_in_transaction(conn, request))
}
fn write_in_transaction(conn: &Connection, r: &FeatureTaskRequest) -> AppResult<String> {
    let actor = Actor::ui();
    let root = &r.workspace_project_id;
    guard::root(conn, &actor, root, true)?;
    let digest = request_digest(r)?;
    if let Some(id) =
        operation_replay(conn, &actor, root, &r.operation_id, "feature_task", &digest)?
    {
        return Ok(id);
    }
    guard::target(
        conn,
        root,
        "feature",
        &r.feature_id,
        Some(&json!(r.expected_feature_revision)),
        true,
    )?;
    guard::target(
        conn,
        root,
        "task",
        &r.task_id,
        Some(&json!(r.expected_task_revision)),
        true,
    )?;
    if !matches!(r.relation.as_str(), "implements" | "tests" | "supports") {
        return Err(AppError::Validation("请选择实现、测试或支持任务".into()));
    }
    let existing: Option<String> = conn
        .query_row(
            "SELECT id FROM planning_feature_task_links
        WHERE workspace_project_id=?1 AND feature_id=?2 AND task_id=?3 AND relation=?4",
            params![root, r.feature_id, r.task_id, r.relation],
            |row| row.get(0),
        )
        .optional()?;
    let (id, event) = if let Some(remove) = &r.remove_link_id {
        if existing.as_ref() != Some(remove) {
            return Err(AppError::Conflict("关系已经变更，请重新选择".into()));
        }
        conn.execute(
            "DELETE FROM planning_feature_task_links WHERE id=?1 AND workspace_project_id=?2",
            params![remove, root],
        )?;
        (remove.clone(), Some("解除功能任务关系"))
    } else if let Some(id) = existing {
        (id, None)
    } else {
        let link = add_feature_task_link_inner(
            conn,
            root,
            &r.feature_id,
            &r.task_id,
            &r.relation,
            &actor.id,
        )?;
        (link.id, Some("关联功能任务"))
    };
    if let Some(summary) = event {
        append_project_event(
            conn,
            root,
            "feature_task_link",
            summary,
            json!({"linkId":id,"featureId":r.feature_id,"taskId":r.task_id,"relation":r.relation}),
        )?;
    }
    record_operation(
        conn,
        &actor,
        root,
        &r.operation_id,
        "feature_task",
        &digest,
        &id,
    )?;
    Ok(id)
}

#[tauri::command]
pub fn development_lifecycle_feature_task(
    db: State<'_, Arc<Db>>,
    request: FeatureTaskRequest,
) -> AppResult<String> {
    write(&db, &request)
}
