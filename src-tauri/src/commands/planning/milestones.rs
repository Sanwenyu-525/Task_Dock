use super::*;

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
    let name = check_name(&input.name, "里程碑", 100)?;
    let description = check_text(&input.description, "里程碑描述", 2000)?;
    let target_date = normalize_date(&input.target_date)?;
    if !project_exists(conn, project_id)? {
        return Err(AppError::Validation(format!("项目不存在: {project_id}")));
    }
    let sort_order = next_sort_order(
        conn,
        "planning_milestones",
        Some(("project_id", project_id)),
    )?;
    let id = new_id();
    let now = now_iso();
    conn.execute(
        "INSERT INTO planning_milestones (id, project_id, name, description, target_date, sort_order, created_at, updated_at)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?7)",
        rusqlite::params![id, project_id, name, description, target_date, sort_order, now],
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
    let name = match &patch.name {
        Some(n) => Some(check_name(n, "里程碑", 100)?),
        None => None,
    };
    let description = match &patch.description {
        Some(d) => Some(check_text(d, "里程碑描述", 2000)?),
        None => None,
    };
    let current: Option<String> = conn
        .query_row(
            "SELECT target_date FROM planning_milestones WHERE id = ?1",
            [id],
            |row| row.get(0),
        )
        .optional()?
        .ok_or_else(|| AppError::Validation(format!("里程碑不存在: {id}")))?;
    let target_date = resolve_date(&current, &parse_date_update(&patch.target_date)?);
    conn.execute(
        "UPDATE planning_milestones SET
           name = COALESCE(?1, name),
           description = COALESCE(?2, description),
           target_date = ?3,
           sort_order = COALESCE(?4, sort_order),
           updated_at = ?5, revision = revision + 1
         WHERE id = ?6",
        rusqlite::params![
            name,
            description,
            target_date,
            patch.sort_order,
            now_iso(),
            id
        ],
    )?;
    load_milestone_tx(conn, id)
}

/// 删除里程碑：关联功能的 milestone_id 由 FK ON DELETE SET NULL 自动置空。
pub fn delete_milestone_impl(db: &Db, id: String) -> AppResult<()> {
    db.with_conn(|conn| {
        let tx = conn.unchecked_transaction()?;
        let n = tx
            .execute(
                "DELETE FROM planning_milestones WHERE id = ?1",
                rusqlite::params![id],
            )
            .map_err(AppError::from)?;
        if n == 0 {
            return Err(AppError::Validation(format!("里程碑不存在: {}", id)));
        }
        tx.commit().map_err(AppError::from)?;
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
    if !project_exists(conn, &project_id)? {
        return Err(AppError::Validation(format!("项目不存在: {}", project_id)));
    }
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
