//! 出场引用CLI：共享版本覆盖内容与完整分组重排，响应与Operation同事务。
use super::super::{
    idempotency,
    policy::{hide_missing_resource, read_snapshot, resolve_authorized_project},
    registry::DomainKind,
};
use crate::{
    agent_access::{store::WriteGuard, Principal},
    commands::{novel_workspace as business, project_workspace},
    db::Db,
    error::{AppError, AppResult},
};
use rusqlite::Connection;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};

#[derive(Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct AddEntityRefInput {
    pub expected_revision: i64,
    pub chapter_id: String,
    pub entity_type: String,
    pub entity_id: String,
    pub note: Option<String>,
    pub appearance_type: Option<String>,
    pub sort_order: Option<i64>,
}
#[derive(Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct UpdateEntityRefInput {
    pub id: String,
    pub expected_revision: i64,
    pub note: Option<String>,
    pub appearance_type: Option<String>,
    pub sort_order: Option<i64>,
}
#[derive(Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct ReorderEntityRefsInput {
    pub expected_revision: i64,
    pub chapter_id: String,
    pub entity_type: String,
    pub entity_kind: Option<String>,
    pub ordered_ref_ids: Vec<String>,
}
fn chapter_in_project(conn: &Connection, project: &str, chapter: &str) -> AppResult<()> {
    project_workspace::read_chapter_summary_in_project(conn, project, chapter)
        .map_err(hide_missing_resource)?;
    Ok(())
}
fn entity_in_project(conn: &Connection, project: &str, kind: &str, id: &str) -> AppResult<()> {
    match kind {
        "character" => {
            business::novel_character_get_in_project(conn, project, id)
                .map_err(hide_missing_resource)?;
        }
        "worldview" => {
            business::novel_worldview_get_in_project(conn, project, id)
                .map_err(hide_missing_resource)?;
        }
        _ => return Err(AppError::Validation("引用实体类型无效".into())),
    };
    Ok(())
}
pub fn get_entity_ref(db: &Db, p: &Principal, project: &str, id: &str) -> AppResult<Value> {
    read_snapshot(db, |conn| {
        let project = resolve_authorized_project(conn, p, project, DomainKind::Novel, false)?;
        business::entity_ref_detail_in_conn(conn, &project, id).map_err(hide_missing_resource)
    })
}
pub fn entity_refs_snapshot(
    db: &Db,
    p: &Principal,
    project: &str,
    chapter: &str,
) -> AppResult<Value> {
    read_snapshot(db, |conn| {
        let project = resolve_authorized_project(conn, p, project, DomainKind::Novel, false)?;
        chapter_in_project(conn, &project, chapter)?;
        business::entity_refs_snapshot_in_conn(conn, &project, None, None, Some(chapter))
            .map_err(hide_missing_resource)
    })
}
pub fn preview_entity_ref_deletion(
    db: &Db,
    p: &Principal,
    project: &str,
    id: &str,
) -> AppResult<Value> {
    read_snapshot(db, |conn| {
        let project = resolve_authorized_project(conn, p, project, DomainKind::Novel, false)?;
        business::entity_ref_delete_impact_in_conn(conn, &project, id)
            .map_err(hide_missing_resource)
    })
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
        |_, _, _| {
            Err(AppError::Conflict(
                "出场引用结果必须从完整响应缓存恢复".into(),
            ))
        },
        |conn, stacked| {
            let project = resolve_authorized_project(conn, p, project, DomainKind::Novel, true)?;
            let value = body(conn, &project).map_err(hide_missing_resource)?;
            stacked.record_operation(conn, "novel.entity_refs", &project)?;
            Ok(value)
        },
    )
}
pub fn add_entity_ref(
    db: &Db,
    p: &Principal,
    project: &str,
    input: AddEntityRefInput,
    request: &str,
    guard: &dyn WriteGuard,
) -> AppResult<Value> {
    let payload = json!({"projectId":project,"input":input});
    write(
        db,
        p,
        project,
        "novel.ref.add",
        &payload,
        request,
        guard,
        |conn, project| {
            chapter_in_project(conn, project, input.chapter_id.trim())?;
            entity_in_project(
                conn,
                project,
                input.entity_type.trim(),
                input.entity_id.trim(),
            )?;
            let saved = business::entity_ref_add_in_conn(
                conn,
                project.into(),
                input.entity_type,
                input.entity_id,
                input.chapter_id,
                input.note,
                input.appearance_type,
                input.sort_order,
                Some(input.expected_revision),
                p,
            )?;
            business::entity_ref_detail_in_conn(conn, project, &saved.id)
        },
    )
}
pub fn update_entity_ref(
    db: &Db,
    p: &Principal,
    project: &str,
    input: UpdateEntityRefInput,
    request: &str,
    guard: &dyn WriteGuard,
) -> AppResult<Value> {
    let payload = json!({"projectId":project,"input":input});
    write(
        db,
        p,
        project,
        "novel.ref.update",
        &payload,
        request,
        guard,
        |conn, project| {
            let row = business::read_entity_ref_in_project(conn, project, &input.id)?;
            entity_in_project(conn, project, &row.entity_type, &row.entity_id)?;
            let saved = business::entity_ref_update_in_conn(
                conn,
                &input.id,
                project,
                input.note,
                input.appearance_type,
                input.sort_order,
                Some(input.expected_revision),
                p,
            )?;
            business::entity_ref_detail_in_conn(conn, project, &saved.id)
        },
    )
}
pub fn reorder_entity_refs(
    db: &Db,
    p: &Principal,
    project: &str,
    input: ReorderEntityRefsInput,
    request: &str,
    guard: &dyn WriteGuard,
) -> AppResult<Value> {
    let payload = json!({"projectId":project,"input":input});
    write(
        db,
        p,
        project,
        "novel.ref.reorder",
        &payload,
        request,
        guard,
        |conn, project| {
            chapter_in_project(conn, project, input.chapter_id.trim())?;
            for id in &input.ordered_ref_ids {
                let row = business::read_entity_ref_in_project(conn, project, id)?;
                entity_in_project(conn, project, &row.entity_type, &row.entity_id)?;
            }
            let rows = business::entity_ref_reorder_in_conn(
                conn,
                project,
                &input.chapter_id,
                &input.entity_type,
                input.entity_kind.as_deref(),
                &input.ordered_ref_ids,
                Some(input.expected_revision),
                p,
            )?;
            Ok(
                json!({"projectId":project,"chapterId":input.chapter_id.trim(),"entityType":input.entity_type.trim(),"entityKind":input.entity_kind.as_deref().map(str::trim).filter(|s|!s.is_empty()),"orderedRefIds":rows.iter().map(|r|&r.id).collect::<Vec<_>>(),"revision":business::entity_refs_revision_in_conn(conn,project)?}),
            )
        },
    )
}
pub fn delete_entity_ref(
    db: &Db,
    p: &Principal,
    project: &str,
    input: super::DeleteInput,
    request: &str,
    guard: &dyn WriteGuard,
) -> AppResult<Value> {
    let payload = json!({"projectId":project,"input":input});
    write(
        db,
        p,
        project,
        "novel.ref.delete",
        &payload,
        request,
        guard,
        |conn, project| {
            if !input.confirm {
                return Err(AppError::Validation("解绑必须明确confirm=true".into()));
            }
            let preview = business::entity_ref_delete_impact_in_conn(conn, project, &input.id)?;
            business::entity_ref_delete_checked_in_conn(
                conn,
                project,
                &input.id,
                Some(input.expected_revision),
                Some(&input.preview_hash),
                p,
            )?;
            Ok(
                json!({"projectId":project,"id":input.id,"deleted":true,"revision":business::entity_refs_revision_in_conn(conn,project)?,"previewHash":input.preview_hash,"impact":preview["impact"]}),
            )
        },
    )
}
