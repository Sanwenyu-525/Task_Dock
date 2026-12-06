//! 桌面与 Agent 共用的完成写入。调用方持有事务，并决定如何处理未推进的期次。

use chrono::Utc;
use rusqlite::{params, Connection};

use super::get_task_in_conn;
use crate::db::Task;
use crate::error::{AppError, AppResult};
use crate::scheduler::{advance_recurrence_tx, AdvanceOutcome};
use crate::task_analytics::record_completion;

/// 按所读版本标记完成，同步关闭待触发提醒并记录完成事件。
pub fn mark_task_completed(conn: &Connection, id: &str, task: &Task, now: &str) -> AppResult<Task> {
    let changed = conn.execute(
        "UPDATE tasks SET status='completed', completed_at=?1, updated_at=?1
         WHERE id=?2 AND status='pending' AND updated_at=?3",
        params![now, id, task.updated_at],
    )?;
    if changed != 1 {
        return Err(AppError::Conflict("任务已发生变化，请刷新后重试".into()));
    }
    conn.execute(
        "UPDATE task_reminders SET fired=1, fired_at=?1 WHERE task_id=?2 AND fired=0",
        params![now, id],
    )?;
    record_completion(
        conn,
        id,
        now,
        task.due_at.as_deref(),
        &task.category,
        task.priority as i64,
        "once",
    )?;
    get_task_in_conn(conn, id)
}

/// 用快照的 due_at 识别用户完成的期次。调度器自动推进时直接调用推进函数。
pub(crate) fn complete_occurrence_tx(
    conn: &Connection,
    task: &Task,
    now: &str,
) -> AppResult<AdvanceOutcome> {
    let outcome = advance_recurrence_tx(conn, &task.id, task.due_at.as_deref(), &Utc::now())?;
    if let AdvanceOutcome::Advanced { from_due, .. } = &outcome {
        record_completion(
            conn,
            &task.id,
            now,
            from_due.as_deref(),
            &task.category,
            task.priority as i64,
            "recurring",
        )?;
    }
    Ok(outcome)
}
