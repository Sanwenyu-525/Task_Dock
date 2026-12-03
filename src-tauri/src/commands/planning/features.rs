use super::*;

pub fn row_to_planning_agent_link(
    row: &rusqlite::Row<'_>,
) -> rusqlite::Result<PlanningAgentFeatureLink> {
    Ok(PlanningAgentFeatureLink {
        id: row.get(0)?,
        feature_id: row.get(1)?,
        feature_title: row.get(2)?,
        project_id: row.get(3)?,
        workspace_project_id: row.get(13)?,
        project_name: row.get(4)?,
        agent_source: row.get(5)?,
        agent_name: row.get(6)?,
        session_id: row.get(7)?,
        status: row.get(8)?,
        agent_status: row.get(9)?,
        agent_session_id: row.get(10)?,
        last_seen_at: row.get(11)?,
        last_execution_at: row.get(12)?,
    })
}

pub fn list_feature_agent_links_inner(
    conn: &Connection,
    feature_id: &str,
) -> AppResult<Vec<PlanningAgentFeatureLink>> {
    let exists: bool = conn.query_row(
        "SELECT EXISTS(SELECT 1 FROM planning_features WHERE id = ?1)",
        rusqlite::params![feature_id],
        |row| row.get(0),
    )?;
    if !exists {
        return Err(AppError::Validation(format!("功能不存在: {feature_id}")));
    }
    let sql =
        format!("{PLANNING_AGENT_LINK_SELECT} WHERE l.feature_id = ?1 ORDER BY l.created_at, l.id");
    let mut stmt = conn.prepare(&sql)?;
    let rows = stmt.query_map(rusqlite::params![feature_id], row_to_planning_agent_link)?;
    rows.collect::<Result<Vec<_>, _>>().map_err(AppError::from)
}

pub fn list_feature_agent_links_impl(
    db: &Db,
    feature_id: &str,
) -> AppResult<Vec<PlanningAgentFeatureLink>> {
    db.with_read(|conn| list_feature_agent_links_inner(conn, feature_id))
}

pub fn list_agent_feature_links_inner(
    conn: &Connection,
    agent_source: &str,
    session_id: &str,
) -> AppResult<Vec<PlanningAgentFeatureLink>> {
    let sql = format!(
        "{PLANNING_AGENT_LINK_SELECT}
         WHERE l.agent_source = ?1 AND l.session_id = ?2 AND l.status = 'linked'
         ORDER BY l.created_at DESC, l.id"
    );
    let mut stmt = conn.prepare(&sql)?;
    let rows = stmt.query_map(
        rusqlite::params![agent_source, session_id],
        row_to_planning_agent_link,
    )?;
    rows.collect::<Result<Vec<_>, _>>().map_err(AppError::from)
}

pub fn unlink_agent_session_impl(
    db: &Db,
    feature_id: &str,
    agent_source: &str,
    session_id: &str,
) -> AppResult<String> {
    db.with_transaction(|conn| {
        let project_id: Option<String> = conn
            .query_row(
                "SELECT project_id FROM planning_features WHERE id = ?1",
                rusqlite::params![feature_id],
                |row| row.get(0),
            )
            .optional()?;
        let project_id =
            project_id.ok_or_else(|| AppError::Validation(format!("功能不存在: {feature_id}")))?;
        let changed = conn.execute(
            "UPDATE feature_agent_links SET status = 'unlinked', last_event_at = ?4
             WHERE feature_id = ?1 AND agent_source = ?2 AND session_id = ?3 AND status = 'linked'",
            rusqlite::params![feature_id, agent_source, session_id, now_iso()],
        )?;
        if changed == 0 {
            return Err(AppError::Validation("未找到有效的 Agent 关联".into()));
        }
        Ok(project_id)
    })
}

pub fn create_feature_tx(
    conn: &Connection,
    project_id: String,
    input: FeatureInput,
) -> AppResult<PlanningFeature> {
    let title = check_name(&input.title, "功能", 200)?;
    let description = check_text(&input.description, "功能描述", 2000)?;
    let acceptance_criteria = check_text(&input.acceptance_criteria, "验收标准", 4000)?;
    let status = input.status.as_deref().unwrap_or("planned");
    check_status(status, FEATURE_STATUSES, "功能")?;
    let priority = input.priority.as_deref().unwrap_or("P1");
    check_status(priority, FEATURE_PRIORITIES, "功能优先级")?;
    let target_date = normalize_date(&input.target_date)?;
    let now = now_iso();
    let id = new_id();
    if !project_exists(conn, &project_id)? {
        return Err(AppError::Validation(format!("项目不存在: {}", project_id)));
    }
    if let Some(mid) = &input.milestone_id {
        check_milestone_in_project(conn, mid, &project_id)?;
    }
    let sort_order = next_sort_order(conn, "planning_features", Some(("project_id", &project_id)))?;
    conn.execute(
        "INSERT INTO planning_features (id, project_id, title, description, acceptance_criteria, status, priority, milestone_id, target_date, sort_order, created_at, updated_at, completed_at)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?11, ?12)",
        rusqlite::params![
            id,
            project_id,
            title,
            description,
            acceptance_criteria,
            status,
            priority,
            input.milestone_id,
            target_date,
            sort_order,
            now,
            if status == "completed" { Some(&now) } else { None }
        ],
    )
    .map_err(AppError::from)?;
    record_status_change_tx(conn, &project_id, &id, "", status, "创建功能")?;
    load_feature_tx(conn, &id)
}

pub fn create_feature_impl(
    db: &Db,
    project_id: String,
    input: FeatureInput,
) -> AppResult<PlanningFeature> {
    db.with_transaction(|conn| create_feature_tx(conn, project_id, input))
}

/// 校验里程碑归属（存在且属于同一项目），用于功能创建/更新。
pub fn check_milestone_in_project(
    conn: &Connection,
    milestone_id: &str,
    project_id: &str,
) -> AppResult<()> {
    let belongs: Option<String> = conn
        .query_row(
            "SELECT project_id FROM planning_milestones WHERE id = ?1",
            rusqlite::params![milestone_id],
            |r| r.get(0),
        )
        .optional()
        .map_err(AppError::from)?;
    if belongs.as_deref() != Some(project_id) {
        return Err(AppError::Validation(format!(
            "里程碑不属于该项目: {}",
            milestone_id
        )));
    }
    Ok(())
}

/// 更新功能。状态变化在同一事务写入 status_change 历史；
/// 标记 completed 时记录 completed_at，离开 completed 时清除；
/// 带未完成步骤直接标记完成是允许的（前端需先确认），历史里如实记录未完成数。
pub fn update_feature_tx(
    conn: &Connection,
    id: String,
    patch: FeaturePatch,
) -> AppResult<PlanningFeature> {
    let title = match &patch.title {
        Some(t) => Some(check_name(t, "功能", 200)?),
        None => None,
    };
    let description = match &patch.description {
        Some(d) => Some(check_text(d, "功能描述", 2000)?),
        None => None,
    };
    let acceptance_criteria = match &patch.acceptance_criteria {
        Some(a) => Some(check_text(a, "验收标准", 4000)?),
        None => None,
    };
    if let Some(s) = &patch.status {
        check_status(s, FEATURE_STATUSES, "功能")?;
    }
    if let Some(p) = &patch.priority {
        check_status(p, FEATURE_PRIORITIES, "功能优先级")?;
    }
    let now = now_iso();
    let current: (String, String, Option<String>, Option<String>, Option<String>) = conn
        .query_row(
            "SELECT project_id, status, milestone_id, completed_at, target_date FROM planning_features WHERE id = ?1",
            rusqlite::params![id],
            |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?, r.get(4)?)),
        )
        .optional()
        .map_err(AppError::from)?
        .ok_or_else(|| AppError::Validation(format!("功能不存在: {}", id)))?;
    let (project_id, old_status, cur_milestone, cur_completed_at, cur_target_date) = current;
    crate::project_hub::service::check_expected_revision_tx(
        conn,
        "planning_features",
        &id,
        patch.expected_revision,
    )?;

    // 里程碑三态：缺省保持 / null 清除 / 值校验归属后替换
    let milestone_id = match &patch.milestone_id {
        None => cur_milestone,
        Some(None) => None,
        Some(Some(mid)) => {
            check_milestone_in_project(conn, mid, &project_id)?;
            Some(mid.clone())
        }
    };
    let target_date = resolve_date(&cur_target_date, &parse_date_update(&patch.target_date)?);

    // completed_at：状态变化进入 completed 记时间，离开清除；未涉及状态时保持原值
    let status_changed = patch.status.is_some();
    let new_status = patch.status.clone().unwrap_or_else(|| old_status.clone());
    let completed_at = if status_changed {
        if new_status == "completed" {
            Some(now.clone())
        } else {
            None
        }
    } else {
        cur_completed_at
    };

    conn.execute(
        "UPDATE planning_features SET
           title = COALESCE(?1, title),
           description = COALESCE(?2, description),
           acceptance_criteria = COALESCE(?3, acceptance_criteria),
           status = ?4,
           priority = COALESCE(?5, priority),
           milestone_id = ?6,
           target_date = ?7,
           sort_order = COALESCE(?8, sort_order),
           completed_at = ?9,
           revision = revision + 1,
           updated_at = ?10
         WHERE id = ?11",
        rusqlite::params![
            title,
            description,
            acceptance_criteria,
            new_status,
            patch.priority,
            milestone_id,
            target_date,
            patch.sort_order,
            completed_at,
            now,
            id
        ],
    )
    .map_err(AppError::from)?;

    if status_changed && new_status != old_status {
        let mut message = String::new();
        if new_status == "completed" {
            let undone: i64 = conn
                .query_row(
                    "SELECT COUNT(*) FROM planning_feature_steps WHERE feature_id = ?1 AND done = 0",
                    rusqlite::params![id],
                    |r| r.get(0),
                )
                .map_err(AppError::from)?;
            if undone > 0 {
                message = format!("确认完成：仍有 {} 个未完成步骤", undone);
            }
        }
        record_status_change_tx(conn, &project_id, &id, &old_status, &new_status, &message)?;
    }
    load_feature_tx(conn, &id)
}

pub fn update_feature_impl(db: &Db, id: String, patch: FeaturePatch) -> AppResult<PlanningFeature> {
    db.with_transaction(|conn| update_feature_tx(conn, id, patch))
}

/// 删除功能：级联删除其步骤与进度历史（不留悬挂引用）。
pub fn delete_feature_impl(db: &Db, id: String) -> AppResult<()> {
    db.with_conn(|conn| {
        let tx = conn.unchecked_transaction()?;
        let n = tx
            .execute(
                "DELETE FROM planning_features WHERE id = ?1",
                rusqlite::params![id],
            )
            .map_err(AppError::from)?;
        if n == 0 {
            return Err(AppError::Validation(format!("功能不存在: {}", id)));
        }
        tx.commit().map_err(AppError::from)?;
        Ok(())
    })
}

/// 功能排序：按传入 id 顺序写入 sort_order（限定同一项目内）。
pub fn reorder_features_impl(db: &Db, project_id: String, ids: Vec<String>) -> AppResult<()> {
    let now = now_iso();
    db.with_conn(|conn| {
        let tx = conn.unchecked_transaction()?;
        if !project_exists(&tx, &project_id)? {
            return Err(AppError::Validation(format!("项目不存在: {}", project_id)));
        }
        for (i, id) in ids.iter().enumerate() {
            let n = tx
                .execute(
                    "UPDATE planning_features SET sort_order = ?1, updated_at = ?3
                     WHERE id = ?2 AND project_id = ?4",
                    rusqlite::params![i as i64, id, now, project_id],
                )
                .map_err(AppError::from)?;
            if n == 0 {
                return Err(AppError::Validation(format!(
                    "功能不存在或不属于该项目: {}",
                    id
                )));
            }
        }
        tx.commit().map_err(AppError::from)?;
        Ok(())
    })
}

/// 新增步骤。返回更新后的功能（含步骤与进度），前端就地替换。
/// expected_revision（v37）：传入时校验功能 revision（MCP 写工具强制）。
pub fn add_step_tx(
    conn: &Connection,
    feature_id: String,
    title: String,
    expected_revision: Option<i64>,
) -> AppResult<PlanningFeature> {
    let title = check_name(&title, "步骤", 200)?;
    let now = now_iso();
    let id = new_id();
    // 确认功能存在（顺带取 project_id 备用）
    let _project_id: String = conn
        .query_row(
            "SELECT project_id FROM planning_features WHERE id = ?1",
            rusqlite::params![feature_id],
            |r| r.get(0),
        )
        .optional()
        .map_err(AppError::from)?
        .ok_or_else(|| AppError::Validation(format!("功能不存在: {}", feature_id)))?;
    crate::project_hub::service::check_expected_revision_tx(
        conn,
        "planning_features",
        &feature_id,
        expected_revision,
    )?;
    let sort_order = next_sort_order(
        conn,
        "planning_feature_steps",
        Some(("feature_id", &feature_id)),
    )?;
    conn.execute(
        "INSERT INTO planning_feature_steps (id, feature_id, title, done, sort_order, created_at, updated_at)
         VALUES (?1, ?2, ?3, 0, ?4, ?5, ?5)",
        rusqlite::params![id, feature_id, title, sort_order, now],
    )
    .map_err(AppError::from)?;
    conn.execute(
        "UPDATE planning_features SET revision = revision + 1, updated_at = ?1 WHERE id = ?2",
        rusqlite::params![now, feature_id],
    )
    .map_err(AppError::from)?;
    load_feature_tx(conn, &feature_id)
}
