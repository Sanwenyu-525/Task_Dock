//! 文件工作空间测试分片 02/03。

use super::*;

#[test]
fn undo_completion_requires_the_same_completed_revision() {
    let db = db();
    let due = (Utc::now() + chrono::Duration::hours(2)).to_rfc3339();
    let task = create(&db, "测试撤销", Some(due), None);
    let done = toggle_task_inner(&db, &task.id).unwrap();
    let undo = || toggle_task_checked(&db, &task.id, Some(&done.updated_at));
    assert_eq!(undo().unwrap().status, "pending");
    db.with_conn(|conn| {
        let pending: i64 = conn.query_row(
            "SELECT COUNT(*) FROM task_reminders WHERE task_id=?1 AND fired=0",
            [&task.id],
            |row| row.get(0),
        )?;
        assert_eq!(pending, 1);
        Ok(())
    })
    .unwrap();
    assert!(matches!(undo(), Err(AppError::Conflict(_))));
    let done_again = toggle_task_inner(&db, &task.id).unwrap();
    db.with_conn(|conn| {
            conn.execute("UPDATE tasks SET title='另一窗口已编辑', updated_at='2026-11-18T23:00:00Z' WHERE id=?1", [&task.id])?;
            Ok(())
        }).unwrap();
    assert!(matches!(
        toggle_task_checked(&db, &task.id, Some(&done_again.updated_at)),
        Err(AppError::Conflict(_))
    ));
    let actual = get_task(&db, &task.id).unwrap();
    assert_eq!(actual.status, "completed");
    assert_eq!(actual.title, "另一窗口已编辑");
    db.with_conn(|conn| {
        let pending: i64 = conn.query_row(
            "SELECT COUNT(*) FROM task_reminders WHERE task_id=?1 AND fired=0",
            [&task.id],
            |row| row.get(0),
        )?;
        assert_eq!(pending, 0);
        let n: i64 = conn.query_row(
            "SELECT COUNT(*) FROM task_completion_events WHERE task_id=?1",
            [&task.id],
            |row| row.get(0),
        )?;
        assert_eq!(n, 1);
        Ok(())
    })
    .unwrap();
}

/// 重复任务完成一期：只推进一期、只记一条「本期」完成事件，提醒重建到下一期。
#[test]
fn recurring_toggle_advances_one_period_and_rebuilds_reminders() {
    let db = db();
    let due = (Utc::now() + chrono::Duration::hours(2)).to_rfc3339();
    let t = create_task_inner(
        &db,
        TaskInput {
            title: "每日站会".into(),
            due_at: tri(Some(due.clone())),
            advance_minutes: Some(30),
            recurrence: Some(Some(crate::recurrence::RecurrenceRuleInput {
                freq: "daily".into(),
                interval: 1,
                by_weekday: vec![],
                by_monthday: None,
                by_setpos: None,
            })),
            ..Default::default()
        },
    )
    .unwrap();

    let after = toggle_task_inner(&db, &t.id).unwrap();
    assert_eq!(after.status, "pending", "重复任务完成后应继续 pending");
    let next_due = after.due_at.clone().expect("下一期应有截止时间");
    let old = chrono::DateTime::parse_from_rfc3339(&due)
        .unwrap()
        .with_timezone(&Utc);
    let next = chrono::DateTime::parse_from_rfc3339(&next_due)
        .unwrap()
        .with_timezone(&Utc);
    let gap = next - old;
    assert!(
        (gap.num_hours() - 24).abs() <= 1,
        "一次完成只能推进一期（约 24h），实际 {} 小时",
        gap.num_hours()
    );

    // 只记录被消耗的这一期，且只有一条。
    let events: Vec<(Option<String>, String)> = db
        .with_conn(|c| {
            let mut stmt =
                c.prepare("SELECT due_at, kind FROM task_completion_events WHERE task_id = ?1")?;
            let rows = stmt.query_map(rusqlite::params![t.id], |r| Ok((r.get(0)?, r.get(1)?)))?;
            rows.collect::<Result<Vec<_>, _>>().map_err(AppError::from)
        })
        .unwrap();
    assert_eq!(events.len(), 1, "完成一期只允许一条完成事件");
    assert_eq!(events[0].0.as_deref(), Some(due.as_str()));
    assert_eq!(events[0].1, "recurring");

    // 旧的未触发提醒被替换成下一期的 advance + due 两条，时间与下一期一致。
    let reminders: Vec<(String, String)> = db
        .with_conn(|c| {
            let mut stmt = c.prepare(
                "SELECT kind, remind_at FROM task_reminders
                     WHERE task_id = ?1 AND fired = 0 ORDER BY kind",
            )?;
            let rows = stmt.query_map(rusqlite::params![t.id], |r| Ok((r.get(0)?, r.get(1)?)))?;
            rows.collect::<Result<Vec<_>, _>>().map_err(AppError::from)
        })
        .unwrap();
    assert_eq!(reminders.len(), 2, "下一期应只有 advance + due 两条提醒");
    assert_eq!(reminders[0].0, "advance");
    assert_eq!(reminders[1].0, "due");
    assert_eq!(reminders[1].1, next_due);
    let advance_at = chrono::DateTime::parse_from_rfc3339(&reminders[0].1)
        .unwrap()
        .with_timezone(&Utc);
    assert_eq!(next - advance_at, chrono::Duration::minutes(30));
}

// ── 前后端 IPC 契约（真实载荷反序列化）────────────────────    /// 模拟 TaskEditor.onSave 实际发出的 JSON：
/// 未改动时间字段时**不带键**，选择「不重复」时显式 `recurrence: null`。
#[test]
fn ipc_payload_omitting_time_keys_keeps_them() {
    let payload = serde_json::json!({
        "title": "只改标题",
        "description": "",
        "priority": 2,
        "category": "",
        "tags": [],
        "advance_minutes": 0,
        "recurrence": null
    });
    let input: TaskInput = serde_json::from_value(payload).expect("前端载荷必须可反序列化");
    assert!(input.due_at.is_none(), "缺键 = 保持原值");
    assert!(input.remind_at.is_none(), "缺键 = 保持原值");
    assert_eq!(
        input.recurrence,
        Some(None),
        "显式 null = 用户选择不重复（与缺键语义不同）"
    );
}

/// 用户清空时间输入框：前端发 `due_at: null` → 后端应理解为「清空」。
#[test]
fn ipc_payload_explicit_null_means_clear() {
    let payload = serde_json::json!({
        "title": "清空截止",
        "due_at": null,
        "remind_at": "2026-11-01T10:00:00+08:00"
    });
    let input: TaskInput = serde_json::from_value(payload).unwrap();
    assert_eq!(input.due_at, Some(None), "显式 null = 清空");
    assert!(matches!(input.remind_at, Some(Some(_))), "有值 = 设置");
}

/// 端到端：同一份载荷走完 create → update，提醒与规则都不丢。
#[test]
fn ipc_roundtrip_preserves_schedule_semantics() {
    let db = db();
    let due = (Utc::now() + chrono::Duration::days(1)).to_rfc3339();
    let remind = (Utc::now() + chrono::Duration::hours(2)).to_rfc3339();
    let created = create_task_inner(
        &db,
        serde_json::from_value(serde_json::json!({
            "title": "契约任务",
            "due_at": due,
            "remind_at": remind,
            "advance_minutes": 10,
            "recurrence": { "freq": "daily", "interval": 1, "by_weekday": [], "by_monthday": null }
        }))
        .unwrap(),
    )
    .unwrap();
    // 前端「只改标题」的真实载荷
    let updated = update_task_inner(
        &db,
        &created.id,
        serde_json::from_value(serde_json::json!({
            "title": "契约任务（改名）",
            "description": "",
            "priority": 2,
            "category": "",
            "tags": [],
            "advance_minutes": 10,
            "recurrence": { "freq": "daily", "interval": 1, "by_weekday": [], "by_monthday": null }
        }))
        .unwrap(),
    )
    .unwrap();
    assert_eq!(updated.due_at.as_deref(), Some(due.as_str()));
    assert_eq!(updated.remind_at.as_deref(), Some(remind.as_str()));
    assert_eq!(updated.advance_minutes, 10);
    assert!(updated.recurrence.is_some());
}

#[test]
fn update_task_replaces_recurrence_with_new_rule() {
    let db = db();
    let due = (Utc::now() + chrono::Duration::days(1)).to_rfc3339();
    let t = create(
        &db,
        "每天日报",
        Some(due),
        Some(crate::recurrence::RecurrenceRuleInput {
            freq: "daily".into(),
            interval: 1,
            by_weekday: vec![],
            by_monthday: None,
            by_setpos: None,
        }),
    );
    let updated = update_task_inner(
        &db,
        &t.id,
        TaskInput {
            title: "每天日报".into(),
            due_at: tri(t.due_at.clone()),
            recurrence: Some(Some(crate::recurrence::RecurrenceRuleInput {
                freq: "weekly".into(),
                interval: 2,
                by_weekday: vec![1, 3],
                by_monthday: None,
                by_setpos: None,
            })),
            ..Default::default()
        },
    )
    .unwrap();
    let rule = updated.recurrence.expect("应挂新规则");
    assert_eq!(rule.freq, "weekly");
    assert_eq!(rule.interval, 2);
    // 只有一条规则行（旧规则已删）
    let n: i64 = db
        .with_conn(|c| {
            c.query_row("SELECT COUNT(*) FROM recurrence_rules", [], |r| r.get(0))
                .map_err(AppError::from)
        })
        .unwrap();
    assert_eq!(n, 1);
}

#[test]
fn create_task_with_monthly_setpos_rule() {
    let db = db();
    let t = create_task_inner(
        &db,
        TaskInput {
            title: "每月第二个周一例会".into(),
            recurrence: Some(Some(RecurrenceRuleInput {
                freq: "monthly".into(),
                interval: 1,
                by_weekday: vec![1],
                by_monthday: None,
                by_setpos: Some(2),
            })),
            ..Default::default()
        },
    )
    .unwrap();
    let rule = t.recurrence.expect("应保存 setpos 规则");
    assert_eq!(rule.by_setpos, Some(2));
    // 读回也一致（v20 列持久化）
    assert_eq!(
        get_task(&db, &t.id).unwrap().recurrence.unwrap().by_setpos,
        Some(2)
    );
}

#[test]
fn illegal_setpos_combination_is_rejected() {
    let db = db();
    let err = create_task_inner(
        &db,
        TaskInput {
            title: "非法规则".into(),
            recurrence: Some(Some(RecurrenceRuleInput {
                freq: "weekly".into(),
                interval: 1,
                by_weekday: vec![1],
                by_monthday: None,
                by_setpos: Some(1),
            })),
            ..Default::default()
        },
    )
    .unwrap_err();
    assert!(
        matches!(err, AppError::Validation(_)),
        "非法组合必须严格拒绝: {err:?}"
    );
    // 更新路径同样拒绝
    let t = create(&db, "先建任务", None, None);
    let err = update_task_inner(
        &db,
        &t.id,
        TaskInput {
            title: "非法更新".into(),
            recurrence: Some(Some(RecurrenceRuleInput {
                freq: "monthly".into(),
                interval: 1,
                by_weekday: vec![1],
                by_monthday: Some(3), // 与 setpos 互斥
                by_setpos: Some(1),
            })),
            ..Default::default()
        },
    )
    .unwrap_err();
    assert!(matches!(err, AppError::Validation(_)));
}

#[test]
fn task_carries_real_next_remind_at() {
    let db = db();
    let due = (Utc::now() + chrono::Duration::hours(2)).to_rfc3339();
    let t = create_task_inner(
        &db,
        TaskInput {
            title: "真实下次提醒".into(),
            due_at: tri(Some(due.clone())),
            advance_minutes: Some(30),
            ..Default::default()
        },
    )
    .unwrap();
    let got = get_task(&db, &t.id).unwrap();
    // 提前提醒（due - 30min）早于 due：next_remind_at 必须取最早的未触发提醒
    let earliest = pending_remind_at(&db, &t.id).unwrap();
    assert_eq!(got.next_remind_at.as_deref(), Some(earliest.as_str()));
    assert_ne!(got.next_remind_at.as_deref(), Some(due.as_str()));
    // 全部触发后置空
    db.with_conn(|c| {
        c.execute(
            "UPDATE task_reminders SET fired = 1 WHERE task_id = ?1",
            rusqlite::params![t.id],
        )?;
        Ok::<_, AppError>(())
    })
    .unwrap();
    assert!(get_task(&db, &t.id).unwrap().next_remind_at.is_none());
}

#[test]
fn snooze_returns_changes_and_undo_restores() {
    let db = db();
    let due = (Utc::now() + chrono::Duration::minutes(10)).to_rfc3339();
    let t = create_task_inner(
        &db,
        TaskInput {
            title: "可撤销延后".into(),
            due_at: tri(Some(due.clone())),
            ..Default::default()
        },
    )
    .unwrap();
    let result = snooze_reminder_inner(&db, &t.id, 15).unwrap();
    assert_eq!(result.changed.len(), 1);
    assert_eq!(result.changed[0].restore_to, due);
    assert!(
        result.next_remind_at > due,
        "延后 15 分钟应晚于原提醒（10 分钟后）"
    );
    // 延后生效：真实下次提醒 = 延后时间（不是 tasks.due_at）
    assert_eq!(
        pending_remind_at(&db, &t.id).unwrap(),
        result.next_remind_at
    );

    let (restored, dropped) =
        undo_snooze_inner(&db, &t.id, &result.changed, result.inserted_id.as_deref()).unwrap();
    assert_eq!((restored, dropped), (1, 0));
    assert_eq!(
        pending_remind_at(&db, &t.id).unwrap(),
        due,
        "撤销后恢复原时间"
    );
}

#[test]
fn stale_undo_does_not_overwrite_newer_snooze() {
    // 连续两次延后：第一次的撤销不得覆盖第二次的新时间
    let db = db();
    let due = (Utc::now() + chrono::Duration::minutes(10)).to_rfc3339();
    let t = create_task_inner(
        &db,
        TaskInput {
            title: "连续延后".into(),
            due_at: tri(Some(due)),
            ..Default::default()
        },
    )
    .unwrap();
    let first = snooze_reminder_inner(&db, &t.id, 5).unwrap();
    let second = snooze_reminder_inner(&db, &t.id, 30).unwrap();
    let current = pending_remind_at(&db, &t.id).unwrap();
    assert_eq!(current, second.next_remind_at);
    // 旧撤销：remind_at 已不是 first 的 snoozed_to → 恢复 0 行
    let (restored, _) =
        undo_snooze_inner(&db, &t.id, &first.changed, first.inserted_id.as_deref()).unwrap();
    assert_eq!(restored, 0, "旧撤销必须被版本约束挡下");
    assert_eq!(
        pending_remind_at(&db, &t.id).unwrap(),
        current,
        "新时间不受旧撤销影响"
    );
    // 新撤销仍然有效
    let (restored, _) =
        undo_snooze_inner(&db, &t.id, &second.changed, second.inserted_id.as_deref()).unwrap();
    assert_eq!(restored, 1);
}

#[test]
fn undo_skips_fired_and_edited_reminders() {
    let db = db();
    let due = (Utc::now() + chrono::Duration::minutes(10)).to_rfc3339();
    let t = create_task_inner(
        &db,
        TaskInput {
            title: "已触发不覆盖".into(),
            due_at: tri(Some(due)),
            ..Default::default()
        },
    )
    .unwrap();
    let result = snooze_reminder_inner(&db, &t.id, 5).unwrap();
    // 撤销前提醒被编辑（时间再改）→ 条件不成立
    db.with_conn(|c| {
        c.execute(
            "UPDATE task_reminders SET remind_at = ?2 WHERE task_id = ?1 AND fired = 0",
            rusqlite::params![t.id, (Utc::now() + chrono::Duration::hours(1)).to_rfc3339()],
        )?;
        Ok::<_, AppError>(())
    })
    .unwrap();
    let (restored, _) =
        undo_snooze_inner(&db, &t.id, &result.changed, result.inserted_id.as_deref()).unwrap();
    assert_eq!(restored, 0, "已被编辑的提醒不得被旧撤销覆盖");
}

#[test]
fn snooze_completed_task_is_rejected() {
    let db = db();
    let t = create(&db, "已完成", None, None);
    db.with_conn(|c| {
        c.execute(
            "UPDATE tasks SET status = 'completed' WHERE id = ?1",
            rusqlite::params![t.id],
        )?;
        Ok::<_, AppError>(())
    })
    .unwrap();
    let err = snooze_reminder_inner(&db, &t.id, 5).unwrap_err();
    assert!(
        matches!(err, AppError::Validation(_)),
        "已完成任务不得延后（也不得补建幽灵提醒）: {err:?}"
    );
    let n: i64 = db
        .with_conn(|c| {
            c.query_row(
                "SELECT COUNT(*) FROM task_reminders WHERE task_id = ?1",
                rusqlite::params![t.id],
                |r| r.get(0),
            )
            .map_err(AppError::from)
        })
        .unwrap();
    assert_eq!(n, 0);
}

#[test]
fn snooze_fallback_inserts_undoable_one_shot() {
    let db = db();
    let t = create(&db, "全部已触发", None, None);
    let result = snooze_reminder_inner(&db, &t.id, 5).unwrap();
    assert!(result.changed.is_empty());
    assert!(result.inserted_id.is_some());
    let n: i64 = db
            .with_conn(|c| {
                c.query_row(
                    "SELECT COUNT(*) FROM task_reminders WHERE task_id = ?1 AND fired = 0 AND kind = 'custom'",
                    rusqlite::params![t.id],
                    |r| r.get(0),
                )
                .map_err(AppError::from)
            })
            .unwrap();
    assert_eq!(n, 1);
    // 撤销删除补建行
    let (restored, dropped) =
        undo_snooze_inner(&db, &t.id, &result.changed, result.inserted_id.as_deref()).unwrap();
    assert_eq!((restored, dropped), (0, 1));
    let n: i64 = db
        .with_conn(|c| {
            c.query_row(
                "SELECT COUNT(*) FROM task_reminders WHERE task_id = ?1",
                rusqlite::params![t.id],
                |r| r.get(0),
            )
            .map_err(AppError::from)
        })
        .unwrap();
    assert_eq!(n, 0);
}

#[test]
fn active_reminders_lists_pending_with_snoozed_flag() {
    let db = db();
    let future = (Utc::now() + chrono::Duration::minutes(30)).to_rfc3339();
    let a = create_task_inner(
        &db,
        TaskInput {
            title: "倒计时任务".into(),
            due_at: tri(Some(future.clone())),
            ..Default::default()
        },
    )
    .unwrap();
    let b = create_task_inner(
        &db,
        TaskInput {
            title: "已完成任务".into(),
            due_at: tri(Some(future.clone())),
            ..Default::default()
        },
    )
    .unwrap();
    db.with_conn(|c| {
        c.execute(
            "UPDATE tasks SET status = 'completed' WHERE id = ?1",
            rusqlite::params![b.id],
        )?;
        Ok::<_, AppError>(())
    })
    .unwrap();
    let c = create(&db, "无提醒任务", None, None);
    let _ = c;

    // 直接调用内部逻辑（active_reminders 命令需要 State，绕开 Tauri 包装）
    let rows: Vec<ActiveReminder> = db
        .with_conn(|conn| {
            let mut stmt = conn.prepare(
                "SELECT r.id, r.task_id, t.title, r.remind_at, r.occurrence, r.kind, t.status,
                            (t.recurrence_rule_id IS NOT NULL)
                     FROM task_reminders r JOIN tasks t ON t.id = r.task_id
                     WHERE r.fired = 0 AND t.status = 'pending'
                     ORDER BY r.remind_at ASC LIMIT 20",
            )?;
            let rows = stmt.query_map([], |r| {
                let remind_at: String = r.get(3)?;
                let occurrence: String = r.get(4)?;
                Ok(ActiveReminder {
                    reminder_id: r.get(0)?,
                    task_id: r.get(1)?,
                    task_title: r.get(2)?,
                    snoozed: remind_at != occurrence,
                    remind_at,
                    occurrence,
                    kind: r.get(5)?,
                    task_status: r.get(6)?,
                    has_recurrence: r.get::<_, i64>(7)? != 0,
                })
            })?;
            rows.collect::<Result<Vec<_>, _>>().map_err(AppError::from)
        })
        .unwrap();
    assert_eq!(rows.len(), 1, "只列未触发且任务未完成的提醒");
    assert_eq!(rows[0].task_id, a.id);
    assert!(!rows[0].snoozed);
    // 延后后 snoozed 标记为真
    snooze_reminder_inner(&db, &a.id, 10).unwrap();
    let snoozed: bool = db
            .with_conn(|conn| {
                Ok(conn.query_row(
                    "SELECT remind_at != occurrence FROM task_reminders WHERE task_id = ?1 AND fired = 0",
                    rusqlite::params![a.id],
                    |r| r.get(0),
                )?)
            })
            .unwrap();
    assert!(snoozed);
}
