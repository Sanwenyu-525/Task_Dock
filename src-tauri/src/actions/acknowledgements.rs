//! 确认/撤销只写确认记录与通知已读位，目标查询不执行导航。
use rusqlite::{params, OptionalExtension};

use crate::db::Db;
use crate::error::{AppError, AppResult};

/// 标记已处理（幂等）。ID 为 `run:<轮次>` / `notification:<通知>`。
/// 只写确认表与通知已读状态，绝不修改 Agent 轮次/会话状态。
pub fn ack(db: &Db, ids: &[String]) -> AppResult<usize> {
    if ids.is_empty() {
        return Ok(0);
    }
    let now = crate::agents::now_iso();
    db.with_conn(|conn| {
        let tx = conn.unchecked_transaction()?;
        let mut n = 0usize;
        for id in ids.iter().take(500) {
            if let Some(notification_id) = id.strip_prefix("notification:") {
                n += tx.execute(
                    "INSERT OR IGNORE INTO action_acks (event_id, acked_at) VALUES (?1, ?2)",
                    params![id, now],
                )?;
                tx.execute(
                    "UPDATE notification_history SET is_read = 1 WHERE id = ?1",
                    params![notification_id],
                )?;
            } else if let Some(run_id) = id.strip_prefix("run:") {
                n += tx.execute(
                    "INSERT OR IGNORE INTO action_acks (event_id, acked_at) VALUES (?1, ?2)",
                    params![id, now],
                )?;
                tx.execute(
                    "UPDATE notification_history SET is_read = 1 \
                     WHERE ref_type = 'agent_run' AND ref_id = ?1 \
                       AND kind IN ('agent_waiting','agent_failed')",
                    params![run_id],
                )?;
            } else {
                // 兼容旧版按事件 ID 的确认记录：仍记录，但不改任何 Agent 状态
                n += tx.execute(
                    "INSERT OR IGNORE INTO action_acks (event_id, acked_at) VALUES (?1, ?2)",
                    params![id, now],
                )?;
            }
        }
        tx.commit()?;
        Ok(n)
    })
}

/// 取消已处理标记（误点恢复）。
pub fn unack(db: &Db, ids: &[String]) -> AppResult<usize> {
    if ids.is_empty() {
        return Ok(0);
    }
    db.with_conn(|conn| {
        let tx = conn.unchecked_transaction()?;
        let mut n = 0usize;
        for id in ids.iter().take(500) {
            n += tx.execute("DELETE FROM action_acks WHERE event_id = ?1", params![id])?;
            if let Some(notification_id) = id.strip_prefix("notification:") {
                tx.execute(
                    "UPDATE notification_history SET is_read = 0 WHERE id = ?1",
                    params![notification_id],
                )?;
            } else if let Some(run_id) = id.strip_prefix("run:") {
                tx.execute(
                    "UPDATE notification_history SET is_read = 0 \
                     WHERE ref_type = 'agent_run' AND ref_id = ?1 \
                       AND kind IN ('agent_waiting','agent_failed')",
                    params![run_id],
                )?;
            }
        }
        tx.commit()?;
        Ok(n)
    })
}

pub fn open_session_target(
    db: &Db,
    source_id: &str,
    session_id: &str,
) -> AppResult<Option<String>> {
    db.with_conn(|conn| {
        conn.query_row(
            "SELECT id FROM navigation_targets
             WHERE target_type = 'agent_session' AND agent_source_id = ?1 AND agent_session_id = ?2
             LIMIT 1",
            params![source_id, session_id],
            |r| r.get::<_, String>(0),
        )
        .optional()
        .map_err(AppError::from)
    })
}
