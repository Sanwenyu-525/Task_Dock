use super::*;
use crate::agents::{ingest_core, AgentEvent, Transport};
use crate::db::Db;

fn event(source: &str, session: &str, run: Option<&str>, state: &str, at: &str) -> AgentEvent {
    AgentEvent {
        source_id: source.into(),
        session_id: session.into(),
        run_id: run.map(|s| s.to_string()),
        state: state.into(),
        occurred_at: Some(at.into()),
        ..Default::default()
    }
}

fn range_query(from: &str, to: &str) -> WorkTimeStatsQuery {
    WorkTimeStatsQuery {
        from: from.into(),
        to: to.into(),
        origin: None,
        source_id: None,
        bucket: Some("day".into()),
        timezone_offset_minutes: Some(0),
        session_limit: Some(20),
        max_runs: Some(5000),
    }
}

#[test]
fn real_runs_are_isolated_from_mock() {
    let db = Db::open_in_memory().unwrap();
    db.with_conn(|conn| {
        conn.execute(
            "INSERT OR IGNORE INTO agent_sources (id, display_name, created_at, updated_at)
                 VALUES ('codex','Codex','2026-01-01T00:00:00+00:00','2026-01-01T00:00:00+00:00')",
            [],
        )?;
        let now = "2026-01-01T00:00:00+00:00";
        // 真实轮次
        ingest_core(
            conn,
            &event("codex", "s1", Some("r1"), "running", now),
            now,
            Transport::Hook,
        )?;
        ingest_core(
            conn,
            &event(
                "codex",
                "s1",
                Some("r1"),
                "completed",
                "2026-01-01T00:10:00+00:00",
            ),
            "2026-01-01T00:10:00+00:00",
            Transport::Hook,
        )?;
        // 模拟轮次（mock 来源整体隔离）
        ingest_core(
            conn,
            &event("mock", "m1", Some("mr1"), "running", now),
            now,
            Transport::Mock,
        )?;
        ingest_core(
            conn,
            &event(
                "mock",
                "m1",
                Some("mr1"),
                "failed",
                "2026-01-01T00:10:00+00:00",
            ),
            "2026-01-01T00:10:00+00:00",
            Transport::Mock,
        )?;
        let stats = compute(
            conn,
            &range_query("2026-01-01T00:00:00+00:00", "2026-01-02T00:00:00+00:00"),
            DateTime::parse_from_rfc3339("2026-01-02T00:00:00+00:00")
                .unwrap()
                .with_timezone(&Utc),
        )?;
        assert_eq!(stats.totals.runs, 1, "默认只统计真实来源");
        assert_eq!(stats.totals.completed, 1);
        assert_eq!(stats.totals.exec_sec, 600);
        assert_eq!(stats.totals.failure_rate, Some(0.0));

        let mock = compute(
            conn,
            &WorkTimeStatsQuery {
                origin: Some("mock".into()),
                ..range_query("2026-01-01T00:00:00+00:00", "2026-01-02T00:00:00+00:00")
            },
            DateTime::parse_from_rfc3339("2026-01-02T00:00:00+00:00")
                .unwrap()
                .with_timezone(&Utc),
        )?;
        assert_eq!(mock.totals.runs, 1);
        assert_eq!(mock.totals.failed, 1);
        Ok::<_, AppError>(())
    })
    .unwrap();
}

#[test]
fn missing_run_id_is_window_attributed() {
    let db = Db::open_in_memory().unwrap();
    db.with_conn(|conn| {
        conn.execute(
            "INSERT OR IGNORE INTO agent_sources (id, display_name, created_at, updated_at)
                 VALUES ('codex','Codex','2026-01-01T00:00:00+00:00','2026-01-01T00:00:00+00:00')",
            [],
        )?;
        let a = "2026-01-01T00:00:00+00:00";
        ingest_core(
            conn,
            &event("codex", "s1", None, "running", a),
            a,
            Transport::Hook,
        )?;
        ingest_core(
            conn,
            &event("codex", "s1", None, "waiting", "2026-01-01T00:05:00+00:00"),
            "2026-01-01T00:05:00+00:00",
            Transport::Hook,
        )?;
        ingest_core(
            conn,
            &event("codex", "s1", None, "running", "2026-01-01T00:15:00+00:00"),
            "2026-01-01T00:15:00+00:00",
            Transport::Hook,
        )?;
        ingest_core(
            conn,
            &event(
                "codex",
                "s1",
                None,
                "completed",
                "2026-01-01T00:30:00+00:00",
            ),
            "2026-01-01T00:30:00+00:00",
            Transport::Hook,
        )?;
        let stats = compute(
            conn,
            &range_query("2026-01-01T00:00:00+00:00", "2026-01-02T00:00:00+00:00"),
            DateTime::parse_from_rfc3339("2026-01-02T00:00:00+00:00")
                .unwrap()
                .with_timezone(&Utc),
        )?;
        assert_eq!(stats.totals.runs, 1);
        assert_eq!(stats.totals.exec_sec, 20 * 60, "5 + 15 分钟执行");
        assert_eq!(stats.totals.wait_sec, 10 * 60);
        assert_eq!(stats.totals.window_attributed_runs, 1);
        assert!(stats.warnings.iter().any(|w| w.contains("run_id")));
        Ok::<_, AppError>(())
    })
    .unwrap();
}

#[test]
fn range_clips_overnight_run() {
    let db = Db::open_in_memory().unwrap();
    db.with_conn(|conn| {
        conn.execute(
            "INSERT OR IGNORE INTO agent_sources (id, display_name, created_at, updated_at)
                 VALUES ('codex','Codex','2025-12-31T00:00:00+00:00','2025-12-31T00:00:00+00:00')",
            [],
        )?;
        ingest_core(
            conn,
            &event(
                "codex",
                "s1",
                Some("r1"),
                "running",
                "2025-12-31T23:40:00+00:00",
            ),
            "2025-12-31T23:40:00+00:00",
            Transport::Hook,
        )?;
        ingest_core(
            conn,
            &event(
                "codex",
                "s1",
                Some("r1"),
                "completed",
                "2026-01-01T00:10:00+00:00",
            ),
            "2026-01-01T00:10:00+00:00",
            Transport::Hook,
        )?;
        let stats = compute(
            conn,
            &range_query("2026-01-01T00:00:00+00:00", "2026-01-02T00:00:00+00:00"),
            DateTime::parse_from_rfc3339("2026-01-02T00:00:00+00:00")
                .unwrap()
                .with_timezone(&Utc),
        )?;
        assert_eq!(stats.totals.exec_sec, 10 * 60, "只计 00:00 之后的部分");
        assert_eq!(stats.totals.span_sec, 10 * 60);
        Ok::<_, AppError>(())
    })
    .unwrap();
}

#[test]
fn failure_rate_is_none_without_reliable_terminal() {
    let db = Db::open_in_memory().unwrap();
    db.with_conn(|conn| {
        conn.execute(
            "INSERT OR IGNORE INTO agent_sources (id, display_name, created_at, updated_at)
                 VALUES ('codex','Codex','2026-01-01T00:00:00+00:00','2026-01-01T00:00:00+00:00')",
            [],
        )?;
        let t = "2026-01-01T00:00:00+00:00";
        ingest_core(
            conn,
            &event("codex", "s1", Some("r1"), "running", t),
            t,
            Transport::Hook,
        )?;
        // 只有轮次状态字段声明结束，没有任何可靠 completed/failed 事件（事件丢失/旧数据）
        conn.execute(
            "UPDATE agent_runs SET status = 'completed', ended_at = '2026-01-01T00:10:00+00:00'",
            [],
        )?;
        let stats = compute(
            conn,
            &range_query("2026-01-01T00:00:00+00:00", "2026-01-02T00:00:00+00:00"),
            DateTime::parse_from_rfc3339("2026-01-02T00:00:00+00:00")
                .unwrap()
                .with_timezone(&Utc),
        )?;
        assert_eq!(stats.totals.unverified_terminal, 1);
        assert_eq!(stats.totals.completed, 0);
        assert_eq!(stats.totals.failed, 0);
        assert_eq!(
            stats.totals.failure_rate, None,
            "没有可靠终态时必须返回未知，不能退化成 0%"
        );
        assert_eq!(stats.totals.span_sec, 10 * 60, "跨度仍可由轮次起止给出");
        Ok::<_, AppError>(())
    })
    .unwrap();
}

#[test]
fn null_run_id_events_do_not_pollute_exact_runs() {
    let db = Db::open_in_memory().unwrap();
    db.with_conn(|conn| {
        conn.execute(
            "INSERT OR IGNORE INTO agent_sources (id, display_name, created_at, updated_at)
                 VALUES ('codex','Codex','2026-01-01T00:00:00+00:00','2026-01-01T00:00:00+00:00')",
            [],
        )?;
        // s1：带 run_id 的精确轮次 r1（00:00 → 00:10）
        ingest_core(
            conn,
            &event(
                "codex",
                "s1",
                Some("r1"),
                "running",
                "2026-01-01T00:00:00+00:00",
            ),
            "2026-01-01T00:00:00+00:00",
            Transport::Hook,
        )?;
        ingest_core(
            conn,
            &event(
                "codex",
                "s1",
                Some("r1"),
                "completed",
                "2026-01-01T00:10:00+00:00",
            ),
            "2026-01-01T00:10:00+00:00",
            Transport::Hook,
        )?;
        // s1 里一条迟到且无 run_id 的事件（落在 r1 的时间窗内），只入事件流水
        ingest_core(
            conn,
            &event("codex", "s1", None, "waiting", "2026-01-01T00:05:00+00:00"),
            "2026-01-01T00:11:00+00:00",
            Transport::Hook,
        )?;
        // s2：完全无 run_id 的轮次（提供会话事件的载入下界，并应被标记为时间窗归属）
        ingest_core(
            conn,
            &event("codex", "s2", None, "running", "2026-01-01T00:00:00+00:00"),
            "2026-01-01T00:00:01+00:00",
            Transport::Hook,
        )?;
        ingest_core(
            conn,
            &event(
                "codex",
                "s2",
                None,
                "completed",
                "2026-01-01T00:30:00+00:00",
            ),
            "2026-01-01T00:30:01+00:00",
            Transport::Hook,
        )?;

        let stats = compute(
            conn,
            &range_query("2026-01-01T00:00:00+00:00", "2026-01-02T00:00:00+00:00"),
            DateTime::parse_from_rfc3339("2026-01-02T00:00:00+00:00")
                .unwrap()
                .with_timezone(&Utc),
        )?;
        assert_eq!(stats.totals.runs, 2);
        assert_eq!(
            stats.totals.window_attributed_runs, 1,
            "只有真正没有 run_id 的轮次算估算，精确轮次不得被标记"
        );
        assert_eq!(
            stats.quality.unattributed_events, 1,
            "落在精确轮次时间窗内的无 run_id 事件计入无法归属，不塞给精确轮次"
        );
        assert_eq!(stats.totals.exec_sec, 10 * 60 + 30 * 60);
        Ok::<_, AppError>(())
    })
    .unwrap();
}

#[test]
fn local_day_boundaries_follow_timezone_offset() {
    const HOUR: i64 = 3_600_000;
    let t = DateTime::parse_from_rfc3339("2026-01-01T20:00:00+00:00")
        .unwrap()
        .timestamp_millis();
    // UTC+8：20:00Z = 本地 01-02 04:00
    let (label, _) = bucket_for_ms(Bucket::Day, 480, t);
    assert_eq!(label, "2026-01-02");
    let (utc_label, _) = bucket_for_ms(Bucket::Day, 0, t);
    assert_eq!(utc_label, "2026-01-01", "偏移为 0 时按 UTC 日切分");
    // 单段未跨本地零点：不切分
    let parts = split_by_local_day(t, t + 6 * HOUR, 480);
    assert_eq!(parts.len(), 1);
    assert_eq!(parts[0].1, 6 * HOUR);
    // 跨本地零点（本地 01-02 23:00 → 01-03 01:00）切成两段，各 1 小时
    let start = DateTime::parse_from_rfc3339("2026-01-02T23:00:00+08:00")
        .unwrap()
        .timestamp_millis();
    let segs = split_by_local_day(start, start + 2 * HOUR, 480);
    assert_eq!(segs.len(), 2);
    assert_eq!(segs[0].1, HOUR);
    assert_eq!(segs[1].1, HOUR);
}
