//! 大纲CLI用例：授权、聚合版本、完整响应与业务同事务。
use super::super::{
    idempotency,
    policy::{hide_missing_resource, read_snapshot, resolve_authorized_project},
    registry::DomainKind,
};
use crate::{
    agent_access::{store::WriteGuard, Principal},
    commands::novel_story_planning as business,
    db::Db,
    error::{AppError, AppResult},
};
use rusqlite::Connection;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};

#[derive(Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct SaveOutlineInput {
    pub id: Option<String>,
    pub expected_revision: i64,
    pub draft: business::NovelOutlineNodeDraft,
    pub plotline_ids: Option<Vec<String>>,
}
#[derive(Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct MoveOutlineInput {
    pub id: String,
    pub expected_revision: i64,
    pub parent_id: Option<String>,
    pub sort_order: i64,
}
#[derive(Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct ReorderOutlineInput {
    pub expected_revision: i64,
    pub parent_id: Option<String>,
    pub ordered_ids: Vec<String>,
}
#[derive(Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct SetOutlinePlotlinesInput {
    pub id: String,
    pub expected_revision: i64,
    pub plotline_ids: Vec<String>,
}
fn valid_ids(ids: Option<&[String]>) -> AppResult<()> {
    if ids.is_some_and(|items| items.iter().any(|id| id.trim().is_empty())) {
        return Err(AppError::Validation(
            "关联ID不能为空；解除全部关联请提交空数组".into(),
        ));
    }
    Ok(())
}
fn write(
    db: &Db,
    p: &Principal,
    project: &str,
    operation: &'static str,
    payload: &Value,
    request: &str,
    guard: &dyn WriteGuard,
    body: impl FnOnce(&Connection, &str) -> AppResult<Value>,
) -> AppResult<Value> {
    idempotency::execute_atomic(
        db,
        p,
        operation,
        project,
        request,
        payload,
        guard,
        |_, _, _| Err(AppError::Conflict("大纲结果必须从完整响应缓存恢复".into())),
        |conn, stacked| {
            let project = resolve_authorized_project(conn, p, project, DomainKind::Novel, true)?;
            let value = body(conn, &project).map_err(hide_missing_resource)?;
            stacked.record_operation(conn, "novel.outline", &project)?;
            Ok(value)
        },
    )
}
pub fn get_outline_node(db: &Db, p: &Principal, project: &str, id: &str) -> AppResult<Value> {
    read_snapshot(db, |conn| {
        let project = resolve_authorized_project(conn, p, project, DomainKind::Novel, false)?;
        business::outline_node_detail_in_conn(conn, &project, id).map_err(hide_missing_resource)
    })
}
pub fn save_outline_node(
    db: &Db,
    p: &Principal,
    project: &str,
    input: SaveOutlineInput,
    request: &str,
    guard: &dyn WriteGuard,
) -> AppResult<Value> {
    let payload = json!({"projectId":project,"input":input});
    write(
        db,
        p,
        project,
        "novel.outline_node.save",
        &payload,
        request,
        guard,
        |conn, project| {
            if input.id.as_deref().is_some_and(|id| id.trim().is_empty()) {
                return Err(AppError::Validation("修改ID不能为空；新建请省略id".into()));
            }
            valid_ids(input.plotline_ids.as_deref())?;
            business::outline_save_in_conn(
                conn,
                project,
                input.id,
                input.draft,
                Some(input.expected_revision),
                input.plotline_ids,
                p,
            )
        },
    )
}
pub fn move_outline_node(
    db: &Db,
    p: &Principal,
    project: &str,
    input: MoveOutlineInput,
    request: &str,
    guard: &dyn WriteGuard,
) -> AppResult<Value> {
    let payload = json!({"projectId":project,"input":input});
    write(
        db,
        p,
        project,
        "novel.outline_node.move",
        &payload,
        request,
        guard,
        |conn, project| {
            business::outline_node_move_in_conn(
                conn,
                project,
                &input.id,
                input.parent_id,
                input.sort_order,
                Some(input.expected_revision),
                p,
            )?;
            business::outline_node_detail_in_conn(conn, project, &input.id)
        },
    )
}
pub fn reorder_outline(
    db: &Db,
    p: &Principal,
    project: &str,
    input: ReorderOutlineInput,
    request: &str,
    guard: &dyn WriteGuard,
) -> AppResult<Value> {
    let payload = json!({"projectId":project,"input":input});
    write(
        db,
        p,
        project,
        "novel.outline.reorder",
        &payload,
        request,
        guard,
        |conn, project| {
            let parent = input.parent_id.clone();
            let ids = input.ordered_ids.clone();
            business::outline_reorder_in_conn(
                conn,
                project,
                input.parent_id,
                input.ordered_ids,
                Some(input.expected_revision),
                p,
            )?;
            Ok(
                json!({"projectId":project,"parentId":parent,"orderedIds":ids,"revision":business::outline_revision_in_conn(conn,project)?}),
            )
        },
    )
}
pub fn set_outline_plotlines(
    db: &Db,
    p: &Principal,
    project: &str,
    input: SetOutlinePlotlinesInput,
    request: &str,
    guard: &dyn WriteGuard,
) -> AppResult<Value> {
    let payload = json!({"projectId":project,"input":input});
    write(
        db,
        p,
        project,
        "novel.outline_node.plotlines_set",
        &payload,
        request,
        guard,
        |conn, project| {
            valid_ids(Some(&input.plotline_ids))?;
            let actual = business::outline_revision_in_conn(conn, project)?;
            if actual != input.expected_revision {
                return Err(AppError::Conflict(
                    "大纲或关联已变化，请重新读取后确认".into(),
                ));
            }
            business::node_plotlines_set_in_conn(conn, project, &input.id, input.plotline_ids, p)?;
            business::outline_node_detail_in_conn(conn, project, &input.id)
        },
    )
}
