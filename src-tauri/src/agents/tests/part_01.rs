//! Agent 测试分片 01/03。

use super::*;

#[test]
fn terminal_state_is_protected_from_late_running() {
    let db = memdb();
    ingest(
        &db,
        &ev("codex", "s1", Some("r1"), "running"),
        "2026-10-25T10:00:00+00:00",
    )
    .unwrap();
    let done = ingest(
        &db,
        &ev("codex", "s1", Some("r1"), "completed"),
        "2026-10-25T10:05:00+00:00",
    )
    .unwrap();
    assert_eq!(done.state, AgentState::Completed);
    // 旧的 running 事件（occurred_at 早于结束时间）不得复活轮次
    let late = ingest(
        &db,
        &ev("codex", "s1", Some("r1"), "running"),
        "2026-10-25T10:02:00+00:00",
    )
    .unwrap();
    assert!(late.late);
    let status = cell(
        &db,
        "SELECT status FROM agent_runs WHERE id = ?1",
        rusqlite::params![&done.run_row_id],
    );
    assert_eq!(status, "completed");
}

#[test]
fn duplicate_event_is_idempotent() {
    let db = memdb();
    let e = ev("codex", "s1", Some("r1"), "running");
    let first = ingest(&db, &e, "2026-10-25T10:00:00+00:00").unwrap();
    let second = ingest(&db, &e, "2026-10-25T10:00:00+00:00").unwrap();
    assert!(!first.deduplicated);
    assert!(second.deduplicated);
    assert_eq!(
        count(&db, "SELECT COUNT(*) FROM agent_events"),
        1,
        "重复事件只留一条流水"
    );
}

#[test]
fn missing_run_id_creates_separate_runs_without_conflict() {
    let db = memdb();
    // 两个会话都不带 run_id：P0 缺陷场景（v0.1 空字符串撞唯一索引）
    let a = ingest(
        &db,
        &ev("codex", "sA", None, "running"),
        "2026-10-25T10:00:00+00:00",
    )
    .unwrap();
    let b = ingest(
        &db,
        &ev("codex", "sB", None, "running"),
        "2026-10-25T10:00:01+00:00",
    )
    .unwrap();
    assert_ne!(a.run_row_id, b.run_row_id);
    assert_eq!(
        count(
            &db,
            "SELECT COUNT(*) FROM agent_runs WHERE external_run_id IS NULL"
        ),
        2
    );
}

#[test]
fn same_session_multiple_rounds() {
    let db = memdb();
    ingest(
        &db,
        &ev("codex", "s1", None, "running"),
        "2026-10-25T10:00:00+00:00",
    )
    .unwrap();
    let r1 = ingest(
        &db,
        &ev("codex", "s1", None, "completed"),
        "2026-10-25T10:01:00+00:00",
    )
    .unwrap();
    // 会话恢复：completed 之后新的 running（发生时间更晚）→ 新一轮次
    let r2 = ingest(
        &db,
        &ev("codex", "s1", None, "running"),
        "2026-10-25T10:10:00+00:00",
    )
    .unwrap();
    assert_ne!(r1.run_row_id, r2.run_row_id, "多轮任务应开新轮次");
    assert_eq!(
        count(
            &db,
            "SELECT COUNT(*) FROM agent_runs WHERE status = 'completed'"
        ),
        1
    );
    assert_eq!(
        count(
            &db,
            "SELECT COUNT(*) FROM agent_runs WHERE status = 'running'"
        ),
        1
    );
}

#[test]
fn same_external_session_id_different_sources_never_merge() {
    let db = memdb();
    let a = ingest(
        &db,
        &ev("codex", "same-id", None, "running"),
        "2026-10-25T10:00:00+00:00",
    )
    .unwrap();
    let b = ingest(
        &db,
        &ev("trae", "same-id", None, "running"),
        "2026-10-25T10:00:00+00:00",
    )
    .unwrap();
    assert_ne!(a.session_row_id, b.session_row_id);
    assert_eq!(count(&db, "SELECT COUNT(*) FROM agent_sessions"), 2);
}

#[test]
fn disabled_or_unknown_source_rejected() {
    let db = memdb();
    let err = ingest(
        &db,
        &ev("nope", "s", None, "running"),
        "2026-10-25T10:00:00+00:00",
    )
    .unwrap_err();
    assert!(err.to_string().contains("未注册"));
    db.with_conn(|c| {
        c.execute(
            "UPDATE agent_sources SET enabled = 0 WHERE id = 'codex'",
            [],
        )?;
        Ok::<_, AppError>(())
    })
    .unwrap();
    let err = ingest(
        &db,
        &ev("codex", "s", None, "running"),
        "2026-10-25T10:00:00+00:00",
    )
    .unwrap_err();
    assert!(err.to_string().contains("禁用"));
}

#[test]
fn notification_dedupe_across_duplicate_states() {
    let db = memdb();
    let a = ingest(
        &db,
        &ev("codex", "s1", Some("r1"), "running"),
        "2026-10-25T10:00:00+00:00",
    )
    .unwrap();
    // v0.7 通知系统：真实来源首轮 running 产生执行中通知；
    // 同轮次后续 running 由 occurrence 幂等去重（下方 10:02 事件验证）。
    assert!(a.notification.is_some(), "running 首跳通知");
    assert_eq!(a.notification.as_ref().unwrap().kind, "agent_running");
    let w1 = ingest(
        &db,
        &ev("codex", "s1", Some("r1"), "waiting"),
        "2026-10-25T10:01:00+00:00",
    )
    .unwrap();
    assert!(w1.notification.is_some(), "进入 waiting 通知");
    // running → waiting 再次发生：同轮次同状态只通知一次
    ingest(
        &db,
        &ev("codex", "s1", Some("r1"), "running"),
        "2026-10-25T10:02:00+00:00",
    )
    .unwrap();
    let w2 = ingest(
        &db,
        &ev("codex", "s1", Some("r1"), "waiting"),
        "2026-10-25T10:03:00+00:00",
    )
    .unwrap();
    assert!(w2.notification.is_none(), "重复 waiting 去重");
    assert_eq!(
        count(
            &db,
            "SELECT COUNT(*) FROM notification_history WHERE kind = 'agent_waiting'"
        ),
        1
    );
}

#[test]
fn mock_transport_never_verifies_source() {
    let db = memdb();
    let e = ev("mock", "s1", None, "running");
    ingest_with(&db, &e, "2026-10-25T10:00:00+00:00", Transport::Mock).unwrap();
    assert_eq!(
        cell(
            &db,
            "SELECT CAST(verified AS TEXT) FROM agent_sources WHERE id = 'mock'",
            rusqlite::params![]
        ),
        "0",
        "模拟事件不得置 verified"
    );
    assert_eq!(
        cell(
            &db,
            "SELECT CAST(transport_verified AS TEXT) FROM agent_sources WHERE id = 'mock'",
            rusqlite::params![]
        ),
        "0",
        "模拟事件不得置 transport_verified"
    );
}

#[test]
fn manual_transport_never_verifies_source() {
    let db = memdb();
    let e = ev("codex", "s-manual", None, "running");
    ingest_with(&db, &e, "2026-10-25T10:00:00+00:00", Transport::Manual).unwrap();
    assert_eq!(
        cell(
            &db,
            "SELECT CAST(verified AS TEXT) FROM agent_sources WHERE id = 'codex'",
            rusqlite::params![]
        ),
        "0",
        "人工/调试上报不得置 verified"
    );
}

#[test]
fn selftest_events_isolated_from_real_sessions_and_verification() {
    let db = memdb();
    let e = ev("codex", "taskdock-selftest-codex", None, "running");
    ingest(&db, &e, "2026-10-25T10:00:00+00:00").unwrap();
    // 自测事件证明通道可用，但不作为真实会话证据
    assert_eq!(
        cell(
            &db,
            "SELECT CAST(verified AS TEXT) FROM agent_sources WHERE id = 'codex'",
            rusqlite::params![]
        ),
        "0",
        "自测事件不得置 verified"
    );
    assert_eq!(
        cell(
            &db,
            "SELECT CAST(transport_verified AS TEXT) FROM agent_sources WHERE id = 'codex'",
            rusqlite::params![]
        ),
        "1",
        "自测事件可证明通道打通"
    );
    assert_eq!(cell(&db, "SELECT evidence_type FROM agent_events WHERE session_external_id = 'taskdock-selftest-codex'", rusqlite::params![]), "selftest");
    // 自测事件不建实例，不污染真实实例表
    assert_eq!(count(&db, "SELECT COUNT(*) FROM agent_instances"), 0);
    // 随后真实会话事件仍可正常置位
    ingest(
        &db,
        &ev("codex", "real-sess", None, "running"),
        "2026-10-25T10:01:00+00:00",
    )
    .unwrap();
    assert_eq!(
        cell(
            &db,
            "SELECT CAST(verified AS TEXT) FROM agent_sources WHERE id = 'codex'",
            rusqlite::params![]
        ),
        "1"
    );
}

#[test]
fn benchmark_source_is_fully_isolated() {
    let db = memdb();
    let mut e = ev(
        "bench",
        "http-perf-t1-session-0",
        Some("http-perf-t1-run-0-0"),
        "waiting",
    );
    e.instance_id = Some("http-instance-0".into());
    let out = ingest(&db, &e, "2026-10-25T10:00:00+00:00").unwrap();
    assert_eq!(out.origin, EventOrigin::Benchmark);
    assert!(out.notification.is_none(), "压测事件不得产生通知");
    assert_eq!(
        cell(
            &db,
            "SELECT origin FROM agent_events WHERE session_external_id = 'http-perf-t1-session-0'",
            rusqlite::params![]
        ),
        "benchmark"
    );
    assert_eq!(
        cell(
            &db,
            "SELECT origin FROM agent_sessions WHERE external_id = 'http-perf-t1-session-0'",
            rusqlite::params![]
        ),
        "benchmark"
    );
    assert_eq!(
        cell(
            &db,
            "SELECT origin FROM agent_runs WHERE id = ?1",
            rusqlite::params![&out.run_row_id]
        ),
        "benchmark"
    );
    assert_eq!(
        cell(
            &db,
            "SELECT origin FROM agent_instances WHERE instance_key = 'http-instance-0'",
            rusqlite::params![]
        ),
        "benchmark"
    );
    // 来源健康：压测来源不置 verified / transport_verified
    assert_eq!(
        cell(
            &db,
            "SELECT CAST(verified AS TEXT) || '/' || CAST(transport_verified AS TEXT)
                 FROM agent_sources WHERE id = 'bench'",
            rusqlite::params![]
        ),
        "0/0"
    );
    assert_eq!(count(&db, "SELECT COUNT(*) FROM notification_history"), 0);
    // 快照与托盘状态只含真实数据
    let snap = snapshot_query(&db).unwrap();
    assert!(snap.instances.is_empty());
    assert!(snap.sessions.is_empty());
    assert!(snap.runs.is_empty());
    assert_eq!(worst_state_query(&db), AgentState::Idle);
    // 失联清理不会把压测轮次标记断开，也不会生成断连通知
    db.with_conn(|conn| {
        conn.execute(
            "UPDATE agent_runs SET updated_at = '2000-01-01T00:00:00+00:00' WHERE id = ?1",
            rusqlite::params![&out.run_row_id],
        )?;
        Ok::<_, AppError>(())
    })
    .unwrap();
    let stale = db.with_conn(|conn| cleanup_stale_core(conn, 1)).unwrap();
    assert!(stale.is_empty(), "压测轮次不参与失联判定");
    assert_eq!(
        cell(
            &db,
            "SELECT status FROM agent_runs WHERE id = ?1",
            rusqlite::params![&out.run_row_id]
        ),
        "waiting"
    );
}

/// `--agentctl post` 的联调会话必须落在自测前缀下：不再以真实会话入库，
/// 也不会出现在只查 `origin = 'real'` 的全局搜索里。
#[test]
fn manual_bridge_sessions_are_isolated_as_selftest() {
    let generated = manual_bridge_session_id(None);
    assert!(
        generated.starts_with("taskdock-selftest-agentctl-"),
        "默认联调会话应带自测前缀: {generated}"
    );
    // 显式传 ID：重复联调同一会话不再堆一串新会话。
    assert_eq!(
        manual_bridge_session_id(Some("debug-1")),
        "taskdock-selftest-debug-1"
    );
    assert_eq!(
        manual_bridge_session_id(Some("taskdock-selftest-debug-1")),
        "taskdock-selftest-debug-1",
        "已带前缀的显式 ID 不重复加前缀"
    );

    let db = memdb();
    let mut e = ev("codex", &generated, None, "running");
    e.task_title = Some("联调：codex running".into());
    ingest(&db, &e, "2026-12-14T10:00:00+00:00").unwrap();
    assert_eq!(
        cell(
            &db,
            "SELECT origin FROM agent_sessions WHERE external_id = ?1",
            rusqlite::params![&generated]
        ),
        "selftest",
        "联调事件必须判为自测证据，不能冒充真实会话"
    );
    assert_eq!(
        cell(
            &db,
            "SELECT title FROM agent_sessions WHERE external_id = ?1",
            rusqlite::params![&generated]
        ),
        "联调：codex running",
        "联调会话要带可读标题，便于在 Agent 页定位"
    );
}