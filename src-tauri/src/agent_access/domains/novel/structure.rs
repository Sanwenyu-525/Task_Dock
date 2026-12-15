//! 卷与章节元数据的 CLI 用例；正文仍由既有正文操作处理。
use super::super::{
    idempotency,
    policy::{hide_missing_resource, read_snapshot, resolve_authorized_project},
    registry::DomainKind,
    revision::{bump_revision_from, read_revision_snapshot},
};
use crate::agent_access::{store::WriteGuard, Page, Principal};
use crate::commands::project_workspace as business;
use crate::db::Db;
use crate::error::{AppError, AppResult};
use rusqlite::Connection;
use serde::{Deserialize, Deserializer, Serialize};
use serde_json::{json, Value};

#[derive(Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct SaveVolumeInput {
    pub id: Option<String>,
    pub title: Option<String>,
    pub sort_order: Option<i64>,
    pub expected_revision: Option<i64>,
}

// 缺省为 None；显式 null 为 Some(None)，确保局部更新不会意外移出卷。
fn volume_patch<'de, D: Deserializer<'de>>(d: D) -> Result<Option<Option<String>>, D::Error> {
    Option::<String>::deserialize(d).map(Some)
}

#[derive(Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct SaveChapterInput {
    pub id: Option<String>,
    pub title: Option<String>,
    #[serde(
        default,
        deserialize_with = "volume_patch",
        skip_serializing_if = "Option::is_none"
    )]
    pub volume_id: Option<Option<String>>,
    pub sort_order: Option<i64>,
    pub expected_revision: Option<i64>,
}

#[derive(Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct SaveChapterGoalInput {
    pub id: String,
    pub target_words: i64,
    /// 来自章节摘要的 goalRevision，不是正文 revision。
    pub expected_revision: i64,
}

fn volume_value(conn: &Connection, project: &str, id: &str) -> AppResult<Value> {
    let row = business::read_volume_in_project(conn, project, id).map_err(hide_missing_resource)?;
    let revision = read_revision_snapshot(conn, "novel.volume", id, &row.updated_at)?.revision;
    let mut value = json!(row);
    value["revision"] = json!(revision);
    Ok(value)
}

pub fn get_volume(db: &Db, p: &Principal, project: &str, id: &str) -> AppResult<Value> {
    read_snapshot(db, |conn| {
        let project = resolve_authorized_project(conn, p, project, DomainKind::Novel, false)?;
        volume_value(conn, &project, id)
    })
}

pub fn list_volumes(
    db: &Db,
    p: &Principal,
    project: &str,
    limit: Option<i64>,
    offset: Option<i64>,
) -> AppResult<(Vec<Value>, Page)> {
    let (limit, offset) = super::super::policy::page_window(limit, offset);
    read_snapshot(db, |conn| {
        let project = resolve_authorized_project(conn, p, project, DomainKind::Novel, false)?;
        let (rows, total) =
            business::novel_volume_list_page_in_conn(conn, &project, limit, offset)?;
        let values = rows
            .into_iter()
            .map(|row| {
                let revision =
                    read_revision_snapshot(conn, "novel.volume", &row.id, &row.updated_at)?
                        .revision;
                let mut value = json!(row);
                value["revision"] = json!(revision);
                Ok(value)
            })
            .collect::<AppResult<Vec<_>>>()?;
        Ok((values, Page::new(limit, offset, total)))
    })
}

pub fn save_volume(
    db: &Db,
    p: &Principal,
    project: &str,
    input: SaveVolumeInput,
    request: &str,
    guard: &dyn WriteGuard,
) -> AppResult<Value> {
    let payload = json!({"projectId":project, "input":input});
    idempotency::execute(
        db,
        p,
        "novel.volume.save",
        project,
        request,
        &payload,
        guard,
        |conn, kind, id| {
            if kind != "novel.volume" {
                return Err(super::super::policy::resource_access_error());
            }
            let project = resolve_authorized_project(conn, p, project, DomainKind::Novel, false)?;
            volume_value(conn, &project, id)
        },
        |conn, stacked| {
            let project = resolve_authorized_project(conn, p, project, DomainKind::Novel, true)?;
            let before = input
                .id
                .as_deref()
                .map(|id| {
                    business::read_volume_in_project(conn, &project, id)
                        .map_err(hide_missing_resource)
                })
                .transpose()?;
            let at = before.as_ref().map_or("", |r| r.updated_at.as_str());
            super::objects::check_revision(
                conn,
                "novel.volume",
                input.id.as_deref(),
                at,
                input.expected_revision,
            )?;
            let title = input
                .title
                .or_else(|| before.as_ref().map(|r| r.title.clone()))
                .ok_or_else(|| AppError::Validation("创建卷必须提供 title".into()))?;
            let saved = business::novel_volume_save_in_conn(
                conn,
                input.id,
                project,
                title,
                input.sort_order,
            )?;
            let revision = bump_revision_from(
                conn,
                "novel.volume",
                &saved.id,
                input.expected_revision,
                p,
                at,
                &saved.updated_at,
                "",
            )?;
            stacked.record_operation(conn, "novel.volume", &saved.id)?;
            let mut value = json!(saved);
            value["revision"] = json!(revision);
            Ok(value)
        },
    )
}

pub fn save_chapter(
    db: &Db,
    p: &Principal,
    project: &str,
    input: SaveChapterInput,
    request: &str,
    guard: &dyn WriteGuard,
) -> AppResult<Value> {
    let payload = json!({"projectId":project, "input":input});
    idempotency::execute(
        db,
        p,
        "novel.chapter.save",
        project,
        request,
        &payload,
        guard,
        |conn, kind, id| {
            if kind != "novel.chapter" {
                return Err(super::super::policy::resource_access_error());
            }
            let project = resolve_authorized_project(conn, p, project, DomainKind::Novel, false)?;
            let row = business::read_chapter_summary_in_project(conn, &project, id)
                .map_err(hide_missing_resource)?;
            Ok(json!(super::chapter_dto(conn, row)?))
        },
        |conn, stacked| {
            let project = resolve_authorized_project(conn, p, project, DomainKind::Novel, true)?;
            let before = input
                .id
                .as_deref()
                .map(|id| {
                    business::read_chapter_summary_in_project(conn, &project, id)
                        .map_err(hide_missing_resource)
                })
                .transpose()?;
            let at = before.as_ref().map_or("", |r| r.updated_at.as_str());
            super::objects::check_revision(
                conn,
                "novel.chapter",
                input.id.as_deref(),
                at,
                input.expected_revision,
            )?;
            let title = input
                .title
                .or_else(|| before.as_ref().map(|r| r.title.clone()))
                .ok_or_else(|| AppError::Validation("创建章节必须提供 title".into()))?;
            let volume = input
                .volume_id
                .unwrap_or_else(|| before.as_ref().and_then(|r| r.volume_id.clone()));
            // 目标卷也必须属于授权项目，不向外部主体泄露其他项目资源是否存在。
            if let Some(id) = volume.as_deref() {
                business::read_volume_in_project(conn, &project, id)
                    .map_err(hide_missing_resource)?;
            }
            let saved = business::novel_chapter_save_with_actor_in_conn(
                conn,
                input.id,
                project,
                volume,
                title,
                input.sort_order,
                p,
            )?;
            let revision = bump_revision_from(
                conn,
                "novel.chapter",
                &saved.id,
                input.expected_revision,
                p,
                at,
                &saved.updated_at,
                "",
            )?;
            stacked.record_operation(conn, "novel.chapter", &saved.id)?;
            let mut value = json!(saved);
            value["revision"] = json!(revision);
            Ok(value)
        },
    )
}

pub fn save_chapter_goal(
    db: &Db,
    p: &Principal,
    project: &str,
    input: SaveChapterGoalInput,
    request: &str,
    guard: &dyn WriteGuard,
) -> AppResult<Value> {
    const KIND: &str = "novel.chapter_goal";
    let payload = json!({"projectId":project,"input":input});
    idempotency::execute_atomic(
        db,
        p,
        "novel.chapter_goal.save",
        project,
        request,
        &payload,
        guard,
        |conn, kind, id| {
            if kind != KIND {
                return Err(super::super::policy::resource_access_error());
            }
            let project = resolve_authorized_project(conn, p, project, DomainKind::Novel, false)?;
            let row = business::read_chapter_summary_in_project(conn, &project, id)
                .map_err(hide_missing_resource)?;
            Ok(json!(super::chapter_dto(conn, row)?))
        },
        |conn, stacked| {
            let project = resolve_authorized_project(conn, p, project, DomainKind::Novel, true)?;
            let saved = business::novel_chapter_goal::novel_chapter_goal_save_in_conn(
                conn,
                &project,
                &input.id,
                input.target_words,
                input.expected_revision,
            )
            .map_err(hide_missing_resource)?;
            stacked.record_operation_at_revision(conn, KIND, &saved.id, saved.goal_revision)?;
            Ok(json!(super::chapter_dto(conn, saved)?))
        },
    )
}
