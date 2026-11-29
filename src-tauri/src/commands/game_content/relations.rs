//! 内容对象语义关系的查询、新建与删除。

use crate::agents::now_iso;
use crate::commands::game_workspace::ensure_game_project;
use crate::db::Db;
use crate::error::{AppError, AppResult};
use rusqlite::params;
use rusqlite::OptionalExtension;

use super::hierarchy::{object_type_of, path_exists, relation_pair_allowed};
use super::object_types::{GameContentEdge, GameContentRelationInput};
use super::policy::{EDGE_RELATIONS, MAX_NOTE_CHARS, OPEN_RELATIONS};
use super::validation::{clean_enum, clean_text, optional_id};

pub fn game_content_relation_list_impl(
    db: &Db,
    project_id: &str,
    object_id: Option<String>,
) -> AppResult<Vec<GameContentEdge>> {
    let project_id = project_id.trim().to_string();
    if project_id.is_empty() {
        return Err(AppError::Validation("项目 ID 不能为空".into()));
    }
    let object_id = optional_id(object_id);
    db.with_read(|conn| {
        ensure_game_project(conn, &project_id, false)?;
        let mut stmt = conn.prepare(
            "SELECT id, project_id, source_object_id, target_object_id, relation_type,
                    note, created_at, updated_at
             FROM game_content_edges
             WHERE project_id = ?1
               AND (?2 IS NULL OR source_object_id = ?2 OR target_object_id = ?2)
             ORDER BY relation_type, created_at, id",
        )?;
        let rows = stmt.query_map(params![project_id, object_id], |r| {
            Ok(GameContentEdge {
                id: r.get(0)?,
                project_id: r.get(1)?,
                source_object_id: r.get(2)?,
                target_object_id: r.get(3)?,
                relation_type: r.get(4)?,
                note: r.get(5)?,
                created_at: r.get(6)?,
                updated_at: r.get(7)?,
            })
        })?;
        let mut out = Vec::new();
        for row in rows {
            out.push(row?);
        }
        Ok(out)
    })
}

pub fn game_content_relation_create_impl(
    db: &Db,
    input: GameContentRelationInput,
) -> AppResult<GameContentEdge> {
    db.with_transaction(|conn| {
        let project_id = input.project_id.trim().to_string();
        if project_id.is_empty() {
            return Err(AppError::Validation("项目 ID 不能为空".into()));
        }
        let source_id = input.source_object_id.trim().to_string();
        let target_id = input.target_object_id.trim().to_string();
        if source_id.is_empty() || target_id.is_empty() {
            return Err(AppError::Validation("源对象和目标对象不能为空".into()));
        }
        if source_id == target_id {
            return Err(AppError::Validation("内容对象不能与自己建立关系".into()));
        }
        let relation_type = clean_enum(&input.relation_type, "关系类型", EDGE_RELATIONS)?;
        if !OPEN_RELATIONS.contains(&relation_type.as_str()) {
            return Err(AppError::Validation(format!(
                "关系类型 {relation_type} 尚未开放"
            )));
        }
        let note = clean_text(input.note, "关系备注", MAX_NOTE_CHARS, false)?;

        ensure_game_project(conn, &project_id, true)?;
        let source_type = object_type_of(conn, &project_id, &source_id)?;
        let target_type = object_type_of(conn, &project_id, &target_id)?;
        if !relation_pair_allowed(&source_type, &target_type, &relation_type) {
            return Err(AppError::Validation(format!(
                "{source_type} 不能以 {relation_type} 指向 {target_type}"
            )));
        }
        if path_exists(conn, &project_id, &target_id, &source_id, &relation_type)? {
            return Err(AppError::Validation("该关系会形成循环，已拒绝".into()));
        }

        let id = uuid::Uuid::new_v4().to_string();
        let now = now_iso();
        let inserted = conn.execute(
            "INSERT INTO game_content_edges
             (id, project_id, source_object_id, target_object_id, relation_type, note,
              created_at, updated_at)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?7)",
            params![
                id,
                project_id,
                source_id,
                target_id,
                relation_type,
                note,
                now
            ],
        );
        match inserted {
            Ok(_) => {}
            Err(rusqlite::Error::SqliteFailure(err, _))
                if err.code == rusqlite::ErrorCode::ConstraintViolation =>
            {
                return Err(AppError::Conflict("相同关系已存在".into()));
            }
            Err(err) => return Err(err.into()),
        }
        Ok(GameContentEdge {
            id,
            project_id,
            source_object_id: source_id,
            target_object_id: target_id,
            relation_type,
            note,
            created_at: now.clone(),
            updated_at: now,
        })
    })
}

pub fn game_content_relation_delete_impl(db: &Db, id: &str) -> AppResult<()> {
    let id = id.trim().to_string();
    if id.is_empty() {
        return Err(AppError::Validation("关系 ID 不能为空".into()));
    }
    db.with_transaction(|conn| {
        let project_id: String = conn
            .query_row(
                "SELECT project_id FROM game_content_edges WHERE id = ?1",
                params![id],
                |r| r.get(0),
            )
            .optional()?
            .ok_or_else(|| AppError::NotFound(format!("关系不存在: {id}")))?;
        ensure_game_project(conn, &project_id, true)?;
        conn.execute("DELETE FROM game_content_edges WHERE id = ?1", params![id])?;
        Ok(())
    })
}
