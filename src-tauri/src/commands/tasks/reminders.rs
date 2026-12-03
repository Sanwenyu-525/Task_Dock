use super::*;

/// 延后结果：前端据此展示真实下次通知时间，并提供「撤销」。
#[derive(Debug, Clone, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SnoozeResult {
    pub task_id: String,
    pub task_title: String,
    /// 本次实际后移的提醒（不含任何未被本次触碰的行）
    pub changed: Vec<SnoozeChange>,
    /// 无未触发提醒时补建的一次性提醒 id（撤销时应删除该行而非恢复）
    pub inserted_id: Option<String>,
    /// 延后后的真实下次通知时间（task_reminders 聚合，非 tasks.due_at）
    pub next_remind_at: String,
}

/// 稍后提醒：把当前未触发的提醒整体后移 N 分钟。
///
/// P0 修复（v0.4）：旧实现「删光未触发提醒 + 插一条 custom」，把重复任务赖以推进的
/// due 提醒一并销毁 —— custom 触发不会推进 recurrence，任务从此卡死。
/// 现实现原地后移（保留 kind 与 occurrence 标识）：
/// - 重复任务的 due 提醒保留 kind='due'，snooze 到点触发后照常推进到下一期；
/// - 单事务完成；`UPDATE ... WHERE fired = 0` 与调度器的条件领取原子竞争，
///   同一秒内「领取成功」与「延后成功」只会有其一；
/// - 已完成任务的提醒在完成时已标记 fired，这里再显式拒绝，避免给
///   已完成任务补建一次性提醒（幽灵通知源）。
///
/// 撤销语义（v0.7 智能日程提醒 2.0）：返回本次实际改动的行及延前/延后值。
/// 撤销按 (id, snoozed_to, fired=0) 条件恢复——行已被再次延后、编辑、
/// 触发或删除时撤销自动失效（恢复 0 行），不会被旧撤销覆盖新状态。
pub fn snooze_reminder_inner(db: &Db, task_id: &str, minutes: i64) -> AppResult<SnoozeResult> {
    let minutes = minutes.clamp(1, 24 * 60);
    let target = (Utc::now() + Duration::minutes(minutes)).to_rfc3339();
    db.with_conn(|conn| {
        let row: Option<(String, String)> = conn
            .query_row(
                "SELECT title, status FROM tasks WHERE id = ?1",
                rusqlite::params![task_id],
                |r| Ok((r.get(0)?, r.get(1)?)),
            )
            .optional()?;
        let Some((task_title, status)) = row else {
            return Err(AppError::NotFound(format!("任务不存在: {}", task_id)));
        };
        if status != "pending" {
            return Err(AppError::Validation(format!(
                "任务已完成，无法延后提醒（当前状态: {}）",
                status
            )));
        }
        let tx = conn.unchecked_transaction()?;
        // 先读后写在同一事务内：SQLite 写锁保证与调度器领取（条件 UPDATE fired 0→1）
        // 串行化，不存在「读出未触发、领取后又被后移」的窗口。
        let mut changed: Vec<SnoozeChange> = Vec::new();
        {
            let mut stmt =
                tx.prepare("SELECT id, remind_at FROM task_reminders WHERE task_id = ?1 AND fired = 0")?;
            let rows = stmt.query_map(rusqlite::params![task_id], |r| {
                Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?))
            })?;
            for row in rows {
                let (id, old) = row?;
                changed.push(SnoozeChange {
                    id,
                    snoozed_to: target.clone(),
                    restore_to: old,
                });
            }
        }
        let inserted_id = if changed.is_empty() {
            // 没有未触发的提醒（如全部已触发后从通知中心 snooze）：补一条一次性提醒
            let id = uuid::Uuid::new_v4().to_string();
            tx.execute(
                "INSERT OR IGNORE INTO task_reminders (id, task_id, remind_at, occurrence, kind, fired, fired_at)
                 VALUES (?1, ?2, ?3, ?3, 'custom', 0, NULL)",
                rusqlite::params![id, task_id, target],
            )?;
            Some(id)
        } else {
            tx.execute(
                "UPDATE task_reminders SET remind_at = ?1 WHERE task_id = ?2 AND fired = 0",
                rusqlite::params![target, task_id],
            )?;
            None
        };
        tx.commit()?;
        Ok(SnoozeResult {
            task_id: task_id.to_string(),
            task_title,
            changed,
            inserted_id,
            next_remind_at: target,
        })
    })
}

/// 撤销一次延后：只恢复仍然处于「本次延后后状态」的行。
///
/// - 恢复条件：`id 相同 AND fired = 0 AND remind_at = snoozed_to`——
///   行在此之后被再次延后 / 编辑 / 触发 / 删除时，条件不成立，跳过该行；
/// - 补建的一次性提醒（inserted_id）按同条件删除（未触发且未被改期才删）；
/// - 返回 (restored, dropped)：恢复的行数与删除的补建行数，供 UI 如实反馈。
pub fn undo_snooze_inner(
    db: &Db,
    task_id: &str,
    changes: &[SnoozeChange],
    inserted_id: Option<&str>,
) -> AppResult<(usize, usize)> {
    if changes.is_empty() && inserted_id.is_none() {
        return Err(AppError::Validation("没有可撤销的延后记录".into()));
    }
    db.with_conn(|conn| {
        let tx = conn.unchecked_transaction()?;
        let mut restored = 0usize;
        for c in changes {
            restored += tx.execute(
                "UPDATE task_reminders SET remind_at = ?1
                 WHERE id = ?2 AND task_id = ?3 AND fired = 0 AND remind_at = ?4",
                rusqlite::params![c.restore_to, c.id, task_id, c.snoozed_to],
            )?;
        }
        let mut dropped = 0usize;
        if let Some(id) = inserted_id {
            dropped += tx.execute(
                "DELETE FROM task_reminders
                 WHERE id = ?1 AND task_id = ?2 AND fired = 0 AND kind = 'custom'",
                rusqlite::params![id, task_id],
            )?;
        }
        tx.commit()?;
        Ok((restored, dropped))
    })
}

/// 进行中的提醒（倒计时面板数据源）：未触发提醒 + 任务信息。
///
/// 只读聚合，不轮询由前端在 reminder-fired / reminder-snoozed / 任务刷新时拉取；
/// 每任务最早一条（倒计时按 remind_at 绝对时间换算，不在前端保存剩余秒数）。
#[derive(Debug, Clone, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ActiveReminder {
    pub reminder_id: String,
    pub task_id: String,
    pub task_title: String,
    pub remind_at: String,
    pub occurrence: String,
    pub kind: String,
    /// 原定时间（occurrence）；与 remind_at 不同 = 已被延后
    pub snoozed: bool,
    pub task_status: String,
    pub has_recurrence: bool,
}
