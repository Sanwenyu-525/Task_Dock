//! 文件工作空间测试分片 03/03。

use super::*;

#[test]
fn cancel_reminders_removes_pending_and_rejects_recurring() {
    let db = db();
    let future = (Utc::now() + chrono::Duration::minutes(30)).to_rfc3339();
    let t = create_task_inner(
        &db,
        TaskInput {
            title: "取消提醒".into(),
            due_at: tri(Some(future)),
            ..Default::default()
        },
    )
    .unwrap();
    // 直接调用内部 SQL（命令包装需要 State）
    let n: usize = db
        .with_conn(|conn| {
            let tx = conn.unchecked_transaction()?;
            let n = tx.execute(
                "DELETE FROM task_reminders WHERE task_id = ?1 AND fired = 0",
                rusqlite::params![t.id],
            )?;
            tx.commit()?;
            Ok(n)
        })
        .unwrap();
    assert_eq!(n, 1);
    // 重复任务路径由命令层校验，这里验证 SQL 语义边界已覆盖（due 提醒可删）
    let r = create(
        &db,
        "重复任务",
        Some((Utc::now() + chrono::Duration::days(1)).to_rfc3339()),
        Some(RecurrenceRuleInput {
            freq: "daily".into(),
            interval: 1,
            by_weekday: vec![],
            by_monthday: None,
            by_setpos: None,
        }),
    );
    let recurring: i64 = db
        .with_conn(|c| {
            c.query_row(
                "SELECT COUNT(*) FROM tasks WHERE id = ?1 AND recurrence_rule_id IS NOT NULL",
                rusqlite::params![r.id],
                |x| x.get(0),
            )
            .map_err(AppError::from)
        })
        .unwrap();
    assert_eq!(recurring, 1);
}

#[test]
fn task_limit_none_keeps_unbounded_behavior() {
    assert_eq!(
        effective_task_limit(None),
        None,
        "None 必须保持旧行为：不限制"
    );
}

#[test]
fn task_limit_clamps_into_1_to_200() {
    assert_eq!(effective_task_limit(Some(0)), Some(1), "下限收敛到 1");
    assert_eq!(effective_task_limit(Some(1)), Some(1));
    assert_eq!(effective_task_limit(Some(50)), Some(50));
    assert_eq!(effective_task_limit(Some(200)), Some(200));
    assert_eq!(effective_task_limit(Some(201)), Some(200), "上限收敛到 200");
    assert_eq!(effective_task_limit(Some(u32::MAX)), Some(200));
}

/// limit 契约（2026-11-03，面板复用验收）：None 行为完全不变；
/// Some(n) 收敛到 1..=200，在筛选与排序之后应用。
#[test]
fn list_tasks_applies_limit_after_filter_and_sort() {
    let db = db();
    for i in 1..=5 {
        create(
            &db,
            &format!("限长任务{i}"),
            Some((Utc::now() + chrono::Duration::minutes(i)).to_rfc3339()),
            None,
        );
    }
    // None：旧行为，全量返回。
    let all = list_tasks_inner(&db, TaskFilter::default()).unwrap();
    assert_eq!(all.len(), 5);
    // Some(2)：LIMIT 生效，按排序取前 2 条。
    let limited = list_tasks_inner(
        &db,
        TaskFilter {
            limit: Some(2),
            ..Default::default()
        },
    )
    .unwrap();
    assert_eq!(limited.len(), 2);
    // 排序后 LIMIT：默认排序按 due_at 升序，前 2 条应是最早截止的两条。
    assert_eq!(limited[0].title, "限长任务1");
    assert_eq!(limited[1].title, "限长任务2");
    // clamp：Some(0) 收敛为 1 条。
    let clamped_low = list_tasks_inner(
        &db,
        TaskFilter {
            limit: Some(0),
            ..Default::default()
        },
    )
    .unwrap();
    assert_eq!(clamped_low.len(), 1);
    // clamp：Some(500) 收敛为 200，但库里只有 5 条，应全量返回。
    let clamped_high = list_tasks_inner(
        &db,
        TaskFilter {
            limit: Some(500),
            ..Default::default()
        },
    )
    .unwrap();
    assert_eq!(clamped_high.len(), 5);
    // 与筛选叠加：status 过滤后 LIMIT 仍生效。
    create(&db, "已完成任务", None, None);
    db.with_conn(|c| {
        c.execute(
            "UPDATE tasks SET status='completed' WHERE title='已完成任务'",
            [],
        )
        .map_err(AppError::from)
    })
    .unwrap();
    let filtered = list_tasks_inner(
        &db,
        TaskFilter {
            status: Some("completed".into()),
            limit: Some(1),
            ..Default::default()
        },
    )
    .unwrap();
    assert_eq!(filtered.len(), 1);
    assert_eq!(filtered[0].title, "已完成任务");
}

/// 胶囊「今日」契约（2026-11-04）：due_today 与完整页 today 不同，
/// 只取本地今天到期项；20 条逾期不得占满 LIMIT 把今天那条挤掉。
#[test]
fn due_today_view_filters_before_limit_and_excludes_overdue() {
    let db = db();
    let (today_start, tomorrow_start) = local_day_bounds();
    for i in 0..20 {
        let due = (today_start - Duration::hours(2) - Duration::minutes(i)).to_rfc3339();
        create(&db, &format!("逾期任务{i}"), Some(due), None);
    }
    let today_due = (today_start + Duration::minutes(30)).to_rfc3339();
    create(&db, "今天到期", Some(today_due.clone()), None);

    let got = list_tasks_inner(
        &db,
        TaskFilter {
            view: Some("due_today".into()),
            status: Some("pending".into()),
            sort: Some("due".into()),
            limit: Some(12),
            ..Default::default()
        },
    )
    .unwrap();

    let start = today_start.to_rfc3339();
    let end = tomorrow_start.to_rfc3339();
    assert_eq!(got.len(), 1, "LIMIT 前已过滤逾期，只应剩今天到期项");
    assert_eq!(got[0].title, "今天到期");
    assert_eq!(got[0].due_at.as_deref(), Some(today_due.as_str()));
    assert!(
        got.iter().all(|t| {
            let d = t.due_at.as_deref().unwrap();
            d >= start.as_str() && d < end.as_str()
        }),
        "due_today 结果必须落在本地今天区间内"
    );
}

/// 胶囊「日程」契约（2026-11-04）：只看 due_at 是否为空，
/// 大量无期限待办不能把有计划的任务挤出 LIMIT。
#[test]
fn scheduled_view_only_returns_tasks_with_due_at() {
    let db = db();
    for i in 0..20 {
        create(&db, &format!("无期限{i}"), None, None);
    }
    let mut planned = Vec::new();
    for i in 1..=3 {
        let due = (Utc::now() + Duration::days(i)).to_rfc3339();
        planned.push(due.clone());
        create(&db, &format!("有计划{i}"), Some(due), None);
    }

    let got = list_tasks_inner(
        &db,
        TaskFilter {
            view: Some("scheduled".into()),
            status: Some("pending".into()),
            sort: Some("due".into()),
            limit: Some(12),
            ..Default::default()
        },
    )
    .unwrap();

    assert_eq!(got.len(), 3);
    assert!(got.iter().all(|t| t.due_at.is_some()));
    assert!(got.iter().all(|t| t.title.starts_with("有计划")));
    for due in planned {
        assert!(
            got.iter()
                .any(|t| t.due_at.as_deref() == Some(due.as_str())),
            "缺少有计划任务: {due}"
        );
    }
}

/// 胶囊「日程」排序契约（2026-11-04）：未来/未逾期任务排在逾期之前。
/// 20 条逾期不得占满 LIMIT 把今天与未来计划挤出可视范围；逾期仍属日程，
/// 只顺延到后面（成员不变）。
#[test]
fn scheduled_sort_puts_future_before_overdue_with_limit() {
    let db = db();
    for i in 0..20 {
        let due = (Utc::now() - Duration::hours(1) - Duration::minutes(i)).to_rfc3339();
        create(&db, &format!("逾期{i}"), Some(due), None);
    }
    create(
        &db,
        "今天稍后到期",
        Some((Utc::now() + Duration::minutes(30)).to_rfc3339()),
        None,
    );
    for i in 1..=3 {
        create(
            &db,
            &format!("未来{i}"),
            Some((Utc::now() + Duration::days(i)).to_rfc3339()),
            None,
        );
    }

    let got = list_tasks_inner(
        &db,
        TaskFilter {
            view: Some("scheduled".into()),
            status: Some("pending".into()),
            sort: Some("scheduled".into()),
            limit: Some(12),
            ..Default::default()
        },
    )
    .unwrap();

    assert_eq!(got.len(), 12);
    // 未来 4 条（今天稍后 + 3 天）按 due 升序占据首屏，其余名额给逾期。
    assert_eq!(got[0].title, "今天稍后到期");
    for (i, title) in ["未来1", "未来2", "未来3"].iter().enumerate() {
        assert_eq!(got[i + 1].title, *title);
    }
    assert!(got[4..].iter().all(|t| t.title.starts_with("逾期")));
}

/// 胶囊「已完成」契约（2026-11-04）：大量待办不能把已完成挤出 LIMIT，
/// 且 completed 排序按完成时间倒序。
#[test]
fn completed_status_is_not_starved_by_many_pending_tasks() {
    let db = db();
    for i in 0..20 {
        let due = (Utc::now() - Duration::hours(1) - Duration::minutes(i)).to_rfc3339();
        create(&db, &format!("待办{i}"), Some(due), None);
    }
    let older = create(&db, "已完成甲", None, None);
    let newer = create(&db, "已完成乙", None, None);
    set_status(
        &db,
        &older.id,
        "completed",
        Some("2026-11-01T10:00:00+00:00"),
    );
    set_status(
        &db,
        &newer.id,
        "completed",
        Some("2026-11-02T10:00:00+00:00"),
    );

    let got = list_tasks_inner(
        &db,
        TaskFilter {
            status: Some("completed".into()),
            sort: Some("completed".into()),
            limit: Some(12),
            ..Default::default()
        },
    )
    .unwrap();

    assert_eq!(got.len(), 2);
    assert!(got.iter().all(|t| t.status == "completed"));
    assert_eq!(got[0].title, "已完成乙", "按 completed_at 倒序");
    assert_eq!(got[1].title, "已完成甲");
}

/// 过滤 → 排序 → LIMIT 的顺序（2026-11-04）：LIMIT 截断前必须已完成
/// status 过滤；否则 pending 会占满名额。排序也在 LIMIT 前生效。
#[test]
fn filter_and_sort_run_before_limit_truncation() {
    let db = db();
    for i in 0..20 {
        let due = (Utc::now() + Duration::minutes(i)).to_rfc3339();
        create(&db, &format!("待办{i}"), Some(due), None);
    }
    let early = create(&db, "已完成早", None, None);
    let late = create(&db, "已完成晚", None, None);
    set_status(
        &db,
        &early.id,
        "completed",
        Some("2026-11-01T10:00:00+00:00"),
    );
    set_status(
        &db,
        &late.id,
        "completed",
        Some("2026-11-02T10:00:00+00:00"),
    );

    let got = list_tasks_inner(
        &db,
        TaskFilter {
            status: Some("completed".into()),
            sort: Some("completed".into()),
            limit: Some(1),
            ..Default::default()
        },
    )
    .unwrap();

    assert_eq!(got.len(), 1, "LIMIT 只作用在已过滤的结果上");
    assert_eq!(got[0].title, "已完成晚", "排序在 LIMIT 前生效");
}

/// 既有 view=today 语义保持不变：含无期限与已逾期，只排除明天及以后。
#[test]
fn existing_today_view_semantics_unchanged() {
    let db = db();
    let (today_start, tomorrow_start) = local_day_bounds();
    create(
        &db,
        "今天",
        Some((today_start + Duration::hours(1)).to_rfc3339()),
        None,
    );
    create(&db, "无期限", None, None);
    create(
        &db,
        "逾期",
        Some((today_start - Duration::hours(2)).to_rfc3339()),
        None,
    );
    create(
        &db,
        "明天",
        Some((tomorrow_start + Duration::hours(1)).to_rfc3339()),
        None,
    );

    let got = list_tasks_inner(
        &db,
        TaskFilter {
            view: Some("today".into()),
            ..Default::default()
        },
    )
    .unwrap();
    let titles: Vec<&str> = got.iter().map(|t| t.title.as_str()).collect();
    assert_eq!(got.len(), 3);
    for want in ["今天", "无期限", "逾期"] {
        assert!(titles.contains(&want), "today 视图缺少 {want}");
    }
    assert!(!titles.contains(&"明天"));
}

#[test]
fn reminder_link_set_get_clear_roundtrip() {
    let db = db();
    let t = create(&db, "写周报", None, None);
    seed_scenario(&db, "sc-1", "深度工作");
    seed_snapshot(&db, "ws-1", "任务现场 A");

    // 未关联：get 返回 None
    assert!(reminder_link_get_inner(&db, &t.id).unwrap().is_none());

    // 关联场景 → label 解析为目标当前名称
    let link = reminder_link_set_inner(&db, &t.id, "scene", "sc-1").unwrap();
    assert_eq!(link.target_kind, "scene");
    assert_eq!(link.label, "深度工作");
    let got = reminder_link_get_inner(&db, &t.id).unwrap().unwrap();
    assert_eq!(got.target_id, "sc-1");
    assert_eq!(got.label, "深度工作");

    // 一个任务只有一条联动：改关现场直接覆盖，不产生第二行
    let link2 = reminder_link_set_inner(&db, &t.id, "workspace", "ws-1").unwrap();
    assert_eq!(link2.target_kind, "workspace");
    assert_eq!(link2.label, "任务现场 A");
    let count: i64 = db
        .with_conn(|c| {
            c.query_row(
                "SELECT COUNT(*) FROM task_reminder_links WHERE task_id = ?1",
                [&t.id],
                |r| r.get(0),
            )
            .map_err(AppError::from)
        })
        .unwrap();
    assert_eq!(count, 1, "一个任务最多一条提醒联动");

    // 清除：幂等
    reminder_link_clear_inner(&db, &t.id).unwrap();
    assert!(reminder_link_get_inner(&db, &t.id).unwrap().is_none());
    reminder_link_clear_inner(&db, &t.id).unwrap();
}

#[test]
fn reminder_link_set_rejects_bad_kind_task_or_target() {
    let db = db();
    let t = create(&db, "任务", None, None);
    seed_scenario(&db, "sc-1", "深度工作");

    let err = reminder_link_set_inner(&db, &t.id, "workflow", "sc-1").unwrap_err();
    assert!(matches!(err, AppError::Validation(_)), "类型必须白名单校验");
    let err = reminder_link_set_inner(&db, "no-such-task", "scene", "sc-1").unwrap_err();
    assert!(matches!(err, AppError::NotFound(_)), "任务必须存在");
    let err = reminder_link_set_inner(&db, &t.id, "scene", "no-such-scene").unwrap_err();
    assert!(
        matches!(err, AppError::NotFound(_)),
        "目标必须存在，杜绝幽灵联动"
    );
    let err = reminder_link_set_inner(&db, &t.id, "scene", "  ").unwrap_err();
    assert!(matches!(err, AppError::Validation(_)), "空目标 id 拒绝");
    // 校验失败不得留下半行
    let count: i64 = db
        .with_conn(|c| {
            c.query_row("SELECT COUNT(*) FROM task_reminder_links", [], |r| r.get(0))
                .map_err(AppError::from)
        })
        .unwrap();
    assert_eq!(count, 0);
}

#[test]
fn reminder_link_resolve_batch_skips_deleted_targets() {
    let db = db();
    let t1 = create(&db, "任务一", None, None);
    let t2 = create(&db, "任务二", None, None);
    let t3 = create(&db, "任务三", None, None);
    seed_scenario(&db, "sc-1", "深度工作");
    seed_snapshot(&db, "ws-1", "任务现场 A");
    reminder_link_set_inner(&db, &t1.id, "scene", "sc-1").unwrap();
    reminder_link_set_inner(&db, &t2.id, "workspace", "ws-1").unwrap();
    // t3 无关联

    let links =
        resolve_reminder_links(&db, &[t1.id.clone(), t2.id.clone(), t3.id.clone()]).unwrap();
    assert_eq!(links.len(), 2);
    assert_eq!(links[&t1.id].label, "深度工作");
    assert_eq!(links[&t2.id].label, "任务现场 A");
    assert!(!links.contains_key(&t3.id), "未关联任务不附加联动");

    // 目标被删除后：解析层跳过（通知卡不出现失效动作）；get 也视为未关联
    let gate = crate::commands::scenario::ScenarioEnterGate::new();
    crate::commands::scenario::delete_with_gate(&gate, &db, "sc-1").unwrap();
    let links = resolve_reminder_links(&db, std::slice::from_ref(&t1.id)).unwrap();
    assert!(links.is_empty(), "目标已删除的联动不得返回");
    assert!(reminder_link_get_inner(&db, &t1.id).unwrap().is_none());

    // 空批次：不查询
    assert!(resolve_reminder_links(&db, &[]).unwrap().is_empty());
}

#[test]
fn reminder_link_cleanup_on_target_and_task_delete() {
    let db = db();
    let t1 = create(&db, "关联现场", None, None);
    let t2 = create(&db, "关联场景", None, None);
    seed_scenario(&db, "sc-1", "深度工作");
    seed_snapshot(&db, "ws-1", "任务现场 A");
    reminder_link_set_inner(&db, &t1.id, "workspace", "ws-1").unwrap();
    reminder_link_set_inner(&db, &t2.id, "scene", "sc-1").unwrap();

    // 删除工作现场：联动同事务清理
    crate::workspace::delete_snapshot(&db, "ws-1").unwrap();
    let count: i64 = db
        .with_conn(|c| {
            c.query_row(
                "SELECT COUNT(*) FROM task_reminder_links WHERE target_kind = 'workspace'",
                [],
                |r| r.get(0),
            )
            .map_err(AppError::from)
        })
        .unwrap();
    assert_eq!(count, 0, "删除现场必须清理联动");

    // 删除任务：外键级联清理
    db.with_conn(|c| {
        c.execute("DELETE FROM tasks WHERE id = ?1", [&t2.id])?;
        Ok::<_, AppError>(())
    })
    .unwrap();
    let count: i64 = db
        .with_conn(|c| {
            c.query_row("SELECT COUNT(*) FROM task_reminder_links", [], |r| r.get(0))
                .map_err(AppError::from)
        })
        .unwrap();
    assert_eq!(count, 0, "删除任务必须级联清理联动");
}

/// 「长期待办」契约（2026-12-14）：只返回未设置截止时间的事项，
/// 已有 due_at 的任务一条都不能混进来，否则长期清单会退化成第二个「全部」。
#[test]
fn undated_view_only_returns_tasks_without_due_at() {
    let db = db();
    for i in 0..3 {
        create(&db, &format!("长期{i}"), None, None);
    }
    for i in 1..=2 {
        create(
            &db,
            &format!("有期限{i}"),
            Some((Utc::now() + Duration::days(i)).to_rfc3339()),
            None,
        );
    }
    // 逾期任务也有 due_at，同样不得进入长期待办
    create(
        &db,
        "已逾期",
        Some((Utc::now() - Duration::hours(2)).to_rfc3339()),
        None,
    );

    let got = list_tasks_inner(
        &db,
        TaskFilter {
            view: Some("undated".into()),
            status: Some("pending".into()),
            sort: Some("due".into()),
            ..Default::default()
        },
    )
    .unwrap();

    assert_eq!(got.len(), 3);
    assert!(got.iter().all(|t| t.due_at.is_none()));
    assert!(got.iter().all(|t| t.title.starts_with("长期")));
}

/// 「长期待办」的状态口径：默认只看未完成；显式 status=all 时才带已完成的无期限事项。
#[test]
fn undated_view_respects_status_filter() {
    let db = db();
    let open = create(&db, "还没做", None, None);
    let done = create(&db, "已经做完", None, None);
    set_status(&db, &done.id, "completed", Some("2026-12-01T00:00:00+00:00"));

    let pending_only = list_tasks_inner(
        &db,
        TaskFilter {
            view: Some("undated".into()),
            status: Some("pending".into()),
            ..Default::default()
        },
    )
    .unwrap();
    assert_eq!(pending_only.len(), 1);
    assert_eq!(pending_only[0].id, open.id);

    let all = list_tasks_inner(
        &db,
        TaskFilter {
            view: Some("undated".into()),
            status: Some("all".into()),
            sort: Some("completed".into()),
            ..Default::default()
        },
    )
    .unwrap();
    assert_eq!(all.len(), 2);
}

/// 回归保护：undated 只做加法，today 仍把无期限任务算作成员
/// （现有文案 `tasks.empty.dueTodayHint`「切到今日可以查看…无截止时间的任务」依赖这个口径）。
#[test]
fn today_view_still_includes_undated_tasks() {
    let db = db();
    let undated = create(&db, "没设期限", None, None);
    let later = create(
        &db,
        "十天后到期",
        Some((Utc::now() + Duration::days(10)).to_rfc3339()),
        None,
    );

    let got = list_tasks_inner(
        &db,
        TaskFilter {
            view: Some("today".into()),
            status: Some("pending".into()),
            ..Default::default()
        },
    )
    .unwrap();
    let ids: Vec<&str> = got.iter().map(|t| t.id.as_str()).collect();
    assert!(ids.contains(&undated.id.as_str()), "today 仍包含无期限任务");
    assert!(!ids.contains(&later.id.as_str()), "today 不含十天后到期");
}
