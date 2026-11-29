//! 机制参数整组替换与查询。

use crate::error::AppResult;
use rusqlite::{params, Connection};
use std::collections::HashMap;

use super::object_types::GameContentParameter;
use super::parameter_validation::CleanParameter;

pub(super) fn replace_parameter_rows(
    conn: &Connection,
    project_id: &str,
    object_id: &str,
    rows: &[CleanParameter],
    now: &str,
) -> AppResult<()> {
    let mut existing: HashMap<String, String> = HashMap::new();
    let mut stmt = conn.prepare(
        "SELECT id, param_key FROM game_mechanic_parameters
         WHERE project_id = ?1 AND object_id = ?2",
    )?;
    let existing_rows = stmt.query_map(params![project_id, object_id], |r| {
        Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?))
    })?;
    for row in existing_rows {
        let (id, key) = row?;
        existing.insert(key, id);
    }

    for row in rows {
        if let Some(id) = existing.remove(&row.key) {
            conn.execute(
                "UPDATE game_mechanic_parameters
                 SET display_name = ?1, value_type = ?2, unit = ?3, default_value = ?4,
                     min_value = ?5, max_value = ?6, formula = ?7, design_reason = ?8,
                     verification_criteria = ?9, sort_order = ?10, updated_at = ?11
                 WHERE id = ?12 AND project_id = ?13 AND object_id = ?14",
                params![
                    row.display_name,
                    row.value_type,
                    row.unit,
                    row.default_value,
                    row.min_value,
                    row.max_value,
                    row.formula,
                    row.design_reason,
                    row.verification_criteria,
                    row.sort_order,
                    now,
                    id,
                    project_id,
                    object_id
                ],
            )?;
        } else {
            conn.execute(
                "INSERT INTO game_mechanic_parameters
                 (id, project_id, object_id, param_key, display_name, value_type, unit,
                  default_value, min_value, max_value, formula, design_reason,
                  verification_criteria, sort_order, created_at, updated_at)
                 VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14, ?15, ?15)",
                params![
                    uuid::Uuid::new_v4().to_string(),
                    project_id,
                    object_id,
                    row.key,
                    row.display_name,
                    row.value_type,
                    row.unit,
                    row.default_value,
                    row.min_value,
                    row.max_value,
                    row.formula,
                    row.design_reason,
                    row.verification_criteria,
                    row.sort_order,
                    now
                ],
            )?;
        }
    }

    for id in existing.values() {
        conn.execute(
            "DELETE FROM game_mechanic_parameters
             WHERE id = ?1 AND project_id = ?2 AND object_id = ?3",
            params![id, project_id, object_id],
        )?;
    }
    Ok(())
}

pub(super) fn load_parameters(
    conn: &Connection,
    project_id: &str,
    object_id: &str,
) -> AppResult<Vec<GameContentParameter>> {
    let mut stmt = conn.prepare(
        "SELECT id, project_id, object_id, param_key, display_name, value_type, unit,
                default_value, min_value, max_value, formula, design_reason,
                verification_criteria, sort_order, created_at, updated_at
         FROM game_mechanic_parameters
         WHERE project_id = ?1 AND object_id = ?2
         ORDER BY sort_order, created_at, id",
    )?;
    let rows = stmt.query_map(params![project_id, object_id], |r| {
        Ok(GameContentParameter {
            id: r.get(0)?,
            project_id: r.get(1)?,
            object_id: r.get(2)?,
            key: r.get(3)?,
            display_name: r.get(4)?,
            value_type: r.get(5)?,
            unit: r.get(6)?,
            default_value: r.get(7)?,
            min_value: r.get(8)?,
            max_value: r.get(9)?,
            formula: r.get(10)?,
            design_reason: r.get(11)?,
            verification_criteria: r.get(12)?,
            sort_order: r.get(13)?,
            created_at: r.get(14)?,
            updated_at: r.get(15)?,
        })
    })?;
    let mut out = Vec::new();
    for row in rows {
        out.push(row?);
    }
    Ok(out)
}
