//! 剪贴板持久化：job_steps 领域。
//! 由 `store/mod.rs` 汇总；跨领域共享项见父模块。

use super::*;


pub(crate) fn get_item_quiet(conn: &Connection, id: &str) -> Option<String> {
    conn.query_row(
        "SELECT id FROM clipboard_items WHERE id = ?1",
        params![id],
        |r| r.get::<_, String>(0),
    )
    .optional()
    .ok()
    .flatten()
}

/// 应用启动时收尾上一次进程留下的「运行中」任务。
///
/// 关键点：处于 `dispatching` 的条目意味着**按键可能已经发出但进程没来得及记录**，
/// 必须转成 `uncertain`（retry_safe=0）并并入任务的 `uncertain_items`，
/// 否则续跑时会把它们当待处理项自动重发，造成重复粘贴。
pub fn interrupt_stale_paste_jobs(db: &Db) -> AppResult<i64> {
    db.with_transaction(|conn| {
        let mut stmt = conn.prepare(
            "SELECT id FROM clipboard_paste_jobs WHERE status = 'running' AND ended_at IS NULL",
        )?;
        let ids: Vec<String> = stmt
            .query_map([], |r| r.get::<_, String>(0))?
            .collect::<Result<Vec<_>, _>>()?;
        drop(stmt);

        let now = crate::agents::now_iso();
        for id in &ids {
            let promoted = promote_dispatching_items(conn, id, &now)?;
            let mut uncertain_json = String::new();
            if !promoted.is_empty() {
                uncertain_json = serde_json::to_string(&promoted)?;
            }
            if uncertain_json.is_empty() {
                conn.execute(
                    "UPDATE clipboard_paste_jobs SET status = 'interrupted', ended_at = ?1,
                        message = CASE WHEN message = '' THEN '应用退出或任务中断' ELSE message END
                     WHERE id = ?2",
                    params![now, id],
                )?;
            } else {
                // 把崩溃锚点并入历史不确定集合，不覆盖用户已经确认过的记录。
                let existing: String = conn.query_row(
                    "SELECT uncertain_items FROM clipboard_paste_jobs WHERE id = ?1",
                    params![id],
                    |r| r.get(0),
                )?;
                let mut list: Vec<String> = serde_json::from_str(&existing).unwrap_or_default();
                for item in promoted {
                    if !list.contains(&item) {
                        list.push(item);
                    }
                }
                conn.execute(
                    "UPDATE clipboard_paste_jobs SET status = 'interrupted', ended_at = ?1,
                        uncertain_items = ?2,
                        message = CASE WHEN message = '' THEN '应用退出或任务中断（按键发送阶段崩溃）' ELSE message END
                     WHERE id = ?3",
                    params![now, serde_json::to_string(&list)?, id],
                )?;
            }
        }
        Ok(ids.len() as i64)
    })
}

/// 把 `dispatching` 条目转成 `uncertain`，返回被转换的 item_id。
/// `dispatching` 是「SendInput 已调用或即将调用」的崩溃锚点：无法证明是否送达，
/// 只能按最坏情况处理——不自动重发、等用户确认。
pub(crate) fn promote_dispatching_items(
    conn: &Connection,
    job_id: &str,
    now: &str,
) -> AppResult<Vec<String>> {
    let mut stmt = conn.prepare(
        "SELECT item_id FROM clipboard_paste_items WHERE job_id = ?1 AND state = 'dispatching'",
    )?;
    let items: Vec<String> = stmt
        .query_map(params![job_id], |r| r.get::<_, String>(0))?
        .collect::<Result<Vec<_>, _>>()?;
    drop(stmt);
    if items.is_empty() {
        return Ok(items);
    }
    conn.execute(
        "UPDATE clipboard_paste_items
         SET state = 'uncertain', error_message = ?1, finished_at = ?2, retry_safe = 0
         WHERE job_id = ?3 AND state = 'dispatching'",
        params![
            "发送阶段进程中断：按键可能已发出，结果不确定，不会自动重发",
            now,
            job_id
        ],
    )?;
    Ok(items)
}

/// 续跑前/打开页面时调用：把崩溃锚点收敛成 uncertain 并并入任务集合。
/// 幂等：没有 `dispatching` 条目时返回历史累计数量。
pub fn reconcile_dispatching_items(db: &Db, job_id: &str) -> AppResult<usize> {    db.with_transaction(|conn| {
        let now = crate::agents::now_iso();
        let promoted = promote_dispatching_items(conn, job_id, &now)?;
        let existing: String = conn.query_row(
            "SELECT uncertain_items FROM clipboard_paste_jobs WHERE id = ?1",
            params![job_id],
            |r| r.get(0),
        )?;
        let mut list: Vec<String> = serde_json::from_str(&existing).unwrap_or_default();
        for item in promoted {
            if !list.contains(&item) {
                list.push(item);
            }
        }
        conn.execute(
            "UPDATE clipboard_paste_jobs SET uncertain_items = ?1 WHERE id = ?2",
            params![serde_json::to_string(&list)?, job_id],
        )?;
        Ok(list.len())
    })
}

/// 用户显式处置一个「结果不确定」条目。两种动作，语义完全不同：
/// - `received`：用户确认目标应用已经收到 → 标记 confirmed，从不确定集合移除；
/// - `resend`：用户确认没收到、明确要求重发 → 放回待处理队列（按原始 position 排序），
///   并从不确定集合移除。
/// 任何情况下都不允许自动把 uncertain 变成 pending——那正是重复粘贴的来源。
pub fn resolve_uncertain_item(
    db: &Db,
    job_id: &str,
    item_id: &str,
    action: &str,
) -> AppResult<()> {
    if !matches!(action, "received" | "resend") {
        return Err(AppError::Validation(
            "action 必须是 received 或 resend".into(),
        ));
    }
    db.with_transaction(|conn| {
        let existing: String = conn.query_row(
            "SELECT uncertain_items FROM clipboard_paste_jobs WHERE id = ?1",
            params![job_id],
            |r| r.get(0),
        )?;
        let mut uncertain: Vec<String> = serde_json::from_str(&existing).unwrap_or_default();
        if !uncertain.iter().any(|id| id == item_id) {
            return Err(AppError::Validation(
                "该条目不在不确定集合，不能按不确定项处置".into(),
            ));
        }
        uncertain.retain(|id| id != item_id);
        conn.execute(
            "UPDATE clipboard_paste_jobs SET uncertain_items = ?1 WHERE id = ?2",
            params![serde_json::to_string(&uncertain)?, job_id],
        )?;

        if action == "received" {
            write_paste_item_state(
                conn,
                job_id,
                item_id,
                "confirmed",
                Some("用户确认目标已接收（不再重发）"),
            )?;
            return Ok(());
        }

        // resend：按原始 position 重新排进 remaining，保持「原始顺序」契约。
        let remaining_json: String = conn.query_row(
            "SELECT remaining_items FROM clipboard_paste_jobs WHERE id = ?1",
            params![job_id],
            |r| r.get(0),
        )?;
        let mut remaining: Vec<String> = serde_json::from_str(&remaining_json).unwrap_or_default();
        if !remaining.iter().any(|id| id == item_id) {
            remaining.push(item_id.to_string());
        }
        let mut stmt =
            conn.prepare("SELECT item_id, position FROM clipboard_paste_items WHERE job_id = ?1")?;
        let positions: Vec<(String, i64)> = stmt
            .query_map(params![job_id], |r| {
                Ok((r.get::<_, String>(0)?, r.get::<_, i64>(1)?))
            })?
            .collect::<Result<Vec<_>, _>>()?;
        drop(stmt);
        let order: std::collections::HashMap<String, i64> =
            positions.into_iter().collect();
        remaining.sort_by_key(|id| order.get(id).copied().unwrap_or(i64::MAX));
        conn.execute(
            "UPDATE clipboard_paste_jobs SET remaining_items = ?1, status = 'paused' WHERE id = ?2",
            params![serde_json::to_string(&remaining)?, job_id],
        )?;
        write_paste_item_state(
            conn,
            job_id,
            item_id,
            "pending",
            Some("用户确认未接收，已排入重发（需再次点击继续）"),
        )?;
        // 重新进入 pending 属于一次全新尝试，必须清掉上一轮的终态/投递痕迹：
        // - finished_at 非空会让 UI 误以为本项已完成，也可能让恢复查询误判；
        // - dispatch_started_at 必须在下一次发送时才重新写；
        // - key_sent / confirmed / retry_safe 表达「当前尝试」语义：新一轮尚未发按键、
        //   未确认，因此 key_sent=0、confirmed=0、retry_safe=1。
        //   历史「上一轮曾发过按键」在现有列模型下不单独保留；如需跨尝试留痕，
        //   需要新增 attempt 计数列（见第三轮收口回报，本轮不加迁移）。
        conn.execute(
            "UPDATE clipboard_paste_items
             SET finished_at = NULL, dispatch_started_at = NULL,
                 key_sent = 0, confirmed = 0, retry_safe = 1
             WHERE job_id = ?1 AND item_id = ?2",
            params![job_id, item_id],
        )?;
        Ok(())
    })
}

// ── 逐项状态 ──────────────────────────────────────────────

/// 建立任务时登记逐项记录。`position_offset` 用于续跑的历史任务：
/// 新任务从 0 开始，续跑任务按原始顺序偏移，保持「第几项」可追溯。
pub fn seed_paste_items(
    db: &Db,
    job_id: &str,
    item_ids: &[String],
    position_offset: i64,
) -> AppResult<()> {
    db.with_conn(|conn| {
        for (idx, id) in item_ids.iter().enumerate() {
            let kind: String = conn
                .query_row(
                    "SELECT kind FROM clipboard_items WHERE id = ?1",
                    params![id],
                    |r| r.get(0),
                )
                .optional()?
                .unwrap_or_default();
            conn.execute(
                "INSERT OR IGNORE INTO clipboard_paste_items
                 (job_id, position, item_id, kind, state, error_message,
                  started_at, finished_at, key_sent, confirmed, retry_safe)
                 VALUES (?1, ?2, ?3, ?4, 'pending', '', NULL, NULL, 0, 0, 1)",
                params![job_id, position_offset + idx as i64, id, kind],
            )?;
        }
        Ok(())
    })
}

/// 记录一次状态跃迁。已经开始过的条目不会被后续跃迁覆盖开始时间；
/// 终态写完成时间。`retry_safe` 只在「没发过按键」时为真——发过按键的条目
/// 重试就可能造成重复粘贴，必须由用户显式确认。
pub fn record_paste_item_state(
    db: &Db,
    job_id: &str,
    item_id: &str,
    state: &str,
    note: Option<&str>,
) -> AppResult<()> {
    db.with_conn(|conn| write_paste_item_state(conn, job_id, item_id, state, note))
}

/// 一步状态跃迁：任务进度与逐项状态必须落在**同一个事务**里。
/// 否则崩溃后会看到「任务说已发送 N 项、条目还停在 pending」这种互相矛盾的现场。
pub fn record_paste_step(
    db: &Db,
    job_id: &str,
    sent: i64,
    remaining: &[String],
    item_id: &str,
    state: &str,
    note: Option<&str>,
) -> AppResult<()> {
    db.with_transaction(|conn| {
        conn.execute(
            "UPDATE clipboard_paste_jobs SET sent = ?1, remaining_items = ?2, message = ?3 WHERE id = ?4",
            params![sent, serde_json::to_string(remaining)?, "运行中", job_id],
        )?;
        write_paste_item_state(conn, job_id, item_id, state, note)
    })
}

/// `InputSent` 专用落库：任务计数（`next_sent = 当前 sent + 1`）、剩余队列剔除本项、
/// 逐项 `input_sent` 状态必须在**同一个事务**内一致提交。
///
/// 事务内断言 sent 恰好递增 1；不一致直接返回错误，不静默写坏计数。Settling 只是
/// 后续观察阶段，不再回写 sent/remaining。这样即使进程在 InputSent 提交后、
/// Settling 落库前退出，重启后计数与逐项状态也一致，该项不会既不在 remaining 也不在
/// sent 里，更不会被重发。
pub fn record_paste_input_sent_step(
    db: &Db,
    job_id: &str,
    next_sent: i64,
    remaining: &[String],
    item_id: &str,
    note: Option<&str>,
) -> AppResult<()> {
    db.with_transaction(|conn| {
        let current: i64 = conn.query_row(
            "SELECT sent FROM clipboard_paste_jobs WHERE id = ?1",
            params![job_id],
            |r| r.get(0),
        )?;
        if next_sent != current + 1 {
            return Err(AppError::Validation(format!(
                "InputSent 计数不一致：当前 sent={current}，提交 sent={next_sent}（应恰好 +1）"
            )));
        }
        conn.execute(
            "UPDATE clipboard_paste_jobs SET sent = ?1, remaining_items = ?2, message = ?3 WHERE id = ?4",
            params![next_sent, serde_json::to_string(remaining)?, "运行中", job_id],
        )?;
        write_paste_item_state(conn, job_id, item_id, "input_sent", note)
    })
}

pub(crate) fn write_paste_item_state(
    conn: &Connection,
    job_id: &str,
    item_id: &str,
    state: &str,
    note: Option<&str>,
) -> AppResult<()> {
    let terminal = matches!(
        state,
        "confirmed" | "unverified" | "failed" | "skipped" | "uncertain" | "cancelled"
    );
    let started = matches!(
        state,
        "preparing"
            | "dispatching"
            | "clipboard_written"
            | "input_sent"
            | "settling"
            | "confirmed"
            | "unverified"
            | "failed"
            | "skipped"
            | "uncertain"
            | "cancelled"
    );
    let key_sent = matches!(
        state,
        "input_sent" | "settling" | "confirmed" | "unverified" | "uncertain"
    );
    // dispatching = 按键正在投递：可能已经送达，绝不能标成可安全重试。
    let dispatching = state == "dispatching";
    let now = crate::agents::now_iso();
    let started_at = if started { Some(now.clone()) } else { None };
    let finished_at = if terminal { Some(now.clone()) } else { None };
    let dispatch_at = if dispatching { Some(now) } else { None };
    let retry_safe = !key_sent && !dispatching;
    let confirmed = state == "confirmed";
    let n = conn.execute(
        "UPDATE clipboard_paste_items
         SET state = ?3, error_message = ?4,
             started_at = COALESCE(started_at, ?5),
             finished_at = COALESCE(?6, finished_at),
             key_sent = CASE WHEN ?7 THEN 1 ELSE key_sent END,
             confirmed = CASE WHEN ?8 THEN 1 ELSE confirmed END,
             retry_safe = ?9,
             dispatch_started_at = COALESCE(?10, dispatch_started_at)
         WHERE job_id = ?1 AND item_id = ?2",
        params![
            job_id,
            item_id,
            state,
            note.unwrap_or(""),
            started_at,
            finished_at,
            key_sent,
            confirmed,
            retry_safe,
            dispatch_at
        ],
    )?;
    if n == 0 {
        conn.execute(
            "INSERT INTO clipboard_paste_items
             (job_id, position, item_id, kind, state, error_message,
              started_at, finished_at, key_sent, confirmed, retry_safe, dispatch_started_at)
             VALUES (?1, 0, ?2, '', ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10)",
            params![
                job_id,
                item_id,
                state,
                note.unwrap_or(""),
                started_at,
                finished_at,
                key_sent,
                confirmed,
                retry_safe,
                dispatch_at
            ],
        )?;
    }
    Ok(())
}

pub fn list_paste_items(db: &Db, job_id: &str) -> AppResult<Vec<PasteItemRow>> {
    db.with_conn(|conn| {
        let mut stmt = conn.prepare(
            "SELECT job_id, position, item_id, kind, state, error_message,
                    started_at, finished_at, key_sent, confirmed, retry_safe, dispatch_started_at
             FROM clipboard_paste_items WHERE job_id = ?1 ORDER BY position ASC",
        )?;
        let rows = stmt
            .query_map(params![job_id], |r| {
                Ok(PasteItemRow {
                    job_id: r.get(0)?,
                    position: r.get(1)?,
                    item_id: r.get(2)?,
                    kind: r.get(3)?,
                    state: r.get(4)?,
                    error_message: r.get(5)?,
                    started_at: r.get(6)?,
                    finished_at: r.get(7)?,
                    key_sent: r.get::<_, i64>(8)? != 0,
                    confirmed: r.get::<_, i64>(9)? != 0,
                    retry_safe: r.get::<_, i64>(10)? != 0,
                    dispatch_started_at: r.get(11)?,
                })
            })?
            .collect::<Result<Vec<_>, _>>()?;
        Ok(rows)
    })
}

// ── 清理与维护 ──────────────────────────────────────────────

