//! 内容对象保存与生命周期切换，保留原事务及 revision 边界。

use crate::agents::now_iso;
use crate::commands::game_workspace::ensure_game_project;
use crate::db::Db;
use crate::error::{AppError, AppResult};
use rusqlite::OptionalExtension;
use rusqlite::{params, Connection};

use super::design_versions::sync_design_draft_after_edit;
use super::hierarchy::ensure_parent;
use super::object_fields::{fields_for_type, upsert_fields};
use super::object_queries::load_object;
use super::object_types::{GameContentObject, GameContentSaveInput};
use super::parameter_storage::replace_parameter_rows;
use super::parameter_validation::clean_parameter_rows;
use super::policy::{
    DESIGN_STATUSES, IMPLEMENTATION_STATUSES, LIFECYCLES, MAX_NAME_CHARS, MAX_SUMMARY_CHARS,
    OBJECT_TYPES, VERIFICATION_STATUSES,
};
use super::validation::{clean_enum, clean_slug, clean_text, optional_id, resolve_status};

pub fn game_content_save_impl(
    db: &Db,
    input: GameContentSaveInput,
) -> AppResult<GameContentObject> {
    db.with_transaction(|conn| game_content_save_in_conn(conn, input))
}

pub(crate) fn game_content_save_in_conn(
    conn: &Connection,
    input: GameContentSaveInput,
) -> AppResult<GameContentObject> {
    let saved = save_in_conn(conn, input)?;
    sync_design_draft_after_edit(conn, &saved)?;
    Ok(saved)
}

pub(super) fn save_in_conn(
    conn: &Connection,
    input: GameContentSaveInput,
) -> AppResult<GameContentObject> {
    let project_id = input.project_id.trim().to_string();
    if project_id.is_empty() {
        return Err(AppError::Validation("项目 ID 不能为空".into()));
    }
    let object_type = clean_enum(&input.object_type, "对象类型", OBJECT_TYPES)?;
    let name = clean_text(Some(input.name), "对象名称", MAX_NAME_CHARS, true)?;
    let slug = clean_slug(input.slug)?;
    let summary = clean_text(input.summary, "摘要", MAX_SUMMARY_CHARS, false)?;
    let parent_object_id = optional_id(input.parent_object_id);
    let lifecycle_status = match input.lifecycle_status {
        Some(value) if !value.trim().is_empty() => {
            let status = clean_enum(&value, "生命周期状态", LIFECYCLES)?;
            if status == "archived" {
                return Err(AppError::Validation(
                    "归档请使用归档入口，不能在保存时直接设置".into(),
                ));
            }
            status
        }
        _ => "draft".to_string(),
    };
    let sort_order = input.sort_order.unwrap_or(0);
    let fields = fields_for_type(&object_type, &input.fields)?;
    let parameter_rows = match input.parameter_rows.as_deref() {
        Some(rows) if object_type == "mechanic" => Some(clean_parameter_rows(&object_type, rows)?),
        Some(rows) => {
            clean_parameter_rows(&object_type, rows)?;
            None
        }
        None => None,
    };
    let now = now_iso();
    let existing_id = optional_id(input.id);

    ensure_game_project(conn, &project_id, true)?;
    ensure_parent(
        conn,
        &project_id,
        existing_id.as_deref(),
        &object_type,
        parent_object_id.as_deref(),
    )?;

    let current = match &existing_id {
        Some(id) => Some(
            load_object(conn, &project_id, id)?
                .ok_or_else(|| AppError::NotFound(format!("内容对象不存在: {id}")))?,
        ),
        None => None,
    };
    if let Some(current) = &current {
        if current.object_type != object_type {
            return Err(AppError::Validation("不能修改内容对象的类型".into()));
        }
        if current.lifecycle_status == "archived" {
            return Err(AppError::Validation(
                "对象已归档，只读；恢复为草稿后才能修改".into(),
            ));
        }
        let expected = input
            .expected_revision
            .ok_or_else(|| AppError::Validation("更新必须携带 expectedRevision".into()))?;
        if expected != current.revision {
            return Err(AppError::Conflict(format!(
                "对象已被修改（当前 revision {}，提交 {}），请刷新后重试",
                current.revision, expected
            )));
        }
    }

    let design_status = resolve_status(
        input.design_status.clone(),
        current.as_ref().map(|row| row.design_status.as_str()),
        "设计状态",
        DESIGN_STATUSES,
        "draft",
    )?;
    let implementation_status = resolve_status(
        input.implementation_status.clone(),
        current
            .as_ref()
            .map(|row| row.implementation_status.as_str()),
        "实现状态",
        IMPLEMENTATION_STATUSES,
        "not_started",
    )?;
    let verification_status = resolve_status(
        input.verification_status.clone(),
        current.as_ref().map(|row| row.verification_status.as_str()),
        "验证状态",
        VERIFICATION_STATUSES,
        "not_tested",
    )?;

    if !slug.is_empty() {
        let clash: bool = conn.query_row(
            "SELECT EXISTS(SELECT 1 FROM game_content_objects
             WHERE project_id = ?1 AND object_type = ?2 AND slug = ?3 AND id <> ?4)",
            params![
                project_id,
                object_type,
                slug,
                existing_id.clone().unwrap_or_default()
            ],
            |r| r.get(0),
        )?;
        if clash {
            return Err(AppError::Conflict("同一项目同一类型下定位名已存在".into()));
        }
    }

    let saved_id = match existing_id {
        Some(id) => {
            let expected = input.expected_revision.expect("更新 revision 已在上方校验");
            let changed = conn.execute(
                "UPDATE game_content_objects
                 SET name = ?1, slug = ?2, summary = ?3, parent_object_id = ?4,
                     lifecycle_status = ?5, design_status = ?6,
                     implementation_status = ?7, verification_status = ?8,
                     sort_order = ?9, revision = revision + 1, updated_at = ?10
                 WHERE id = ?11 AND project_id = ?12 AND revision = ?13",
                params![
                    name,
                    slug,
                    summary,
                    parent_object_id,
                    lifecycle_status,
                    design_status,
                    implementation_status,
                    verification_status,
                    sort_order,
                    now,
                    id,
                    project_id,
                    expected
                ],
            )?;
            if changed != 1 {
                return Err(AppError::Conflict(
                    "对象 revision 已变化，请刷新后重试".into(),
                ));
            }
            id
        }
        None => {
            let id = uuid::Uuid::new_v4().to_string();
            conn.execute(
                "INSERT INTO game_content_objects
                 (id, project_id, object_type, name, slug, summary, parent_object_id,
                  lifecycle_status, design_status, implementation_status, verification_status,
                  sort_order, revision, created_at, updated_at)
                 VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, 1, ?13, ?13)",
                params![
                    id,
                    project_id,
                    object_type,
                    name,
                    slug,
                    summary,
                    parent_object_id,
                    lifecycle_status,
                    design_status,
                    implementation_status,
                    verification_status,
                    sort_order,
                    now
                ],
            )?;
            id
        }
    };

    upsert_fields(conn, &project_id, &saved_id, &object_type, &fields, &now)?;
    if let Some(rows) = &parameter_rows {
        replace_parameter_rows(conn, &project_id, &saved_id, rows, &now)?;
    }
    load_object(conn, &project_id, &saved_id)?
        .ok_or_else(|| AppError::NotFound("内容对象保存后读取失败".into()))
}

pub fn game_content_set_lifecycle_impl(
    db: &Db,
    id: &str,
    archived: bool,
    expected_revision: i64,
) -> AppResult<GameContentObject> {
    let id = id.trim().to_string();
    if id.is_empty() {
        return Err(AppError::Validation("对象 ID 不能为空".into()));
    }
    db.with_transaction(|conn| {
        let project_id: String = conn
            .query_row(
                "SELECT project_id FROM game_content_objects WHERE id = ?1",
                params![id],
                |r| r.get(0),
            )
            .optional()?
            .ok_or_else(|| AppError::NotFound(format!("内容对象不存在: {id}")))?;
        ensure_game_project(conn, &project_id, true)?;
        let current = load_object(conn, &project_id, &id)?
            .ok_or_else(|| AppError::NotFound(format!("内容对象不存在: {id}")))?;
        if current.revision != expected_revision {
            return Err(AppError::Conflict(format!(
                "对象已被修改（当前 revision {}，提交 {}），请刷新后重试",
                current.revision, expected_revision
            )));
        }
        if archived {
            if current.lifecycle_status == "archived" {
                return Ok(current);
            }
        } else if current.lifecycle_status != "archived" {
            return Err(AppError::Validation("对象未归档，无需恢复".into()));
        }
        let target = if archived { "archived" } else { "draft" };
        let now = now_iso();
        let changed = conn.execute(
            "UPDATE game_content_objects
             SET lifecycle_status = ?1, revision = revision + 1, updated_at = ?2
             WHERE id = ?3 AND project_id = ?4 AND revision = ?5",
            params![target, now, id, project_id, expected_revision],
        )?;
        if changed != 1 {
            return Err(AppError::Conflict(
                "对象 revision 已变化，请刷新后重试".into(),
            ));
        }
        load_object(conn, &project_id, &id)?
            .ok_or_else(|| AppError::NotFound("对象归档后读取失败".into()))
    })
}
