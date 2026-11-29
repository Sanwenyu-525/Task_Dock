use super::*;

#[test]
fn filter_and_counts_are_independent_of_pagination() {
    let db = memdb();
    seed_runs(&db, "a", 3, "failed", "2026-10-28T10:00:00+00:00");
    seed_runs(&db, "b", 2, "waiting", "2026-10-28T10:01:00+00:00");
    let f = feed(
        &db,
        &ActionFilter {
            category: Some("intervention".into()),
            limit: Some(2),
            ..Default::default()
        },
    )
    .unwrap();
    assert_eq!(f.items.len(), 2);
    assert_eq!(f.filtered_total, 5);
    assert_eq!(f.db_total, 5);
    assert_eq!(f.counts.intervention, 5);
    assert_eq!(f.counts.failed, 3);
    assert_eq!(f.counts.waiting_input, 2);
    assert!(f.has_more);

    let only_failed = feed(
        &db,
        &ActionFilter {
            category: Some("intervention".into()),
            kind: Some("failed".into()),
            ..Default::default()
        },
    )
    .unwrap();
    assert_eq!(only_failed.filtered_total, 3);
    assert_eq!(only_failed.counts.intervention, 5, "全局计数不受筛选影响");
    assert_eq!(only_failed.counts.failed, 3);
}

#[test]
fn keyset_pagination_is_stable_under_insertions() {
    let db = memdb();
    let n = 1005usize;
    seed_runs(&db, "run", n, "waiting", "2026-10-28T10:00:00+00:00");

    let mut ids = Vec::new();
    let mut cursor: Option<String> = None;
    let mut pages = 0;
    let mut inserted = false;
    loop {
        let f = feed(
            &db,
            &ActionFilter {
                category: Some("intervention".into()),
                limit: Some(100),
                cursor: cursor.clone(),
                ..Default::default()
            },
        )
        .unwrap();
        assert_eq!(
            f.filtered_total,
            n + if inserted { 5 } else { 0 },
            "筛选总数只反映数据库现状，不随分页变化"
        );
        ids.extend(f.items.iter().map(|i| i.id.clone()));
        pages += 1;
        if !f.has_more {
            assert!(f.next_cursor.is_none());
            break;
        }
        cursor = f.next_cursor.clone();
        assert!(cursor.is_some());
        if !inserted {
            // 翻页途中插入新数据：不得导致旧页重复/丢失
            seed_runs(&db, "new", 5, "failed", "2026-10-29T10:00:00+00:00");
            inserted = true;
        }
        assert!(pages < 100, "分页必须收敛");
    }
    assert_eq!(ids.len(), n, "旧数据一页不丢");
    let unique: std::collections::HashSet<_> = ids.iter().collect();
    assert_eq!(unique.len(), n, "分页不得重复");
    let expected: std::collections::HashSet<String> =
        (0..n).map(|i| format!("run:run-run-{:04}", i)).collect();
    assert_eq!(
        unique
            .into_iter()
            .cloned()
            .collect::<std::collections::HashSet<_>>(),
        expected
    );

    // 新数据在自己的页里可见，且不重排旧页
    let first = feed(
        &db,
        &ActionFilter {
            category: Some("intervention".into()),
            limit: Some(10),
            ..Default::default()
        },
    )
    .unwrap();
    assert_eq!(first.filtered_total, n + 5);
    assert_eq!(first.counts.intervention, n + 5);
    assert!(
        first.items.iter().take(5).all(|i| i.id.contains("new-run")),
        "新失败按优先级排在最前"
    );
}

#[test]
fn history_and_notification_pagination_have_no_duplicates_or_gaps() {
    let db = memdb();
    // 历史只保留近 30 天，造数时间必须随当前日期移动。
    let at = Utc::now() - Duration::days(1);
    seed_runs(&db, "h", 120, "completed", &at.to_rfc3339());
    let mut seen = std::collections::HashSet::new();
    let mut cursor: Option<String> = None;
    let mut total = 0;
    loop {
        let f = feed(
            &db,
            &ActionFilter {
                category: Some("history".into()),
                limit: Some(25),
                cursor: cursor.clone(),
                ..Default::default()
            },
        )
        .unwrap();
        assert_eq!(f.counts.history, 120);
        for it in &f.items {
            assert!(seen.insert(it.id.clone()), "历史分页出现重复 {}", it.id);
            total += 1;
        }
        if !f.has_more {
            break;
        }
        cursor = f.next_cursor.clone();
    }
    assert_eq!(total, 120);
    assert_eq!(seen.len(), 120);

    db.with_conn(|c| {
        for i in 0..70 {
            c.execute(
                "INSERT INTO notification_history (id, kind, title, body, ref_type, ref_id, occurrence, is_read, created_at, agent_origin)
                 VALUES (?1, 'reminder', '提醒', '', 'task', NULL, ?1, 0, ?2, 'real')",
                params![format!("pagerem-{:04}", i), &at.to_rfc3339()],
            )?;
        }
        Ok::<_, AppError>(())
    })
    .unwrap();
    let mut seen = std::collections::HashSet::new();
    let mut cursor: Option<String> = None;
    loop {
        let f = feed(
            &db,
            &ActionFilter {
                category: Some("notification".into()),
                limit: Some(20),
                cursor: cursor.clone(),
                ..Default::default()
            },
        )
        .unwrap();
        assert_eq!(f.counts.notification, 70);
        for it in &f.items {
            assert!(seen.insert(it.id.clone()), "通知分页出现重复 {}", it.id);
        }
        if !f.has_more {
            break;
        }
        cursor = f.next_cursor.clone();
    }
    assert_eq!(seen.len(), 70);
}

#[test]
fn acking_history_waiting_run_removes_badge_but_keeps_history_item() {
    let db = memdb();
    // 历史只保留近 30 天，造数时间必须随当前日期移动。
    let at = Utc::now() - Duration::days(1);
    let out = step(
        &db,
        "e1",
        "codex",
        "s1",
        Some("r1"),
        "waiting",
        "等待输入",
        &at.to_rfc3339(),
    );
    ack(&db, &[format!("run:{}", out.run_row_id)]).unwrap();
    let f = feed_of(&db, "intervention");
    assert!(f.items.is_empty());
    let h = feed_of(&db, "history");
    assert_eq!(h.items.len(), 1);
    assert!(h.items[0].acked, "历史保留已确认标记");
    assert_eq!(h.counts.total, 0);
}

#[test]
fn source_and_task_filters_never_change_global_counts() {
    let db = memdb();
    task(&db, "t1", "任务一");
    link_task(&db, "l1", "t1", "codex", "s1");
    step(
        &db,
        "e1",
        "codex",
        "s1",
        Some("r1"),
        "failed",
        "x",
        "2026-10-28T10:00:00+00:00",
    );
    step(
        &db,
        "e2",
        "trae",
        "s2",
        Some("r2"),
        "waiting",
        "y",
        "2026-10-28T10:01:00+00:00",
    );
    let by_task = feed(
        &db,
        &ActionFilter {
            category: Some("intervention".into()),
            task_id: Some("t1".into()),
            ..Default::default()
        },
    )
    .unwrap();
    assert_eq!(by_task.filtered_total, 1);
    assert_eq!(by_task.items[0].source_id, "codex");
    assert_eq!(by_task.counts.intervention, 2);
    let by_source = feed(
        &db,
        &ActionFilter {
            category: Some("intervention".into()),
            source_id: Some("nope".into()),
            ..Default::default()
        },
    )
    .unwrap();
    assert_eq!(by_source.items.len(), 0);
    assert_eq!(by_source.filtered_total, 0);
    assert_eq!(by_source.counts.total, 2);
}
