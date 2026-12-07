use rusqlite::{params, Connection, OptionalExtension, Row};

use super::types::GameReleaseScope;
use crate::commands::game_workspace::ensure_game_project;
use crate::error::{AppError, AppResult};

const COLUMNS: &str = "id, project_id, iteration, revision, release_version, build_id,
    build_fingerprint, items_json, created_at, created_by";

fn from_row(row: &Row<'_>) -> rusqlite::Result<GameReleaseScope> {
    let json: String = row.get(7)?;
    let items = serde_json::from_str(&json).map_err(|error| {
        rusqlite::Error::FromSqlConversionFailure(7, rusqlite::types::Type::Text, Box::new(error))
    })?;
    Ok(GameReleaseScope {
        id: row.get(0)?,
        project_id: row.get(1)?,
        iteration: row.get(2)?,
        revision: row.get(3)?,
        release_version: row.get(4)?,
        build_id: row.get(5)?,
        build_fingerprint: row.get(6)?,
        items,
        created_at: row.get(8)?,
        created_by: row.get(9)?,
    })
}

pub(crate) fn game_release_scope_get_in_conn(
    conn: &Connection,
    project_id: &str,
    scope_id: &str,
    revision: Option<i64>,
) -> AppResult<GameReleaseScope> {
    ensure_game_project(conn, project_id, false)?;
    if revision.is_some_and(|value| value < 1) {
        return Err(AppError::Validation("范围 revision 必须大于零".into()));
    }
    conn.query_row(
        &format!(
            "SELECT {COLUMNS} FROM game_release_scopes
         WHERE project_id = ?1 AND id = ?2 AND (?3 IS NULL OR revision = ?3)
         ORDER BY revision DESC LIMIT 1"
        ),
        params![project_id, scope_id, revision],
        from_row,
    )
    .optional()?
    .ok_or_else(|| AppError::NotFound("发布范围不存在或不属于当前项目".into()))
}

pub(crate) fn game_release_scope_list_in_conn(
    conn: &Connection,
    project_id: &str,
) -> AppResult<Vec<GameReleaseScope>> {
    ensure_game_project(conn, project_id, false)?;
    let mut statement = conn.prepare(&format!(
        "SELECT {COLUMNS} FROM game_release_scopes s WHERE project_id = ?1
         AND revision = (SELECT MAX(x.revision) FROM game_release_scopes x
                         WHERE x.project_id = s.project_id AND x.id = s.id)
         ORDER BY iteration DESC, created_at DESC, id LIMIT 100"
    ))?;
    let rows = statement
        .query_map([project_id], from_row)?
        .collect::<Result<Vec<_>, _>>()?;
    Ok(rows)
}

pub(in crate::commands::game_workspace) fn scope_for_build_in_conn(
    conn: &Connection,
    project_id: &str,
    iteration: i64,
    build_id: &str,
    version: Option<&str>,
) -> AppResult<Option<GameReleaseScope>> {
    let mut statement = conn.prepare(&format!(
        "SELECT {COLUMNS} FROM game_release_scopes s
         WHERE project_id = ?1 AND iteration = ?2 AND build_id = ?3
           AND (?4 IS NULL OR release_version = ?4)
           AND revision = (SELECT MAX(x.revision) FROM game_release_scopes x
                           WHERE x.project_id = s.project_id AND x.id = s.id)
         ORDER BY created_at DESC, id DESC LIMIT 2"
    ))?;
    let rows = statement
        .query_map(params![project_id, iteration, build_id, version], from_row)?
        .collect::<Result<Vec<_>, _>>()?;
    // Multiple distinct release versions cannot silently choose the scope for a Beta candidate.
    Ok(if rows.len() == 1 {
        rows.into_iter().next()
    } else {
        None
    })
}

pub(in crate::commands::game_workspace) fn bind_plan_in_conn(
    conn: &Connection,
    project_id: &str,
    evidence_id: &str,
    iteration: i64,
    build_id: &str,
    version: &str,
) -> AppResult<()> {
    let scope = scope_for_build_in_conn(conn, project_id, iteration, build_id, Some(version))?
        .ok_or_else(|| AppError::Validation("请先保存本轮同版本、同构建的明确发布范围".into()))?;
    conn.execute(
        "INSERT INTO game_release_scope_plan_bindings
        (project_id, evidence_id, scope_id, scope_revision) VALUES (?1, ?2, ?3, ?4)",
        params![project_id, evidence_id, scope.id, scope.revision],
    )?;
    Ok(())
}

pub(in crate::commands::game_workspace) fn scope_for_plan_in_conn(
    conn: &Connection,
    project_id: &str,
    evidence_id: &str,
) -> AppResult<Option<GameReleaseScope>> {
    let binding: Option<(String, i64)> = conn
        .query_row(
            "SELECT scope_id, scope_revision FROM game_release_scope_plan_bindings
         WHERE project_id = ?1 AND evidence_id = ?2",
            params![project_id, evidence_id],
            |row| Ok((row.get(0)?, row.get(1)?)),
        )
        .optional()?;
    binding
        .map(|(id, revision)| game_release_scope_get_in_conn(conn, project_id, &id, Some(revision)))
        .transpose()
}
