//! 故事线的授权读取与原子写入；正文、关联和历史共享版本。
use super::super::{
    idempotency,
    policy::{hide_missing_resource, read_snapshot, resolve_authorized_project},
    registry::DomainKind,
};
use crate::{
    agent_access::{store::WriteGuard, Principal},
    commands::novel_arcs_threads as business,
    db::Db,
    error::{AppError, AppResult},
};
use rusqlite::Connection;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};

pub(super) const RESOURCE: &str = "novel.story_thread";

#[derive(Deserialize, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct SaveThreadInput {
    pub id: Option<String>,
    pub expected_revision: Option<i64>,
    pub draft: Value,
}

#[derive(Deserialize, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct SetThreadLinksInput {
    pub id: String,
    pub expected_revision: i64,
    pub links: Vec<Value>,
}

fn parse_fields<T: serde::de::DeserializeOwned>(value: Value, fields: &[&str]) -> AppResult<T> {
    let object = value
        .as_object()
        .ok_or_else(|| AppError::Validation("条目表单及每条关联必须是 JSON 对象".into()))?;
    if object.keys().any(|key| !fields.contains(&key.as_str())) {
        return Err(AppError::Validation("表单包含不支持的字段".into()));
    }
    serde_json::from_value(value)
        .map_err(|_| AppError::Validation("表单不符合伏笔/线索参数契约".into()))
}

pub(super) fn detail(conn: &Connection, project: &str, id: &str) -> AppResult<Value> {
    Ok(json!(business::read_thread_detail_in_conn(
        conn, project, id
    )
    .map_err(hide_missing_resource)?))
}

pub fn get_thread(db: &Db, p: &Principal, project: &str, id: &str) -> AppResult<Value> {
    read_snapshot(db, |conn| {
        let project = resolve_authorized_project(conn, p, project, DomainKind::Novel, false)?;
        detail(conn, &project, id)
    })
}

pub fn save_thread(
    db: &Db,
    p: &Principal,
    project: &str,
    input: SaveThreadInput,
    request: &str,
    guard: &dyn WriteGuard,
) -> AppResult<Value> {
    let payload = json!({"projectId":project,"input":input});
    idempotency::execute_atomic(
        db,
        p,
        "novel.story_thread.save",
        project,
        request,
        &payload,
        guard,
        |_, _, _| Err(AppError::Conflict("条目保存须从原子响应缓存恢复".into())),
        |conn, stacked| {
            let project = resolve_authorized_project(conn, p, project, DomainKind::Novel, true)?;
            match (&input.id, input.expected_revision) {
                (Some(id), Some(_)) if !id.trim().is_empty() => {
                    business::read_thread(conn, &project, id).map_err(hide_missing_resource)?;
                }
                (None, None) => {}
                _ => {
                    return Err(AppError::Validation(
                        "创建不接受版本；更新必须提供 id 和 expectedRevision".into(),
                    ))
                }
            }
            let draft = parse_fields(
                input.draft,
                &[
                    "threadKind",
                    "title",
                    "description",
                    "status",
                    "importance",
                    "expectedPayoff",
                    "actualPayoff",
                    "statusReason",
                ],
            )?;
            let saved = business::story_thread_save_in_conn(
                conn,
                &project,
                input.id,
                draft,
                input.expected_revision,
                p,
            )
            .map_err(hide_missing_resource)?;
            stacked.record_operation(conn, RESOURCE, &saved.id)?;
            detail(conn, &project, &saved.id)
        },
    )
}

pub fn set_thread_links(
    db: &Db,
    p: &Principal,
    project: &str,
    input: SetThreadLinksInput,
    request: &str,
    guard: &dyn WriteGuard,
) -> AppResult<Value> {
    let payload = json!({"projectId":project,"input":input});
    idempotency::execute_atomic(
        db,
        p,
        "novel.story_thread.links_set",
        project,
        request,
        &payload,
        guard,
        |_, _, _| Err(AppError::Conflict("关联替换须从原子响应缓存恢复".into())),
        |conn, stacked| {
            let project = resolve_authorized_project(conn, p, project, DomainKind::Novel, true)?;
            business::read_thread(conn, &project, &input.id).map_err(hide_missing_resource)?;
            let links = input
                .links
                .into_iter()
                .map(|value| parse_fields(value, &["role", "targetType", "targetId", "note"]))
                .collect::<AppResult<Vec<_>>>()?;
            business::story_thread_links_set_in_conn(
                conn,
                &project,
                &input.id,
                links,
                Some(input.expected_revision),
                p,
            )
            .map_err(hide_missing_resource)?;
            stacked.record_operation(conn, RESOURCE, &input.id)?;
            detail(conn, &project, &input.id)
        },
    )
}
