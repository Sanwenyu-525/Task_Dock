//! 快照读取与风险派生。

use super::*;

// ── 读模型实现 ──────────────────────────────────────────────────────

pub fn row_to_summary(row: &rusqlite::Row<'_>) -> rusqlite::Result<ProjectSummary> {
    Ok(ProjectSummary {
        id: row.get(0)?,
        name: row.get(1)?,
        kind: row.get(2)?,
        status: row.get(3)?,
        description: row.get(4)?,
        goal: row.get(5)?,
        target_date: row.get(6)?,
        active_plan_id: row.get(7)?,
        created_at: row.get(8)?,
        updated_at: row.get(9)?,
        revision: row.get(10)?,
        phase_count: row.get(11)?,
        task_count: row.get(12)?,
        completed_task_count: row.get(13)?,
        capability_count: row.get(14)?,
        capability_gap_count: row.get(15)?,
        deliverable_count: row.get(16)?,
    })
}

pub fn summary_sql() -> &'static str {
    "SELECT p.id, p.name, p.kind, p.status, p.description, p.goal, p.target_date,
            p.active_plan_id, p.created_at, p.updated_at, p.revision,
            (SELECT COUNT(*) FROM planning_milestones m
              WHERE m.project_id = p.active_plan_id AND m.kind = 'phase') AS phase_count,
            (SELECT COUNT(*) FROM tasks t WHERE t.id IN (
                SELECT task_id FROM task_plan_links WHERE project_id = p.id
                UNION SELECT task_id FROM workspace_task_links WHERE project_id = p.id
             )) AS task_count,
            (SELECT COUNT(*) FROM tasks t WHERE t.status = 'completed' AND t.id IN (
                SELECT task_id FROM task_plan_links WHERE project_id = p.id
                UNION SELECT task_id FROM workspace_task_links WHERE project_id = p.id
             )) AS completed_task_count,
            (SELECT COUNT(*) FROM project_capability_requirements r
              WHERE r.project_id = p.id) AS capability_count,
            (SELECT COUNT(*) FROM project_capability_requirements r
              WHERE r.project_id = p.id
                AND r.assessment_level IN ('expert', 'proficient', 'basic', 'learning', 'none')
                AND r.target_level IN ('expert', 'proficient', 'basic', 'learning', 'none')
                AND (CASE r.assessment_level
                       WHEN 'expert' THEN 5 WHEN 'proficient' THEN 4 WHEN 'basic' THEN 3
                       WHEN 'learning' THEN 2 ELSE 1 END)
                  < (CASE r.target_level
                       WHEN 'expert' THEN 5 WHEN 'proficient' THEN 4 WHEN 'basic' THEN 3
                       WHEN 'learning' THEN 2 ELSE 1 END)) AS capability_gap_count,
            (SELECT COUNT(*) FROM project_deliverables d WHERE d.project_id = p.id) AS deliverable_count
       FROM workspace_projects p"
}

pub fn get_snapshot(db: &Db, project_id: &str) -> AppResult<ProjectHubSnapshot> {
    let project_id = project_id.trim();
    if project_id.is_empty() {
        return Err(AppError::Validation("项目 ID 不能为空".into()));
    }
    db.with_read(|conn| load_snapshot(conn, project_id))
}

pub fn load_snapshot(conn: &Connection, project_id: &str) -> AppResult<ProjectHubSnapshot> {
    let project = conn
        .query_row(
            &format!("{} WHERE p.id = ?1", summary_sql()),
            params![project_id],
            row_to_summary,
        )
        .optional()?
        .ok_or_else(|| AppError::NotFound("项目不存在或已删除".into()))?;

    let plan_id: Option<String> = conn
        .query_row(
            "SELECT id FROM planning_projects
             WHERE workspace_project_id = ?1 AND is_active = 1 AND archived = 0
             ORDER BY updated_at DESC LIMIT 1",
            params![project_id],
            |r| r.get(0),
        )
        .optional()?;

    let goals = load_goals(conn, project_id)?;
    let active_plan_goal_ids = match plan_id.as_deref() {
        Some(id) => load_plan_goal_ids(conn, project_id, id)?,
        None => Vec::new(),
    };
    let phases = load_phases(conn, project_id, plan_id.as_deref())?;
    let milestones = load_milestones(conn, plan_id.as_deref())?;
    let features = load_features(conn, plan_id.as_deref())?;
    let capabilities = load_capabilities(conn, project_id)?;
    let tasks = load_tasks(conn, project_id, plan_id.as_deref())?;
    let deliverables = load_deliverables(conn, project_id)?;
    let events = load_events(conn, project_id)?;
    let risks = derive_risks(&project, &phases, &capabilities, &tasks);

    Ok(ProjectHubSnapshot {
        project,
        plan_id,
        active_plan_goal_ids,
        goals,
        phases,
        milestones,
        features,
        capabilities,
        tasks,
        deliverables,
        events,
        risks,
    })
}

pub fn load_features(conn: &Connection, plan_id: Option<&str>) -> AppResult<Vec<ProjectFeature>> {
    let Some(plan_id) = plan_id else {
        return Ok(Vec::new());
    };
    let mut stmt = conn.prepare(
        "SELECT id, title, description, status, priority, milestone_id, acceptance_criteria,
                target_date, sort_order
         FROM planning_features
         WHERE project_id = ?1
         ORDER BY sort_order, created_at",
    )?;
    let rows = stmt.query_map(params![plan_id], |r| {
        Ok(ProjectFeature {
            id: r.get(0)?,
            title: r.get(1)?,
            description: r.get(2)?,
            status: r.get(3)?,
            priority: r.get(4)?,
            milestone_id: r.get(5)?,
            acceptance_criteria: r.get(6)?,
            target_date: r.get(7)?,
            sort_order: r.get(8)?,
        })
    })?;
    rows.collect::<Result<Vec<_>, _>>().map_err(AppError::from)
}

pub fn load_goals(conn: &Connection, project_id: &str) -> AppResult<Vec<ProjectGoal>> {
    // 目标行统一经 `load_goal_row` 读取：v164 的优先级/日期/当前值/阶段关联与
    // 需求·事项弱引用只在那一处映射，快照不维护第二份列清单。
    let mut stmt = conn.prepare(
        "SELECT id FROM project_goals WHERE project_id = ?1 ORDER BY sort_order, created_at",
    )?;
    let ids = stmt
        .query_map(params![project_id], |r| r.get::<_, String>(0))?
        .collect::<Result<Vec<_>, _>>()?;
    let mut goals = Vec::with_capacity(ids.len());
    for id in ids {
        if let Some(goal) = load_goal_row(conn, &id)? {
            goals.push(goal);
        }
    }
    Ok(goals)
}

pub fn load_phases(
    conn: &Connection,
    project_id: &str,
    plan_id: Option<&str>,
) -> AppResult<Vec<ProjectPhase>> {
    let Some(plan_id) = plan_id else {
        return Ok(Vec::new());
    };
    let mut stmt = conn.prepare(
        "SELECT m.id, m.name, m.description, m.target_date, m.start_date, m.sort_order,
                (SELECT COUNT(*) FROM task_plan_links l WHERE l.project_id = ?1 AND l.phase_id = m.id),
                (SELECT COUNT(*) FROM task_plan_links l JOIN tasks t ON t.id = l.task_id
                  WHERE l.project_id = ?1 AND l.phase_id = m.id AND t.status = 'completed'),
                (SELECT COUNT(*) FROM planning_features f WHERE f.project_id = ?2 AND f.milestone_id = m.id),
                (SELECT COUNT(*) FROM planning_features f WHERE f.project_id = ?2 AND f.milestone_id = m.id
                  AND f.status = 'completed'),
                m.revision
         FROM planning_milestones m
         WHERE m.project_id = ?2 AND m.kind = 'phase'
         ORDER BY m.sort_order, m.created_at",
    )?;
    let rows = stmt.query_map(params![project_id, plan_id], |r| {
        Ok(ProjectPhase {
            id: r.get(0)?,
            name: r.get(1)?,
            description: r.get(2)?,
            target_date: r.get(3)?,
            start_date: r.get(4)?,
            sort_order: r.get(5)?,
            task_count: r.get(6)?,
            completed_task_count: r.get(7)?,
            feature_count: r.get(8)?,
            completed_feature_count: r.get(9)?,
            revision: r.get(10)?,
        })
    })?;
    rows.collect::<Result<Vec<_>, _>>().map_err(AppError::from)
}

pub fn load_milestones(
    conn: &Connection,
    plan_id: Option<&str>,
) -> AppResult<Vec<ProjectMilestone>> {
    let Some(plan_id) = plan_id else {
        return Ok(Vec::new());
    };
    let mut stmt = conn.prepare(
        "SELECT id, name, description, target_date, phase_id, sort_order,
                (SELECT COUNT(*) FROM planning_features f WHERE f.project_id = ?1 AND f.milestone_id = m.id),
                (SELECT COUNT(*) FROM planning_features f WHERE f.project_id = ?1 AND f.milestone_id = m.id
                  AND f.status = 'completed'),
                m.revision
         FROM planning_milestones m
         WHERE project_id = ?1 AND kind = 'milestone'
         ORDER BY sort_order, created_at",
    )?;
    let rows = stmt.query_map(params![plan_id], |r| {
        Ok(ProjectMilestone {
            id: r.get(0)?,
            name: r.get(1)?,
            description: r.get(2)?,
            target_date: r.get(3)?,
            phase_id: r.get(4)?,
            sort_order: r.get(5)?,
            feature_count: r.get(6)?,
            completed_feature_count: r.get(7)?,
            revision: r.get(8)?,
        })
    })?;
    rows.collect::<Result<Vec<_>, _>>().map_err(AppError::from)
}

pub fn load_capabilities(
    conn: &Connection,
    project_id: &str,
) -> AppResult<Vec<ProjectCapabilityRequirement>> {
    let mut stmt = conn.prepare(
        "SELECT r.id, c.id, c.name, c.category, c.description, c.mastery,
                r.necessity, r.target_level, r.assessment_level, r.status, r.impact,
                r.alternative, r.phase_id,
                (SELECT COUNT(*) FROM capability_resource_links l
                  WHERE l.capability_id = c.id
                    AND (l.project_id = r.project_id OR l.scope = 'global')),
                (SELECT COUNT(*) FROM capability_resource_links l
                  WHERE l.capability_id = c.id AND l.availability = 'available'
                    AND (l.project_id = r.project_id OR l.scope = 'global')),
                (SELECT COUNT(*) FROM capability_resource_links l
                  WHERE l.capability_id = c.id AND l.last_checked_at IS NOT NULL
                    AND (l.project_id = r.project_id OR l.scope = 'global')),
                r.revision
         FROM project_capability_requirements r
         JOIN project_capabilities c ON c.id = r.capability_id
         WHERE r.project_id = ?1
         ORDER BY CASE r.necessity WHEN 'required' THEN 0 WHEN 'recommended' THEN 1 ELSE 2 END,
                  r.sort_order, c.name",
    )?;
    let rows = stmt.query_map(params![project_id], |r| {
        Ok(ProjectCapabilityRequirement {
            id: r.get(0)?,
            capability_id: r.get(1)?,
            name: r.get(2)?,
            category: r.get(3)?,
            description: r.get(4)?,
            mastery: r.get(5)?,
            necessity: r.get(6)?,
            target_level: r.get(7)?,
            assessment_level: r.get(8)?,
            status: r.get(9)?,
            impact: r.get(10)?,
            alternative: r.get(11)?,
            phase_id: r.get(12)?,
            resource_count: r.get(13)?,
            available_resource_count: r.get(14)?,
            verified_resource_count: r.get(15)?,
            revision: r.get(16)?,
            capability_reused: false,
        })
    })?;
    rows.collect::<Result<Vec<_>, _>>().map_err(AppError::from)
}

pub fn load_tasks(
    conn: &Connection,
    project_id: &str,
    plan_id: Option<&str>,
) -> AppResult<Vec<ProjectTaskItem>> {
    // 阶段/里程碑归属必须与**当前 active 计划**一致：
    // 多计划共用项目根时，任务行可以来自旧计划（项目级实体保留），
    // 但阶段/里程碑只有在属于 active 计划时才展示，绝不串到别的计划。
    let active_plan = plan_id.unwrap_or("");
    let mut stmt = conn.prepare(
        "SELECT t.id, t.title, t.status, t.priority, t.due_at, t.completed_at,
                (SELECT l.phase_id FROM task_plan_links l
                  WHERE l.project_id = ?1 AND l.task_id = t.id AND l.phase_id <> ''
                    AND l.phase_id IN (SELECT id FROM planning_milestones
                                        WHERE project_id = ?2 AND kind = 'phase')
                  LIMIT 1),
                (SELECT l.milestone_id FROM task_plan_links l
                  WHERE l.project_id = ?1 AND l.task_id = t.id AND l.milestone_id <> ''
                    AND l.milestone_id IN (SELECT id FROM planning_milestones
                                            WHERE project_id = ?2 AND kind = 'milestone')
                  LIMIT 1)
         FROM tasks t
         WHERE t.id IN (SELECT task_id FROM task_plan_links WHERE project_id = ?1)
            OR t.id IN (SELECT task_id FROM workspace_task_links WHERE project_id = ?1)
         ORDER BY CASE t.status WHEN 'pending' THEN 0 ELSE 1 END, t.due_at, t.created_at",
    )?;
    let rows = stmt.query_map(params![project_id, active_plan], |r| {
        Ok(ProjectTaskItem {
            id: r.get(0)?,
            title: r.get(1)?,
            status: r.get(2)?,
            priority: r.get(3)?,
            due_at: r.get(4)?,
            completed_at: r.get(5)?,
            phase_id: r.get(6)?,
            milestone_id: r.get(7)?,
        })
    })?;
    rows.collect::<Result<Vec<_>, _>>().map_err(AppError::from)
}

pub fn load_deliverables(
    conn: &Connection,
    project_id: &str,
) -> AppResult<Vec<ProjectDeliverable>> {
    let mut stmt = conn.prepare(
        "SELECT id, title, kind, status, phase_id, target_path, external_url, evidence,
                produced_at, accepted_at, submitted_at, review_note, reject_reason,
                rejected_at, revision
         FROM project_deliverables
         WHERE project_id = ?1
         ORDER BY sort_order, created_at",
    )?;
    let rows = stmt.query_map(params![project_id], |r| {
        Ok(ProjectDeliverable {
            id: r.get(0)?,
            title: r.get(1)?,
            kind: r.get(2)?,
            status: r.get(3)?,
            phase_id: r.get(4)?,
            target_path: r.get(5)?,
            external_url: r.get(6)?,
            evidence: r.get(7)?,
            produced_at: r.get(8)?,
            accepted_at: r.get(9)?,
            submitted_at: r.get(10)?,
            review_note: r.get(11)?,
            reject_reason: r.get(12)?,
            rejected_at: r.get(13)?,
            revision: r.get(14)?,
        })
    })?;
    rows.collect::<Result<Vec<_>, _>>().map_err(AppError::from)
}

pub fn load_events(conn: &Connection, project_id: &str) -> AppResult<Vec<ProjectEventItem>> {
    let mut stmt = conn.prepare(
        "SELECT id, kind, actor, summary, created_at
         FROM project_events WHERE project_id = ?1
         ORDER BY created_at DESC LIMIT 20",
    )?;
    let rows = stmt.query_map(params![project_id], |r| {
        Ok(ProjectEventItem {
            id: r.get(0)?,
            kind: r.get(1)?,
            actor: r.get(2)?,
            summary: r.get(3)?,
            created_at: r.get(4)?,
        })
    })?;
    rows.collect::<Result<Vec<_>, _>>().map_err(AppError::from)
}

pub fn derive_risks(
    project: &ProjectSummary,
    phases: &[ProjectPhase],
    capabilities: &[ProjectCapabilityRequirement],
    tasks: &[ProjectTaskItem],
) -> Vec<String> {
    let mut risks = Vec::new();
    let today = now_iso();
    if let Some(target) = project.target_date.as_deref() {
        if target < today.as_str() {
            risks.push("项目目标日期已过期".into());
        }
    }
    for task in tasks {
        if task.status == "pending" {
            if let Some(due) = task.due_at.as_deref() {
                if due < today.as_str() {
                    risks.push(format!("任务「{}」已逾期", task.title));
                }
            }
        }
    }
    for phase in phases {
        if phase.task_count == 0 {
            risks.push(format!("阶段「{}」还没有任务", phase.name));
        }
    }
    let unassessed_required = capabilities
        .iter()
        .filter(|c| c.necessity == "required" && c.assessment_level.is_none())
        .count();
    if unassessed_required > 0 {
        risks.push(format!("{unassessed_required} 项必需能力尚未评估"));
    }
    let blocked = capabilities
        .iter()
        .filter(|c| {
            c.necessity == "required"
                && c.assessment_level.as_deref() == Some("none")
                && c.status == "open"
        })
        .count();
    if blocked > 0 {
        risks.push(format!("{blocked} 项必需能力缺失且未解决"));
    }
    risks
}
