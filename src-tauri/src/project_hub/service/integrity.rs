//! 项目完整性校验。

use super::*;

// ── 完整性校验 ──────────────────────────────────────────────────────

pub fn validate_project_integrity(db: &Db, project_id: &str) -> AppResult<ProjectIntegrityReport> {
    let project_id = project_id.trim();
    if project_id.is_empty() {
        return Err(AppError::Validation("项目 ID 不能为空".into()));
    }
    db.with_read(|conn| integrity_in_conn(conn, project_id))
}

pub fn integrity_in_conn(conn: &Connection, project_id: &str) -> AppResult<ProjectIntegrityReport> {
    let active_plan_id: Option<String> = conn
        .query_row(
            "SELECT active_plan_id FROM workspace_projects WHERE id = ?1",
            params![project_id],
            |r| r.get(0),
        )
        .optional()?
        .ok_or_else(|| AppError::NotFound(format!("工作空间项目不存在: {project_id}")))?;

    let mut stmt = conn.prepare(&format!(
        "SELECT id, is_active, workspace_project_id, archived FROM planning_projects WHERE {OWNED_PLANS_WHERE}"
    ))?;
    let rows = stmt.query_map(params![project_id], |r| {
        Ok((
            r.get::<_, String>(0)?,
            r.get::<_, i64>(1)? != 0,
            r.get::<_, Option<String>>(2)?.unwrap_or_default(),
            r.get::<_, i64>(3)? != 0,
        ))
    })?;
    let mut blocking = Vec::new();
    let mut warnings = Vec::new();
    let mut plan_count = 0i64;
    let mut archived_plan_count = 0i64;
    let mut active_ids = Vec::new();
    let mut archived_active_ids = Vec::new();
    let mut archived_ids = Vec::new();
    for row in rows {
        let (id, is_active, linked, archived) = row?;
        plan_count += 1;
        if archived {
            archived_plan_count += 1;
            archived_ids.push(id.clone());
        }
        if is_active {
            active_ids.push(id.clone());
            if archived {
                archived_active_ids.push(id.clone());
            }
        }
        if linked.trim().is_empty() {
            warnings.push(format!(
                "计划 {id} 缺少 workspace_project_id，将在下次写入时自动补链"
            ));
        }
    }
    if plan_count == 0 {
        blocking.push("项目没有任何计划（应有一个 active 计划）".to_string());
    } else {
        if active_ids.is_empty() {
            blocking.push("项目没有 active 计划".to_string());
        }
        if active_ids.len() > 1 {
            blocking.push(format!("同一项目存在 {} 个 active 计划", active_ids.len()));
        }
        if !archived_active_ids.is_empty() {
            blocking.push(format!(
                "active 计划 {} 处于 archived 状态",
                archived_active_ids.join(", ")
            ));
        }
        if archived_plan_count == plan_count {
            blocking.push("项目全部计划均已归档，没有可用计划".to_string());
        }
        match active_plan_id.as_deref() {
            None => blocking.push("项目 active_plan_id 为空".to_string()),
            Some(pointer) if !active_ids.iter().any(|id| id == pointer) => {
                blocking.push("active_plan_id 未指向本项目的 active 计划".to_string())
            }
            Some(pointer) if archived_ids.iter().any(|id| id == pointer) => {
                blocking.push("active_plan_id 指向已归档计划".to_string())
            }
            _ => {}
        }
    }

    let linked_task_count: i64 = conn.query_row(
        "SELECT COUNT(*) FROM (
           SELECT task_id FROM workspace_task_links WHERE project_id = ?1
           UNION SELECT task_id FROM task_plan_links WHERE project_id = ?1
         )",
        params![project_id],
        |r| r.get(0),
    )?;
    let dangling_tasks: i64 = conn.query_row(
        "SELECT COUNT(*) FROM (
           SELECT task_id FROM workspace_task_links WHERE project_id = ?1
           UNION SELECT task_id FROM task_plan_links WHERE project_id = ?1
         ) l WHERE NOT EXISTS (SELECT 1 FROM tasks t WHERE t.id = l.task_id)",
        params![project_id],
        |r| r.get(0),
    )?;
    if dangling_tasks > 0 {
        warnings.push(format!("{dangling_tasks} 条任务关联指向不存在的任务"));
    }
    let linked_knowledge_count: i64 = conn.query_row(
        "SELECT COUNT(*) FROM knowledge_bases WHERE project_id = ?1 OR workspace_id = ?1",
        params![project_id],
        |r| r.get(0),
    )?;
    let linked_skill_count: i64 = conn.query_row(
        "SELECT COUNT(*) FROM capability_skills WHERE project_id = ?1",
        params![project_id],
        |r| r.get(0),
    )?;
    let capability_requirement_count: i64 = conn.query_row(
        "SELECT COUNT(*) FROM project_capability_requirements WHERE project_id = ?1",
        params![project_id],
        |r| r.get(0),
    )?;
    let deliverable_count: i64 = conn.query_row(
        "SELECT COUNT(*) FROM project_deliverables WHERE project_id = ?1",
        params![project_id],
        |r| r.get(0),
    )?;

    // ── 计划级弱引用完整性（v87）─────────────────────────────────────
    // 口径：
    // - 跨项目引用是 blocking：它意味着数据归属被写错（安全/一致性风险）；
    // - 指向不存在或非当前计划的引用是 warning：任务/交付物实体仍在，
    //   只是阶段归属需要重新指定，不应当阻塞项目读取。
    let active_plan = active_plan_id.clone().unwrap_or_default();
    let task_phase_outside: i64 = conn.query_row(
        "SELECT COUNT(*) FROM task_plan_links l
          WHERE l.project_id = ?1 AND l.phase_id <> ''
            AND NOT EXISTS (SELECT 1 FROM planning_milestones m
                             WHERE m.id = l.phase_id AND m.project_id = ?2)",
        params![project_id, active_plan],
        |r| r.get(0),
    )?;
    if task_phase_outside > 0 {
        warnings.push(format!(
            "{task_phase_outside} 条任务阶段关联不属于当前计划，将按「未分阶段」展示"
        ));
    }
    let task_milestone_outside: i64 = conn.query_row(
        "SELECT COUNT(*) FROM task_plan_links l
          WHERE l.project_id = ?1 AND l.milestone_id <> ''
            AND NOT EXISTS (SELECT 1 FROM planning_milestones m
                             WHERE m.id = l.milestone_id AND m.project_id = ?2)",
        params![project_id, active_plan],
        |r| r.get(0),
    )?;
    if task_milestone_outside > 0 {
        warnings.push(format!(
            "{task_milestone_outside} 条任务里程碑关联不属于当前计划，将按「未归属」展示"
        ));
    }
    let cross_project_task_refs: i64 = conn.query_row(
        "SELECT COUNT(*) FROM task_plan_links l
           JOIN planning_milestones m ON m.id = l.phase_id
           JOIN planning_projects p ON p.id = m.project_id
          WHERE l.project_id = ?1 AND COALESCE(p.workspace_project_id, '') <> ?1",
        params![project_id],
        |r| r.get(0),
    )?;
    if cross_project_task_refs > 0 {
        blocking.push(format!(
            "{cross_project_task_refs} 条任务阶段关联指向其他项目的阶段"
        ));
    }
    let capability_cross_project: i64 = conn.query_row(
        "SELECT COUNT(*) FROM project_capability_requirements r
           JOIN planning_milestones m ON m.id = r.phase_id
           JOIN planning_projects p ON p.id = m.project_id
          WHERE r.project_id = ?1 AND COALESCE(p.workspace_project_id, '') <> ?1",
        params![project_id],
        |r| r.get(0),
    )?;
    if capability_cross_project > 0 {
        blocking.push(format!(
            "{capability_cross_project} 条能力需求阶段关联指向其他项目的阶段"
        ));
    }
    let deliverable_cross_project: i64 = conn.query_row(
        "SELECT COUNT(*) FROM project_deliverables d
           JOIN planning_milestones m ON m.id = d.phase_id
           JOIN planning_projects p ON p.id = m.project_id
          WHERE d.project_id = ?1 AND COALESCE(p.workspace_project_id, '') <> ?1",
        params![project_id],
        |r| r.get(0),
    )?;
    if deliverable_cross_project > 0 {
        blocking.push(format!(
            "{deliverable_cross_project} 条交付物阶段关联指向其他项目的阶段"
        ));
    }
    let dangling_capability_phases: i64 = conn.query_row(
        "SELECT COUNT(*) FROM project_capability_requirements r
          WHERE r.project_id = ?1 AND r.phase_id IS NOT NULL AND r.phase_id <> ''
            AND NOT EXISTS (SELECT 1 FROM planning_milestones m WHERE m.id = r.phase_id)",
        params![project_id],
        |r| r.get(0),
    )?;
    if dangling_capability_phases > 0 {
        warnings.push(format!(
            "{dangling_capability_phases} 条能力需求的阶段已不存在（保留实体，阶段归属待重新指定）"
        ));
    }
    let dangling_deliverable_phases: i64 = conn.query_row(
        "SELECT COUNT(*) FROM project_deliverables d
          WHERE d.project_id = ?1 AND d.phase_id IS NOT NULL AND d.phase_id <> ''
            AND NOT EXISTS (SELECT 1 FROM planning_milestones m WHERE m.id = d.phase_id)",
        params![project_id],
        |r| r.get(0),
    )?;
    if dangling_deliverable_phases > 0 {
        warnings.push(format!(
            "{dangling_deliverable_phases} 条交付物的阶段已不存在（保留实体，阶段归属待重新指定）"
        ));
    }
    let dangling_dependencies: i64 = conn.query_row(
        "SELECT COUNT(*) FROM plan_dependencies d
          WHERE d.project_id = ?1
            AND (NOT EXISTS (SELECT 1 FROM planning_milestones m WHERE m.id = d.phase_id)
              OR NOT EXISTS (SELECT 1 FROM planning_milestones m WHERE m.id = d.depends_on_phase_id))",
        params![project_id],
        |r| r.get(0),
    )?;
    if dangling_dependencies > 0 {
        warnings.push(format!(
            "{dangling_dependencies} 条计划阶段依赖指向已不存在的阶段"
        ));
    }
    let version_project_mismatch: i64 = conn.query_row(
        "SELECT COUNT(*) FROM plan_versions v
          WHERE v.project_id <> ?1
            AND v.plan_id IN (SELECT id FROM planning_projects WHERE workspace_project_id = ?1)",
        params![project_id],
        |r| r.get(0),
    )?;
    if version_project_mismatch > 0 {
        blocking.push(format!(
            "{version_project_mismatch} 条计划版本的项目归属与计划不一致"
        ));
    }
    let version_missing_plan: i64 = conn.query_row(
        "SELECT COUNT(*) FROM plan_versions v
          WHERE v.project_id = ?1
            AND NOT EXISTS (SELECT 1 FROM planning_projects p WHERE p.id = v.plan_id)",
        params![project_id],
        |r| r.get(0),
    )?;
    if version_missing_plan > 0 {
        warnings.push(format!(
            "{version_missing_plan} 条计划版本属于已删除计划（保留为历史快照）"
        ));
    }

    Ok(ProjectIntegrityReport {
        project_id: project_id.to_string(),
        plan_count,
        active_plan_count: active_ids.len() as i64,
        linked_task_count,
        linked_knowledge_count,
        linked_skill_count,
        capability_requirement_count,
        deliverable_count,
        ok: blocking.is_empty(),
        blocking,
        warnings,
    })
}
