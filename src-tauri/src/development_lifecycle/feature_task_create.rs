//! Create a real task, its project membership and an explicit feature relationship atomically.
use super::links::{guard, operation_replay, record_operation, request_digest};
use crate::collab::{actor::{conceal_object_existence, Actor}, model::MAX_DESCRIPTION, util::validate_text};
use crate::commands::{
    planning::{add_feature_task_link_inner, FEATURE_TASK_RELATIONS},
    project_workspace::workspace_task_link_add_tx,
    tasks::{create_task_tx, TaskInput},
};
use crate::db::Db;
use crate::error::{AppError, AppResult};
use crate::project_hub::service::append_project_event;
use rusqlite::{params, Connection};
use serde::{Deserialize, Serialize};
use serde_json::json;
use std::sync::Arc;
use tauri::State;

const ACTION: &str = "create_feature_task";

#[derive(Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct CreateFeatureTaskRequest {
    pub workspace_project_id: String,
    pub planning_project_id: String,
    pub feature_id: String,
    pub expected_feature_revision: i64,
    pub operation_id: String,
    pub title: String,
    pub description: String,
    pub priority: u8,
    pub relation: String,
}

#[derive(Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CreatedFeatureTask {
    pub task_id: String,
    pub link_id: String,
    pub replayed: bool,
}

pub fn create(db: &Db, request: &CreateFeatureTaskRequest) -> AppResult<CreatedFeatureTask> {
    db.with_transaction(|conn| create_in_transaction(conn, request))
}

fn create_in_transaction(
    conn: &Connection,
    request: &CreateFeatureTaskRequest,
) -> AppResult<CreatedFeatureTask> {
    let actor = Actor::ui();
    let root = &request.workspace_project_id;
    guard::root(conn, &actor, root, true)?;
    let digest = request_digest(request)?;
    let previous = operation_replay::<CreatedFeatureTask>(
        conn,
        &actor,
        root,
        &request.operation_id,
        ACTION,
        &digest,
    )?;
    // A lost reply may be retried after the feature was edited. Require the same scope
    // on every call, but only compare the revision when creating a new task.
    let expected = previous
        .is_none()
        .then(|| json!(request.expected_feature_revision));
    let feature = guard::target(
        conn,
        root,
        "feature",
        &request.feature_id,
        expected.as_ref(),
        true,
    )?;
    if feature.planning_project_id.as_ref() != Some(&request.planning_project_id) {
        return Err(AppError::Forbidden("该功能不属于指定计划".into()));
    }
    if let Some(mut saved) = previous {
        guard::target(conn, root, "task", &saved.task_id, None, false)?;
        let linked: bool = conn.query_row(
            "SELECT EXISTS(SELECT 1 FROM planning_feature_task_links
             WHERE id=?1 AND workspace_project_id=?2 AND feature_id=?3 AND task_id=?4 AND relation=?5)",
            params![saved.link_id, root, request.feature_id, saved.task_id, request.relation],
            |row| row.get(0),
        )?;
        if !linked {
            return Err(AppError::Conflict(
                "已创建任务的功能关联已变更，请刷新核对".into(),
            ));
        }
        saved.replayed = true;
        return Ok(saved);
    }
    if !FEATURE_TASK_RELATIONS.contains(&request.relation.as_str()) {
        return Err(AppError::Validation("请选择实现、测试或支持任务".into()));
    }
    if request.priority > 3 {
        return Err(AppError::Validation("无效的任务优先级".into()));
    }
    let task_id = create_task_tx(
        conn,
        TaskInput {
            title: request.title.clone(),
            description: validate_text(&request.description, "任务说明", MAX_DESCRIPTION, false)?,
            priority: Some(request.priority),
            ..Default::default()
        },
    )?;
    workspace_task_link_add_tx(conn, root, &task_id)?;
    let link = add_feature_task_link_inner(
        conn,
        root,
        &request.feature_id,
        &task_id,
        &request.relation,
        &actor.id,
    )?;
    append_project_event(
        conn,
        root,
        "feature_task_link",
        "从功能拆分研发任务",
        json!({"linkId":link.id,"featureId":request.feature_id,"taskId":task_id,"relation":request.relation}),
    )?;
    let result = CreatedFeatureTask {
        task_id,
        link_id: link.id,
        replayed: false,
    };
    record_operation(
        conn,
        &actor,
        root,
        &request.operation_id,
        ACTION,
        &digest,
        &result,
    )?;
    Ok(result)
}

/// Historical IDs of an exact original task creation. These do not assert
/// that the task or the original feature relationship is still live.
#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct HistoricalFeatureTaskReceipt {
    pub task_id: String,
    pub link_id: String,
}

#[derive(Debug, Serialize)]
#[serde(tag = "state", rename_all = "camelCase", rename_all_fields = "camelCase")]
pub enum FeatureTaskReceipt {
    NotObserved,
    Committed {
        historical_receipt: HistoricalFeatureTaskReceipt,
    },
}

pub fn read_feature_task_receipt(
    db: &Db,
    actor: &Actor,
    original: &CreateFeatureTaskRequest,
) -> AppResult<FeatureTaskReceipt> {
    conceal_object_existence(
        actor,
        db.with_read(|conn| {
            let tx = conn.unchecked_transaction()?;
            let root = &original.workspace_project_id;
            guard::root(&tx, actor, root, false)?;
            let digest = request_digest(original)?;
            let receipt = match operation_replay::<CreatedFeatureTask>(
                &tx, actor, root, &original.operation_id, ACTION, &digest,
            )? {
                None => FeatureTaskReceipt::NotObserved,
                Some(saved) if !saved.task_id.trim().is_empty() && !saved.link_id.trim().is_empty()
                    && !saved.replayed => FeatureTaskReceipt::Committed {
                        historical_receipt: HistoricalFeatureTaskReceipt {
                            task_id: saved.task_id,
                            link_id: saved.link_id,
                        },
                    },
                Some(_) => return Err(AppError::Conflict(
                    "拆分任务历史回执缺少有效标识，请停止并核对".into(),
                )),
            };
            tx.commit()?;
            Ok(receipt)
        }),
    )
}

#[tauri::command]
pub fn development_lifecycle_create_feature_task_receipt<R: tauri::Runtime>(
    webview: tauri::Webview<R>,
    db: State<'_, Arc<Db>>,
    original: CreateFeatureTaskRequest,
) -> AppResult<FeatureTaskReceipt> {
    super::links::require_receipt_webview(&webview, "拆分任务")?;
    read_feature_task_receipt(&db, &Actor::ui(), &original)
}

#[tauri::command]
pub fn development_lifecycle_create_feature_task(
    db: State<'_, Arc<Db>>,
    request: CreateFeatureTaskRequest,
) -> AppResult<CreatedFeatureTask> {
    create(&db, &request)
}
