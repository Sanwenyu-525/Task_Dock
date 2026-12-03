//! 文件工作空间测试分片 01/03。

use super::*;

#[test]
fn cas_update_rejects_stale_baseline_and_accepts_current() {
    let db = db();
    let t = create(&db, "原题", None, None);
    let current = get_task(&db, &t.id).unwrap();

    // 过期基准 → CONFLICT，且业务数据零改动。
    let err = update_task_cas_inner(
        &db,
        &t.id,
        TaskInput {
            title: "被拒绝".into(),
            ..Default::default()
        },
        Some("2000-01-01T00:00:00+00:00"),
    )
    .unwrap_err();
    assert!(matches!(err, AppError::Conflict(_)), "应为冲突: {err:?}");
    assert_eq!(get_task(&db, &t.id).unwrap().title, "原题");

    // 正确基准 → 正常更新。
    let updated = update_task_cas_inner(
        &db,
        &t.id,
        TaskInput {
            title: "新题".into(),
            ..Default::default()
        },
        Some(&current.updated_at),
    )
    .unwrap();
    assert_eq!(updated.title, "新题");

    // 不传基准 → 保持旧入口的整对象更新语义。
    let forced = update_task_cas_inner(
        &db,
        &t.id,
        TaskInput {
            title: "无基准".into(),
            ..Default::default()
        },
        None,
    )
    .unwrap();
    assert_eq!(forced.title, "无基准");
}

#[test]
fn navigation_agent_link_is_counted_without_legacy_shadow() {
    let db = db();
    let t = create(&db, "任务", None, None);
    db.with_conn(|c| {
            c.execute("INSERT INTO navigation_targets (id, display_name, target_type, app_key, agent_source_id, agent_session_id, created_at, updated_at) VALUES ('n', 'Agent', 'agent_session', 'codex:s', 'codex', 's', 'now', 'now')", [])?;
            c.execute("INSERT INTO task_navigation_targets (id, task_id, target_id, created_at) VALUES ('l', ?1, 'n', 'now')", [&t.id])?;
            Ok::<_, AppError>(())
        }).unwrap();
    assert_eq!(get_task(&db, &t.id).unwrap().linked_agents, 1);
}

#[test]
fn edits_preserve_repeat_rule_until_anchor_and_pending_reminder() {
    for (freq, weekdays, monthday) in [("weekly", vec![1, 5], None), ("monthly", vec![], Some(31))]
    {
        let db = db();
        let t = create(
            &db,
            "原题",
            Some("2026-10-30T02:30:37+00:00".into()),
            Some(RecurrenceRuleInput {
                freq: freq.into(),
                interval: 2,
                by_weekday: weekdays,
                by_monthday: monthday,
                by_setpos: None,
            }),
        );
        let id = t.recurrence.as_ref().unwrap().id.clone();
        db.with_conn(|c| { c.execute("UPDATE recurrence_rules SET until = '2027-07-01T00:00:00Z', anchor = '2026-01-31' WHERE id = ?1", [&id])?; Ok(()) }).unwrap();
        let before = get_task(&db, &t.id).unwrap();
        let rule_before = serde_json::to_value(&before.recurrence).unwrap();
        let reminder_before: (String, String) = db
            .with_conn(|c| {
                c.query_row(
                    "SELECT id, remind_at FROM task_reminders WHERE task_id = ?1",
                    [&t.id],
                    |r| Ok((r.get(0)?, r.get(1)?)),
                )
                .map_err(AppError::from)
            })
            .unwrap();
        for input in [
            TaskInput {
                title: "新题".into(),
                ..Default::default()
            },
            TaskInput {
                title: "新题".into(),
                description: "新描述".into(),
                ..Default::default()
            },
            TaskInput {
                title: "新题".into(),
                priority: Some(1),
                ..Default::default()
            },
            TaskInput {
                title: "新题".into(),
                tags: Some(vec!["甲".into()]),
                ..Default::default()
            },
        ] {
            let updated = update_task_inner(&db, &t.id, input).unwrap();
            assert_eq!(
                serde_json::to_value(&updated.recurrence).unwrap(),
                rule_before
            );
            assert_eq!(updated.due_at, before.due_at);
            let reminder: (String, String) = db
                .with_conn(|c| {
                    c.query_row(
                        "SELECT id, remind_at FROM task_reminders WHERE task_id = ?1",
                        [&t.id],
                        |r| Ok((r.get(0)?, r.get(1)?)),
                    )
                    .map_err(AppError::from)
                })
                .unwrap();
            assert_eq!(reminder, reminder_before);
        }
        for input in [
            TaskInput {
                title: "新题".into(),
                remind_at: tri(Some("2026-10-29T01:02:03+00:00".into())),
                ..Default::default()
            },
            TaskInput {
                title: "新题".into(),
                due_at: tri(Some("2026-11-30T02:30:37+00:00".into())),
                ..Default::default()
            },
        ] {
            let updated = update_task_inner(&db, &t.id, input).unwrap();
            assert_eq!(
                serde_json::to_value(&updated.recurrence).unwrap(),
                rule_before
            );
        }
        let changed = update_task_inner(
            &db,
            &t.id,
            TaskInput {
                title: "新题".into(),
                recurrence: Some(Some(RecurrenceRuleInput {
                    freq: "daily".into(),
                    interval: 3,
                    by_weekday: vec![],
                    by_monthday: None,
                    by_setpos: None,
                })),
                ..Default::default()
            },
        )
        .unwrap();
        let rule = changed.recurrence.unwrap();
        assert_eq!(rule.id, id);
        assert_eq!(rule.anchor, "2026-01-31");
        assert_eq!(rule.until.as_deref(), Some("2027-07-01T00:00:00Z"));
        let cancelled = update_task_inner(
            &db,
            &t.id,
            TaskInput {
                title: "新题".into(),
                recurrence: Some(None),
                ..Default::default()
            },
        )
        .unwrap();
        assert!(cancelled.recurrence.is_none());
    }
}

#[test]
fn manual_and_navigation_agent_links_keep_independent_ownership_and_count() {
    let db = db();
    let a = create(&db, "先手工", None, None);
    let b = create(&db, "先导航", None, None);
    db.with_conn(|c| {
            for (id, session) in [("n1", "sess-1"), ("n2", "sess-2")] {
                c.execute("INSERT INTO navigation_targets (id, display_name, target_type, app_key, agent_source_id, agent_session_id, created_at, updated_at) VALUES (?1, 'Agent', 'agent_session', ?2, 'codex', ?3, 'now', 'now')", rusqlite::params![id, format!("codex:{session}"), session])?;
            }
            Ok(())
        }).unwrap();
    let manual = link_task_agent_inner(&db, &a.id, "codex", "sess-1", None).unwrap();
    let nav =
        crate::navigation::target_resolver::link_task(&db, &a.id, "n1", false, "default").unwrap();
    assert_eq!(get_task(&db, &a.id).unwrap().linked_agents, 1);
    db.with_conn(|c| {
        c.execute("DELETE FROM task_agent_links WHERE id = ?1", [&manual.id])?;
        Ok(())
    })
    .unwrap();
    assert_eq!(get_task(&db, &a.id).unwrap().linked_agents, 1);
    crate::navigation::target_resolver::unlink_task(&db, &nav).unwrap();
    assert_eq!(get_task(&db, &a.id).unwrap().linked_agents, 0);

    let nav_b =
        crate::navigation::target_resolver::link_task(&db, &b.id, "n1", false, "default").unwrap();
    let manual_b = link_task_agent_inner(&db, &b.id, "codex", "sess-1", None).unwrap();
    assert_eq!(
        manual_b.id,
        link_task_agent_inner(&db, &b.id, "codex", "sess-1", None)
            .unwrap()
            .id
    );
    crate::navigation::target_resolver::link_task(&db, &b.id, "n2", false, "default").unwrap();
    assert_eq!(get_task(&db, &b.id).unwrap().linked_agents, 2);
    crate::navigation::target_resolver::unlink_task(&db, &nav_b).unwrap();
    assert_eq!(list_task_links_inner(&db, &b.id).unwrap().len(), 1);
    assert_eq!(get_task(&db, &b.id).unwrap().linked_agents, 2);
    crate::commands::agents::delete_source_inner(&db, "codex", false).unwrap();
    assert!(!list_task_links_inner(&db, &b.id).unwrap()[0].available);
    assert_eq!(get_task(&db, &b.id).unwrap().linked_agents, 2);
}

#[test]
fn create_task_builds_due_and_advance_reminders() {
    let db = db();
    let due = (Utc::now() + chrono::Duration::hours(2)).to_rfc3339();
    let t = create_task_inner(
        &db,
        TaskInput {
            title: "带提前提醒".into(),
            due_at: tri(Some(due)),
            advance_minutes: Some(30),
            ..Default::default()
        },
    )
    .unwrap();
    let (due_n, advance_n): (i64, i64) = db
            .with_conn(|c| {
                Ok((
                    c.query_row(
                        "SELECT COUNT(*) FROM task_reminders WHERE task_id = ?1 AND kind = 'due' AND fired = 0",
                        rusqlite::params![t.id],
                        |r| r.get(0),
                    )?,
                    c.query_row(
                        "SELECT COUNT(*) FROM task_reminders WHERE task_id = ?1 AND kind = 'advance' AND fired = 0",
                        rusqlite::params![t.id],
                        |r| r.get(0),
                    )?,
                ))
            })
            .unwrap();
    assert_eq!(due_n, 1);
    assert_eq!(advance_n, 1);
}

#[test]
fn snooze_keeps_due_reminder_and_occurrence() {
    let db = db();
    let due = (Utc::now() - chrono::Duration::minutes(3)).to_rfc3339();
    let t = create_task_inner(
        &db,
        TaskInput {
            title: "到期任务".into(),
            due_at: tri(Some(due.clone())),
            remind_at: tri(Some(due.clone())),
            ..Default::default()
        },
    )
    .unwrap();
    snooze_reminder_inner(&db, &t.id, 10).unwrap();
    let (kind, remind_at): (String, String) = db
        .with_conn(|c| {
            c.query_row(
                "SELECT kind, remind_at FROM task_reminders WHERE task_id = ?1 AND fired = 0",
                rusqlite::params![t.id],
                |r| Ok((r.get(0)?, r.get(1)?)),
            )
            .map_err(AppError::from)
        })
        .unwrap();
    assert_eq!(kind, "due", "非重复任务 snooze 后仍保留 due 语义");
    assert!(remind_at > due);
    // tasks.remind_at 不再被 snooze 覆盖（保留用户原始配置）
    let task_remind: Option<String> = db
        .with_conn(|c| {
            c.query_row(
                "SELECT remind_at FROM tasks WHERE id = ?1",
                rusqlite::params![t.id],
                |r| r.get(0),
            )
            .map_err(AppError::from)
        })
        .unwrap();
    assert_eq!(task_remind.as_deref(), Some(due.as_str()));
}

#[test]
fn snooze_with_no_pending_reminder_inserts_one_shot() {
    let db = db();
    let due = (Utc::now() - chrono::Duration::hours(2)).to_rfc3339();
    let t = create(&db, "已触发任务", Some(due), None);
    db.with_conn(|c| {
        c.execute(
            "UPDATE task_reminders SET fired = 1, fired_at = ?2 WHERE task_id = ?1",
            rusqlite::params![t.id, now_iso()],
        )?;
        Ok::<_, AppError>(())
    })
    .unwrap();
    snooze_reminder_inner(&db, &t.id, 5).unwrap();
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
    assert_eq!(n, 1, "无未触发提醒时 snooze 应补一条一次性提醒");
}

#[test]
fn snooze_unknown_task_returns_not_found() {
    let db = db();
    let err = snooze_reminder_inner(&db, "no-such-task", 5).unwrap_err();
    assert!(
        matches!(err, AppError::NotFound(_)),
        "不得对不存在的任务假报成功"
    );
}

#[test]
fn update_task_removes_recurrence_and_rebuilds_in_one_tx() {
    let db = db();
    let due = (Utc::now() + chrono::Duration::days(1)).to_rfc3339();
    let t = create(
        &db,
        "每周例会",
        Some(due.clone()),
        Some(crate::recurrence::RecurrenceRuleInput {
            freq: "weekly".into(),
            interval: 1,
            by_weekday: vec![1],
            by_monthday: None,
            by_setpos: None,
        }),
    );
    assert!(t.recurrence.is_some());
    let updated = update_task_inner(
        &db,
        &t.id,
        TaskInput {
            title: "改为一次性".into(),
            due_at: tri(Some(due)),
            recurrence: Some(None), // 显式 null = 取消重复
            ..Default::default()
        },
    )
    .unwrap();
    assert!(
        updated.recurrence.is_none(),
        "移除重复规则后任务不得再引用规则"
    );
    // 旧规则行已清理（无孤儿规则）
    let orphan: i64 = db
        .with_conn(|c| {
            c.query_row("SELECT COUNT(*) FROM recurrence_rules", [], |r| r.get(0))
                .map_err(AppError::from)
        })
        .unwrap();
    assert_eq!(orphan, 0);
    // 提醒已重建
    let pending: i64 = db
        .with_conn(|c| {
            c.query_row(
                "SELECT COUNT(*) FROM task_reminders WHERE task_id = ?1 AND fired = 0",
                rusqlite::params![t.id],
                |r| r.get(0),
            )
            .map_err(AppError::from)
        })
        .unwrap();
    assert_eq!(pending, 1);
}

// ── 问题 3 回归：编辑任务不得吃掉独立提醒 ──────────────────

/// 只改标题（请求里根本没有 due_at / remind_at 键）：
/// 独立的 remind_at 必须原样保留，提醒行也要在。
#[test]
fn edit_title_only_keeps_independent_remind_at() {
    let db = db();
    let remind = (Utc::now() + chrono::Duration::hours(3)).to_rfc3339();
    let t = create_task_inner(
        &db,
        TaskInput {
            title: "只有提醒没有截止".into(),
            remind_at: tri(Some(remind.clone())),
            ..Default::default()
        },
    )
    .unwrap();
    assert_eq!(t.remind_at.as_deref(), Some(remind.as_str()));
    assert!(t.due_at.is_none());

    // 编辑：只给标题，两个时间字段都缺省
    let updated = update_task_inner(
        &db,
        &t.id,
        TaskInput {
            title: "改了标题".into(),
            ..Default::default()
        },
    )
    .unwrap();
    assert_eq!(updated.title, "改了标题");
    assert_eq!(
        updated.remind_at.as_deref(),
        Some(remind.as_str()),
        "未提供 remind_at 时不得清空用户设置的独立提醒"
    );
    assert!(
        updated.due_at.is_none(),
        "原本没有截止，编辑后也不应凭空出现"
    );
    let pending: i64 = db
        .with_conn(|c| {
            c.query_row(
                "SELECT COUNT(*) FROM task_reminders WHERE task_id = ?1 AND fired = 0",
                rusqlite::params![t.id],
                |r| r.get(0),
            )
            .map_err(AppError::from)
        })
        .unwrap();
    assert_eq!(pending, 1, "提醒行必须仍然存在");
}

/// 显式 null 才清空；未提及的字段保持不动。
#[test]
fn explicit_null_clears_only_that_field() {
    let db = db();
    let due = (Utc::now() + chrono::Duration::days(2)).to_rfc3339();
    let remind = (Utc::now() + chrono::Duration::hours(5)).to_rfc3339();
    let t = create_task_inner(
        &db,
        TaskInput {
            title: "两个时间都有".into(),
            due_at: tri(Some(due.clone())),
            remind_at: tri(Some(remind.clone())),
            ..Default::default()
        },
    )
    .unwrap();

    let updated = update_task_inner(
        &db,
        &t.id,
        TaskInput {
            title: "只清提醒".into(),
            remind_at: Some(None), // 显式 null
            ..Default::default()
        },
    )
    .unwrap();
    assert!(updated.remind_at.is_none(), "显式 null 应清空提醒");
    assert_eq!(
        updated.due_at.as_deref(),
        Some(due.as_str()),
        "未提及的截止时间不得被连带清空"
    );
}

/// 截止 / 独立提醒 / 重复规则三者互不覆盖。
#[test]
fn due_remind_and_recurrence_do_not_overwrite_each_other() {
    let db = db();
    let due = (Utc::now() + chrono::Duration::days(1)).to_rfc3339();
    let remind = (Utc::now() + chrono::Duration::hours(1)).to_rfc3339();
    let t = create_task_inner(
        &db,
        TaskInput {
            title: "三件套".into(),
            due_at: tri(Some(due.clone())),
            remind_at: tri(Some(remind.clone())),
            advance_minutes: Some(15),
            recurrence: Some(Some(crate::recurrence::RecurrenceRuleInput {
                freq: "weekly".into(),
                interval: 1,
                by_weekday: vec![2],
                by_monthday: None,
                by_setpos: None,
            })),
            ..Default::default()
        },
    )
    .unwrap();
    assert!(t.recurrence.is_some());

    // 只改标题：三者全部保持
    let u1 = update_task_inner(
        &db,
        &t.id,
        TaskInput {
            title: "三件套（改名）".into(),
            ..Default::default()
        },
    )
    .unwrap();
    assert_eq!(u1.due_at.as_deref(), Some(due.as_str()));
    assert_eq!(u1.remind_at.as_deref(), Some(remind.as_str()));
    assert_eq!(u1.advance_minutes, 15);
    assert_eq!(
        u1.recurrence.as_ref().map(|r| r.freq.clone()),
        Some("weekly".to_string()),
        "重复规则不得因编辑而丢失"
    );

    // 只改截止：提醒与规则仍在，且提醒行按新截止重建（due/advance/custom 各一条）
    let due2 = (Utc::now() + chrono::Duration::days(3)).to_rfc3339();
    let u2 = update_task_inner(
        &db,
        &t.id,
        TaskInput {
            title: "三件套（改截止）".into(),
            due_at: tri(Some(due2.clone())),
            ..Default::default()
        },
    )
    .unwrap();
    assert_eq!(u2.due_at.as_deref(), Some(due2.as_str()));
    assert_eq!(
        u2.remind_at.as_deref(),
        Some(remind.as_str()),
        "改截止不得清掉独立提醒"
    );
    assert!(u2.recurrence.is_some(), "改截止不得清掉重复规则");
    let kinds: Vec<(String, i64)> = db
        .with_conn(|c| {
            let mut stmt = c.prepare(
                "SELECT kind, COUNT(*) FROM task_reminders
                     WHERE task_id = ?1 AND fired = 0 GROUP BY kind ORDER BY kind",
            )?;
            let rows = stmt.query_map(rusqlite::params![t.id], |r| Ok((r.get(0)?, r.get(1)?)))?;
            rows.collect::<Result<Vec<_>, _>>().map_err(AppError::from)
        })
        .unwrap();
    assert_eq!(
        kinds,
        vec![
            ("advance".to_string(), 1),
            ("custom".to_string(), 1),
            ("due".to_string(), 1),
        ],
        "重建后应恰好是 提前/独立/截止 三类各一条，实际 {:?}",
        kinds
    );
}

#[test]
fn reopening_restores_snoozed_reminder_but_not_a_delivered_reminder() {
    let db = db();
    let due = Utc::now() + chrono::Duration::hours(2);
    let task = create_task_inner(
        &db,
        TaskInput {
            title: "延后与历史提醒".into(),
            due_at: tri(Some(due.to_rfc3339())),
            advance_minutes: Some(30),
            ..Default::default()
        },
    )
    .unwrap();
    let snoozed = (due + chrono::Duration::hours(1)).to_rfc3339();
    db.with_conn(|conn| {
            conn.execute("UPDATE task_reminders SET remind_at=?2 WHERE task_id=?1 AND kind='due'", rusqlite::params![task.id, snoozed])?;
            conn.execute("UPDATE task_reminders SET fired=1, fired_at='previous' WHERE task_id=?1 AND kind='advance'", [&task.id])?;
            Ok(())
        }).unwrap();
    let done = toggle_task_inner(&db, &task.id).unwrap();
    toggle_task_checked(&db, &task.id, Some(&done.updated_at)).unwrap();
    db.with_conn(|conn| {
        let rows: i64 = conn.query_row(
            "SELECT COUNT(*) FROM task_reminders WHERE task_id=?1 AND
                 ((kind='due' AND fired=0 AND fired_at IS NULL AND remind_at=?2)
                   OR (kind='advance' AND fired=1 AND fired_at='previous'))",
            rusqlite::params![task.id, snoozed],
            |row| row.get(0),
        )?;
        assert_eq!(rows, 2);
        Ok(())
    })
    .unwrap();
}
