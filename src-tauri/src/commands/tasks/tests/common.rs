//! 文件工作空间测试共享夹具。

use super::*;

pub(crate) fn db() -> Db {
    Db::open_in_memory().unwrap()
}

pub(crate) fn create(
    db: &Db,
    title: &str,
    due_at: Option<String>,
    recurrence: Option<crate::recurrence::RecurrenceRuleInput>,
) -> Task {
    create_task_inner(
        db,
        TaskInput {
            title: title.into(),
            due_at: tri(due_at),
            recurrence: recurrence.map(Some),
            ..Default::default()
        },
    )
    .unwrap()
}

// ── 智能日程提醒 2.0：by_setpos 规则 / 延后撤销 / 倒计时数据源 ──

pub(crate) fn pending_remind_at(db: &Db, task_id: &str) -> Option<String> {
    db.with_conn(|c| {
        Ok(c.query_row(
            "SELECT MIN(remind_at) FROM task_reminders WHERE task_id = ?1 AND fired = 0",
            rusqlite::params![task_id],
            |r| r.get(0),
        )?)
    })
    .unwrap()
}

/// 测试辅助：直接改状态与完成时间（生产写入走 toggle_task）。
pub(crate) fn set_status(db: &Db, id: &str, status: &str, completed_at: Option<&str>) {
    db.with_conn(|c| {
        c.execute(
            "UPDATE tasks SET status = ?1, completed_at = ?2 WHERE id = ?3",
            rusqlite::params![status, completed_at, id],
        )?;
        Ok(())
    })
    .unwrap();
}

// ── 任务提醒联动（v41）────────────────────────────────────

pub(crate) fn seed_scenario(db: &Db, id: &str, name: &str) {
    db.with_conn(|c| {
            c.execute(
                "INSERT INTO scenarios (id, name, apps_json, urls_json, folders_json, created_at, updated_at)
                 VALUES (?1, ?2, '[]', '[]', '[]', '2026-11-08T00:00:00+00:00', '2026-11-08T00:00:00+00:00')",
                rusqlite::params![id, name],
            )?;
            Ok::<_, AppError>(())
        })
        .unwrap();
}

pub(crate) fn seed_snapshot(db: &Db, id: &str, name: &str) {
    db.with_conn(|c| {
            c.execute(
                "INSERT INTO workspace_snapshots (id, name, note, source, item_count, created_at, updated_at)
                 VALUES (?1, ?2, '', 'manual', 0, '2026-11-08T00:00:00+00:00', '2026-11-08T00:00:00+00:00')",
                rusqlite::params![id, name],
            )?;
            Ok::<_, AppError>(())
        })
        .unwrap();
}
