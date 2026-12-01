//! 人物关系 CLI 读取与保存；使用原业务核心和统一项目/版本/幂等守卫。
use super::super::{
    idempotency,
    policy::{hide_missing_resource, read_snapshot, resolve_authorized_project},
    registry::DomainKind,
    revision::bump_revision_from,
};
use crate::agent_access::{store::WriteGuard, Page, Principal};
use crate::commands::novel_workspace as business;
use crate::{
    db::Db,
    error::{AppError, AppResult},
};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};

pub(super) const KIND: &str = "novel.character_relation";

#[derive(Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct SaveRelationInput {
    pub id: Option<String>,
    pub from_character_id: Option<String>,
    pub to_character_id: Option<String>,
    pub relation_type: Option<String>,
    pub description: Option<String>,
    pub expected_revision: Option<i64>,
}

pub fn get_relation(db: &Db, p: &Principal, project: &str, id: &str) -> AppResult<Value> {
    read_snapshot(db, |conn| {
        let project = resolve_authorized_project(conn, p, project, DomainKind::Novel, false)?;
        Ok(json!(business::read_relation_in_project(
            conn, &project, id
        )
        .map_err(hide_missing_resource)?))
    })
}

pub fn list_relations(
    db: &Db,
    p: &Principal,
    project: &str,
    character: Option<&str>,
    limit: Option<i64>,
    offset: Option<i64>,
) -> AppResult<(Vec<Value>, Page)> {
    let (limit, offset) = super::super::policy::page_window(limit, offset);
    read_snapshot(db, |conn| {
        let project = resolve_authorized_project(conn, p, project, DomainKind::Novel, false)?;
        if let Some(id) = character {
            business::novel_character_get_in_project(conn, &project, id)
                .map_err(hide_missing_resource)?;
        }
        let (rows, total) =
            business::relation_list_page_in_conn(conn, &project, character, limit, offset)?;
        Ok((
            rows.into_iter().map(|row| json!(row)).collect(),
            Page::new(limit, offset, total),
        ))
    })
}

pub fn save_relation(
    db: &Db,
    p: &Principal,
    project: &str,
    input: SaveRelationInput,
    request: &str,
    guard: &dyn WriteGuard,
) -> AppResult<Value> {
    let payload = json!({"projectId":project,"input":input});
    idempotency::execute_atomic(
        db,
        p,
        "novel.character_relation.save",
        project,
        request,
        &payload,
        guard,
        |conn, kind, id| {
            let project = resolve_authorized_project(conn, p, project, DomainKind::Novel, false)?;
            if kind != KIND {
                return Err(super::super::policy::resource_access_error());
            }
            Ok(json!(business::read_relation_in_project(
                conn, &project, id
            )
            .map_err(hide_missing_resource)?))
        },
        |conn, stacked| {
            let project = resolve_authorized_project(conn, p, project, DomainKind::Novel, true)?;
            let before = input
                .id
                .as_deref()
                .map(|id| {
                    business::read_relation_in_project(conn, &project, id)
                        .map_err(hide_missing_resource)
                })
                .transpose()?;
            let at = before.as_ref().map_or("", |r| r.updated_at.as_str());
            super::objects::check_revision(
                conn,
                KIND,
                input.id.as_deref(),
                at,
                input.expected_revision,
            )?;
            let from = input
                .from_character_id
                .or_else(|| before.as_ref().map(|r| r.from_character_id.clone()))
                .ok_or_else(|| AppError::Validation("创建关系必须提供 fromCharacterId".into()))?;
            let to = input
                .to_character_id
                .or_else(|| before.as_ref().map(|r| r.to_character_id.clone()))
                .ok_or_else(|| AppError::Validation("创建关系必须提供 toCharacterId".into()))?;
            let relation_type = input
                .relation_type
                .or_else(|| before.as_ref().map(|r| r.relation_type.clone()))
                .ok_or_else(|| AppError::Validation("创建关系必须提供 relationType".into()))?;
            let description = input
                .description
                .or_else(|| before.as_ref().map(|r| r.description.clone()))
                .unwrap_or_default();
            for id in [&from, &to] {
                business::novel_character_get_in_project(conn, &project, id)
                    .map_err(hide_missing_resource)?;
            }
            let saved = business::novel_character_relation_save_in_conn(
                conn,
                input.id,
                project.clone(),
                from,
                to,
                relation_type,
                description,
            )?;
            bump_revision_from(
                conn,
                KIND,
                &saved.id,
                input.expected_revision,
                p,
                at,
                &saved.updated_at,
                "",
            )?;
            stacked.record_operation(conn, KIND, &saved.id)?;
            Ok(json!(business::read_relation_in_project(
                conn, &project, &saved.id
            )?))
        },
    )
}
