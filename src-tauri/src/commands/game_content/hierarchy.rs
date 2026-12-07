//! 包含层级与语义关系的类型、深度及环路约束。

use crate::error::{AppError, AppResult};
use rusqlite::OptionalExtension;
use rusqlite::{params, Connection};
use std::collections::HashSet;

use super::policy::{MAX_LIST_ROWS, MAX_PARENT_DEPTH};

pub(super) fn object_type_of(
    conn: &Connection,
    project_id: &str,
    object_id: &str,
) -> AppResult<String> {
    let row: Option<String> = conn
        .query_row(
            "SELECT object_type FROM game_content_objects WHERE id = ?1 AND project_id = ?2",
            params![object_id, project_id],
            |r| r.get(0),
        )
        .optional()?;
    row.ok_or_else(|| AppError::NotFound(format!("内容对象不存在或不属于当前项目: {object_id}")))
}

fn parent_allowed(parent_type: &str, child_type: &str) -> bool {
    // M0 只允许「系统包含机制」；level 无父级（世界区域未落地）。
    matches!((parent_type, child_type), ("system", "mechanic"))
}

pub(super) fn ensure_parent(
    conn: &Connection,
    project_id: &str,
    child_id: Option<&str>,
    child_type: &str,
    parent_id: Option<&str>,
) -> AppResult<()> {
    let Some(parent_id) = parent_id else {
        return Ok(());
    };
    if Some(parent_id) == child_id {
        return Err(AppError::Validation("内容对象不能以自身作为父级".into()));
    }
    let parent_type = object_type_of(conn, project_id, parent_id)?;
    if !parent_allowed(&parent_type, child_type) {
        return Err(AppError::Validation(format!(
            "不允许把 {child_type} 挂到 {parent_type} 下"
        )));
    }
    // 沿父链向上检查循环，深度设上限避免脏数据造成长时间扫描。
    let mut depth = 0usize;
    let mut cursor: Option<String> = Some(parent_id.to_string());
    while let Some(current) = cursor {
        if child_id == Some(current.as_str()) {
            return Err(AppError::Validation("包含关系会形成循环".into()));
        }
        depth += 1;
        if depth > MAX_PARENT_DEPTH {
            return Err(AppError::Validation(format!(
                "父级层级超过 {MAX_PARENT_DEPTH} 层"
            )));
        }
        cursor = conn
            .query_row(
                "SELECT parent_object_id FROM game_content_objects WHERE id = ?1 AND project_id = ?2",
                params![current, project_id],
                |r| r.get::<_, Option<String>>(0),
            )
            .optional()?
            .flatten();
    }
    Ok(())
}

pub(super) fn relation_pair_allowed(source_type: &str, target_type: &str, relation: &str) -> bool {
    match relation {
        // 角色可使用机制；新类型不会因「不是机制」而自动获得该关系权限。
        "uses_mechanic" => {
            matches!(source_type, "system" | "level" | "character") && target_type == "mechanic"
        }
        // 依赖不限类型组合；自指与环路由调用方单独拒绝。
        "depends_on" => true,
        _ => false,
    }
}

pub(super) fn path_exists(
    conn: &Connection,
    project_id: &str,
    from: &str,
    target: &str,
    relation: &str,
) -> AppResult<bool> {
    let mut stack = vec![from.to_string()];
    let mut visited: HashSet<String> = HashSet::new();
    while let Some(current) = stack.pop() {
        if !visited.insert(current.clone()) {
            continue;
        }
        if current == target {
            return Ok(true);
        }
        if visited.len() > MAX_LIST_ROWS as usize * 4 {
            // 防御性上限：关系图异常时不做无限扫描。
            break;
        }
        let mut stmt = conn.prepare(
            "SELECT target_object_id FROM game_content_edges
             WHERE project_id = ?1 AND relation_type = ?2 AND source_object_id = ?3",
        )?;
        let rows = stmt.query_map(params![project_id, relation, current], |r| {
            r.get::<_, String>(0)
        })?;
        for row in rows {
            stack.push(row?);
        }
    }
    Ok(visited.contains(target))
}
