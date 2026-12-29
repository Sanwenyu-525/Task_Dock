use super::*;

/// 校验计划结构类型：只接受 `phase` / `milestone`，拒绝任何生命周期阶段混用。
fn check_milestone_kind(raw: &str) -> AppResult<String> {
    let kind = raw.trim();
    if !MILESTONE_KINDS.contains(&kind) {
        return Err(AppError::Validation(format!(
            "计划结构类型不支持：{kind}（只允许 phase / milestone）"
        )));
    }
    Ok(kind.to_string())
}

/// 里程碑归属的阶段必须存在、是 `phase` 且属于同一计划（项目作用域隔离）。
fn require_phase_in_project(
    conn: &Connection,
    project_id: &str,
    phase_id: &str,
) -> AppResult<String> {
    let owner: Option<(String, String)> = conn
        .query_row(
            "SELECT project_id, kind FROM planning_milestones WHERE id = ?1",
            rusqlite::params![phase_id],
            |r| Ok((r.get(0)?, r.get(1)?)),
        )
        .optional()?;
    match owner {
        None => Err(AppError::Validation("所属阶段不存在或已删除".into())),
        Some((owner_project, _)) if owner_project != project_id => Err(AppError::Validation(
            "所属阶段不属于当前计划，无法建立归属".into(),
        )),
        Some((_, kind)) if kind != "phase" => Err(AppError::Validation(
            "里程碑只能归属计划阶段（kind=phase），不能挂到另一个里程碑".into(),
        )),
        Some(_) => Ok(phase_id.to_string()),
    }
}

/// Resolve the owning plan in the write transaction, never from client project context.
fn require_milestone_plan_writable(conn: &Connection, plan_id: &str) -> AppResult<Option<String>> {
    super::projects::require_plan_content_writable(conn, plan_id, "阶段和里程碑")
}

pub fn create_milestone_impl(
    db: &Db,
    project_id: String,
    input: MilestoneInput,
) -> AppResult<PlanningMilestone> {
    db.with_transaction(|conn| create_milestone_tx(conn, &project_id, input))
}

pub fn create_milestone_tx(
    conn: &Connection,
    project_id: &str,
    input: MilestoneInput,
) -> AppResult<PlanningMilestone> {
    require_milestone_plan_writable(conn, project_id)?;
    let name = check_name(&input.name, "里程碑", 100)?;
    let description = check_text(&input.description, "里程碑描述", 2000)?;
    let target_date = normalize_date(&input.target_date)?;
    let kind = check_milestone_kind(input.kind.as_deref().unwrap_or("milestone"))?;
    let phase_id = match kind.as_str() {
        "phase" => {
            if input.phase_id.as_deref().is_some_and(|id| !id.trim().is_empty()) {
                return Err(AppError::Validation(
                    "计划阶段不能归属另一个阶段；里程碑才需要 phaseId".into(),
                ));
            }
            None
        }
        _ => match input.phase_id.as_deref() {
            Some(id) if !id.trim().is_empty() => {
                Some(require_phase_in_project(conn, project_id, id.trim())?)
            }
            _ => None,
        },
    };
    let start_date = match kind.as_str() {
        "phase" => normalize_date(&input.start_date)?,
        _ => {
            if input.start_date.as_deref().is_some_and(|d| !d.trim().is_empty()) {
                return Err(AppError::Validation(
                    "只有计划阶段可以填写开始日期；里程碑请使用目标日期".into(),
                ));
            }
            None
        }
    };
    if kind == "phase" {
        ensure_phase_date_order(&start_date, &target_date)?;
    }
    let sort_order = next_sort_order(
        conn,
        "planning_milestones",
        Some(("project_id", project_id)),
    )?;
    let id = new_id();
    let now = now_iso();
    conn.execute(
        "INSERT INTO planning_milestones
         (id, project_id, name, description, target_date, sort_order, created_at, updated_at,
          kind, phase_id, start_date)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?7, ?8, ?9, ?10)",
        rusqlite::params![
            id,
            project_id,
            name,
            description,
            target_date,
            sort_order,
            now,
            kind,
            phase_id,
            start_date
        ],
    )?;
    load_milestone_tx(conn, &id)
}

pub fn update_milestone_impl(
    db: &Db,
    id: String,
    patch: MilestonePatch,
) -> AppResult<PlanningMilestone> {
    db.with_transaction(|conn| update_milestone_tx(conn, &id, patch))
}

pub fn update_milestone_tx(
    conn: &Connection,
    id: &str,
    patch: MilestonePatch,
) -> AppResult<PlanningMilestone> {
    let (current_target, kind, current_phase, current_start, project_id): (
        Option<String>,
        String,
        Option<String>,
        Option<String>,
        String,
    ) = conn
        .query_row(
            "SELECT target_date, kind, phase_id, start_date, project_id
             FROM planning_milestones WHERE id = ?1",
            [id],
            |row| {
                Ok((
                    row.get(0)?,
                    row.get(1)?,
                    row.get(2)?,
                    row.get(3)?,
                    row.get(4)?,
                ))
            },
        )
        .optional()?
        .ok_or_else(|| AppError::Validation(format!("里程碑不存在: {id}")))?;
    require_milestone_plan_writable(conn, &project_id)?;
    crate::project_hub::service::check_expected_revision_tx(
        conn, "planning_milestones", id, patch.expected_revision,
    )?;
    let name = match &patch.name {
        Some(n) => Some(check_name(n, "里程碑", 100)?),
        None => None,
    };
    let description = match &patch.description {
        Some(d) => Some(check_text(d, "里程碑描述", 2000)?),
        None => None,
    };
    let target_date = resolve_date(&current_target, &parse_date_update(&patch.target_date)?);

    let phase_id = match &patch.phase_id {
        None => current_phase.clone(),
        Some(inner) => {
            if kind == "phase" {
                if inner.as_deref().is_some_and(|value| !value.trim().is_empty()) {
                    return Err(AppError::Validation(
                        "计划阶段不能归属另一个阶段；里程碑才需要 phaseId".into(),
                    ));
                }
                None
            } else {
                match inner.as_deref() {
                    Some(value) if !value.trim().is_empty() => {
                        Some(require_phase_in_project(conn, &project_id, value.trim())?)
                    }
                    _ => None,
                }
            }
        }
    };

    let start_date = if kind == "phase" {
        resolve_date(&current_start, &parse_date_update(&patch.start_date)?)
    } else {
        if let Some(inner) = &patch.start_date {
            if inner.as_deref().is_some_and(|value| !value.trim().is_empty()) {
                return Err(AppError::Validation(
                    "只有计划阶段可以填写开始日期；里程碑请使用目标日期".into(),
                ));
            }
        }
        // 非阶段行不允许残留开始日期；历史脏数据在这里一并归零。
        None
    };
    if kind == "phase" {
        ensure_phase_date_order(&start_date, &target_date)?;
    }

    let changed = conn.execute(
        "UPDATE planning_milestones SET
           name = COALESCE(?1, name),
           description = COALESCE(?2, description),
           target_date = ?3,
           sort_order = COALESCE(?4, sort_order),
           phase_id = ?5,
           start_date = ?6,
           updated_at = ?7, revision = revision + 1
         WHERE id = ?8 AND (?9 IS NULL OR revision = ?9)",
        rusqlite::params![
            name,
            description,
            target_date,
            patch.sort_order,
            phase_id,
            start_date,
            now_iso(),
            id,
            patch.expected_revision,
        ],
    )?;
    if changed != 1 {
        return Err(AppError::Conflict("阶段或里程碑已变更，请重新读取后再提交".into()));
    }
    load_milestone_tx(conn, id)
}

/// 阶段日期区间校验：开始日期不能晚于目标日期；两者都为空时合法。
fn ensure_phase_date_order(start: &Option<String>, target: &Option<String>) -> AppResult<()> {
    if let (Some(start), Some(target)) = (start.as_deref(), target.as_deref()) {
        let start = chrono::NaiveDate::parse_from_str(start, "%Y-%m-%d")
            .map_err(|_| AppError::Validation("阶段开始日期格式应为 YYYY-MM-DD".into()))?;
        let target = chrono::NaiveDate::parse_from_str(target, "%Y-%m-%d")
            .map_err(|_| AppError::Validation("阶段目标日期格式应为 YYYY-MM-DD".into()))?;
        if start > target {
            return Err(AppError::Validation(
                "阶段开始日期不能晚于目标日期".into(),
            ));
        }
    }
    Ok(())
}

/// Remove only the deleted scheduling reference. A task always remains a project member.
fn detach_task_schedule_tx(
    conn: &Connection,
    workspace_id: &str,
    plan_id: &str,
    deleted_id: &str,
) -> AppResult<()> {
    // Both schedule columns are weak references. Keep the other reference only if it
    // points to a surviving row of the expected kind in this exact plan.
    let links = {
        let mut stmt = conn.prepare(
            "SELECT l.id, l.task_id, COALESCE(p.id, ''), COALESCE(m.id, '')
               FROM task_plan_links l
               LEFT JOIN planning_milestones p ON p.id = l.phase_id AND p.id <> ?2
                    AND p.project_id = ?3 AND p.kind = 'phase'
               LEFT JOIN planning_milestones m ON m.id = l.milestone_id AND m.id <> ?2
                    AND m.project_id = ?3 AND m.kind = 'milestone'
              WHERE l.project_id = ?1 AND (l.phase_id = ?2 OR l.milestone_id = ?2)
              ORDER BY l.id",
        )?;
        let rows = stmt.query_map(rusqlite::params![workspace_id, deleted_id, plan_id], |row| {
            Ok((
                row.get::<_, String>(0)?,
                row.get::<_, String>(1)?,
                row.get::<_, String>(2)?,
                row.get::<_, String>(3)?,
            ))
        })?;
        rows.collect::<rusqlite::Result<Vec<_>>>()?
    };

    let now = now_iso();
    for (link_id, task_id, phase_id, milestone_id) in links {
        if phase_id.is_empty() && milestone_id.is_empty() {
            // Preserve the project source before removing the last schedule source:
            // lifecycle issue links and visual links depend on that source.
            conn.execute(
                "INSERT INTO workspace_task_links (project_id, task_id, created_at)
                 VALUES (?1, ?2, ?3) ON CONFLICT(project_id, task_id) DO NOTHING",
                rusqlite::params![workspace_id, task_id, now],
            )?;
        } else {
            // The schedule's unique key does not include project_id.
            let existing_owner: Option<String> = conn
                .query_row(
                    "SELECT project_id FROM task_plan_links
                      WHERE task_id = ?1 AND phase_id = ?2 AND milestone_id = ?3 AND id <> ?4",
                    rusqlite::params![task_id, phase_id, milestone_id, link_id],
                    |row| row.get(0),
                )
                .optional()?;
            match existing_owner.as_deref() {
                None => {
                    conn.execute(
                        "UPDATE task_plan_links SET phase_id = ?1, milestone_id = ?2
                          WHERE id = ?3 AND project_id = ?4",
                        rusqlite::params![phase_id, milestone_id, link_id, workspace_id],
                    )?;
                    continue;
                }
                Some(owner) if owner == workspace_id => {} // Existing equivalent source survives.
                Some(_) => {
                    return Err(AppError::Conflict(
                        "保留的任务排期与其他项目关联冲突，未删除阶段或里程碑".into(),
                    ));
                }
            }
        }
        conn.execute(
            "DELETE FROM task_plan_links WHERE id = ?1 AND project_id = ?2",
            rusqlite::params![link_id, workspace_id],
        )?;
    }
    Ok(())
}

/// 删除阶段/里程碑：同事务清理任务排期和子里程碑归属，保留任务本体。
pub fn delete_milestone_impl(db: &Db, id: String) -> AppResult<()> {
    delete_milestone_checked_impl(db, id, None)
}

pub fn delete_milestone_checked_impl(
    db: &Db,
    id: String,
    expected_revision: Option<i64>,
) -> AppResult<()> {
    db.with_transaction(|conn| {
        let (project_id, kind): (String, String) = conn
            .query_row(
                "SELECT project_id, kind FROM planning_milestones WHERE id = ?1",
                rusqlite::params![id],
                |row| Ok((row.get(0)?, row.get(1)?)),
            )
            .optional()?
            .ok_or_else(|| AppError::Validation(format!("里程碑不存在: {}", id)))?;
        let workspace_id = require_milestone_plan_writable(conn, &project_id)?;
        crate::project_hub::service::check_expected_revision_tx(
            conn, "planning_milestones", &id, expected_revision,
        )?;
        if let Some(workspace_id) = workspace_id.as_deref() {
            detach_task_schedule_tx(conn, workspace_id, &project_id, &id)?;
            if kind == "phase" {
                conn.execute(
                    "DELETE FROM plan_dependencies
                     WHERE project_id = ?1 AND (phase_id = ?2 OR depends_on_phase_id = ?2)",
                    rusqlite::params![workspace_id, id],
                )?;
                // These phase references are weak: preserve the project-level entities
                // and their evidence, but invalidate stale edit revisions in this transaction.
                let now = now_iso();
                conn.execute(
                    "UPDATE project_capability_requirements
                     SET phase_id = NULL, updated_at = ?3, revision = revision + 1
                     WHERE project_id = ?1 AND phase_id = ?2",
                    rusqlite::params![workspace_id, id, now],
                )?;
                conn.execute(
                    "UPDATE project_deliverables
                     SET phase_id = NULL, updated_at = ?3, revision = revision + 1
                     WHERE project_id = ?1 AND phase_id = ?2",
                    rusqlite::params![workspace_id, id, now],
                )?;
            }
        }
        if kind == "phase" {
            conn.execute(
                "UPDATE planning_milestones
                 SET phase_id = NULL, updated_at = ?1, revision = revision + 1
                  WHERE project_id = ?2 AND phase_id = ?3",
                rusqlite::params![now_iso(), project_id, id],
            )?;
        }
        // The FK would clear milestone_id without advancing the feature CAS.
        // Detach only valid same-plan references in this mutation transaction.
        conn.execute(
            "UPDATE planning_features
             SET milestone_id = NULL, updated_at = ?1, revision = revision + 1
             WHERE project_id = ?2 AND milestone_id = ?3",
            rusqlite::params![now_iso(), project_id, id],
        )?;
        let changed = conn.execute(
            "DELETE FROM planning_milestones WHERE id = ?1 AND (?2 IS NULL OR revision = ?2)",
            rusqlite::params![id, expected_revision],
        )?;
        if changed != 1 {
            return Err(AppError::Conflict("阶段或里程碑已变更，请重新读取后再删除".into()));
        }
        Ok(())
    })
}

/// 历史分页（时间倒序）。feature_id 省略时返回整个项目的历史。
/// 每页固定上限，项目长期使用不会一次性加载全部记录。
pub fn activity_page_impl(
    db: &Db,
    project_id: String,
    feature_id: Option<String>,
    limit: Option<i64>,
    offset: Option<i64>,
) -> AppResult<ActivityPage> {
    let limit = limit.unwrap_or(30).clamp(1, 100);
    let offset = offset.unwrap_or(0).max(0);
    db.with_read(|conn| {
        if !project_exists(conn, &project_id)? {
            return Err(AppError::Validation(format!("项目不存在: {}", project_id)));
        }
        let sql = format!(
            "SELECT a.id, a.project_id, a.feature_id, f.title, a.kind, a.old_status, a.new_status, a.message, a.created_at
             FROM planning_activity a
             LEFT JOIN planning_features f ON f.id = a.feature_id
             WHERE a.project_id = ?1 {}
             ORDER BY a.created_at DESC, a.rowid DESC
             LIMIT ?2 OFFSET ?3",
            if feature_id.is_some() { "AND a.feature_id = ?4" } else { "" }
        );
        let mut stmt = conn.prepare(&sql)?;
        let mut rows = if let Some(fid) = &feature_id {
            stmt.query_map(
                rusqlite::params![project_id, limit + 1, offset, fid],
                row_to_activity,
            )?
        } else {
            stmt.query_map(rusqlite::params![project_id, limit + 1, offset], row_to_activity)?
        };
        let mut items = Vec::new();
        while let Some(r) = rows.next() {
            items.push(r.map_err(AppError::from)?);
        }
        let has_more = items.len() as i64 > limit;
        if has_more {
            items.truncate(limit as usize);
        }
        Ok(ActivityPage { items, has_more })
    })
}

pub fn row_to_activity(row: &rusqlite::Row<'_>) -> rusqlite::Result<PlanningActivity> {
    Ok(PlanningActivity {
        id: row.get(0)?,
        project_id: row.get(1)?,
        feature_id: row.get(2)?,
        feature_title: row.get(3)?,
        kind: row.get(4)?,
        old_status: row.get(5)?,
        new_status: row.get(6)?,
        message: row.get(7)?,
        created_at: row.get(8)?,
    })
}

/// 用户主动提交的开发日志（kind = note）。不解析内容、不推断进度。
pub fn add_note_tx(
    conn: &Connection,
    project_id: String,
    feature_id: Option<String>,
    message: String,
) -> AppResult<PlanningActivity> {
    let message = message.trim().to_string();
    if message.is_empty() {
        return Err(AppError::Validation("记录内容不能为空".into()));
    }
    let message = check_text(&message, "记录内容", 2000)?;
    let now = now_iso();
    let id = new_id();
    super::projects::require_plan_content_writable(conn, &project_id, "开发日志")?;
    if let Some(fid) = &feature_id {
        let belongs: Option<String> = conn
            .query_row(
                "SELECT project_id FROM planning_features WHERE id = ?1",
                rusqlite::params![fid],
                |r| r.get(0),
            )
            .optional()
            .map_err(AppError::from)?;
        if belongs.as_deref() != Some(project_id.as_str()) {
            return Err(AppError::Validation(format!("功能不属于该项目: {}", fid)));
        }
    }
    conn.execute(
        "INSERT INTO planning_activity (id, project_id, feature_id, kind, message, created_at)
         VALUES (?1, ?2, ?3, 'note', ?4, ?5)",
        rusqlite::params![id, project_id, feature_id, message, now],
    )
    .map_err(AppError::from)?;
    conn.query_row(
        "SELECT a.id, a.project_id, a.feature_id, f.title, a.kind, a.old_status, a.new_status, a.message, a.created_at
         FROM planning_activity a
         LEFT JOIN planning_features f ON f.id = a.feature_id
         WHERE a.id = ?1",
        rusqlite::params![id],
        row_to_activity,
    )
    .map_err(AppError::from)
}

pub fn add_note_impl(
    db: &Db,
    project_id: String,
    feature_id: Option<String>,
    message: String,
) -> AppResult<PlanningActivity> {
    db.with_transaction(|conn| add_note_tx(conn, project_id, feature_id, message))
}

/// 提交待验收：只接受当前开发中的功能，更新状态与可选日志写入共用调用方事务。
pub fn submit_for_review_tx(
    conn: &Connection,
    feature_id: String,
    expected_revision: Option<i64>,
    note: Option<String>,
) -> AppResult<PlanningFeature> {
    let expected_revision = expected_revision
        .ok_or_else(|| AppError::Validation("提交待验收必须提供 expected_revision".into()))?;
    let (project_id, status): (String, String) = conn
        .query_row(
            "SELECT project_id, status FROM planning_features WHERE id = ?1",
            rusqlite::params![feature_id],
            |row| Ok((row.get(0)?, row.get(1)?)),
        )
        .optional()
        .map_err(AppError::from)?
        .ok_or_else(|| AppError::Validation(format!("功能不存在: {}", feature_id)))?;
    if status != "in_progress" {
        return Err(AppError::Conflict(format!(
            "只有开发中的功能可以提交待验收（当前状态：{}）",
            status
        )));
    }
    let note = note
        .map(|value| value.trim().to_string())
        .filter(|value| !value.is_empty());
    if let Some(value) = &note {
        check_text(value, "验收说明", 2000)?;
    }

    let result = update_feature_tx(
        conn,
        feature_id.clone(),
        FeaturePatch {
            title: None,
            description: None,
            acceptance_criteria: None,
            status: Some("review".into()),
            priority: None,
            milestone_id: None,
            target_date: None,
            sort_order: None,
            expected_revision: Some(expected_revision),
        },
    )?;
    if let Some(note) = note {
        add_note_tx(conn, project_id, Some(feature_id), note)?;
    }
    Ok(result)
}
