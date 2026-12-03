use super::*;

/// 统计内核（命令层与 MCP 共用，避免两套口径）。
pub fn task_stats_inner(db: &Db) -> AppResult<TaskStats> {
    let (today_start, tomorrow_start) = local_day_bounds();
    let now = now_iso();
    db.with_conn(|conn| {
        let count = |sql: &str, p: &[&dyn rusqlite::ToSql]| -> AppResult<i64> {
            Ok(conn.query_row(sql, p, |r| r.get(0))?)
        };
        let pending = count(
            "SELECT COUNT(*) FROM tasks WHERE status = 'pending'",
            &[],
        )?;
        let overdue = count(
            "SELECT COUNT(*) FROM tasks WHERE status = 'pending' AND due_at IS NOT NULL AND due_at < ?1",
            &[&now],
        )?;
        let due_today = count(
            "SELECT COUNT(*) FROM tasks WHERE status = 'pending' AND due_at IS NOT NULL AND due_at >= ?1 AND due_at < ?2",
            &[&today_start.to_rfc3339() as &dyn rusqlite::ToSql, &tomorrow_start.to_rfc3339()],
        )?;
        let completed_today = count(
            "SELECT COUNT(*) FROM tasks WHERE status = 'completed' AND completed_at IS NOT NULL AND completed_at >= ?1",
            &[&today_start.to_rfc3339()],
        )?;
        let next_due_at: Option<String> = conn
            .query_row(
                "SELECT MIN(due_at) FROM tasks WHERE status = 'pending' AND due_at IS NOT NULL AND due_at >= ?1",
                rusqlite::params![now],
                |r| r.get(0),
            )
            .unwrap_or(None);
        Ok(TaskStats { pending, overdue, due_today, completed_today, next_due_at })
    })
}

/// 在调用方事务内创建任务（规则、任务、提醒行同一事务）。
///
/// 供 `create_task_inner` 与快速捕获提交共用：**不提交**，事务边界由调用方
/// 决定；任何失败都随调用方事务整体回滚。返回新任务 id。
pub fn create_task_tx(tx: &rusqlite::Connection, input: TaskInput) -> AppResult<String> {
    check_title(&input.title)?;
    // 新建：Keep 与 Clear 等价（库里本来就没有值）
    let due = parse_time_field(&input.due_at)?;
    let remind = parse_time_field(&input.remind_at)?;
    let priority = input.priority.unwrap_or(2).min(3);
    let advance = input.advance_minutes.unwrap_or(0).max(0);
    let tags = input.tags.unwrap_or_default();
    if tags.len() > 20 {
        return Err(AppError::Validation("标签最多 20 个".into()));
    }
    let now = now_iso();
    let id = uuid::Uuid::new_v4().to_string();
    let due_iso = resolve_time(&None, &due);
    let remind_iso = resolve_time(&None, &remind);
    let anchor_date = as_utc(&due_iso)
        .map(|d| {
            d.with_timezone(&Local)
                .date_naive()
                .format("%Y-%m-%d")
                .to_string()
        })
        .unwrap_or_else(|| Local::now().date_naive().format("%Y-%m-%d").to_string());

    let rule_id = match &input.recurrence {
        Some(Some(r)) if !r.freq.is_empty() => insert_rule_tx(tx, r, &anchor_date)?,
        _ => None,
    };
    tx.execute(
        "INSERT INTO tasks (id, title, description, priority, status, category, tags, due_at, remind_at, advance_minutes, recurrence_rule_id, created_at, updated_at, completed_at)
         VALUES (?1, ?2, ?3, ?4, 'pending', ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?11, NULL)",
        rusqlite::params![
            id,
            input.title.trim(),
            input.description.trim(),
            priority as i64,
            input.category.clone().unwrap_or_default(),
            serde_json::to_string(&tags)?,
            due_iso,
            remind_iso,
            advance,
            rule_id,
            now,
        ],
    )?;
    rebuild_reminders_tx(tx, &id, due_iso.as_deref(), remind_iso.as_deref(), advance)?;
    Ok(id)
}

/// 创建任务的核心逻辑（命令与内部调用共用）。
/// 规则、任务、提醒行在同一个事务内写入：中途失败不会留下无提醒的任务或孤儿规则。
pub fn create_task_inner(db: &Db, input: TaskInput) -> AppResult<Task> {
    let id = db.with_conn(|conn| {
        let tx = conn.unchecked_transaction()?;
        let id = create_task_tx(&tx, input)?;
        tx.commit()?;
        Ok::<_, AppError>(id)
    })?;
    get_task(db, &id)
}

/// CAS 更新的可测试核心（命令层只做参数转换）。
pub fn update_task_cas_inner(
    db: &Db,
    id: &str,
    input: TaskInput,
    expected_updated_at: Option<&str>,
) -> AppResult<Task> {
    let expected = expected_updated_at
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_string);
    db.with_transaction(|conn| {
        if let Some(expected) = expected.as_deref() {
            let current = get_task_in_conn(conn, id)?;
            if current.updated_at != expected {
                return Err(AppError::Conflict(format!(
                    "任务已被其他来源更新（当前 updated_at={}，提交基准 {expected}）；请重新加载后再保存",
                    current.updated_at
                )));
            }
        }
        update_task_in_conn(conn, id, input)
    })
}

/// 更新核心：规则更新、任务更新及必要的提醒重建在同一个事务内。
/// 旧实现先删旧规则再更新任务（错误被 `let _ =` 吞掉），中途失败会让
/// ON DELETE SET NULL 静默吃掉任务的重复规则。
pub fn update_task_inner(db: &Db, id: &str, input: TaskInput) -> AppResult<Task> {
    db.with_conn(|conn| {
        let tx = conn.unchecked_transaction()?;
        let task = update_task_in_conn(&tx, id, input)?;
        tx.commit()?;
        Ok(task)
    })
}

/// 在调用方事务内更新任务（MCP 与命令层共用）。校验、规则更新、任务更新、
/// 提醒重建、三态时间解析全部与命令层一致；不提交，失败随调用方事务整体回滚。
pub fn update_task_in_conn(
    conn: &rusqlite::Connection,
    id: &str,
    input: TaskInput,
) -> AppResult<Task> {
    check_title(&input.title)?;
    let existing = get_task_in_conn(conn, id)?;
    // P0 修复：三态解析。此前 `Option<String>` 把「没传」与「清空」压成同一个
    // None，编辑任务（例如只改标题）会把独立的 remind_at 写成 NULL，
    // 用户的提醒被静默删除。现在只有显式 null 才会清空。
    let due_upd = parse_time_field(&input.due_at)?;
    let remind_upd = parse_time_field(&input.remind_at)?;
    let due_iso = resolve_time(&existing.due_at, &due_upd);
    let remind_iso = resolve_time(&existing.remind_at, &remind_upd);
    let due_dt = as_utc(&due_iso);
    let priority = input.priority.unwrap_or(existing.priority).min(3);
    let advance = input
        .advance_minutes
        .unwrap_or(existing.advance_minutes)
        .max(0);
    let tags = input.tags.unwrap_or(existing.tags.clone());
    let now = now_iso();

    let mut next_rule: Option<String> = existing.recurrence.as_ref().map(|r| r.id.clone());
    match &input.recurrence {
        // 界面没有提供 until/anchor 编辑；修改规则时保留它们及现有 ID。
        Some(Some(r)) if !r.freq.is_empty() => {
            crate::recurrence::validate_rule(r).map_err(AppError::Validation)?;
            if let Some(old) = &next_rule {
                conn.execute(
                    "UPDATE recurrence_rules SET freq = ?1, interval = ?2, by_weekday = ?3, by_monthday = ?4, by_setpos = ?5 WHERE id = ?6",
                    rusqlite::params![r.freq, r.interval.max(1), serde_json::to_string(&r.by_weekday)?, r.by_monthday, r.by_setpos, old],
                )?;
            } else {
                let anchor_date = due_dt
                    .map(|d| {
                        d.with_timezone(&Local)
                            .date_naive()
                            .format("%Y-%m-%d")
                            .to_string()
                    })
                    .unwrap_or_else(|| Local::now().date_naive().format("%Y-%m-%d").to_string());
                next_rule = insert_rule_tx(conn, r, &anchor_date)?;
            }
        }
        // 显式 null：用户选择了「不重复」
        // （空 freq 的对象也按「不重复」处理，与前端空表单一致）
        Some(None) | Some(Some(_)) => {
            if let Some(old) = &next_rule {
                conn.execute(
                    "DELETE FROM recurrence_rules WHERE id = ?1",
                    rusqlite::params![old],
                )?;
                next_rule = None;
            }
        }
        // 未提供：保持原规则不变（这就是本次修复的核心）
        None => {}
    }
    conn.execute(
        "UPDATE tasks SET title = ?1, description = ?2, priority = ?3, category = ?4, tags = ?5,
           due_at = ?6, remind_at = ?7, advance_minutes = ?8, recurrence_rule_id = ?9, updated_at = ?10
         WHERE id = ?11",
        rusqlite::params![
            input.title.trim(),
            input.description.trim(),
            priority as i64,
            input.category.clone().unwrap_or(existing.category.clone()),
            serde_json::to_string(&tags)?,
            due_iso,
            remind_iso,
            advance,
            next_rule,
            now,
            id,
        ],
    )?;
    if due_iso != existing.due_at
        || remind_iso != existing.remind_at
        || advance != existing.advance_minutes
    {
        rebuild_reminders_tx(conn, id, due_iso.as_deref(), remind_iso.as_deref(), advance)?;
    }
    get_task_in_conn(conn, id)
}

/// 切换完成状态的核心逻辑（命令与测试共用）。
///
/// 完成 / 重新打开时同步维护完成事件表（`task_analytics`）：
/// - 普通任务完成：状态、提醒、完成事件在同一事务，避免「完成了但没记上」；
/// - 重复任务完成：期次推进（含提醒重建）与本期完成事件在同一事务内提交，
///   任意一步失败整体回滚，不会出现「任务已进入下一期但历史完成事件丢失」；
/// - 重新打开：删除同一完成时间的用户事件，避免重开后仍计入历史完成。
pub fn toggle_task_inner(db: &Db, id: &str) -> AppResult<Task> {
    toggle_task_checked(db, id, None)
}

pub fn toggle_task_checked(db: &Db, id: &str, undo_updated_at: Option<&str>) -> AppResult<Task> {
    let task = get_task(db, id)?;
    if undo_updated_at.is_some() && task.status != "completed" {
        return Err(AppError::Conflict(
            "任务已发生变化，无法撤销该次完成".into(),
        ));
    }
    let now = now_iso();
    if task.status == "pending" {
        if task.recurrence.is_some() {
            // 重复任务：完成即推进到下一次，任务本身保持 pending（循环任务）。
            //
            // 期次身份 = 进入本函数时读到的 due_at。推进函数用 `WHERE due_at IS ?`
            // 做 CAS：并发双击时只有一个请求能把期次推进，后到者得到 Conflict，
            // 既不重复推进也不重复写事件。只有 AdvanceOutcome::Advanced 才记事件，
            // 因此自动到期推进（调度器）不会被误记成用户完成。
            return db.with_conn(|conn| {
                let tx = conn.unchecked_transaction()?;
                let outcome = crate::scheduler::advance_recurrence_tx(
                    &tx,
                    id,
                    task.due_at.as_deref(),
                    &Utc::now(),
                )?;
                if let crate::scheduler::AdvanceOutcome::Advanced { from_due, .. } = &outcome {
                    crate::task_analytics::record_completion(
                        &tx,
                        id,
                        &now,
                        from_due.as_deref(),
                        &task.category,
                        task.priority as i64,
                        "recurring",
                    )?;
                }
                let updated = get_task_in_conn(&tx, id)?;
                tx.commit()?;
                tracing::debug!(task_id = %id, ?outcome, "重复任务完成处理完成");
                Ok(updated)
            });
        }
        db.with_conn(|conn| {
            let tx = conn.unchecked_transaction()?;
            let changed = tx.execute(
                "UPDATE tasks SET status = 'completed', completed_at = ?1, updated_at = ?1 WHERE id = ?2 AND status = 'pending' AND updated_at = ?3",
                rusqlite::params![now, id, task.updated_at],
            )?;
            if changed != 1 {
                return Err(AppError::Conflict("任务已发生变化，请刷新后重试".into()));
            }
            tx.execute(
                "UPDATE task_reminders SET fired = 1, fired_at = ?1 WHERE task_id = ?2 AND fired = 0",
                rusqlite::params![now, id],
            )?;
            crate::task_analytics::record_completion(
                &tx,
                id,
                &now,
                task.due_at.as_deref(),
                &task.category,
                task.priority as i64,
                "once",
            )?;
            let updated = get_task_in_conn(&tx, id)?;
            tx.commit()?;
            Ok(updated)
        })
    } else {
        // 重新打开：状态回退、撤销完成事件与提醒重建在同一事务
        db.with_conn(|conn| {
            let tx = conn.unchecked_transaction()?;
            let changed = tx.execute(
                "UPDATE tasks SET status = 'pending', completed_at = NULL, updated_at = ?1 WHERE id = ?2 AND status = 'completed' AND updated_at = ?3",
                rusqlite::params![now, id, undo_updated_at.unwrap_or(&task.updated_at)],
            )?;
            if changed != 1 {
                return Err(AppError::Conflict("任务已发生变化，无法撤销该次完成".into()));
            }
            if let Some(completed_at) = task.completed_at.as_deref() {
                crate::task_analytics::remove_completion(&tx, id, completed_at)?;
            }
            if task.completed_at.as_deref() == Some(task.updated_at.as_str()) {
                // 完成时只标记了当时待触发的行。原地恢复还能保留已延后的时间。
                tx.execute(
                    "UPDATE task_reminders SET fired=0, fired_at=NULL
                     WHERE task_id=?1 AND fired=1 AND fired_at=?2",
                    rusqlite::params![id, task.completed_at],
                )?;
            } else {
                // 完成后又编辑过任务，按现行计划重建，保留真正触发过的期次。
                tx.execute(
                    "DELETE FROM task_reminders WHERE task_id=?1 AND fired=1 AND fired_at=?2",
                    rusqlite::params![id, task.completed_at],
                )?;
                rebuild_reminders_tx(
                    &tx,
                    id,
                    task.due_at.as_deref(),
                    task.remind_at.as_deref(),
                    task.advance_minutes,
                )?;
            }
            let updated = get_task_in_conn(&tx, id)?;
            tx.commit()?;
            Ok(updated)
        })
    }
}

/// 延后实际改动的一条提醒：撤销时按 (id, snoozed_to) 条件恢复到 restore_to。
#[derive(Debug, Clone, serde::Serialize, serde::Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SnoozeChange {
    pub id: String,
    /// 本次延后写入的 remind_at（撤销的版本约束：行仍是该值且未触发才允许恢复）
    pub snoozed_to: String,
    /// 延前原值（撤销恢复目标）
    pub restore_to: String,
}
