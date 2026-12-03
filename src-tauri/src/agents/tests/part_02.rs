//! Agent 测试分片 02/03。

use super::*;

#[test]
fn cross_origin_events_cannot_mutate_existing_session() {
    let db = memdb();
    // 先建立真实会话与轮次
    let real = ingest(
        &db,
        &ev("codex", "shared-sess", Some("shared-run"), "running"),
        "2026-10-25T10:00:00+00:00",
    )
    .unwrap();
    assert_eq!(real.origin, EventOrigin::Real);
    // 管理员把来源改为压测类别后，同一会话的后续事件必须被隔离
    db.with_conn(|conn| {
        conn.execute(
            "UPDATE agent_sources SET category = 'benchmark' WHERE id = 'codex'",
            [],
        )?;
        Ok::<_, AppError>(())
    })
    .unwrap();
    let forged = ingest(
        &db,
        &ev("codex", "shared-sess", Some("shared-run"), "waiting"),
        "2026-10-25T10:01:00+00:00",
    )
    .unwrap();
    assert!(forged.late, "跨来源类别的事件只能入流水");
    assert!(forged.notification.is_none());
    assert_eq!(forged.origin, EventOrigin::Benchmark);
    assert_eq!(
        cell(
            &db,
            "SELECT status FROM agent_runs WHERE id = ?1",
            rusqlite::params![&real.run_row_id]
        ),
        "running",
        "真实轮次状态不得被压测事件改写"
    );
    assert_eq!(
        cell(
            &db,
            "SELECT origin FROM agent_sessions WHERE external_id = 'shared-sess'",
            rusqlite::params![]
        ),
        "real",
        "既有会话的可信类别不得被后续事件改写"
    );
    // 仅真实 running 首跳的一条执行中通知；压测 waiting 事件不得产生通知
    assert_eq!(count(&db, "SELECT COUNT(*) FROM notification_history"), 1);
    assert_eq!(
        count(
            &db,
            "SELECT COUNT(*) FROM notification_history WHERE kind = 'agent_waiting'"
        ),
        0
    );
}

#[test]
fn selftest_waiting_never_notifies() {
    let db = memdb();
    let out = ingest(
        &db,
        &ev("codex", "taskdock-selftest-codex", None, "waiting"),
        "2026-10-25T10:00:00+00:00",
    )
    .unwrap();
    assert_eq!(out.origin, EventOrigin::Selftest);
    assert!(out.notification.is_none());
    assert_eq!(count(&db, "SELECT COUNT(*) FROM notification_history"), 0);
}

#[test]
fn client_declared_transport_is_not_trusted() {
    // 客户端把 transport 声明为 mock：服务端按 HTTP 入口处理，落库为 http、照常验证
    let db = memdb();
    let mut e = ev("codex", "s-fake", None, "running");
    e.transport = Some("mock".into());
    ingest_with(&db, &e, "2026-10-25T10:00:00+00:00", Transport::Http).unwrap();
    assert_eq!(
        cell(
            &db,
            "SELECT transport FROM agent_events WHERE session_external_id = 's-fake'",
            rusqlite::params![]
        ),
        "http"
    );
    assert_eq!(
        cell(
            &db,
            "SELECT CAST(verified AS TEXT) FROM agent_sources WHERE id = 'codex'",
            rusqlite::params![]
        ),
        "1",
        "客户端无法通过声明 mock 逃避验证记录"
    );
    // 反向：文件通道声明 http，落库仍为 file
    let mut e2 = ev("codex", "s-file", None, "running");
    e2.transport = Some("http".into());
    ingest_with(&db, &e2, "2026-10-25T10:01:00+00:00", Transport::File).unwrap();
    assert_eq!(
        cell(
            &db,
            "SELECT transport FROM agent_events WHERE session_external_id = 's-file'",
            rusqlite::params![]
        ),
        "file"
    );
}

#[test]
fn reconnect_after_terminal_with_same_run_id_reopens_run() {
    // 终态后重连：同一 external_run_id 的活跃事件不得撞唯一索引，也不得静默丢弃
    let db = memdb();
    let first = ingest(
        &db,
        &ev("codex", "s1", Some("r1"), "running"),
        "2026-10-25T10:00:00+00:00",
    )
    .unwrap();
    ingest(
        &db,
        &ev("codex", "s1", Some("r1"), "completed"),
        "2026-10-25T10:05:00+00:00",
    )
    .unwrap();
    let re = ingest(
        &db,
        &ev("codex", "s1", Some("r1"), "running"),
        "2026-10-25T10:10:00+00:00",
    )
    .unwrap();
    assert!(!re.late, "终态之后更晚发生的重连事件是合法新一轮");
    assert_eq!(
        re.run_row_id, first.run_row_id,
        "同一 run_id 必须重开原轮次（唯一索引）"
    );
    assert_eq!(count(&db, "SELECT COUNT(*) FROM agent_runs"), 1);
    let (status, ended): (String, Option<String>) = db
        .with_conn(|c| {
            c.query_row(
                "SELECT status, ended_at FROM agent_runs WHERE id = ?1",
                rusqlite::params![&re.run_row_id],
                |r| Ok((r.get(0)?, r.get(1)?)),
            )
            .map_err(AppError::from)
        })
        .unwrap();
    assert_eq!(status, "running");
    assert!(ended.is_none(), "重开后 ended_at 必须清空");
}

#[test]
fn same_run_id_across_sources_never_conflicts() {
    let db = memdb();
    let a = ingest(
        &db,
        &ev("codex", "sa", Some("same-run"), "running"),
        "2026-10-25T10:00:00+00:00",
    )
    .unwrap();
    let b = ingest(
        &db,
        &ev("trae", "sb", Some("same-run"), "running"),
        "2026-10-25T10:00:01+00:00",
    )
    .unwrap();
    assert_ne!(a.run_row_id, b.run_row_id, "跨来源同 run_id 必须各自成轮");
    assert_eq!(count(&db, "SELECT COUNT(*) FROM agent_runs"), 2);
}

#[test]
fn batch_ingest_is_all_or_nothing() {
    let db = memdb();
    let good = ev("codex", "s1", Some("r1"), "running");
    let mut bad = ev("codex", "s2", Some("r2"), "running");
    bad.state = "not-a-state".into();
    let err = ingest_batch_core(&db, &[good.clone(), bad], Transport::Http).unwrap_err();
    assert!(!err.to_string().is_empty());
    // 第一个事件也必须回滚
    assert_eq!(count(&db, "SELECT COUNT(*) FROM agent_events"), 0);
    assert_eq!(count(&db, "SELECT COUNT(*) FROM agent_runs"), 0);
    // 全部合法时整批成功
    let ok = ingest_batch_core(
        &db,
        &[good, ev("codex", "s2", Some("r2"), "running")],
        Transport::Http,
    )
    .unwrap();
    assert_eq!(ok.len(), 2);
    assert_eq!(count(&db, "SELECT COUNT(*) FROM agent_events"), 2);
}

#[test]
fn real_event_verifies_source() {
    let db = memdb();
    ingest(
        &db,
        &ev("codex", "s1", None, "running"),
        "2026-10-25T10:00:00+00:00",
    )
    .unwrap();
    assert_eq!(
        cell(
            &db,
            "SELECT CAST(verified AS TEXT) FROM agent_sources WHERE id = 'codex'",
            rusqlite::params![]
        ),
        "1",
        "真实事件到达即最低联调证据"
    );
    assert_eq!(
        cell(
            &db,
            "SELECT CAST(transport_verified AS TEXT) FROM agent_sources WHERE id = 'codex'",
            rusqlite::params![]
        ),
        "1"
    );
}

#[test]
fn instance_layer_records_multiple_instances() {
    let db = memdb();
    let mut e1 = ev("codex", "s1", Some("r1"), "running");
    e1.instance_id = Some("proc-111".into());
    let mut e2 = ev("codex", "s2", Some("r2"), "running");
    e2.instance_id = Some("proc-222".into());
    ingest(&db, &e1, "2026-10-25T10:00:00+00:00").unwrap();
    ingest(&db, &e2, "2026-10-25T10:00:01+00:00").unwrap();
    assert_eq!(
        count(&db, "SELECT COUNT(*) FROM agent_instances"),
        2,
        "多实例分开记录"
    );
}

#[test]
fn instance_id_linked_on_sessions_and_runs_or_null() {
    // v0.3 P0：snapshot 必须能暴露 instance 关联；未知关系保持 NULL（不伪造 default 实例）
    let db = memdb();
    let mut e1 = ev("codex", "s1", Some("r1"), "running");
    e1.instance_id = Some("proc-111".into());
    let out1 = ingest(&db, &e1, "2026-10-25T10:00:00+00:00").unwrap();
    let out2 = ingest(
        &db,
        &ev("codex", "s2", None, "running"),
        "2026-10-25T10:01:00+00:00",
    )
    .unwrap();

    // 会话层：s1 关联到 proc-111 的实例行；s2 为 NULL
    let inst_key_1 = db
        .with_conn(|c| {
            let sid: Option<String> = c.query_row(
                "SELECT instance_id FROM agent_sessions WHERE external_id = 's1'",
                [],
                |r| r.get(0),
            )?;
            match sid {
                Some(id) => c.query_row(
                    "SELECT instance_key FROM agent_instances WHERE id = ?1",
                    rusqlite::params![id],
                    |r| r.get(0),
                ),
                None => Ok("__null__".to_string()),
            }
            .map_err(AppError::from)
        })
        .unwrap();
    assert_eq!(inst_key_1, "proc-111", "会话应关联事件携带的实例");
    let inst_2: Option<String> = db
        .with_conn(|c| {
            c.query_row(
                "SELECT instance_id FROM agent_sessions WHERE external_id = 's2'",
                [],
                |r| r.get(0),
            )
            .map_err(AppError::from)
        })
        .unwrap();
    assert!(inst_2.is_none(), "未携带实例信息时必须保持 NULL，不得伪造");

    // 轮次层：run r1 关联实例，run 无实例信息为 NULL
    let run_inst: Option<String> = db
        .with_conn(|c| {
            c.query_row(
                "SELECT instance_id FROM agent_runs WHERE id = ?1",
                rusqlite::params![&out1.run_row_id],
                |r| r.get(0),
            )
            .map_err(AppError::from)
        })
        .unwrap();
    assert!(run_inst.is_some(), "带实例的轮次应记录 instance_id");
    let run_inst2: Option<String> = db
        .with_conn(|c| {
            c.query_row(
                "SELECT instance_id FROM agent_runs WHERE id = ?1",
                rusqlite::params![&out2.run_row_id],
                |r| r.get(0),
            )
            .map_err(AppError::from)
        })
        .unwrap();
    assert!(run_inst2.is_none(), "无实例信息的轮次保持 NULL");
}

#[test]
fn five_concurrent_sessions_one_source() {
    let db = memdb();
    let now = "2026-10-25T10:00:00+00:00";
    for i in 0..5 {
        let s = format!("sess-{}", i);
        ingest(
            &db,
            &ev("codex", &s, Some(&format!("run-{}", i)), "running"),
            now,
        )
        .unwrap();
    }
    assert_eq!(count(&db, "SELECT COUNT(*) FROM agent_sessions"), 5);
    assert_eq!(
        count(
            &db,
            "SELECT COUNT(*) FROM agent_runs WHERE status = 'running'"
        ),
        5
    );
}

#[test]
fn terminal_correction_between_terminal_states() {
    let db = memdb();
    ingest(
        &db,
        &ev("codex", "s1", Some("r1"), "running"),
        "2026-10-25T10:00:00+00:00",
    )
    .unwrap();
    ingest(
        &db,
        &ev("codex", "s1", Some("r1"), "completed"),
        "2026-10-25T10:01:00+00:00",
    )
    .unwrap();
    // 终态间修正：completed → failed 允许（不同状态非重复）
    let fixed = ingest(
        &db,
        &ev("codex", "s1", Some("r1"), "failed"),
        "2026-10-25T10:02:00+00:00",
    )
    .unwrap();
    assert_eq!(fixed.state, AgentState::Failed);
    assert_eq!(
        count(&db, "SELECT COUNT(*) FROM agent_runs"),
        1,
        "修正不开新轮次"
    );
    let ended = cell(
        &db,
        "SELECT ended_at FROM agent_runs WHERE external_run_id = 'r1'",
        rusqlite::params![],
    );
    assert_eq!(
        ended, "2026-10-25T10:01:00+00:00",
        "ended_at 保留首个终态时间"
    );
}

#[test]
fn task_completion_unaffected_by_agent_events() {
    // 场景 11：Agent 执行结束不改变普通任务完成状态
    let db = memdb();
    let task_id = uuid::Uuid::new_v4().to_string();
    db.with_conn(|c| {
            c.execute(
                "INSERT INTO tasks (id, title, description, priority, status, category, tags, advance_minutes, created_at, updated_at)
                 VALUES (?1, '验收任务', '', 2, 'pending', '', '[]', 0, '2026-10-25T09:00:00+00:00', '2026-10-25T09:00:00+00:00')",
                rusqlite::params![task_id],
            )?;
            Ok::<_, AppError>(())
        })
        .unwrap();
    ingest(
        &db,
        &ev("codex", "s1", Some("r1"), "completed"),
        "2026-10-25T10:00:00+00:00",
    )
    .unwrap();
    let status = cell(
        &db,
        "SELECT status FROM tasks WHERE id = ?1",
        rusqlite::params![&task_id],
    );
    assert_eq!(status, "pending", "Agent 完成不得改任务状态");
}
#[test]
fn agent_sudden_exit_marks_disconnected_once() {
    // 场景 8：Agent 突然退出 → 心跳超时判失联，只通知一次，不推断成败
    let db = memdb();
    let r = ingest(
        &db,
        &ev("codex", "s1", Some("r1"), "running"),
        "2026-10-25T09:00:00+00:00",
    )
    .unwrap();
    let stale: Vec<(String, String)> = db.with_conn(|conn| cleanup_stale_core(conn, 15)).unwrap();
    assert_eq!(stale.len(), 1, "超时轮次判失联");
    assert_eq!(
        cell(
            &db,
            "SELECT status FROM agent_runs WHERE id = ?1",
            rusqlite::params![&r.run_row_id]
        ),
        "disconnected"
    );
    // 再次清理不重复通知
    db.with_conn(|conn| cleanup_stale_core(conn, 15)).unwrap();
    assert_eq!(
        count(
            &db,
            "SELECT COUNT(*) FROM notification_history WHERE kind = 'agent_disconnected'"
        ),
        1
    );
    // 会话回到 idle
    assert_eq!(
        count(
            &db,
            "SELECT COUNT(*) FROM agent_sessions WHERE status = 'running'"
        ),
        0
    );
}

#[test]
fn restart_recovery_and_history_preserved() {
    // 场景 9/18：重启后历史保留；重启前遗留的活跃轮次按失联规则归位
    let dir = std::env::temp_dir().join(format!("td-restart-{}", uuid::Uuid::new_v4()));
    std::fs::create_dir_all(&dir).unwrap();
    let path = dir.join("t.db");
    {
        let db = Db::open(&path).unwrap();
        ingest(
            &db,
            &ev("codex", "s1", Some("r1"), "running"),
            "2026-10-24T09:00:00+00:00",
        )
        .unwrap();
        ingest(
            &db,
            &ev("trae", "s2", Some("r2"), "completed"),
            "2026-10-25T10:00:00+00:00",
        )
        .unwrap();
    } // drop = 模拟退出
    let db2 = Db::open(&path).unwrap();
    assert_eq!(
        count(&db2, "SELECT COUNT(*) FROM agent_runs"),
        2,
        "历史轮次保留"
    );
    assert_eq!(
        count(&db2, "SELECT COUNT(*) FROM agent_events"),
        2,
        "事件流水保留"
    );
    let stale: Vec<(String, String)> = db2.with_conn(|conn| cleanup_stale_core(conn, 15)).unwrap();
    assert_eq!(stale.len(), 1, "仅遗留 running 被归位，completed 不动");
    assert_eq!(
        count(
            &db2,
            "SELECT COUNT(*) FROM agent_runs WHERE status = 'completed'"
        ),
        1
    );
    std::fs::remove_dir_all(&dir).ok();
}

#[test]
fn three_agents_concurrently() {
    // 场景 1/15：多 Agent 并行不混淆
    let db = memdb();
    for (src, s) in [("codex", "a"), ("trae", "b"), ("qoder", "c")] {
        ingest(
            &db,
            &ev(src, s, None, "running"),
            "2026-10-25T10:00:00+00:00",
        )
        .unwrap();
    }
    assert_eq!(count(&db, "SELECT COUNT(*) FROM agent_sessions"), 3);
    assert_eq!(
        count(
            &db,
            "SELECT COUNT(*) FROM agent_runs WHERE status = 'running'"
        ),
        3
    );
}

#[test]
fn all_adapters_have_unique_registered_sources() {
    // 每个适配器都必须有唯一 id，且在迁移后的 agent_sources 中已注册，
    // 否则事件会被「来源未注册」规则拒绝，导致 UI 显示接入但事件永远进不来。
    let db = memdb();
    let ids: Vec<String> = crate::agents::managed::all_adapters()
        .iter()
        .map(|a| a.id().to_string())
        .collect();
    let source_ids: Vec<String> = crate::agents::managed::all_adapters()
        .iter()
        .map(|a| a.source_id().to_string())
        .collect();
    let unique: std::collections::HashSet<&String> = ids.iter().collect();
    assert_eq!(unique.len(), ids.len(), "适配器 id 不得重复");
    for id in &source_ids {
        assert_eq!(
            count(
                &db,
                &format!("SELECT COUNT(*) FROM agent_sources WHERE id = '{id}'")
            ),
            1,
            "适配器来源 {id} 未在 agent_sources 注册"
        );
    }
}

#[test]
fn no_event_evidence_means_unknown_not_running() {
    // 场景 13/14：安装但未启动 / 有进程无状态 → 健康状态为 no-events，绝不推断运行
    let db = memdb();
    let h = crate::agents::managed::source_health(&db, "zcode");
    assert_eq!(h["state"], serde_json::json!("no-events"));
}

#[test]
fn mock_vs_real_events_distinguishable() {
    // 场景 16：模拟与真实事件在流水里可区分
    let db = memdb();
    let m = ev("mock", "s1", None, "running");
    ingest_with(&db, &m, "2026-10-25T10:00:00+00:00", Transport::Mock).unwrap();
    ingest(
        &db,
        &ev("codex", "s2", None, "running"),
        "2026-10-25T10:00:01+00:00",
    )
    .unwrap();
    let mock_t = cell(
        &db,
        "SELECT transport FROM agent_events WHERE source_id = 'mock'",
        rusqlite::params![],
    );
    let real_t = cell(
        &db,
        "SELECT transport FROM agent_events WHERE source_id = 'codex'",
        rusqlite::params![],
    );
    assert_eq!(mock_t, "mock");
    assert_eq!(real_t, "http");
}

// ── P0-01 事件顺序屏障 ─────────────────────────────────────

fn seq_ev(source: &str, session: &str, run: Option<&str>, state: &str, seq: u64) -> AgentEvent {
    let mut e = ev(source, session, run, state);
    e.ingest_seq = Some(seq);
    e
}
