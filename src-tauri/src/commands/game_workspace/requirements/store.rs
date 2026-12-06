use rusqlite::{params, Connection, OptionalExtension, Row};

use super::types::{GameRequirement, GameRequirementLinkKind};
use crate::error::{AppError, AppResult};

pub(super) const COLUMNS: &str = "id, project_id, title, problem, goal, acceptance_criteria_json,
    revision, created_at, updated_at";

pub(super) fn map_requirement(row: &Row<'_>) -> rusqlite::Result<GameRequirement> {
    let criteria: String = row.get(5)?;
    let acceptance_criteria = serde_json::from_str(&criteria).map_err(|error| {
        rusqlite::Error::FromSqlConversionFailure(5, rusqlite::types::Type::Text, Box::new(error))
    })?;
    Ok(GameRequirement {
        id: row.get(0)?,
        project_id: row.get(1)?,
        title: row.get(2)?,
        problem: row.get(3)?,
        goal: row.get(4)?,
        acceptance_criteria,
        revision: row.get(6)?,
        created_at: row.get(7)?,
        updated_at: row.get(8)?,
    })
}

pub(super) fn get(conn: &Connection, project_id: &str, id: &str) -> AppResult<GameRequirement> {
    conn.query_row(
        &format!("SELECT {COLUMNS} FROM game_requirements WHERE project_id = ?1 AND id = ?2"),
        params![project_id, id],
        map_requirement,
    )
    .optional()?
    .ok_or_else(|| AppError::NotFound("玩家需求不存在或不属于当前项目".into()))
}

pub(super) fn links(
    conn: &Connection,
    project_id: &str,
    id: &str,
) -> AppResult<Vec<(GameRequirementLinkKind, String, String)>> {
    let mut stmt = conn.prepare(
        "SELECT kind, target_id, created_at FROM game_requirement_links
         WHERE project_id = ?1 AND requirement_id = ?2 ORDER BY created_at, kind, target_id",
    )?;
    let rows = stmt.query_map(params![project_id, id], |row| {
        let kind =
            serde_json::from_value(serde_json::Value::String(row.get(0)?)).map_err(|error| {
                rusqlite::Error::FromSqlConversionFailure(
                    0,
                    rusqlite::types::Type::Text,
                    Box::new(error),
                )
            })?;
        Ok((kind, row.get(1)?, row.get(2)?))
    })?;
    Ok(rows.collect::<Result<Vec<_>, _>>()?)
}

pub(super) fn touch(conn: &Connection, project_id: &str, id: &str, now: &str) -> AppResult<()> {
    conn.execute(
        "UPDATE game_requirements SET revision = revision + 1, updated_at = ?3
         WHERE project_id = ?1 AND id = ?2",
        params![project_id, id, now],
    )?;
    Ok(())
}
