//! 初始计划事务写入。

use super::*;

// ── 事务内写入 ──────────────────────────────────────────────────────

/// 初始计划内容（阶段/里程碑/功能/任务/目标/能力需求）的唯一写入实现。
///
/// 调用方必须已处于事务中，且 `project_id` / `plan_id` 已存在。
pub(crate) fn insert_initial_plan_tx(
    conn: &Connection,
    project_id: &str,
    plan_id: &str,
    kind: &str,
    template_id: &str,
    draft: &CleanCreate,
    now: &str,
) -> AppResult<()> {
    for (index, (title, note)) in draft.goals.iter().enumerate() {
        conn.execute(
            "INSERT INTO project_goals
             (id, project_id, parent_id, title, note, kind, metric, target_value, unit,
              status, sort_order, source, created_at, updated_at)
             VALUES (?1, ?2, NULL, ?3, ?4, 'goal', '', NULL, '', 'active', ?5, 'user', ?6, ?6)",
            params![
                uuid::Uuid::new_v4().to_string(),
                project_id,
                title,
                note,
                index as i64,
                now
            ],
        )?;
    }

    let mut phase_ids = Vec::new();
    for (index, phase) in draft.phases.iter().enumerate() {
        let phase_id = uuid::Uuid::new_v4().to_string();
        conn.execute(
            "INSERT INTO planning_milestones
             (id, project_id, name, description, target_date, sort_order, created_at, updated_at,
              kind, start_date, phase_id)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?7, 'phase', ?8, NULL)",
            params![
                phase_id,
                plan_id,
                phase.name,
                phase.description,
                phase.target_date,
                index as i64,
                now,
                phase.start_date
            ],
        )?;
        for (m_index, (title, detail, date)) in phase.milestones.iter().enumerate() {
            conn.execute(
                "INSERT INTO planning_milestones
                 (id, project_id, name, description, target_date, sort_order, created_at,
                  updated_at, kind, start_date, phase_id)
                 VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?7, 'milestone', NULL, ?8)",
                params![
                    uuid::Uuid::new_v4().to_string(),
                    plan_id,
                    title,
                    detail,
                    date,
                    m_index as i64,
                    now,
                    phase_id
                ],
            )?;
        }
        phase_ids.push(phase_id);
    }

    // 功能草案：与项目同事务落库，milestone_id 指向所属阶段（阶段复用里程碑表）。
    let mut feature_sort = std::collections::HashMap::<usize, i64>::new();
    for feature in draft.features.iter() {
        let milestone_id = feature
            .phase_index
            .and_then(|index| phase_ids.get(index))
            .cloned()
            .unwrap_or_default();
        let sort_order = match feature.phase_index {
            Some(index) => {
                let slot = feature_sort.entry(index).or_insert(0);
                let current = *slot;
                *slot += 1;
                current
            }
            None => 0,
        };
        conn.execute(
            "INSERT INTO planning_features
             (id, project_id, title, description, status, priority, milestone_id, target_date,
              sort_order, created_at, updated_at, completed_at, acceptance_criteria)
             VALUES (?1, ?2, ?3, '', 'planned', ?4, ?5, NULL, ?6, ?7, ?7, NULL, ?8)",
            params![
                uuid::Uuid::new_v4().to_string(),
                plan_id,
                feature.title,
                feature.priority,
                milestone_id,
                sort_order,
                now,
                feature.acceptance
            ],
        )?;
    }

    for (index, capability) in draft.capabilities.iter().enumerate() {
        conn.execute(
            "INSERT OR IGNORE INTO project_capabilities
             (id, name, category, description, mastery, mastery_note, created_at, updated_at)
             VALUES (?1, ?2, ?3, '', 'unknown', '', ?4, ?4)",
            params![
                uuid::Uuid::new_v4().to_string(),
                capability.name,
                capability.category,
                now
            ],
        )?;
        let capability_id: String = conn.query_row(
            "SELECT id FROM project_capabilities WHERE name = ?1 AND category = ?2",
            params![capability.name, capability.category],
            |r| r.get(0),
        )?;
        conn.execute(
            "INSERT OR IGNORE INTO project_capability_requirements
             (id, project_id, capability_id, phase_id, necessity, target_level,
              assessment_level, status, impact, alternative, source, sort_order,
              created_at, updated_at)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, NULL, 'open', ?7, ?8, ?9, ?10, ?11, ?11)",
            params![
                uuid::Uuid::new_v4().to_string(),
                project_id,
                capability_id,
                capability
                    .phase_index
                    .and_then(|index| phase_ids.get(index))
                    .cloned(),
                capability.necessity,
                capability.target_level,
                capability.impact,
                capability.alternative,
                if template_id.is_empty() {
                    "user"
                } else {
                    "template"
                },
                index as i64,
                now
            ],
        )?;
    }

    for task in draft.tasks.iter() {
        let phase_id = task
            .phase_index
            .and_then(|index| phase_ids.get(index))
            .cloned()
            .unwrap_or_default();
        let task_id = uuid::Uuid::new_v4().to_string();
        conn.execute(
            "INSERT INTO tasks
             (id, title, description, priority, status, category, tags, due_at,
              remind_at, advance_minutes, recurrence_rule_id, created_at, updated_at,
              completed_at)
             VALUES (?1, ?2, ?3, ?4, 'pending', ?5, '[]', ?6, NULL, 0, NULL, ?7, ?7, NULL)",
            params![
                task_id,
                task.title,
                task.description,
                task.priority,
                kind,
                task.due_at,
                now
            ],
        )?;
        conn.execute(
            "INSERT INTO task_plan_links
             (id, task_id, project_id, phase_id, milestone_id, created_at)
             VALUES (?1, ?2, ?3, ?4, '', ?5)",
            params![
                uuid::Uuid::new_v4().to_string(),
                task_id,
                project_id,
                phase_id,
                now
            ],
        )?;
        conn.execute(
            "INSERT OR IGNORE INTO workspace_task_links (project_id, task_id, created_at)
             VALUES (?1, ?2, ?3)",
            params![project_id, task_id, now],
        )?;
    }

    Ok(())
}
