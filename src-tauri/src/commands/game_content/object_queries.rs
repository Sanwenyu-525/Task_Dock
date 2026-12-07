//! 内容对象查询、行映射与对象写入前置检查。

use crate::commands::game_workspace::ensure_game_project;
use crate::db::Db;
use crate::error::{AppError, AppResult};
use rusqlite::OptionalExtension;
use rusqlite::{params, Connection};

use super::object_types::{
    GameContentDetail, GameContentEdge, GameContentFields, GameContentList, GameContentObject,
};
use super::parameter_storage::load_parameters;
use super::policy::{MAX_LIST_ROWS, OBJECT_TYPES};
use super::validation::clean_enum;

// ── 读模型 ──────────────────────────────────────────────────────────────

const OBJECT_SELECT: &str = "SELECT o.id, o.project_id, o.object_type, o.name, o.slug, o.summary,
        o.parent_object_id, o.lifecycle_status, o.sort_order, o.revision,
        o.created_at, o.updated_at,
        COALESCE(s.goal, ''), COALESCE(s.experience, ''), COALESCE(s.rules, ''),
        COALESCE(s.dependencies, ''),
        COALESCE(m.purpose, ''), COALESCE(m.triggers, ''), COALESCE(m.preconditions, ''),
        COALESCE(m.state_rules, ''), COALESCE(m.parameters, ''), COALESCE(m.failure_cases, ''),
        COALESCE(l.objective, ''), COALESCE(l.flow, ''), COALESCE(l.entry_exit, ''),
        COALESCE(l.gates, ''), COALESCE(l.rewards, ''),
        o.design_status, o.implementation_status, o.verification_status,
        COALESCE(c.role, ''), COALESCE(c.motivation, ''), COALESCE(c.background, '')
 FROM game_content_objects o
 LEFT JOIN game_systems s ON s.object_id = o.id AND s.project_id = o.project_id
 LEFT JOIN game_mechanics m ON m.object_id = o.id AND m.project_id = o.project_id
 LEFT JOIN game_levels l ON l.object_id = o.id AND l.project_id = o.project_id
 LEFT JOIN game_characters c ON c.object_id = o.id AND c.project_id = o.project_id";

fn map_object(row: &rusqlite::Row<'_>) -> rusqlite::Result<GameContentObject> {
    Ok(GameContentObject {
        id: row.get(0)?,
        project_id: row.get(1)?,
        object_type: row.get(2)?,
        name: row.get(3)?,
        slug: row.get(4)?,
        summary: row.get(5)?,
        parent_object_id: row.get(6)?,
        lifecycle_status: row.get(7)?,
        sort_order: row.get(8)?,
        revision: row.get(9)?,
        created_at: row.get(10)?,
        updated_at: row.get(11)?,
        fields: GameContentFields {
            goal: row.get(12)?,
            experience: row.get(13)?,
            rules: row.get(14)?,
            dependencies: row.get(15)?,
            purpose: row.get(16)?,
            triggers: row.get(17)?,
            preconditions: row.get(18)?,
            state_rules: row.get(19)?,
            parameters: row.get(20)?,
            failure_cases: row.get(21)?,
            objective: row.get(22)?,
            flow: row.get(23)?,
            entry_exit: row.get(24)?,
            gates: row.get(25)?,
            rewards: row.get(26)?,
            character_role: row.get(30)?,
            character_motivation: row.get(31)?,
            character_background: row.get(32)?,
        },
        design_status: row.get(27)?,
        implementation_status: row.get(28)?,
        verification_status: row.get(29)?,
    })
}

pub(crate) fn load_object(
    conn: &Connection,
    project_id: &str,
    id: &str,
) -> AppResult<Option<GameContentObject>> {
    let sql = format!("{OBJECT_SELECT} WHERE o.project_id = ?1 AND o.id = ?2");
    conn.query_row(&sql, params![project_id, id], map_object)
        .optional()
        .map_err(AppError::from)
}

fn query_objects(
    conn: &Connection,
    project_id: &str,
    object_type: Option<&str>,
    keyword: Option<&str>,
    limit: i64,
    offset: i64,
) -> AppResult<Vec<GameContentObject>> {
    let sql = format!(
        "{OBJECT_SELECT}
         WHERE o.project_id = ?1
           AND (?2 IS NULL OR o.object_type = ?2)
           AND (?3 IS NULL OR o.name LIKE '%' || ?3 || '%'
                OR o.slug LIKE '%' || ?3 || '%'
                OR o.summary LIKE '%' || ?3 || '%')
         ORDER BY o.sort_order, o.name, o.id
         LIMIT ?4 OFFSET ?5"
    );
    let mut stmt = conn.prepare(&sql)?;
    let rows = stmt.query_map(
        params![project_id, object_type, keyword, limit, offset],
        map_object,
    )?;
    let mut out = Vec::new();
    for row in rows {
        out.push(row?);
    }
    Ok(out)
}

// ── 领域实现 ────────────────────────────────────────────────────────────

pub fn game_content_list_impl(
    db: &Db,
    project_id: &str,
    object_type: Option<String>,
    keyword: Option<String>,
    limit: Option<i64>,
    offset: Option<i64>,
) -> AppResult<GameContentList> {
    db.with_read(|conn| {
        game_content_list_in_conn(conn, project_id, object_type, keyword, limit, offset)
    })
}

pub(crate) fn game_content_list_in_conn(
    conn: &Connection,
    project_id: &str,
    object_type: Option<String>,
    keyword: Option<String>,
    limit: Option<i64>,
    offset: Option<i64>,
) -> AppResult<GameContentList> {
    let project_id = project_id.trim().to_string();
    if project_id.is_empty() {
        return Err(AppError::Validation("项目 ID 不能为空".into()));
    }
    let object_type = object_type
        .map(|v| clean_enum(&v, "对象类型", OBJECT_TYPES))
        .transpose()?;
    let keyword = keyword
        .map(|v| v.trim().to_string())
        .filter(|v| !v.is_empty());
    let limit = limit.unwrap_or(50).clamp(1, MAX_LIST_ROWS);
    let offset = offset.unwrap_or(0).max(0);

    ensure_game_project(conn, &project_id, false)?;
    let total: i64 = conn.query_row(
        "SELECT COUNT(*) FROM game_content_objects o
             WHERE o.project_id = ?1
               AND (?2 IS NULL OR o.object_type = ?2)
               AND (?3 IS NULL OR o.name LIKE '%' || ?3 || '%'
                    OR o.slug LIKE '%' || ?3 || '%'
                    OR o.summary LIKE '%' || ?3 || '%')",
        params![project_id, object_type, keyword],
        |r| r.get(0),
    )?;
    let objects = query_objects(
        conn,
        &project_id,
        object_type.as_deref(),
        keyword.as_deref(),
        limit,
        offset,
    )?;
    Ok(GameContentList { objects, total })
}

/// Agent 读取所选对象及其结构化参数。
pub(crate) fn game_content_object_and_parameters(
    conn: &Connection,
    project_id: &str,
    object_id: &str,
) -> AppResult<(
    GameContentObject,
    Vec<super::object_types::GameContentParameter>,
)> {
    let object = load_object(conn, project_id, object_id)?
        .ok_or_else(|| AppError::NotFound("内容对象不存在".into()))?;
    let parameters = load_parameters(conn, project_id, object_id)?;
    Ok((object, parameters))
}

pub fn game_content_get_impl(db: &Db, id: &str) -> AppResult<GameContentDetail> {
    let id = id.trim().to_string();
    if id.is_empty() {
        return Err(AppError::Validation("对象 ID 不能为空".into()));
    }
    db.with_read(|conn| {
        let row: Option<(String,)> = conn
            .query_row(
                "SELECT project_id FROM game_content_objects WHERE id = ?1",
                params![id],
                |r| Ok((r.get::<_, String>(0)?,)),
            )
            .optional()?;
        let (project_id,) =
            row.ok_or_else(|| AppError::NotFound(format!("内容对象不存在: {id}")))?;
        ensure_game_project(conn, &project_id, false)?;
        let object = load_object(conn, &project_id, &id)?
            .ok_or_else(|| AppError::NotFound(format!("内容对象不存在: {id}")))?;

        let mut stmt = conn.prepare(
            "SELECT id, project_id, source_object_id, target_object_id, relation_type,
                    note, created_at, updated_at
             FROM game_content_edges
             WHERE project_id = ?1 AND (source_object_id = ?2 OR target_object_id = ?2)
             ORDER BY relation_type, created_at, id",
        )?;
        let relations = stmt
            .query_map(params![project_id, id], |r| {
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
            })?
            .collect::<rusqlite::Result<Vec<_>>>()?;

        let children = query_objects(conn, &project_id, None, None, 50, 0)?
            .into_iter()
            .filter(|row| row.parent_object_id.as_deref() == Some(id.as_str()))
            .collect();
        let parameters = load_parameters(conn, &project_id, &id)?;

        Ok(GameContentDetail {
            object,
            relations,
            children,
            parameters,
        })
    })
}

// ── W1：对象 ↔ 公共事项 / 已登记资源 ──────────────────────────────────────

pub(super) fn ensure_object_exists(
    conn: &Connection,
    project_id: &str,
    object_id: &str,
) -> AppResult<()> {
    let exists: bool = conn.query_row(
        "SELECT EXISTS(SELECT 1 FROM game_content_objects WHERE id = ?1 AND project_id = ?2)",
        params![object_id, project_id],
        |r| r.get(0),
    )?;
    if !exists {
        return Err(AppError::NotFound(format!(
            "内容对象不存在或不属于当前项目: {object_id}"
        )));
    }
    Ok(())
}

/// 关联写入只允许未归档对象；归档对象与归档项目一样只读。
pub(super) fn ensure_object_linkable(
    conn: &Connection,
    project_id: &str,
    object_id: &str,
) -> AppResult<()> {
    let lifecycle: Option<String> = conn
        .query_row(
            "SELECT lifecycle_status FROM game_content_objects
             WHERE id = ?1 AND project_id = ?2",
            params![object_id, project_id],
            |r| r.get(0),
        )
        .optional()?;
    match lifecycle.as_deref() {
        None => Err(AppError::NotFound(format!(
            "内容对象不存在或不属于当前项目: {object_id}"
        ))),
        Some("archived") => Err(AppError::Validation(
            "对象已归档，只读；恢复为草稿后才能修改关联".into(),
        )),
        Some(_) => Ok(()),
    }
}
