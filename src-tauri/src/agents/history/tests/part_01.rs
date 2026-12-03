//! Agent 历史查询单元测试分片 01/04。

use super::*;

#[test]
fn ipc_query_deserializes_frontend_camel_case() {
    // IPC 契约：前端按 camelCase 传 query，Rust 侧必须一一映射；
    // 缺省字段（未筛选）应为 None，不得误当成空字符串过滤。
    let query: AgentSessionHistoryQuery = serde_json::from_str(
        r#"{"sourceId":"codex","instanceId":"inst-1","unassigned":false,
            "status":"running","keyword":"支付","sessionId":"sess-1",
            "cursor":"opaque","limit":10}"#,
    )
    .unwrap();
    assert_eq!(query.source_id.as_deref(), Some("codex"));
    assert_eq!(query.instance_id.as_deref(), Some("inst-1"));
    assert_eq!(query.unassigned, Some(false));
    assert_eq!(query.status.as_deref(), Some("running"));
    assert_eq!(query.keyword.as_deref(), Some("支付"));
    assert_eq!(query.session_id.as_deref(), Some("sess-1"));
    assert_eq!(query.cursor.as_deref(), Some("opaque"));
    assert_eq!(query.limit, Some(10));

    let empty: AgentSessionHistoryQuery = serde_json::from_str("{}").unwrap();
    assert!(empty.source_id.is_none());
    assert!(empty.instance_id.is_none());
    assert!(empty.keyword.is_none());
    assert!(empty.cursor.is_none());
    assert!(empty.limit.is_none());
}

#[test]
fn history_and_groups_exclude_live_sessions_using_run_semantics() {
    use chrono::Duration;
    let db = memdb();
    let now = chrono::Utc::now().to_rfc3339();
    let old = (chrono::Utc::now() - Duration::hours(2)).to_rfc3339();
    db.with_conn(|conn| {
        insert_source(conn, "codex", false)?;
        insert_instance(conn, "inst-old", "codex", "old-instance", &now)?;
        // 实时：running / waiting / 近期 failed
        for (sid, status) in [
            ("s-running", "running"),
            ("s-waiting", "waiting"),
            ("s-failed-recent", "failed"),
        ] {
            insert_session(conn, sid, "codex", None, status, &now, sid, sid)?;
            insert_run(conn, &format!("{sid}-run"), sid, "codex", sid, status, &now)?;
        }
        // 历史：过期 failed / completed / 无轮次 / 有真实实例但快照可能没有
        insert_session(
            conn,
            "s-failed-old",
            "codex",
            None,
            "failed",
            &old,
            "旧失败",
            "s-failed-old",
        )?;
        insert_run(
            conn,
            "s-failed-old-run",
            "s-failed-old",
            "codex",
            "旧失败",
            "failed",
            &old,
        )?;
        insert_session(
            conn,
            "s-completed",
            "codex",
            None,
            "completed",
            &now,
            "已完成",
            "s-completed",
        )?;
        insert_run(
            conn,
            "s-completed-run",
            "s-completed",
            "codex",
            "已完成",
            "completed",
            &now,
        )?;
        insert_session(
            conn,
            "s-norun",
            "codex",
            None,
            "idle",
            &old,
            "无轮次",
            "s-norun",
        )?;
        insert_session(
            conn,
            "s-inst",
            "codex",
            Some("inst-old"),
            "completed",
            &old,
            "实例历史",
            "s-inst",
        )?;
        insert_run(
            conn,
            "s-inst-run",
            "s-inst",
            "codex",
            "实例历史",
            "completed",
            &old,
        )?;
        // 隐藏来源：历史入口不应出现
        insert_source(conn, "hidden-src", true)?;
        insert_session(
            conn,
            "s-hidden",
            "hidden-src",
            None,
            "completed",
            &old,
            "隐藏来源",
            "s-hidden",
        )?;
        Ok::<_, AppError>(())
    })
    .unwrap();

    let page = query_sessions(
        &db,
        &AgentSessionHistoryQuery {
            limit: Some(100),
            ..Default::default()
        },
    )
    .unwrap();
    assert_eq!(
        page.total, 4,
        "历史 COUNT 必须排除实时会话：{:?}",
        page.items
    );
    let ids: std::collections::HashSet<_> = page.items.iter().map(|s| s.id.clone()).collect();
    for live in ["s-running", "s-waiting", "s-failed-recent"] {
        assert!(!ids.contains(live), "实时会话不得出现在历史列表: {live}");
    }
    for hist in ["s-failed-old", "s-completed", "s-norun", "s-inst"] {
        assert!(ids.contains(hist), "历史会话必须可访问: {hist}");
    }
    assert!(!ids.contains("s-hidden"), "隐藏来源不得出现在历史列表");

    let all = query_sessions(
        &db,
        &AgentSessionHistoryQuery {
            include_live: Some(true),
            limit: Some(100),
            ..Default::default()
        },
    )
    .unwrap();
    assert_eq!(all.total, 7, "includeLive 包含实时+历史，但隐藏来源仍排除");

    // 精确定位可命中实时会话（通知可能指向运行中的轮次）。
    assert!(find_session(&db, "s-running").unwrap().is_some());

    let groups = query_groups(
        &db,
        &AgentHistoryGroupQuery {
            source_id: Some("codex".into()),
            include_live: None,
        },
    )
    .unwrap();
    let unassigned = groups
        .items
        .iter()
        .find(|g| g.instance_id.is_none())
        .expect("未关联历史分组");
    assert_eq!(unassigned.count, 3);
    let inst = groups
        .items
        .iter()
        .find(|g| g.instance_id.as_deref() == Some("inst-old"))
        .expect("历史实例分组");
    assert_eq!(inst.count, 1);
    assert_eq!(inst.instance_key.as_deref(), Some("old-instance"));
    assert!(!groups.items.iter().any(|g| g.source_id == "hidden-src"));
}

#[test]
fn history_first_page_is_not_empty_when_live_sessions_precede_history() {
    use chrono::Duration;
    let db = memdb();
    let now = chrono::Utc::now().to_rfc3339();
    let old = (chrono::Utc::now() - Duration::hours(2)).to_rfc3339();
    db.with_conn(|conn| {
        insert_source(conn, "codex", false)?;
        for i in 0..5 {
            let sid = format!("live-{i}");
            insert_session(conn, &sid, "codex", None, "running", &now, &sid, &sid)?;
            insert_run(
                conn,
                &format!("{sid}-run"),
                &sid,
                "codex",
                &sid,
                "running",
                &now,
            )?;
        }
        for i in 0..5 {
            let sid = format!("hist-{i}");
            insert_session(conn, &sid, "codex", None, "completed", &old, &sid, &sid)?;
            insert_run(
                conn,
                &format!("{sid}-run"),
                &sid,
                "codex",
                &sid,
                "completed",
                &old,
            )?;
        }
        Ok::<_, AppError>(())
    })
    .unwrap();

    let page = query_sessions(
        &db,
        &AgentSessionHistoryQuery {
            source_id: Some("codex".into()),
            limit: Some(2),
            ..Default::default()
        },
    )
    .unwrap();
    assert_eq!(page.total, 5, "total 只算历史");
    assert_eq!(page.items.len(), 2, "第一页不能被实时会话过滤成空");
    assert!(page.items.iter().all(|s| s.id.starts_with("hist-")));
    assert_eq!(
        page.items.iter().map(|s| s.id.clone()).collect::<Vec<_>>(),
        vec!["hist-4".to_string(), "hist-3".to_string()]
    );
}

#[test]
fn all_live_sessions_yield_empty_history_and_groups_but_remain_locatable() {
    let db = memdb();
    let now = chrono::Utc::now().to_rfc3339();
    db.with_conn(|conn| {
        insert_source(conn, "codex", false)?;
        for i in 0..3 {
            let sid = format!("live-{i}");
            insert_session(conn, &sid, "codex", None, "running", &now, &sid, &sid)?;
            insert_run(
                conn,
                &format!("{sid}-run"),
                &sid,
                "codex",
                &sid,
                "running",
                &now,
            )?;
        }
        Ok::<_, AppError>(())
    })
    .unwrap();

    let page = query_sessions(
        &db,
        &AgentSessionHistoryQuery {
            source_id: Some("codex".into()),
            limit: Some(10),
            ..Default::default()
        },
    )
    .unwrap();
    assert_eq!(page.total, 0, "全实时时历史总数必须为 0");
    assert!(page.items.is_empty(), "全实时时历史第一页必须为空");
    assert!(page.next_cursor.is_none());

    let groups = query_groups(
        &db,
        &AgentHistoryGroupQuery {
            source_id: Some("codex".into()),
            include_live: None,
        },
    )
    .unwrap();
    assert!(groups.items.is_empty(), "全实时时不得补出历史入口");
    assert!(!groups.truncated);

    let all = query_sessions(
        &db,
        &AgentSessionHistoryQuery {
            source_id: Some("codex".into()),
            include_live: Some(true),
            limit: Some(10),
            ..Default::default()
        },
    )
    .unwrap();
    assert_eq!(all.total, 3, "includeLive 仍可看到全部实时会话");
    assert!(
        find_session(&db, "live-0").unwrap().is_some(),
        "实时会话仍可按 ID 定位"
    );
}

#[test]
fn run_completion_moves_session_from_live_to_history_consistently() {
    let db = memdb();
    let now = chrono::Utc::now().to_rfc3339();
    db.with_conn(|conn| {
        insert_source(conn, "codex", false)?;
        insert_session(conn, "s1", "codex", None, "running", &now, "运行中", "s1")?;
        insert_run(conn, "r1", "s1", "codex", "运行中", "running", &now)?;
        Ok::<_, AppError>(())
    })
    .unwrap();

    let before = query_sessions(
        &db,
        &AgentSessionHistoryQuery {
            source_id: Some("codex".into()),
            limit: Some(10),
            ..Default::default()
        },
    )
    .unwrap();
    assert_eq!(before.total, 0, "运行中的会话属于实时，不应进入历史");

    db.with_conn(|conn| {
        conn.execute(
            "UPDATE agent_runs SET status = 'completed', updated_at = ?1 WHERE id = 'r1'",
            rusqlite::params![now],
        )?;
        conn.execute(
            "UPDATE agent_sessions SET status = 'completed' WHERE id = 's1'",
            [],
        )?;
        Ok::<_, AppError>(())
    })
    .unwrap();

    let after = query_sessions(
        &db,
        &AgentSessionHistoryQuery {
            source_id: Some("codex".into()),
            limit: Some(10),
            ..Default::default()
        },
    )
    .unwrap();
    assert_eq!(after.total, 1, "轮次完成后会话必须转入历史");
    assert_eq!(after.items.len(), 1);
    assert_eq!(after.items[0].id, "s1");

    let groups = query_groups(
        &db,
        &AgentHistoryGroupQuery {
            source_id: Some("codex".into()),
            include_live: None,
        },
    )
    .unwrap();
    assert_eq!(groups.items.iter().map(|g| g.count).sum::<i64>(), 1);
}

#[test]
fn expired_disconnected_run_becomes_history_and_active_run_returns_to_live() {
    use chrono::Duration;
    let db = memdb();
    let now = chrono::Utc::now().to_rfc3339();
    let old = (chrono::Utc::now() - Duration::hours(2)).to_rfc3339();
    db.with_conn(|conn| {
        insert_source(conn, "codex", false)?;
        insert_session(conn, "s2", "codex", None, "failed", &old, "断连", "s2")?;
        insert_run(conn, "r2", "s2", "codex", "断连", "failed", &old)?;
        Ok::<_, AppError>(())
    })
    .unwrap();

    let before = query_sessions(
        &db,
        &AgentSessionHistoryQuery {
            source_id: Some("codex".into()),
            limit: Some(10),
            ..Default::default()
        },
    )
    .unwrap();
    assert_eq!(before.total, 1, "超过 1 小时的 failed 视作历史");

    // 同一轮次重新活跃：历史应立即排除，实时查询仍可见。
    db.with_conn(|conn| {
        conn.execute(
            "UPDATE agent_runs SET status = 'running', updated_at = ?1 WHERE id = 'r2'",
            rusqlite::params![now],
        )?;
        conn.execute(
            "UPDATE agent_sessions SET status = 'running', last_seen_at = ?1 WHERE id = 's2'",
            rusqlite::params![now],
        )?;
        Ok::<_, AppError>(())
    })
    .unwrap();

    let after = query_sessions(
        &db,
        &AgentSessionHistoryQuery {
            source_id: Some("codex".into()),
            limit: Some(10),
            ..Default::default()
        },
    )
    .unwrap();
    assert_eq!(after.total, 0, "断连转活跃后不得继续留在历史");
    let all = query_sessions(
        &db,
        &AgentSessionHistoryQuery {
            source_id: Some("codex".into()),
            include_live: Some(true),
            limit: Some(10),
            ..Default::default()
        },
    )
    .unwrap();
    assert_eq!(all.total, 1, "includeLive 仍能看到重新活跃的会话");
    assert!(find_session(&db, "s2").unwrap().is_some());
}

#[test]
fn live_transition_between_pages_does_not_duplicate_items() {
    let db = memdb();
    let base = chrono::Utc::now();
    db.with_conn(|conn| {
        insert_source(conn, "codex", false)?;
        for i in 0..4 {
            let sid = format!("h{i}");
            let at = (base - chrono::Duration::minutes(10 - i)).to_rfc3339();
            insert_session(conn, &sid, "codex", None, "completed", &at, &sid, &sid)?;
            insert_run(
                conn,
                &format!("{sid}-run"),
                &sid,
                "codex",
                &sid,
                "completed",
                &at,
            )?;
        }
        Ok::<_, AppError>(())
    })
    .unwrap();

    let first = query_sessions(
        &db,
        &AgentSessionHistoryQuery {
            source_id: Some("codex".into()),
            limit: Some(2),
            ..Default::default()
        },
    )
    .unwrap();
    assert_eq!(first.total, 4);
    let first_ids: Vec<String> = first.items.iter().map(|s| s.id.clone()).collect();
    assert_eq!(first_ids, vec!["h3".to_string(), "h2".to_string()]);
    let cursor = first.next_cursor.expect("还有下一页");

    // 两次请求之间，尚未翻到的 h1 转为实时（模拟新运行开始）。
    let now = chrono::Utc::now().to_rfc3339();
    db.with_conn(|conn| {
        conn.execute(
            "UPDATE agent_runs SET status = 'running', updated_at = ?1 WHERE id = 'h1-run'",
            rusqlite::params![now],
        )?;
        conn.execute(
            "UPDATE agent_sessions SET status = 'running' WHERE id = 'h1'",
            [],
        )?;
        Ok::<_, AppError>(())
    })
    .unwrap();

    let second = query_sessions(
        &db,
        &AgentSessionHistoryQuery {
            source_id: Some("codex".into()),
            cursor: Some(cursor),
            limit: Some(2),
            ..Default::default()
        },
    )
    .unwrap();
    assert_eq!(second.total, 3, "total 随实时/历史重分类更新");
    assert_eq!(
        second
            .items
            .iter()
            .map(|s| s.id.clone())
            .collect::<Vec<_>>(),
        vec!["h0".to_string()],
        "已翻过的条目不得重复，仍在历史的条目不得遗漏"
    );
    assert!(!second.items.iter().any(|s| first_ids.contains(&s.id)));
}
