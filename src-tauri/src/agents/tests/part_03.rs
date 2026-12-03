//! Agent 测试分片 03/03。

use super::*;

#[test]
fn older_running_does_not_override_newer_waiting() {
    // 合并缓冲里的旧 running（序号更小）晚于 waiting 落库：只记流水，不改状态。
    let db = memdb();
    ingest(
        &db,
        &seq_ev("codex", "s1", Some("r1"), "running", 100),
        "2026-10-25T10:00:00+00:00",
    )
    .unwrap();
    let waiting = ingest(
        &db,
        &seq_ev("codex", "s1", Some("r1"), "waiting", 200),
        "2026-10-25T10:00:01+00:00",
    )
    .unwrap();
    assert!(!waiting.late);
    let late = ingest(
        &db,
        &seq_ev("codex", "s1", Some("r1"), "running", 150),
        "2026-10-25T10:00:02+00:00",
    )
    .unwrap();
    assert!(late.late, "旧序号 running 必须标记为迟到");
    assert_eq!(
        cell(
            &db,
            "SELECT status FROM agent_runs WHERE id = ?1",
            rusqlite::params![&waiting.run_row_id]
        ),
        "waiting"
    );
    assert_eq!(
        cell(
            &db,
            "SELECT status FROM agent_sessions WHERE external_id = 's1'",
            rusqlite::params![]
        ),
        "waiting",
        "会话状态不得被迟到事件回退"
    );
    assert_eq!(
        count(
            &db,
            "SELECT COUNT(*) FROM agent_events WHERE state = 'running'"
        ),
        2,
        "迟到事件仍须保留在历史流水"
    );
}

#[test]
fn newer_running_after_waiting_applies() {
    // waiting → running（序号更新）必须正常应用，不得被迟到保护误伤。
    let db = memdb();
    let waiting = ingest(
        &db,
        &seq_ev("codex", "s1", Some("r1"), "waiting", 100),
        "2026-10-25T10:00:00+00:00",
    )
    .unwrap();
    let running = ingest(
        &db,
        &seq_ev("codex", "s1", Some("r1"), "running", 200),
        "2026-10-25T10:00:01+00:00",
    )
    .unwrap();
    assert!(!running.late);
    assert_eq!(running.prev_state, Some(AgentState::Waiting));
    assert_eq!(
        cell(
            &db,
            "SELECT status FROM agent_runs WHERE id = ?1",
            rusqlite::params![&waiting.run_row_id]
        ),
        "running"
    );
}

#[test]
fn backlog_event_with_newer_seq_but_older_time_is_history_only() {
    // 文件积压/离线恢复：新关键事件先受理（序号小），旧文件后受理（序号大但事件时间更早）。
    // 事件时间屏障必须阻止旧 running 覆盖新 waiting。
    let db = memdb();
    let waiting = ingest(
        &db,
        &seq_ev("codex", "s1", Some("r1"), "waiting", 100),
        "2026-10-25T10:05:00+00:00",
    )
    .unwrap();
    let backlog = ingest(
        &db,
        &seq_ev("codex", "s1", Some("r1"), "running", 900),
        "2026-10-25T10:00:00+00:00",
    )
    .unwrap();
    assert!(backlog.late, "事件时间更旧的事件必须标记为迟到");
    assert_eq!(backlog.run_row_id, waiting.run_row_id);
    assert_eq!(
        cell(
            &db,
            "SELECT status FROM agent_runs WHERE id = ?1",
            rusqlite::params![&waiting.run_row_id]
        ),
        "waiting",
        "旧积压事件不得回退新状态"
    );
    assert_eq!(
        cell(
            &db,
            "SELECT status FROM agent_sessions WHERE external_id = 's1'",
            rusqlite::params![]
        ),
        "waiting"
    );
    assert_eq!(
        count(
            &db,
            "SELECT COUNT(*) FROM agent_events WHERE state = 'running'"
        ),
        1,
        "旧事件仍须保留在历史流水"
    );
}

#[test]
fn backlog_active_event_is_history_only_without_notification() {
    // 离线积压（Hook 文件兜底 / spool 重放）在应用启动后才受理：
    // 几小时前的 running 不得进入实时集合，也不得弹桌面通知。
    let db = memdb();
    let mut e = ev("codex", "s1", None, "running");
    e.occurred_at = Some("2026-11-07T01:20:00+00:00".into());
    let out = ingest(&db, &e, "2026-11-07T09:20:00+00:00").unwrap();
    assert!(out.backfill, "早于受理时间超过窗口的事件必须标记为历史补录");
    assert!(out.late, "历史补录不得推进实时状态");
    assert!(out.notification.is_none(), "历史补录不得产生通知");
    assert_eq!(
        cell(
            &db,
            "SELECT status FROM agent_runs WHERE id = ?1",
            rusqlite::params![&out.run_row_id]
        ),
        "disconnected",
        "积压 running 没有当前心跳，按失联语义落库而不是保持运行中"
    );
    assert_eq!(
        cell(
            &db,
            "SELECT status FROM agent_sessions WHERE external_id = 's1'",
            []
        ),
        "disconnected",
        "积压会话不得进入实时集合"
    );
    assert_eq!(
        cell(
            &db,
            "SELECT state FROM agent_events WHERE session_external_id = 's1'",
            []
        ),
        "running",
        "事件流水保留 Agent 上报的原始状态"
    );
    assert_eq!(count(&db, "SELECT COUNT(*) FROM notification_history"), 0);
}

#[test]
fn backlog_runs_do_not_trigger_disconnect_notifications() {
    // 积压轮次入库时已按失联落为 disconnected，stale 清理不得再补一条「连接中断」，
    // 否则每次重启都会把几小时前的积压再弹一遍。
    let db = memdb();
    let mut running = ev("codex", "s1", None, "running");
    running.occurred_at = Some("2026-11-07T01:20:00+00:00".into());
    ingest(&db, &running, "2026-11-07T09:20:00+00:00").unwrap();
    let stale = db.with_conn(|conn| cleanup_stale_core(conn, 15)).unwrap();
    assert!(stale.is_empty(), "历史补录轮次不参与失联通知");
    assert_eq!(count(&db, "SELECT COUNT(*) FROM notification_history"), 0);
}

#[test]
fn backlog_terminal_event_is_recorded_without_notification() {
    let db = memdb();
    let mut done = ev("codex", "s1", Some("r1"), "completed");
    done.occurred_at = Some("2026-11-07T01:20:00+00:00".into());
    let out = ingest(&db, &done, "2026-11-07T09:20:00+00:00").unwrap();
    assert!(out.backfill);
    assert!(out.notification.is_none(), "积压终态只补历史，不弹通知");
    assert_eq!(
        cell(
            &db,
            "SELECT status FROM agent_runs WHERE id = ?1",
            rusqlite::params![&out.run_row_id]
        ),
        "completed",
        "积压终态仍写入轮次历史"
    );
}

#[test]
fn recent_event_within_backfill_window_stays_live() {
    // 正常批处理延迟/短暂断线（窗口内）必须保持实时语义：通知照常、状态不折叠。
    let db = memdb();
    let mut e = ev("codex", "s1", None, "running");
    e.occurred_at = Some("2026-11-07T09:16:30+00:00".into());
    let out = ingest(&db, &e, "2026-11-07T09:20:00+00:00").unwrap();
    assert!(!out.backfill, "窗口内的延迟不算历史补录");
    assert!(out.notification.is_some(), "窗口内的状态迁移仍按实时通知");
    assert_eq!(
        cell(
            &db,
            "SELECT status FROM agent_runs WHERE id = ?1",
            rusqlite::params![&out.run_row_id]
        ),
        "running"
    );
}

#[test]
fn live_event_after_backlog_opens_new_round_and_notifies() {
    // 补录历史后，真实 Agent 继续运行：必须正常开新一轮并通知，不被积压状态阻塞。
    let db = memdb();
    let mut backlog = ev("codex", "s1", None, "running");
    backlog.occurred_at = Some("2026-11-07T01:20:00+00:00".into());
    let old = ingest(&db, &backlog, "2026-11-07T09:20:00+00:00").unwrap();
    let live = ingest(
        &db,
        &ev("codex", "s1", None, "running"),
        "2026-11-07T09:21:00+00:00",
    )
    .unwrap();
    assert!(!live.backfill);
    assert_ne!(live.run_row_id, old.run_row_id, "实时事件必须开启新一轮");
    assert!(live.notification.is_some(), "实时事件必须恢复通知");
    assert_eq!(
        cell(
            &db,
            "SELECT status FROM agent_sessions WHERE external_id = 's1'",
            []
        ),
        "running"
    );
}

#[test]
fn backlog_events_extend_history_span_without_reviving_live_state() {
    // 积压按时间顺序重放：轮次保持 disconnected，但时间跨度要推进到最后一条事件，
    // 历史列表不能显示为「零时长」或以首条事件时间当作最近活动。
    let db = memdb();
    let mut first = ev("codex", "s1", None, "running");
    first.occurred_at = Some("2026-11-07T01:20:00+00:00".into());
    let out = ingest(&db, &first, "2026-11-07T09:20:00+00:00").unwrap();
    let mut second = ev("codex", "s1", None, "running");
    second.message = Some("PostToolUse".into());
    second.occurred_at = Some("2026-11-07T01:23:00+00:00".into());
    ingest(&db, &second, "2026-11-07T09:20:00+00:00").unwrap();

    assert_eq!(
        cell(
            &db,
            "SELECT status FROM agent_runs WHERE id = ?1",
            rusqlite::params![&out.run_row_id]
        ),
        "disconnected",
        "后续积压事件不得把失联轮次改回运行中"
    );
    assert_eq!(
        cell(
            &db,
            "SELECT ended_at FROM agent_runs WHERE id = ?1",
            rusqlite::params![&out.run_row_id]
        ),
        "2026-11-07T01:23:00+00:00"
    );
    assert_eq!(
        cell(
            &db,
            "SELECT last_seen_at FROM agent_sessions WHERE external_id = 's1'",
            []
        ),
        "2026-11-07T01:23:00+00:00"
    );
    assert_eq!(count(&db, "SELECT COUNT(*) FROM notification_history"), 0);
}

#[test]
fn backlog_real_terminal_rounds_are_preserved() {
    // 积压里的「running → completed → running → completed」是两轮：
    // 真实终态之后的新一轮仍要落独立轮次（状态 disconnected/completed），
    // 但同一轮内重复的 running 不得开新轮（见上一个用例）。
    let db = memdb();
    let mut seq = vec![];
    for (state, ts) in [
        ("running", "2026-11-07T01:20:00+00:00"),
        ("completed", "2026-11-07T01:21:00+00:00"),
        ("running", "2026-11-07T01:22:00+00:00"),
        ("completed", "2026-11-07T01:23:00+00:00"),
    ] {
        let mut e = ev("codex", "s1", None, state);
        e.occurred_at = Some(ts.into());
        seq.push(e);
    }
    for e in &seq {
        ingest(&db, e, "2026-11-07T09:20:00+00:00").unwrap();
    }

    assert_eq!(
        count(
            &db,
            "SELECT COUNT(*) FROM agent_runs r JOIN agent_sessions s ON s.id = r.session_id
                 WHERE s.external_id = 's1'"
        ),
        2,
        "两次真实终态之间各成一轮，连续 running 不重复开轮"
    );
    assert_eq!(
        count(
            &db,
            "SELECT COUNT(*) FROM agent_runs r JOIN agent_sessions s ON s.id = r.session_id
                 WHERE s.external_id = 's1' AND r.status = 'completed'"
        ),
        2,
        "两轮都以积压里的真实 completed 收尾"
    );
    assert_eq!(count(&db, "SELECT COUNT(*) FROM notification_history"), 0);
}

#[test]
fn backfill_digest_aggregates_real_backlog_and_ignores_dedupe_and_selftest() {
    // 「离开期间补录」汇总：只统计真实来源的首次受理积压事件，
    // 去重命中与自测来源都不计入，且积压安静后才出卡。
    let db = memdb();
    let now = "2026-11-07T09:20:00+00:00";
    let mut digest = BackfillDigest::default();
    let mut push = |ev: AgentEvent, eligible: bool| {
        let out = ingest(&db, &ev, now).unwrap();
        assert_eq!(
            backfill_digest_eligible(&out),
            eligible,
            "{} 事件的汇总资格不符合预期",
            ev.state
        );
        if eligible {
            digest.record(&ev, &out);
        }
    };

    let mut running = ev("codex", "s1", None, "running");
    running.occurred_at = Some("2026-11-07T01:20:00+00:00".into());
    push(running.clone(), true);
    // 同一事件重放：命中幂等，不得重复计数
    push(running, false);

    let mut completed = ev("codex", "s1", None, "completed");
    completed.occurred_at = Some("2026-11-07T01:21:00+00:00".into());
    push(completed, true);

    let mut waiting = ev("codex", "s1", None, "waiting");
    waiting.message = Some("PermissionRequest".into());
    waiting.occurred_at = Some("2026-11-07T01:22:00+00:00".into());
    push(waiting, true);

    let mut failed = ev("codex", "s1", None, "failed");
    failed.message = Some("tool error".into());
    failed.occurred_at = Some("2026-11-07T01:23:00+00:00".into());
    push(failed, true);

    // 自测来源即使时间很旧也不算「离开期间」的真实活动
    let mut selftest = ev("codex", "taskdock-selftest-1", None, "running");
    selftest.occurred_at = Some("2026-11-07T01:24:00+00:00".into());
    push(selftest, false);

    assert_eq!(digest.events, 4);
    assert_eq!(digest.sessions.len(), 1);
    assert_eq!(digest.completed, 1);
    assert_eq!(digest.waiting, 1);
    assert_eq!(digest.failed, 1);
    assert_eq!(digest.since.as_deref(), Some("2026-11-07T01:20:00+00:00"));
    assert_eq!(digest.until.as_deref(), Some("2026-11-07T01:23:00+00:00"));

    let (title, body) = digest.text(&["WorkBuddy".to_string()]);
    assert_eq!(title, "WorkBuddy 离开期间补录");
    assert!(body.contains("1 个会话"), "{}", body);
    assert!(body.contains("完成 1 次"), "{}", body);
    assert!(body.contains("失败 1 次"), "{}", body);
    assert!(body.contains("等待处理 1 次"), "{}", body);
    assert!(body.contains("共 4 条事件"), "{}", body);

    // 积压刚到达时不出卡；安静后取走一次，之后不再重复
    assert!(digest
        .take_if_quiet(std::time::Duration::from_secs(60))
        .is_none());
    let taken = digest
        .take_if_quiet(std::time::Duration::ZERO)
        .expect("安静后应产出汇总");
    assert_eq!(taken.events, 4);
    assert!(
        digest.take_if_quiet(std::time::Duration::ZERO).is_none(),
        "汇总只能出一次"
    );
}

#[test]
fn backfill_digest_text_without_terminal_states_reports_events_only() {
    // 全部是 running 积压：正文不虚构完成/失败/等待，只报会话与事件数。
    let mut digest = BackfillDigest::default();
    digest.events = 12;
    digest.sessions.insert("sess".into());
    let (title, body) = digest.text(&[]);
    assert_eq!(title, "离开期间补录");
    assert!(body.contains("1 个会话"), "{}", body);
    assert!(!body.contains("完成"), "{}", body);
    assert!(!body.contains("失败"), "{}", body);
    assert!(!body.contains("等待"), "{}", body);
    assert!(body.contains("共 12 条事件"), "{}", body);
}

#[test]
fn older_completed_is_not_reopened_by_late_running_with_newer_timestamp() {
    // 即使 occurred_at 更晚（时钟偏差/跨通道），只要受理序号更旧，
    // 就不能复活已结束轮次。
    let db = memdb();
    ingest(
        &db,
        &seq_ev("codex", "s1", Some("r1"), "running", 100),
        "2026-10-25T10:00:00+00:00",
    )
    .unwrap();
    let done = ingest(
        &db,
        &seq_ev("codex", "s1", Some("r1"), "completed", 300),
        "2026-10-25T10:05:00+00:00",
    )
    .unwrap();
    let late = ingest(
        &db,
        &seq_ev("codex", "s1", Some("r1"), "running", 200),
        "2026-10-25T10:10:00+00:00",
    )
    .unwrap();
    assert!(late.late);
    assert_eq!(late.run_row_id, done.run_row_id);
    assert_eq!(
        cell(
            &db,
            "SELECT status FROM agent_runs WHERE id = ?1",
            rusqlite::params![&done.run_row_id]
        ),
        "completed"
    );
    assert_eq!(count(&db, "SELECT COUNT(*) FROM agent_runs"), 1);
}

#[test]
fn older_failed_is_not_reopened_by_late_running() {
    let db = memdb();
    ingest(
        &db,
        &seq_ev("codex", "s1", Some("r1"), "running", 100),
        "2026-10-25T10:00:00+00:00",
    )
    .unwrap();
    let failed = ingest(
        &db,
        &seq_ev("codex", "s1", Some("r1"), "failed", 300),
        "2026-10-25T10:05:00+00:00",
    )
    .unwrap();
    let late = ingest(
        &db,
        &seq_ev("codex", "s1", Some("r1"), "running", 200),
        "2026-10-25T10:10:00+00:00",
    )
    .unwrap();
    assert!(late.late);
    assert_eq!(
        cell(
            &db,
            "SELECT status FROM agent_runs WHERE id = ?1",
            rusqlite::params![&failed.run_row_id]
        ),
        "failed"
    );
}

#[test]
fn equal_ingest_seq_is_history_only() {
    // 序号相等无法证明先后：保守按迟到处理，先落库状态不被覆盖。
    let db = memdb();
    ingest(
        &db,
        &seq_ev("codex", "s1", Some("r1"), "running", 100),
        "2026-10-25T10:00:00+00:00",
    )
    .unwrap();
    let equal = ingest(
        &db,
        &seq_ev("codex", "s1", Some("r1"), "waiting", 100),
        "2026-10-25T10:00:01+00:00",
    )
    .unwrap();
    assert!(equal.late);
    assert_eq!(
        cell(
            &db,
            "SELECT status FROM agent_runs WHERE external_run_id = 'r1'",
            rusqlite::params![]
        ),
        "running"
    );
    assert_eq!(count(&db, "SELECT COUNT(*) FROM agent_events"), 2);
}

#[test]
fn missing_occurred_at_uses_server_time_and_still_respects_seq() {
    // 缺少 occurred_at：以服务端时间补齐；顺序仍由受理序号决定。
    let db = memdb();
    let mut a = ev("codex", "s1", Some("r1"), "running");
    a.ingest_seq = Some(100);
    a.occurred_at = None;
    ingest(&db, &a, "2026-10-25T10:00:00+00:00").unwrap();

    let mut w = ev("codex", "s1", Some("r1"), "waiting");
    w.ingest_seq = Some(200);
    w.occurred_at = None;
    let applied = ingest(&db, &w, "2026-10-25T10:00:05+00:00").unwrap();
    assert!(!applied.late);

    let mut late = ev("codex", "s1", Some("r1"), "running");
    late.ingest_seq = Some(150);
    late.occurred_at = None;
    // 服务端收到时间更晚，但受理序号更旧 → 迟到
    let out = ingest(&db, &late, "2026-10-25T10:00:10+00:00").unwrap();
    assert!(out.late);
    assert_eq!(
        cell(
            &db,
            "SELECT status FROM agent_runs WHERE external_run_id = 'r1'",
            rusqlite::params![]
        ),
        "waiting"
    );
}

#[test]
fn late_progress_is_recorded_without_duplicate_notifications() {
    // 迟到事件不产生通知；关键状态各自只通知一次。
    let db = memdb();
    ingest(
        &db,
        &seq_ev("codex", "s1", Some("r1"), "running", 100),
        "2026-10-25T10:00:00+00:00",
    )
    .unwrap();
    ingest(
        &db,
        &seq_ev("codex", "s1", Some("r1"), "completed", 300),
        "2026-10-25T10:05:00+00:00",
    )
    .unwrap();
    let late = ingest(
        &db,
        &seq_ev("codex", "s1", Some("r1"), "running", 200),
        "2026-10-25T10:10:00+00:00",
    )
    .unwrap();
    assert!(late.notification.is_none());
    assert_eq!(
        count(
            &db,
            "SELECT COUNT(*) FROM notification_history WHERE kind = 'agent_done'"
        ),
        1
    );
    // 首轮 running（agent_running）+ completed（agent_done）；迟到 running 不产生通知
    assert_eq!(count(&db, "SELECT COUNT(*) FROM notification_history"), 2);
    assert_eq!(
        count(
            &db,
            "SELECT COUNT(*) FROM notification_history WHERE kind = 'agent_running'"
        ),
        1
    );
    assert_eq!(count(&db, "SELECT COUNT(*) FROM agent_events"), 3);
}

#[test]
fn cross_source_same_session_id_keeps_independent_order() {
    // 多 Agent 使用相同外部会话 ID：顺序水位按轮次隔离，互不干扰。
    let db = memdb();
    ingest(
        &db,
        &seq_ev("codex", "shared", Some("r1"), "running", 100),
        "2026-10-25T10:00:00+00:00",
    )
    .unwrap();
    ingest(
        &db,
        &seq_ev("trae", "shared", Some("r1"), "running", 110),
        "2026-10-25T10:00:01+00:00",
    )
    .unwrap();
    let w = ingest(
        &db,
        &seq_ev("codex", "shared", Some("r1"), "waiting", 200),
        "2026-10-25T10:00:02+00:00",
    )
    .unwrap();
    assert!(!w.late);
    assert_eq!(
        cell(
            &db,
            "SELECT status FROM agent_runs WHERE source_id = 'codex'",
            rusqlite::params![]
        ),
        "waiting"
    );
    assert_eq!(
        cell(
            &db,
            "SELECT status FROM agent_runs WHERE source_id = 'trae'",
            rusqlite::params![]
        ),
        "running",
        "另一个来源的轮次不得被跨来源序号影响"
    );
    assert_eq!(count(&db, "SELECT COUNT(*) FROM agent_sessions"), 2);
}

#[test]
fn http_and_file_transport_interleaving_respects_seq() {
    // 跨通道（HTTP ↔ 文件投递）交错：最终状态按受理序号，不按通道先后。
    let db = memdb();
    ingest_with(
        &db,
        &seq_ev("codex", "s1", Some("r1"), "running", 100),
        "2026-10-25T10:00:00+00:00",
        Transport::Http,
    )
    .unwrap();
    let waiting = ingest_with(
        &db,
        &seq_ev("codex", "s1", Some("r1"), "waiting", 200),
        "2026-10-25T10:00:01+00:00",
        Transport::File,
    )
    .unwrap();
    let resumed = ingest_with(
        &db,
        &seq_ev("codex", "s1", Some("r1"), "running", 300),
        "2026-10-25T10:00:02+00:00",
        Transport::Http,
    )
    .unwrap();
    assert!(!resumed.late);
    assert_eq!(resumed.prev_state, Some(AgentState::Waiting));
    assert_eq!(
        cell(
            &db,
            "SELECT status FROM agent_runs WHERE id = ?1",
            rusqlite::params![&waiting.run_row_id]
        ),
        "running"
    );
    let final_wait = ingest_with(
        &db,
        &seq_ev("codex", "s1", Some("r1"), "waiting", 400),
        "2026-10-25T10:00:03+00:00",
        Transport::File,
    )
    .unwrap();
    assert!(!final_wait.late);
    assert_eq!(
        cell(
            &db,
            "SELECT status FROM agent_runs WHERE id = ?1",
            rusqlite::params![&waiting.run_row_id]
        ),
        "waiting"
    );
}

#[test]
fn restart_reopens_above_persisted_watermark_after_clock_rollback() {
    // 重启 + 时钟回拨：启动时 bump 到库内最大序号，新事件仍严格新于历史。
    let dir = std::env::temp_dir().join(format!("taskdock-seq-{}", uuid::Uuid::new_v4()));
    std::fs::create_dir_all(&dir).unwrap();
    let path = dir.join("task-dock.db");
    let (run_id, watermark) = {
        let db = Db::open(&path).unwrap();
        let out = ingest(
            &db,
            &seq_ev("codex", "s1", Some("r1"), "running", 100),
            "2026-10-25T10:00:00+00:00",
        )
        .unwrap();
        // 模拟库内水位远高于当前时钟（时钟回拨后的历史库）
        let future = 9_000_000_000_000_000i64;
        db.with_conn(|conn| {
            conn.execute(
                "UPDATE agent_runs SET last_ingest_seq = ?1 WHERE id = ?2",
                rusqlite::params![future, out.run_row_id],
            )
            .map_err(AppError::from)
        })
        .unwrap();
        (out.run_row_id, future as u64)
    };

    let db = Db::open(&path).unwrap();
    assert_eq!(db.max_ingest_seq().unwrap(), watermark);
    bump_ingest_seq(db.max_ingest_seq().unwrap());
    let next = next_ingest_seq();
    assert!(next > watermark, "重启后受理序号必须高于库内水位");

    // 旧序号事件仍是历史记录，不回退状态
    let old = ingest(
        &db,
        &seq_ev("codex", "s1", Some("r1"), "waiting", 200),
        "2026-10-25T10:01:00+00:00",
    )
    .unwrap();
    assert!(old.late);

    // 重启后分配的新序号事件正常应用
    let mut fresh = ev("codex", "s1", Some("r1"), "waiting");
    fresh.ingest_seq = Some(next);
    let applied = ingest(&db, &fresh, "2026-10-25T10:02:00+00:00").unwrap();
    assert!(!applied.late);
    assert_eq!(
        cell(
            &db,
            "SELECT status FROM agent_runs WHERE id = ?1",
            rusqlite::params![&run_id]
        ),
        "waiting"
    );
    drop(db);
    std::fs::remove_dir_all(&dir).ok();
}
