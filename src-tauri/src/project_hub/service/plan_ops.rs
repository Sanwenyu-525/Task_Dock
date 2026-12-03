//! 计划激活、归档、创建与删除。

use super::*;

/// 在同一事务内切换 active 计划：先清零其余计划，再置一，并同步项目指针。
///
/// 不变量：active 计划不得处于 archived 状态。归档计划必须显式恢复
/// （`archive_plan(..., false)`）后才能激活，避免「归档即隐藏」被静默绕过。
pub fn activate_plan_tx(conn: &Connection, plan_id: &str) -> AppResult<String> {
    let plan = load_plan_row(conn, plan_id)?;
    if plan.archived {
        return Err(AppError::Conflict(
            "计划已归档，不能直接设为当前计划；请先恢复该计划".into(),
        ));
    }
    let project_id = ensure_project_for_plan_tx(conn, plan_id)?;
    if plan.is_active {
        return Ok(project_id);
    }
    let now = now_iso();
    conn.execute(
        "UPDATE planning_projects SET is_active = 0, updated_at = ?2, revision = revision + 1
         WHERE workspace_project_id = ?1 AND is_active = 1 AND id <> ?3",
        params![project_id, now, plan_id],
    )?;
    conn.execute(
        "UPDATE planning_projects SET is_active = 1, updated_at = ?2, revision = revision + 1 WHERE id = ?1",
        params![plan_id, now],
    )?;
    conn.execute(
        "UPDATE workspace_projects SET active_plan_id = ?2, updated_at = ?3, revision = revision + 1 WHERE id = ?1",
        params![project_id, plan_id, now],
    )?;
    Ok(project_id)
}

pub fn activate_plan(db: &Db, plan_id: &str) -> AppResult<String> {
    db.with_transaction(|conn| activate_plan_tx(conn, plan_id))
}

/// 归档 / 恢复计划容器（不变量内核）。
///
/// - 归档非当前计划：直接归档；
/// - 归档当前计划且存在未归档继任者：同一事务内切换 active 并更新项目指针；
/// - 归档当前计划且没有未归档继任者：返回 `Conflict`，不允许把项目变成「无 active 计划」；
/// - 恢复归档计划：只清 `archived`，不自动激活（激活仍需显式调用 `activate_plan`）。
pub fn archive_plan_tx(conn: &Connection, plan_id: &str, archived: bool) -> AppResult<()> {
    let plan = load_plan_row(conn, plan_id)?;
    let now = now_iso();
    if !archived {
        conn.execute(
            "UPDATE planning_projects SET archived = 0, updated_at = ?2, revision = revision + 1 WHERE id = ?1 AND archived = 1",
            params![plan_id, now],
        )?;
        return Ok(());
    }
    if plan.archived {
        return Ok(());
    }
    let project_id = plan
        .project_id
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_string);
    let Some(project_id) = project_id else {
        // 尚无项目根的遗留计划：直接归档，补链在下次写入时完成。
        conn.execute(
            "UPDATE planning_projects SET archived = 1, updated_at = ?2, revision = revision + 1 WHERE id = ?1",
            params![plan_id, now],
        )?;
        return Ok(());
    };
    if !plan.is_active {
        conn.execute(
            "UPDATE planning_projects SET archived = 1, updated_at = ?2, revision = revision + 1 WHERE id = ?1",
            params![plan_id, now],
        )?;
        conn.execute(
            "UPDATE workspace_projects SET updated_at = ?2 WHERE id = ?1",
            params![project_id, now],
        )?;
        return Ok(());
    }

    // 归档当前计划：必须存在同项目、未归档的继任者。
    let successor: Option<String> = conn
        .query_row(
            &format!(
                "SELECT id FROM planning_projects
                 WHERE ({OWNED_PLANS_WHERE}) AND id <> ?2 AND archived = 0
                 ORDER BY sort_order, updated_at DESC, id ASC LIMIT 1"
            ),
            params![project_id, plan_id],
            |r| r.get(0),
        )
        .optional()?;
    let Some(next) = successor else {
        return Err(AppError::Conflict(
            "当前计划没有未归档的继任计划，已拒绝归档；请先新建或恢复一个计划".into(),
        ));
    };
    // 唯一索引要求同一项目最多一个 is_active=1：先清当前计划，再置继任。
    conn.execute(
        "UPDATE planning_projects SET is_active = 0 WHERE id = ?1",
        params![plan_id],
    )?;
    conn.execute(
        "UPDATE planning_projects SET is_active = 1, updated_at = ?2, revision = revision + 1 WHERE id = ?1",
        params![next, now],
    )?;
    conn.execute(
        "UPDATE workspace_projects SET active_plan_id = ?2, updated_at = ?3, revision = revision + 1 WHERE id = ?1",
        params![project_id, next, now],
    )?;
    conn.execute(
        "UPDATE planning_projects SET archived = 1, updated_at = ?2, revision = revision + 1 WHERE id = ?1",
        params![plan_id, now],
    )?;
    Ok(())
}

pub fn archive_plan(db: &Db, plan_id: &str, archived: bool) -> AppResult<()> {
    db.with_transaction(|conn| archive_plan_tx(conn, plan_id, archived))
}

/// 新建计划容器；`make_active=true` 时在同一事务切换 active 计划。
pub fn create_project_plan(db: &Db, input: CreatePlanInput) -> AppResult<String> {
    db.with_transaction(|conn| create_project_plan_tx(conn, input))
}

pub fn create_project_plan_tx(conn: &Connection, input: CreatePlanInput) -> AppResult<String> {
    let project_id = input.project_id.trim().to_string();
    if project_id.is_empty() {
        return Err(AppError::Validation("项目 ID 不能为空".into()));
    }
    let (project_name, project_description, project_target): (String, String, Option<String>) =
        conn.query_row(
            "SELECT name, description, target_date FROM workspace_projects WHERE id = ?1",
            params![project_id],
            |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)),
        )
        .optional()?
        .ok_or_else(|| AppError::NotFound(format!("工作空间项目不存在: {project_id}")))?;
    // 名称契约（v87）：项目名称是唯一事实来源，计划名称只是镜像。
    // 允许省略（默认取项目名），但拒绝独立命名——否则项目重命名时
    // 要么覆盖用户自定义名称，要么让两处名称长期互相矛盾。
    let name = match input.name {
        Some(value) => {
            let value = clean_text(&value, "计划名称", MAX_NAME, false)?;
            if value != project_name {
                return Err(AppError::Validation(
                    "计划名称跟随项目名称，不支持单独命名；请先修改项目名称".into(),
                ));
            }
            value
        }
        None => project_name,
    };
    let description = match input.description {
        Some(value) => clean_text(&value, "计划描述", MAX_DESCRIPTION, true)?,
        None => project_description,
    };
    let target_date = match input.target_date {
        Some(value) => clean_date(Some(value), "目标日期")?,
        None => project_target,
    };
    let status = clean_enum(
        input.status.as_deref().unwrap_or("planning"),
        "计划状态",
        PLAN_STATUSES,
    )?;
    let template_id = input
        .template_id
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty())
        .unwrap_or_default();
    let now = now_iso();
    let plan_id = uuid::Uuid::new_v4().to_string();
    let sort_order: i64 = conn.query_row(
        "SELECT COALESCE(MAX(sort_order), -1) + 1 FROM planning_projects",
        [],
        |r| r.get(0),
    )?;
    conn.execute(
        "INSERT INTO planning_projects
         (id, name, description, status, archived, target_date, sort_order,
          created_at, updated_at, revision, workspace_project_id, template_id, is_active)
         VALUES (?1, ?2, ?3, ?4, 0, ?5, ?6, ?7, ?7, 1, ?8, ?9, 0)",
        params![
            plan_id,
            name,
            description,
            status,
            target_date,
            sort_order,
            now,
            project_id,
            template_id
        ],
    )?;
    if input.make_active {
        activate_plan_tx(conn, &plan_id)?;
    }
    Ok(plan_id)
}

/// 删除单个计划：最后一个计划受保护；删除 active 计划时在同一事务内选继任计划。
/// 项目根永不由本函数删除。
///
/// 弱引用处置（同一事务，不静默丢业务数据）：
/// - `task_plan_links`：删除该计划的阶段/里程碑关联，但先把任务补登到
///   `workspace_task_links`，保证任务作为项目级实体继续存在；
/// - `plan_dependencies`：删除指向被删阶段的依赖（依赖本身没有独立业务含义）；
/// - `project_capability_requirements.phase_id` / `project_deliverables.phase_id`：
///   **清空阶段归属、保留实体**。交付物与能力需求是项目级业务数据，
///   不因计划删除而消失；需要继续挂阶段的，由用户在继任计划中重新指定；
/// - `plan_versions`：保留为历史快照（只读历史，不随计划删除）。
pub fn delete_plan_tx(conn: &Connection, plan_id: &str) -> AppResult<()> {
    let plan = load_plan_row(conn, plan_id)?;
    let project_id = plan
        .project_id
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_string);
    let now = now_iso();
    if let Some(project_id) = project_id.as_deref() {
        let total: i64 = conn.query_row(
            &format!("SELECT COUNT(*) FROM planning_projects WHERE {OWNED_PLANS_WHERE}"),
            params![project_id],
            |r| r.get(0),
        )?;
        if total <= 1 {
            return Err(AppError::Conflict(
                "这是项目最后一个计划，已拒绝删除；如需删除整个项目，请在项目工作空间执行".into(),
            ));
        }
        if plan.is_active {
            // 继任者只能从未归档计划中选择；没有合法继任者则拒绝删除。
            let successor: Option<String> = conn
                .query_row(
                    &format!(
                        "SELECT id FROM planning_projects
                         WHERE ({OWNED_PLANS_WHERE}) AND id <> ?2 AND archived = 0
                         ORDER BY sort_order, updated_at DESC, id ASC LIMIT 1"
                    ),
                    params![project_id, plan_id],
                    |r| r.get(0),
                )
                .optional()?;
            let Some(next) = successor else {
                return Err(AppError::Conflict(
                    "当前计划没有未归档的继任计划，已拒绝删除；请先新建或恢复一个计划".into(),
                ));
            };
            // 唯一索引要求同一项目最多一个 is_active=1：先清当前计划，再置继任。
            conn.execute(
                "UPDATE planning_projects SET is_active = 0 WHERE id = ?1",
                params![plan_id],
            )?;
            conn.execute(
                "UPDATE planning_projects SET is_active = 1, updated_at = ?2, revision = revision + 1 WHERE id = ?1",
                params![next, now],
            )?;
            conn.execute(
                "UPDATE workspace_projects SET active_plan_id = ?2, updated_at = ?3, revision = revision + 1 WHERE id = ?1",
                params![project_id, next, now],
            )?;
        }
    }

    // ── 计划级弱引用清理（先收集 ID，再按 ID 清理）────────────────────
    let phase_ids: Vec<String> = {
        let mut stmt = conn.prepare(
            "SELECT id FROM planning_milestones WHERE project_id = ?1 AND kind = 'phase'",
        )?;
        let rows = stmt.query_map(params![plan_id], |r| r.get::<_, String>(0))?;
        rows.collect::<Result<Vec<_>, _>>()
            .map_err(AppError::from)?
    };
    let milestone_ids: Vec<String> = {
        let mut stmt = conn.prepare(
            "SELECT id FROM planning_milestones WHERE project_id = ?1 AND kind = 'milestone'",
        )?;
        let rows = stmt.query_map(params![plan_id], |r| r.get::<_, String>(0))?;
        rows.collect::<Result<Vec<_>, _>>()
            .map_err(AppError::from)?
    };
    let mut preserved_tasks = 0usize;
    let mut removed_task_links = 0usize;
    let mut removed_dependencies = 0usize;
    let mut detached_capabilities = 0usize;
    let mut detached_deliverables = 0usize;
    if let Some(project_id) = project_id.as_deref() {
        // 任务必须继续存在：先把仅靠计划关联的任务补登到项目级关联。
        for phase_id in &phase_ids {
            preserved_tasks += conn.execute(
                "INSERT OR IGNORE INTO workspace_task_links (project_id, task_id, created_at)
                 SELECT ?1, l.task_id, ?3 FROM task_plan_links l
                  WHERE l.project_id = ?1 AND l.phase_id = ?2",
                params![project_id, phase_id, now],
            )?;
        }
        for milestone_id in &milestone_ids {
            preserved_tasks += conn.execute(
                "INSERT OR IGNORE INTO workspace_task_links (project_id, task_id, created_at)
                 SELECT ?1, l.task_id, ?3 FROM task_plan_links l
                  WHERE l.project_id = ?1 AND l.milestone_id = ?2",
                params![project_id, milestone_id, now],
            )?;
        }
        // 计划级任务关联整体删除：phase_id / milestone_id 属于被删计划的行。
        for phase_id in &phase_ids {
            removed_task_links += conn.execute(
                "DELETE FROM task_plan_links WHERE project_id = ?1 AND phase_id = ?2",
                params![project_id, phase_id],
            )?;
        }
        for milestone_id in &milestone_ids {
            removed_task_links += conn.execute(
                "DELETE FROM task_plan_links WHERE project_id = ?1 AND milestone_id = ?2",
                params![project_id, milestone_id],
            )?;
        }
        for phase_id in &phase_ids {
            removed_dependencies += conn.execute(
                "DELETE FROM plan_dependencies
                  WHERE project_id = ?1 AND (phase_id = ?2 OR depends_on_phase_id = ?2)",
                params![project_id, phase_id],
            )?;
        }
        // 能力需求与交付物：清空阶段归属，保留实体（项目级业务数据）。
        for phase_id in &phase_ids {
            detached_capabilities += conn.execute(
                "UPDATE project_capability_requirements SET phase_id = NULL, updated_at = ?3
                  WHERE project_id = ?1 AND phase_id = ?2",
                params![project_id, phase_id, now],
            )?;
            detached_deliverables += conn.execute(
                "UPDATE project_deliverables SET phase_id = NULL, updated_at = ?3
                  WHERE project_id = ?1 AND phase_id = ?2",
                params![project_id, phase_id, now],
            )?;
        }
        // 兜底：清理指向「已不属于本项目任何计划」的阶段 ID（历史脏数据）。
        // 只清能力/交付物的阶段归属；任务关联不动其他计划的行。
        conn.execute(
            "UPDATE project_capability_requirements SET phase_id = NULL, updated_at = ?2
              WHERE project_id = ?1 AND phase_id IS NOT NULL
                AND phase_id NOT IN (SELECT id FROM planning_milestones
                                      WHERE project_id IN (SELECT id FROM planning_projects
                                                            WHERE workspace_project_id = ?1))",
            params![project_id, now],
        )?;
        conn.execute(
            "UPDATE project_deliverables SET phase_id = NULL, updated_at = ?2
              WHERE project_id = ?1 AND phase_id IS NOT NULL
                AND phase_id NOT IN (SELECT id FROM planning_milestones
                                      WHERE project_id IN (SELECT id FROM planning_projects
                                                            WHERE workspace_project_id = ?1))",
            params![project_id, now],
        )?;
    }

    conn.execute(
        "DELETE FROM planning_projects WHERE id = ?1",
        params![plan_id],
    )?;
    if let Some(project_id) = project_id {
        conn.execute(
            "INSERT INTO project_events
             (id, project_id, kind, actor, summary, payload_json, created_at)
             VALUES (?1, ?2, 'plan_deleted', 'user', ?3, ?4, ?5)",
            params![
                uuid::Uuid::new_v4().to_string(),
                project_id,
                format!("删除计划「{}」并清理计划级关联", plan.name),
                serde_json::json!({
                    "planId": plan_id,
                    "phases": phase_ids.len(),
                    "milestones": milestone_ids.len(),
                    "tasksPreserved": preserved_tasks,
                    "taskLinksRemoved": removed_task_links,
                    "dependenciesRemoved": removed_dependencies,
                    "capabilitiesDetached": detached_capabilities,
                    "deliverablesDetached": detached_deliverables,
                })
                .to_string(),
                now
            ],
        )?;
        conn.execute(
            "UPDATE workspace_projects SET updated_at = ?2 WHERE id = ?1",
            params![project_id, now],
        )?;
    }
    Ok(())
}

pub fn delete_plan(db: &Db, plan_id: &str) -> AppResult<()> {
    db.with_transaction(|conn| delete_plan_tx(conn, plan_id))
}
