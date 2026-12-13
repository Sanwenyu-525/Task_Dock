//! 计划 ↔ 结构化目标关联（GPM-01 / v165）。
//!
//! 关系语义：计划聚合选择「要推进哪些结构化目标」，用于计划详情反向查看关联目标。
//! - 只存关系，不复制目标标题、状态、进度；读取时按 `goal_id` 现查目标行；
//! - 目标或项目删除时由外键级联清理，计划归档不硬删；
//! - 整体替换前在同一事务核对调用者读到的旧关联集合；
//! - 任何写入都校验计划与目标属于当前项目，跨项目返回 `Forbidden`；
//! - 单计划关联目标上限 50，避免无界引用。

use std::collections::HashSet;

use super::*;

pub const MAX_PLAN_GOALS: usize = 50;

pub fn load_plan_goal_ids(
    conn: &Connection,
    project_id: &str,
    plan_id: &str,
) -> AppResult<Vec<String>> {
    let mut stmt = conn.prepare(
        "SELECT l.goal_id FROM project_plan_goal_links l
           JOIN project_goals g ON g.id = l.goal_id AND g.project_id = l.project_id
          WHERE l.project_id = ?1 AND l.plan_id = ?2
          ORDER BY g.sort_order, g.created_at, l.goal_id",
    )?;
    let rows = stmt.query_map(params![project_id, plan_id], |r| r.get::<_, String>(0))?;
    rows.collect::<Result<Vec<_>, _>>().map_err(AppError::from)
}

fn require_plan_in_project(
    conn: &Connection,
    project_id: &str,
    plan_id: &str,
) -> AppResult<()> {
    let row: Option<(Option<String>, bool)> = conn
        .query_row(
            "SELECT workspace_project_id, archived FROM planning_projects WHERE id = ?1",
            params![plan_id],
            |r| Ok((r.get(0)?, r.get(1)?)),
        )
        .optional()?;
    let Some((owner, archived)) = row else {
        return Err(AppError::NotFound("计划不存在或已删除".into()));
    };
    if archived {
        return Err(AppError::Validation("已归档的计划不能修改关联目标".into()));
    }
    match owner.as_deref() {
        Some(owner) if owner == project_id => Ok(()),
        _ => Err(AppError::Forbidden(
            "该计划不属于当前项目，拒绝操作".into(),
        )),
    }
}

/// 整体替换某计划的关联目标；返回清洗后的目标 ID 列表。
pub fn set_plan_goals_tx(
    conn: &Connection,
    project_id: &str,
    plan_id: &str,
    expected_goal_ids: &[String],
    goal_ids: &[String],
) -> AppResult<Vec<String>> {
    require_writable_project(conn, project_id)?;
    require_plan_in_project(conn, project_id, plan_id)?;

    // 只比较关联身份，不因目标排序变更触发冲突；删除目标会级联移除关联，
    // 此时旧基线应报 Conflict，而不是对旧目标做存在性校验。
    let expected: HashSet<_> = expected_goal_ids.iter().map(String::as_str).collect();
    if expected_goal_ids.len() > MAX_PLAN_GOALS
        || expected.len() != expected_goal_ids.len()
        || expected.iter().any(|id| id.is_empty() || id.trim() != *id)
    {
        return Err(AppError::Validation("期望的计划关联目标列表无效".into()));
    }
    let current = load_plan_goal_ids(conn, project_id, plan_id)?;
    let current_ids: HashSet<_> = current.iter().map(String::as_str).collect();
    if current_ids != expected {
        return Err(AppError::Conflict(
            "计划关联目标已变更，请重新读取后再编辑".into(),
        ));
    }

    let mut cleaned = Vec::new();
    let mut seen = HashSet::new();
    for raw in goal_ids {
        let id = raw.trim();
        if id.is_empty() {
            continue;
        }
        if !seen.insert(id.to_string()) {
            continue;
        }
        let exists: Option<i64> = conn
            .query_row(
                "SELECT 1 FROM project_goals WHERE id = ?1 AND project_id = ?2",
                params![id, project_id],
                |r| r.get(0),
            )
            .optional()?;
        if exists.is_none() {
            return Err(AppError::Validation(format!(
                "目标 {id} 不存在或不属于当前项目"
            )));
        }
        cleaned.push(id.to_string());
    }
    if cleaned.len() > MAX_PLAN_GOALS {
        return Err(AppError::Validation(format!(
            "单个计划最多关联 {MAX_PLAN_GOALS} 个目标"
        )));
    }

    conn.execute(
        "DELETE FROM project_plan_goal_links WHERE project_id = ?1 AND plan_id = ?2",
        params![project_id, plan_id],
    )?;
    let now = now_iso();
    for goal_id in &cleaned {
        conn.execute(
            "INSERT INTO project_plan_goal_links (project_id, plan_id, goal_id, created_at)
             VALUES (?1, ?2, ?3, ?4)",
            params![project_id, plan_id, goal_id, now],
        )?;
    }
    append_project_event(
        conn,
        project_id,
        "plan_goals_updated",
        &format!("更新计划关联目标（{} 个）", cleaned.len()),
        serde_json::json!({
            "planId": plan_id,
            "goalIds": cleaned,
            "count": cleaned.len(),
        }),
    )?;
    Ok(cleaned)
}

pub fn set_plan_goals(
    db: &Db,
    project_id: &str,
    plan_id: &str,
    expected_goal_ids: Vec<String>,
    goal_ids: Vec<String>,
) -> AppResult<Vec<String>> {
    db.with_transaction(|conn| {
        set_plan_goals_tx(conn, project_id, plan_id, &expected_goal_ids, &goal_ids)
    })
}
