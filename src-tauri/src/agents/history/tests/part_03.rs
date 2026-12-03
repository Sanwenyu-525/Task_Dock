//! Agent 历史查询单元测试分片 03/04。

use super::*;

#[test]
fn filters_by_source_instance_status_and_unassigned() {
    let db = memdb();
    db.with_conn(|conn| {
        let tx = conn.unchecked_transaction()?;
        insert_instance(&tx, "inst-a", "codex", "a", "2026-01-01T00:00:00+00:00")?;
        insert_instance(&tx, "inst-b", "codex", "b", "2026-01-01T00:00:00+00:00")?;
        insert_session(
            &tx,
            "c-a-run",
            "codex",
            Some("inst-a"),
            "running",
            "2026-01-01T00:00:10+00:00",
            "A 运行",
            "ea",
        )?;
        insert_session(
            &tx,
            "c-a-idle",
            "codex",
            Some("inst-a"),
            "idle",
            "2026-01-01T00:00:09+00:00",
            "A 空闲",
            "eb",
        )?;
        insert_session(
            &tx,
            "c-b",
            "codex",
            Some("inst-b"),
            "idle",
            "2026-01-01T00:00:08+00:00",
            "B 空闲",
            "ec",
        )?;
        insert_session(
            &tx,
            "c-none",
            "codex",
            None,
            "idle",
            "2026-01-01T00:00:07+00:00",
            "未关联",
            "ed",
        )?;
        insert_session(
            &tx,
            "c-dangling",
            "codex",
            Some("inst-gone"),
            "idle",
            "2026-01-01T00:00:06+00:00",
            "悬空实例",
            "ee",
        )?;
        insert_session(
            &tx,
            "t-a",
            "trae",
            None,
            "waiting",
            "2026-01-01T00:00:11+00:00",
            "Trae 等待",
            "et",
        )?;
        tx.commit()?;
        Ok::<_, AppError>(())
    })
    .unwrap();

    let by_source = query_sessions(
        &db,
        &AgentSessionHistoryQuery {
            source_id: Some("trae".into()),
            ..Default::default()
        },
    )
    .unwrap();
    assert_eq!(by_source.total, 1);
    assert_eq!(by_source.items[0].id, "t-a");

    let by_instance = query_sessions(
        &db,
        &AgentSessionHistoryQuery {
            source_id: Some("codex".into()),
            instance_id: Some("inst-a".into()),
            ..Default::default()
        },
    )
    .unwrap();
    assert_eq!(by_instance.total, 2);
    assert!(by_instance
        .items
        .iter()
        .all(|s| s.instance_id.as_deref() == Some("inst-a")));

    let unassigned = query_sessions(
        &db,
        &AgentSessionHistoryQuery {
            source_id: Some("codex".into()),
            unassigned: Some(true),
            ..Default::default()
        },
    )
    .unwrap();
    assert_eq!(unassigned.total, 2, "NULL 与悬空实例都算未关联");
    let ids: std::collections::HashSet<_> =
        unassigned.items.iter().map(|s| s.id.as_str()).collect();
    assert!(ids.contains("c-none"));
    assert!(ids.contains("c-dangling"));
    assert_eq!(
        unassigned
            .items
            .iter()
            .find(|s| s.id == "c-dangling")
            .and_then(|s| s.instance_id.as_deref()),
        None,
        "悬空实例在 DTO 中归一为未关联，定位时不会指向不存在的实例"
    );

    let running = query_sessions(
        &db,
        &AgentSessionHistoryQuery {
            status: Some("working".into()),
            ..Default::default()
        },
    )
    .unwrap();
    assert_eq!(running.total, 1);
    assert_eq!(running.items[0].id, "c-a-run");

    let combo = query_sessions(
        &db,
        &AgentSessionHistoryQuery {
            source_id: Some("codex".into()),
            instance_id: Some("inst-a".into()),
            status: Some("idle".into()),
            ..Default::default()
        },
    )
    .unwrap();
    assert_eq!(combo.total, 1);
    assert_eq!(combo.items[0].id, "c-a-idle");
}

#[test]
fn run_count_is_accurate_per_session() {
    let db = memdb();
    db.with_conn(|conn| {
        let tx = conn.unchecked_transaction()?;
        insert_session(
            &tx,
            "s1",
            "codex",
            None,
            "idle",
            "2026-01-01T00:00:01+00:00",
            "多轮",
            "e1",
        )?;
        insert_session(
            &tx,
            "s2",
            "codex",
            None,
            "idle",
            "2026-01-01T00:00:02+00:00",
            "无轮次",
            "e2",
        )?;
        insert_run(
            &tx,
            "r1",
            "s1",
            "codex",
            "任务一",
            "completed",
            "2026-01-01T00:00:03+00:00",
        )?;
        insert_run(
            &tx,
            "r2",
            "s1",
            "codex",
            "任务二",
            "completed",
            "2026-01-01T00:00:04+00:00",
        )?;
        insert_run(
            &tx,
            "r3",
            "s1",
            "codex",
            "任务三",
            "completed",
            "2026-01-01T00:00:05+00:00",
        )?;
        tx.commit()?;
        Ok::<_, AppError>(())
    })
    .unwrap();

    let page = query_sessions(&db, &AgentSessionHistoryQuery::default()).unwrap();
    assert_eq!(page.total, 2);
    let by_id: std::collections::HashMap<_, _> = page
        .items
        .iter()
        .map(|s| (s.id.as_str(), s.run_count))
        .collect();
    assert_eq!(by_id["s1"], 3);
    assert_eq!(by_id["s2"], 0);
}

#[test]
fn locate_session_by_id_without_cursor() {
    let db = memdb();
    seed_sessions(&db, 30, "codex");
    let page = query_sessions(
        &db,
        &AgentSessionHistoryQuery {
            session_id: Some("sess-000003".into()),
            // 伪造游标也应被忽略（精确查找不使用游标）
            cursor: Some("not-a-cursor".into()),
            limit: Some(10),
            ..Default::default()
        },
    )
    .unwrap();
    assert_eq!(page.total, 1);
    assert_eq!(page.items.len(), 1);
    assert_eq!(page.items[0].id, "sess-000003");
    assert!(page.next_cursor.is_none());

    let missing = query_sessions(
        &db,
        &AgentSessionHistoryQuery {
            session_id: Some("不存在".into()),
            ..Default::default()
        },
    )
    .unwrap();
    assert_eq!(missing.total, 0);
    assert!(missing.items.is_empty());
    assert!(find_session(&db, "sess-000003").unwrap().is_some());
    assert!(find_session(&db, "missing").unwrap().is_none());
}

#[test]
fn cursor_boundary_at_last_item_returns_empty_page() {
    let db = memdb();
    seed_sessions(&db, 10, "codex");
    let mut cursor: Option<String> = None;
    let mut last_id = String::new();
    loop {
        let page = query_sessions(
            &db,
            &AgentSessionHistoryQuery {
                source_id: Some("codex".into()),
                cursor: cursor.clone(),
                limit: Some(5),
                ..Default::default()
            },
        )
        .unwrap();
        assert_eq!(page.total, 10);
        if page.items.is_empty() {
            break;
        }
        last_id = page.items.last().unwrap().id.clone();
        match page.next_cursor {
            Some(next) => cursor = Some(next),
            None => break,
        }
    }
    assert_eq!(last_id, "sess-000000", "最后一条必须是最旧会话");
    // 用最后一条的游标再翻一页：空页、total 仍准确、next_cursor 为 null。
    let last_item = query_sessions(
        &db,
        &AgentSessionHistoryQuery {
            session_id: Some(last_id.clone()),
            ..Default::default()
        },
    )
    .unwrap()
    .items
    .remove(0);
    let cursor = encode_cursor(&HistoryCursor {
        v: CURSOR_VERSION,
        last_seen_at: last_item.last_seen_at,
        id: last_item.id,
    })
    .unwrap();
    let empty = query_sessions(
        &db,
        &AgentSessionHistoryQuery {
            source_id: Some("codex".into()),
            cursor: Some(cursor),
            limit: Some(5),
            ..Default::default()
        },
    )
    .unwrap();
    assert!(empty.items.is_empty());
    assert_eq!(empty.total, 10);
    assert!(empty.next_cursor.is_none());
}

#[test]
fn invalid_cursor_is_rejected_instead_of_silently_reordering() {
    let db = memdb();
    seed_sessions(&db, 3, "codex");
    let err = query_sessions(
        &db,
        &AgentSessionHistoryQuery {
            cursor: Some("{\"v\":1}".into()),
            ..Default::default()
        },
    )
    .unwrap_err();
    assert!(matches!(err, AppError::Validation(_)));
}

#[test]
fn new_inserts_between_pages_do_not_duplicate_or_lose_rows() {
    let db = memdb();
    seed_sessions(&db, 10, "codex");
    let page1 = query_sessions(
        &db,
        &AgentSessionHistoryQuery {
            source_id: Some("codex".into()),
            limit: Some(3),
            ..Default::default()
        },
    )
    .unwrap();
    assert_eq!(page1.items.len(), 3);

    // 翻页期间新插入更新的会话（应落在游标之前，不出现在后续页）
    db.with_conn(|conn| {
        insert_session(
            conn,
            "sess-newest",
            "codex",
            None,
            "idle",
            "2026-01-02T00:00:00+00:00",
            "最新会话",
            "ext-newest",
        )
    })
    .unwrap();

    let mut all = page1.items.clone();
    let mut total = page1.total;
    let mut cursor = page1.next_cursor;
    while let Some(c) = cursor {
        let page = query_sessions(
            &db,
            &AgentSessionHistoryQuery {
                source_id: Some("codex".into()),
                cursor: Some(c),
                limit: Some(3),
                ..Default::default()
            },
        )
        .unwrap();
        total = page.total;
        all.extend(page.items);
        cursor = page.next_cursor;
    }
    assert_eq!(total, 11, "总数反映新插入");
    assert_eq!(
        all.len(),
        10,
        "已加载页 + 后续页共 10 条（新记录在游标之前）"
    );
    let seen: std::collections::HashSet<_> = all.iter().map(|s| s.id.clone()).collect();
    assert_eq!(seen.len(), all.len(), "不得重复");
    assert!(!all.iter().any(|s| s.id == "sess-newest"));

    // 再补充一次：新插入一条更旧的记录，后续翻页应能包含它。
    db.with_conn(|conn| {
        insert_session(
            conn,
            "sess-oldest",
            "codex",
            None,
            "idle",
            "2025-12-31T00:00:00+00:00",
            "更旧会话",
            "ext-oldest",
        )
    })
    .unwrap();
    let tail = query_sessions(
        &db,
        &AgentSessionHistoryQuery {
            source_id: Some("codex".into()),
            cursor: Some(
                encode_cursor(&HistoryCursor {
                    v: CURSOR_VERSION,
                    last_seen_at: all.last().unwrap().last_seen_at.clone(),
                    id: all.last().unwrap().id.clone(),
                })
                .unwrap(),
            ),
            limit: Some(5),
            ..Default::default()
        },
    )
    .unwrap();
    assert_eq!(tail.total, 12);
    assert!(tail.items.iter().any(|s| s.id == "sess-oldest"));
}

#[test]
fn runs_paginate_with_total_and_stable_order() {
    let db = memdb();
    db.with_conn(|conn| {
        let tx = conn.unchecked_transaction()?;
        insert_session(
            &tx,
            "s1",
            "codex",
            None,
            "idle",
            "2026-01-01T00:00:00+00:00",
            "会话",
            "e1",
        )?;
        for i in 0..25 {
            insert_run(
                &tx,
                &format!("run-{i:03}"),
                "s1",
                "codex",
                &format!("任务 {i}"),
                "completed",
                &format!("2026-01-01T00:01:{:02}.{:06}+00:00", i % 60, i),
            )?;
        }
        tx.commit()?;
        Ok::<_, AppError>(())
    })
    .unwrap();

    let mut seen = std::collections::HashSet::new();
    let mut cursor: Option<String> = None;
    let mut pages = 0;
    let mut all_order = Vec::new();
    loop {
        let page = query_runs(&db, "s1", cursor.as_deref(), Some(10), None, None).unwrap();
        assert_eq!(page.total, 25);
        pages += 1;
        for run in &page.items {
            assert!(seen.insert(run.id.clone()), "轮次游标重复");
            all_order.push(run.id.clone());
        }
        match page.next_cursor {
            Some(next) => cursor = Some(next),
            None => break,
        }
    }
    assert_eq!(pages, 3);
    assert_eq!(seen.len(), 25);
    assert_eq!(all_order[0], "run-024", "最新更新的轮次在前");
    assert_eq!(all_order.last().unwrap(), "run-000");

    let empty = query_runs(&db, "missing-session", None, Some(10), None, None).unwrap();
    assert_eq!(empty.total, 0);
    assert!(empty.items.is_empty());
    assert!(empty.next_cursor.is_none());

    let err = query_runs(&db, "s1", Some("bad-cursor"), Some(10), None, None).unwrap_err();
    assert!(matches!(err, AppError::Validation(_)));
}
