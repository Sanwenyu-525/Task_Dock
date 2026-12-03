//! Agent 历史查询单元测试分片 02/04。

use super::*;

#[test]
fn groups_include_instances_outside_snapshot_and_dangling_as_unassigned() {
    let db = memdb();
    db.with_conn(|conn| {
        insert_source(conn, "codex", false)?;
        insert_instance(
            conn,
            "inst-deep",
            "codex",
            "deep-instance",
            "2026-01-02T00:00:00+00:00",
        )?;
        insert_session(
            conn,
            "s-deep",
            "codex",
            Some("inst-deep"),
            "completed",
            "2026-01-02T00:00:00+00:00",
            "深层实例",
            "s-deep",
        )?;
        insert_session(
            conn,
            "s-dangling",
            "codex",
            Some("deleted-instance"),
            "completed",
            "2026-01-01T00:00:00+00:00",
            "悬空实例",
            "s-dangling",
        )?;
        Ok::<_, AppError>(())
    })
    .unwrap();

    let groups = query_groups(&db, &AgentHistoryGroupQuery::default()).unwrap();
    let deep = groups
        .items
        .iter()
        .find(|g| g.instance_id.as_deref() == Some("inst-deep"))
        .expect("快照外实例也应有历史入口");
    assert_eq!(deep.count, 1);
    assert_eq!(deep.display_name.as_deref(), Some("deep-instance"));
    let dangling = groups
        .items
        .iter()
        .find(|g| g.instance_id.is_none())
        .expect("失效实例归入未关联实例");
    assert_eq!(dangling.count, 1);
    assert!(!groups
        .items
        .iter()
        .any(|g| g.instance_id.as_deref() == Some("deleted-instance")));
}

#[test]
fn empty_database_returns_zero_total_and_null_cursor() {
    let db = memdb();
    let out = query_sessions(&db, &AgentSessionHistoryQuery::default()).unwrap();
    assert!(out.items.is_empty());
    assert_eq!(out.total, 0);
    assert!(out.next_cursor.is_none());
}

#[test]
fn ten_sessions_paginate_without_duplicates() {
    let db = memdb();
    let ids = seed_sessions(&db, 10, "codex");
    let (all, pages) = collect_all_sessions(&db, "codex", 3);
    assert_eq!(pages, 4, "10 条 / 每页 3 条 = 4 页");
    assert_eq!(all.len(), 10);
    let seen: std::collections::HashSet<_> = all.iter().map(|s| s.id.clone()).collect();
    assert_eq!(seen.len(), 10, "翻页不得重复");
    let expected: std::collections::HashSet<_> = ids.into_iter().collect();
    assert_eq!(seen, expected, "翻页不得丢项");
    // 新的在前：sess-000009 排第一。
    assert_eq!(all[0].id, "sess-000009");
    assert_eq!(all[9].id, "sess-000000");
}

#[test]
fn two_hundred_sessions_count_and_full_pagination() {
    let db = memdb();
    seed_sessions(&db, 200, "codex");
    let first = query_sessions(
        &db,
        &AgentSessionHistoryQuery {
            source_id: Some("codex".into()),
            limit: Some(50),
            ..Default::default()
        },
    )
    .unwrap();
    assert_eq!(first.total, 200);
    assert_eq!(first.items.len(), 50);
    assert!(first.next_cursor.is_some());

    let (all, pages) = collect_all_sessions(&db, "codex", 50);
    assert_eq!(all.len(), 200);
    assert_eq!(pages, 4);
    let seen: std::collections::HashSet<_> = all.iter().map(|s| s.id.clone()).collect();
    assert_eq!(seen.len(), 200);
}

#[test]
fn two_hundred_one_sessions_reachable_beyond_snapshot_limit() {
    // 快照 LIMIT 200 的边界：第 201 条必须仍可翻到，且 total 准确。
    let db = memdb();
    seed_sessions(&db, 201, "codex");
    let (all, pages) = collect_all_sessions(&db, "codex", 100);
    assert_eq!(pages, 3);
    assert_eq!(all.len(), 201);
    assert!(all.iter().any(|s| s.id == "sess-000000"));
}

#[test]
fn thousand_sessions_full_pagination_is_complete_and_stable() {
    let db = memdb();
    seed_sessions(&db, 1000, "codex");
    let (all, pages) = collect_all_sessions(&db, "codex", 100);
    assert_eq!(pages, 10);
    assert_eq!(all.len(), 1000);
    let seen: std::collections::HashSet<_> = all.iter().map(|s| s.id.clone()).collect();
    assert_eq!(seen.len(), 1000);
    // 稳定性：同一条件下重复翻页顺序一致。
    let (again, _) = collect_all_sessions(&db, "codex", 100);
    let order: Vec<_> = all.iter().map(|s| s.id.clone()).collect();
    let order_again: Vec<_> = again.iter().map(|s| s.id.clone()).collect();
    assert_eq!(order, order_again);
}

#[test]
fn ten_thousand_sessions_count_and_pagination_complete() {
    let db = memdb();
    seed_sessions(&db, 10_000, "codex");
    let first = query_sessions(
        &db,
        &AgentSessionHistoryQuery {
            source_id: Some("codex".into()),
            limit: Some(100),
            ..Default::default()
        },
    )
    .unwrap();
    assert_eq!(first.total, 10_000);
    assert_eq!(first.items.len(), 100);

    let (all, pages) = collect_all_sessions(&db, "codex", 100);
    assert_eq!(pages, 100);
    assert_eq!(all.len(), 10_000);
    let seen: std::collections::HashSet<_> = all.iter().map(|s| s.id.clone()).collect();
    assert_eq!(seen.len(), 10_000, "10k 规模翻页不得重复/丢失");
}

#[test]
fn ten_thousand_first_and_deep_page_latency_is_measured() {
    use std::time::{Duration, Instant};
    let db = memdb();
    seed_sessions(&db, 10_000, "codex");

    let started = Instant::now();
    let mut page = query_sessions(
        &db,
        &AgentSessionHistoryQuery {
            source_id: Some("codex".into()),
            limit: Some(100),
            ..Default::default()
        },
    )
    .unwrap();
    let first = started.elapsed();
    assert_eq!(page.total, 10_000);

    // 走到约第 50 页（5000 条之后）再计时：keyset 不应随深度线性变慢。
    for _ in 0..49 {
        let cursor = page.next_cursor.clone().expect("还有下一页");
        page = query_sessions(
            &db,
            &AgentSessionHistoryQuery {
                source_id: Some("codex".into()),
                cursor: Some(cursor),
                limit: Some(100),
                ..Default::default()
            },
        )
        .unwrap();
    }
    let cursor = page.next_cursor.clone().expect("还有下一页");
    let started = Instant::now();
    let deep = query_sessions(
        &db,
        &AgentSessionHistoryQuery {
            source_id: Some("codex".into()),
            cursor: Some(cursor),
            limit: Some(100),
            ..Default::default()
        },
    )
    .unwrap();
    let deep_elapsed = started.elapsed();
    println!(
        "agent_history 10k: first_page={:?}, deep_page={:?}, total={}",
        first, deep_elapsed, deep.total
    );
    // 宽松上限只用于捕获病理性退化；真实数值记录在验收报告。
    assert!(
        first < Duration::from_secs(2),
        "first page too slow: {first:?}"
    );
    assert!(
        deep_elapsed < Duration::from_secs(2),
        "deep page too slow: {deep_elapsed:?}"
    );
}

#[test]
fn ten_thousand_like_search_and_fifty_instance_groups_latency_is_measured() {
    use std::time::{Duration, Instant};
    let db = memdb();
    db.with_conn(|conn| {
        insert_source(conn, "codex", false)?;
        let tx = conn.unchecked_transaction()?;
        for i in 0..50 {
            insert_instance(
                &tx,
                &format!("inst-{i:02}"),
                "codex",
                &format!("instance-{i:02}"),
                "2026-01-01T00:00:00+00:00",
            )?;
        }
        for i in 0..10_000 {
            let id = format!("perf-{i:05}");
            insert_session(
                &tx,
                &id,
                "codex",
                Some(&format!("inst-{:02}", i % 50)),
                "completed",
                "2026-01-01T00:00:00+00:00",
                &format!("性能会话 {i}"),
                &id,
            )?;
        }
        tx.commit()?;
        Ok::<_, AppError>(())
    })
    .unwrap();

    let started = Instant::now();
    let like = query_sessions(
        &db,
        &AgentSessionHistoryQuery {
            source_id: Some("codex".into()),
            keyword: Some("性能会话".into()),
            limit: Some(10),
            ..Default::default()
        },
    )
    .unwrap();
    let like_elapsed = started.elapsed();
    assert_eq!(like.total, 10_000);
    assert_eq!(like.items.len(), 10);

    let started = Instant::now();
    let groups = query_groups(
        &db,
        &AgentHistoryGroupQuery {
            source_id: Some("codex".into()),
            include_live: None,
        },
    )
    .unwrap();
    let groups_elapsed = started.elapsed();
    assert_eq!(groups.items.len(), 50);
    assert_eq!(groups.items.iter().map(|g| g.count).sum::<i64>(), 10_000);
    println!(
        "agent_history 10k/50inst: like_page={:?}, groups={:?}",
        like_elapsed, groups_elapsed
    );
    assert!(
        like_elapsed < Duration::from_secs(2),
        "LIKE search too slow: {like_elapsed:?}"
    );
    assert!(
        groups_elapsed < Duration::from_secs(2),
        "groups query too slow: {groups_elapsed:?}"
    );
}

#[test]
fn identical_timestamps_tie_break_by_id_and_never_repeat() {
    let db = memdb();
    db.with_conn(|conn| {
        let tx = conn.unchecked_transaction()?;
        for i in 0..50 {
            insert_session(
                &tx,
                &format!("same-{i:03}"),
                "codex",
                None,
                "idle",
                "2026-01-01T00:00:00+00:00",
                &format!("同刻会话 {i}"),
                &format!("ext-same-{i:03}"),
            )?;
        }
        tx.commit()?;
        Ok::<_, AppError>(())
    })
    .unwrap();

    let mut seen = std::collections::HashSet::new();
    let mut cursor: Option<String> = None;
    loop {
        let page = query_sessions(
            &db,
            &AgentSessionHistoryQuery {
                source_id: Some("codex".into()),
                cursor: cursor.clone(),
                limit: Some(7),
                ..Default::default()
            },
        )
        .unwrap();
        assert_eq!(page.total, 50);
        for item in &page.items {
            assert!(seen.insert(item.id.clone()), "同时间戳游标重复返回");
        }
        match page.next_cursor {
            Some(next) => cursor = Some(next),
            None => break,
        }
    }
    assert_eq!(seen.len(), 50);
}

#[test]
fn keyword_matches_title_external_id_and_run_task_title() {
    let db = memdb();
    db.with_conn(|conn| {
        let tx = conn.unchecked_transaction()?;
        insert_session(
            &tx,
            "s-title",
            "codex",
            None,
            "idle",
            "2026-01-01T00:00:01+00:00",
            "修复登录",
            "ext-a",
        )?;
        insert_session(
            &tx,
            "s-ext",
            "codex",
            None,
            "idle",
            "2026-01-01T00:00:02+00:00",
            "无关标题",
            "EXT-42",
        )?;
        insert_session(
            &tx,
            "s-run",
            "codex",
            None,
            "idle",
            "2026-01-01T00:00:03+00:00",
            "另一个会话",
            "ext-b",
        )?;
        insert_session(
            &tx,
            "s-other",
            "codex",
            None,
            "idle",
            "2026-01-01T00:00:04+00:00",
            "支付页面",
            "ext-c",
        )?;
        insert_run(
            &tx,
            "r1",
            "s-run",
            "codex",
            "重构支付模块",
            "completed",
            "2026-01-01T00:00:05+00:00",
        )?;
        tx.commit()?;
        Ok::<_, AppError>(())
    })
    .unwrap();

    let search = |kw: &str| {
        query_sessions(
            &db,
            &AgentSessionHistoryQuery {
                keyword: Some(kw.into()),
                ..Default::default()
            },
        )
        .unwrap()
    };
    assert_eq!(search("登录").total, 1);
    assert_eq!(search("登录").items[0].id, "s-title");
    assert_eq!(search("ext-42").total, 1, "external_id 不区分 ASCII 大小写");
    assert_eq!(search("ext-42").items[0].id, "s-ext");
    let by_run = search("重构");
    assert_eq!(by_run.total, 1, "关联轮次任务标题也应命中");
    assert_eq!(by_run.items[0].id, "s-run");
    assert_eq!(search("支付").total, 2, "标题与轮次标题都命中的会话都返回");
}

#[test]
fn keyword_wildcards_are_literal() {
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
            "进度 100% 完成",
            "ext-1",
        )?;
        insert_session(
            &tx,
            "s2",
            "codex",
            None,
            "idle",
            "2026-01-01T00:00:02+00:00",
            "进度 1000 完成",
            "ext-2",
        )?;
        insert_session(
            &tx,
            "s3",
            "codex",
            None,
            "idle",
            "2026-01-01T00:00:03+00:00",
            "a_b",
            "ext-3",
        )?;
        insert_session(
            &tx,
            "s4",
            "codex",
            None,
            "idle",
            "2026-01-01T00:00:04+00:00",
            "axb",
            "ext-4",
        )?;
        tx.commit()?;
        Ok::<_, AppError>(())
    })
    .unwrap();

    let percent = query_sessions(
        &db,
        &AgentSessionHistoryQuery {
            keyword: Some("100%".into()),
            ..Default::default()
        },
    )
    .unwrap();
    assert_eq!(percent.total, 1, "%% 必须按字面量处理");
    assert_eq!(percent.items[0].id, "s1");

    let underscore = query_sessions(
        &db,
        &AgentSessionHistoryQuery {
            keyword: Some("a_b".into()),
            ..Default::default()
        },
    )
    .unwrap();
    assert_eq!(underscore.total, 1, "_ 必须按字面量处理");
    assert_eq!(underscore.items[0].id, "s3");
}
