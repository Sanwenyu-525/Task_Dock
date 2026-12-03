//! 统计与活动记录。

use super::*;

pub(crate) fn count_by(conn: &Connection, sql: &str, project_id: &str) -> AppResult<i64> {
    conn.query_row(sql, params![project_id], |r| r.get(0))
        .map_err(AppError::from)
}

pub(crate) fn general_stats_summary_in_conn(
    conn: &Connection,
    project_id: &str,
) -> AppResult<GeneralStatsSummary> {
    ensure_general_project(conn, project_id, false)?;
    let total_items = count_by(
        conn,
        "SELECT COUNT(*) FROM workspace_items WHERE project_id = ?1",
        project_id,
    )?;
    let todo_items = count_by(
        conn,
        "SELECT COUNT(*) FROM workspace_items WHERE project_id = ?1 AND status = 'todo'",
        project_id,
    )?;
    let doing_items = count_by(
        conn,
        "SELECT COUNT(*) FROM workspace_items WHERE project_id = ?1 AND status = 'doing'",
        project_id,
    )?;
    let blocked_items = count_by(
        conn,
        "SELECT COUNT(*) FROM workspace_items WHERE project_id = ?1 AND status = 'blocked'",
        project_id,
    )?;
    let done_items = count_by(
        conn,
        "SELECT COUNT(*) FROM workspace_items WHERE project_id = ?1 AND status = 'done'",
        project_id,
    )?;

    let milestones_total = count_by(
        conn,
        "SELECT COUNT(*) FROM general_milestones WHERE project_id = ?1",
        project_id,
    )?;
    let milestones_open = count_by(
        conn,
        "SELECT COUNT(*) FROM general_milestones WHERE project_id = ?1 AND status = 'open'",
        project_id,
    )?;
    let milestones_done = count_by(
        conn,
        "SELECT COUNT(*) FROM general_milestones WHERE project_id = ?1 AND status = 'done'",
        project_id,
    )?;
    let milestones_skipped = count_by(
        conn,
        "SELECT COUNT(*) FROM general_milestones WHERE project_id = ?1 AND status = 'skipped'",
        project_id,
    )?;

    let linked_tasks = count_by(
        conn,
        "SELECT COUNT(*) FROM workspace_task_links WHERE project_id = ?1",
        project_id,
    )?;

    let materials_total = count_by(
        conn,
        "SELECT COUNT(*) FROM general_materials WHERE project_id = ?1",
        project_id,
    )?;

    Ok(GeneralStatsSummary {
        total_items,
        todo_items,
        doing_items,
        blocked_items,
        done_items,
        milestones_total,
        milestones_open,
        milestones_done,
        milestones_skipped,
        linked_tasks,
        materials_total,
    })
}

pub fn general_stats_impl(db: &Db, project_id: &str) -> AppResult<GeneralStatsReport> {
    let stats = db.with_read(|conn| {
        let summary = general_stats_summary_in_conn(conn, project_id)?;

        // 当前里程碑：状态 open，优先有目标日期且日期最近的，其次最早创建的。
        let current_milestone = conn
            .query_row(
                "SELECT id, project_id, title, target_date, status, note, sort_order,
                        linked_item_id, linked_task_id, created_at, updated_at
                 FROM general_milestones
                 WHERE project_id = ?1 AND status = 'open'
                 ORDER BY (target_date IS NULL), target_date, created_at, id
                 LIMIT 1",
                params![project_id],
                |row| row_to_milestone(conn, row),
            )
            .optional()?;

        // 活动记录：从事项/里程碑/资料/任务关联的真实时间戳推导，不编造事件。
        let mut events: Vec<GeneralActivityEvent> = Vec::new();

        let mut item_stmt = conn.prepare(
            "SELECT id, title, status, updated_at FROM workspace_items
             WHERE project_id = ?1 ORDER BY updated_at DESC LIMIT 20",
        )?;
        for row in item_stmt.query_map(params![project_id], |r| {
            Ok(GeneralActivityEvent {
                kind: "item".into(),
                ref_id: r.get(0)?,
                title: r.get(1)?,
                status: Some(r.get(2)?),
                at: r.get(3)?,
            })
        })? {
            events.push(row?);
        }

        let mut milestone_stmt = conn.prepare(
            "SELECT id, title, status, updated_at FROM general_milestones
             WHERE project_id = ?1 ORDER BY updated_at DESC LIMIT 20",
        )?;
        for row in milestone_stmt.query_map(params![project_id], |r| {
            Ok(GeneralActivityEvent {
                kind: "milestone".into(),
                ref_id: r.get(0)?,
                title: r.get(1)?,
                status: Some(r.get(2)?),
                at: r.get(3)?,
            })
        })? {
            events.push(row?);
        }

        let mut material_stmt = conn.prepare(
            "SELECT id, title, kind, created_at FROM general_materials
             WHERE project_id = ?1 ORDER BY created_at DESC LIMIT 20",
        )?;
        for row in material_stmt.query_map(params![project_id], |r| {
            Ok(GeneralActivityEvent {
                kind: "material".into(),
                ref_id: r.get(0)?,
                title: r.get(1)?,
                status: Some(r.get(2)?),
                at: r.get(3)?,
            })
        })? {
            events.push(row?);
        }

        let mut link_stmt = conn.prepare(
            "SELECT l.task_id, t.title, l.created_at
             FROM workspace_task_links l
             JOIN tasks t ON t.id = l.task_id
             WHERE l.project_id = ?1 ORDER BY l.created_at DESC LIMIT 20",
        )?;
        for row in link_stmt.query_map(params![project_id], |r| {
            Ok(GeneralActivityEvent {
                kind: "taskLink".into(),
                ref_id: r.get(0)?,
                title: r.get(1)?,
                status: None,
                at: r.get(2)?,
            })
        })? {
            events.push(row?);
        }

        events.sort_by(|a, b| b.at.cmp(&a.at));
        events.truncate(20);

        let mut materials_alive = 0i64;
        let mut mat_stmt =
            conn.prepare("SELECT kind, path FROM general_materials WHERE project_id = ?1")?;
        for row in mat_stmt.query_map(params![project_id], |r| {
            Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?))
        })? {
            let (kind, path) = row?;
            if material_alive(conn, &kind, &path).0 {
                materials_alive += 1;
            }
        }

        Ok(GeneralStats {
            total_items: summary.total_items,
            todo_items: summary.todo_items,
            doing_items: summary.doing_items,
            blocked_items: summary.blocked_items,
            done_items: summary.done_items,
            milestones_total: summary.milestones_total,
            milestones_open: summary.milestones_open,
            milestones_done: summary.milestones_done,
            milestones_skipped: summary.milestones_skipped,
            linked_tasks: summary.linked_tasks,
            materials_total: summary.materials_total,
            materials_alive,
            current_milestone,
            recent_activity: events,
        })
    })?;
    Ok(GeneralStatsReport { stats })
}
