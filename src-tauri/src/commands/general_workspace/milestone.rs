//! 里程碑。

use super::*;

pub fn general_milestone_list_impl(db: &Db, project_id: &str) -> AppResult<GeneralMilestoneList> {
    let milestones = db.with_read(|conn| {
        general_milestone_list_page_in_conn(conn, project_id, MAX_LIST_ROWS as u32, 0)
            .map(|(rows, _)| rows)
    })?;
    Ok(GeneralMilestoneList { milestones })
}

pub(crate) fn general_milestone_list_page_in_conn(
    conn: &Connection,
    project_id: &str,
    limit: u32,
    offset: u32,
) -> AppResult<(Vec<GeneralMilestone>, u32)> {
    ensure_general_project(conn, project_id, false)?;
    let total: u32 = conn.query_row(
        "SELECT COUNT(*) FROM general_milestones WHERE project_id = ?1",
        params![project_id],
        |row| row.get(0),
    )?;
    let mut stmt = conn.prepare(
        "SELECT id, project_id, title, target_date, status, note, sort_order,
                    linked_item_id, linked_task_id, created_at, updated_at
             FROM general_milestones
             WHERE project_id = ?1
             ORDER BY sort_order, created_at, id
             LIMIT ?2 OFFSET ?3",
    )?;
    let rows = stmt.query_map(params![project_id, limit.clamp(1, 200), offset], |row| {
        row_to_milestone(conn, row)
    })?;
    let mut out = Vec::new();
    for row in rows {
        out.push(row.map_err(AppError::from)?);
    }
    Ok((out, total))
}

pub(crate) fn general_milestone_read_in_conn(
    conn: &Connection,
    id: &str,
) -> AppResult<GeneralMilestone> {
    conn.query_row(
        "SELECT id, project_id, title, target_date, status, note, sort_order,
                linked_item_id, linked_task_id, created_at, updated_at
         FROM general_milestones WHERE id = ?1",
        params![id],
        |row| row_to_milestone(conn, row),
    )
    .optional()?
    .ok_or_else(|| AppError::NotFound("里程碑不存在或已被删除".into()))
}

#[allow(clippy::too_many_arguments)]
pub fn general_milestone_save_impl(
    db: &Db,
    id: Option<String>,
    project_id: String,
    title: String,
    target_date: Option<String>,
    status: Option<String>,
    note: Option<String>,
    linked_item_id: Option<String>,
    linked_task_id: Option<String>,
    sort_order: Option<i64>,
) -> AppResult<GeneralMilestoneSaved> {
    db.with_transaction(|conn| {
        let before = id
            .as_deref()
            .map(str::trim)
            .filter(|id| !id.is_empty())
            .map(|id| general_milestone_read_in_conn(conn, id).map(|row| row.updated_at))
            .transpose()?
            .unwrap_or_default();
        let milestone = general_milestone_save_in_conn(
            conn,
            id,
            project_id,
            title,
            target_date,
            status,
            note,
            linked_item_id,
            linked_task_id,
            sort_order,
        )?;
        crate::agent_access::domains::revision::note_ui_write(
            conn,
            "general.milestone",
            &milestone.id,
            &before,
            &milestone.updated_at,
        )?;
        Ok(GeneralMilestoneSaved { milestone })
    })
}

/// UI 与 Agent 共用的业务核心；事务和版本推进由调用方负责。
#[allow(clippy::too_many_arguments)]
pub(crate) fn general_milestone_save_in_conn(
    conn: &Connection,
    id: Option<String>,
    project_id: String,
    title: String,
    target_date: Option<String>,
    status: Option<String>,
    note: Option<String>,
    linked_item_id: Option<String>,
    linked_task_id: Option<String>,
    sort_order: Option<i64>,
) -> AppResult<GeneralMilestone> {
    let title = validate_text(&title, "里程碑名称", MAX_TITLE_CHARS, false)?;
    let target_date = validate_date(target_date)?;
    let status = match status {
        None => "open".to_string(),
        Some(value) => {
            let value = value.trim().to_string();
            if !MILESTONE_STATUSES.contains(&value.as_str()) {
                return Err(AppError::Validation(format!(
                    "里程碑状态只允许 {} 之一",
                    MILESTONE_STATUSES.join(" | ")
                )));
            }
            value
        }
    };
    let note = validate_text(
        &note.unwrap_or_default(),
        "里程碑备注",
        MAX_NOTE_CHARS,
        true,
    )?;
    let linked_item_id = validate_optional_id(linked_item_id, "关联事项")?;
    let linked_task_id = validate_optional_id(linked_task_id, "关联任务")?;
    let sort_order = sort_order.unwrap_or(0);
    if !(-1_000_000..=1_000_000).contains(&sort_order) {
        return Err(AppError::Validation("排序值超出范围".into()));
    }
    let project_id = project_id.trim().to_string();
    let id = id.map(|s| s.trim().to_string()).filter(|s| !s.is_empty());

    let saved_id = {
        ensure_general_project(conn, &project_id, true)?;
        if let Some(item_id) = &linked_item_id {
            let item_project: Option<String> = conn
                .query_row(
                    "SELECT project_id FROM workspace_items WHERE id = ?1",
                    params![item_id],
                    |r| r.get(0),
                )
                .optional()?;
            match item_project {
                Some(p) if p == project_id => {}
                Some(_) => return Err(AppError::Validation("关联事项不属于当前项目".into())),
                None => return Err(AppError::NotFound("关联事项不存在".into())),
            }
        }
        if let Some(task_id) = &linked_task_id {
            // 与关联事项同口径：任务必须已通过 workspace_task_links 关联到当前项目，
            // 不允许跨项目弱引用其他项目的任务。
            let linked: Option<()> = conn
                .query_row(
                    "SELECT 1 FROM workspace_task_links WHERE project_id = ?1 AND task_id = ?2",
                    params![project_id, task_id],
                    |_| Ok(()),
                )
                .optional()?;
            match linked {
                Some(_) => {}
                None => {
                    let task_exists = conn
                        .query_row(
                            "SELECT 1 FROM tasks WHERE id = ?1",
                            params![task_id],
                            |_| Ok(()),
                        )
                        .optional()?
                        .is_some();
                    if task_exists {
                        return Err(AppError::Validation("关联任务不属于当前项目".into()));
                    }
                    return Err(AppError::NotFound(format!("关联任务不存在: {task_id}")));
                }
            }
        }
        match id {
            None => {
                let new_id = uuid::Uuid::new_v4().to_string();
                let now = now_iso();
                conn.execute(
                    "INSERT INTO general_milestones
                     (id, project_id, title, target_date, status, note, sort_order,
                      linked_item_id, linked_task_id, created_at, updated_at)
                     VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?10)",
                    params![
                        new_id,
                        project_id,
                        title,
                        target_date,
                        status,
                        note,
                        sort_order,
                        linked_item_id,
                        linked_task_id,
                        now
                    ],
                )?;
                Ok::<String, AppError>(new_id)
            }
            Some(id) => {
                let existing_project: Option<String> = conn
                    .query_row(
                        "SELECT project_id FROM general_milestones WHERE id = ?1",
                        params![id],
                        |r| r.get(0),
                    )
                    .optional()?;
                let Some(existing_project) = existing_project else {
                    return Err(AppError::NotFound(format!("里程碑不存在: {id}")));
                };
                if existing_project != project_id {
                    return Err(AppError::Validation("里程碑所属项目不可变更".into()));
                }
                let now = now_iso();
                conn.execute(
                    "UPDATE general_milestones
                     SET title = ?1, target_date = ?2, status = ?3, note = ?4,
                         sort_order = ?5, linked_item_id = ?6, linked_task_id = ?7,
                         updated_at = ?8
                     WHERE id = ?9",
                    params![
                        title,
                        target_date,
                        status,
                        note,
                        sort_order,
                        linked_item_id,
                        linked_task_id,
                        now,
                        id
                    ],
                )?;
                Ok::<String, AppError>(id)
            }
        }
    }?;
    general_milestone_read_in_conn(conn, &saved_id)
}

pub fn general_milestone_delete_impl(db: &Db, id: &str) -> AppResult<GeneralOk> {
    db.with_transaction(|conn| {
        let project_id = milestone_project_id(conn, id)?;
        ensure_general_project(conn, &project_id, true)?;
        conn.execute("DELETE FROM general_milestones WHERE id = ?1", params![id])?;
        Ok(())
    })?;
    Ok(GeneralOk { ok: true })
}
