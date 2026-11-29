use super::*;

#[test]
fn intervention_follows_current_run_state_and_task_mapping() {
    let db = memdb();
    // 历史只保留近 30 天，造数时间必须随当前日期移动。
    let at = Utc::now() - Duration::days(1);
    task(&db, "t1", "重构登录");
    link_task(&db, "l1", "t1", "codex", "s1");
    let out = step(
        &db,
        "e1",
        "codex",
        "s1",
        Some("r1"),
        "waiting",
        "等待输入文件名",
        &at.to_rfc3339(),
    );
    let f = feed_of(&db, "intervention");
    assert_eq!(f.items.len(), 1);
    let item = &f.items[0];
    assert_eq!(item.id, format!("run:{}", out.run_row_id));
    assert_eq!(item.kind, "waiting_input");
    assert_eq!(item.task_id.as_deref(), Some("t1"));
    assert_eq!(item.task_title.as_deref(), Some("重构登录"));
    assert!(item.title.contains("重构登录"));
    assert_eq!(f.counts.total, 1);
    assert_eq!(f.counts.intervention, 1);

    // 轮次继续执行：旧等待立即从需介入消失，进入历史
    step(
        &db,
        "e2",
        "codex",
        "s1",
        Some("r1"),
        "running",
        "继续执行",
        &(at + Duration::minutes(1)).to_rfc3339(),
    );
    let f = feed_of(&db, "intervention");
    assert!(f.items.is_empty(), "已恢复的等待不得继续阻塞");
    assert_eq!(f.counts.intervention, 0);
    let h = feed_of(&db, "history");
    assert_eq!(h.items.len(), 1);
    assert_eq!(h.items[0].kind, "running");
    assert_eq!(h.items[0].task_id.as_deref(), Some("t1"));
    assert_eq!(h.counts.running, 1);
    assert_eq!(h.counts.history, 1);
    assert_eq!(h.counts.total, 0, "运行中不进入徽标");
}

#[test]
fn completed_never_counts_in_badge() {
    let db = memdb();
    // 历史只保留近 30 天，造数时间必须随当前日期移动。
    let at = Utc::now() - Duration::days(1);
    step(
        &db,
        "e1",
        "codex",
        "s1",
        Some("r1"),
        "running",
        "执行中",
        &at.to_rfc3339(),
    );
    step(
        &db,
        "e2",
        "codex",
        "s1",
        Some("r1"),
        "completed",
        "完成",
        &(at + Duration::minutes(1)).to_rfc3339(),
    );
    let f = feed_of(&db, "intervention");
    assert!(f.items.is_empty());
    assert_eq!(f.counts.total, 0);
    assert_eq!(f.counts.intervention, 0);
    let h = feed_of(&db, "history");
    assert_eq!(h.items.len(), 1);
    assert_eq!(h.items[0].kind, "completed");
    assert_eq!(h.counts.completed, 1);
    assert_eq!(h.counts.total, 0);
    // 完成通知存在但未读，也不计入通知徽标
    assert_eq!(f.counts.notification, 0);
}

#[test]
fn authorization_is_inferred_from_latest_message_and_marked() {
    let db = memdb();
    let out = step(
        &db,
        "e1",
        "qoder",
        "s1",
        Some("r1"),
        "waiting",
        "需要授权访问工作区",
        "2026-10-28T10:00:00+00:00",
    );
    let f = feed_of(&db, "intervention");
    assert_eq!(f.items[0].kind, "authorization");
    assert!(f.items[0].authorization_inferred);
    assert_eq!(f.counts.authorization, 1);
    assert_eq!(f.counts.failed, 0);

    // 最新事件改为普通等待：推断必须跟随最新消息，而不是旧关键词
    step(
        &db,
        "e2",
        "qoder",
        "s1",
        Some("r1"),
        "waiting",
        "等待输入文件名",
        "2026-10-28T10:01:00+00:00",
    );
    let f = feed_of(&db, "intervention");
    assert_eq!(f.items[0].id, format!("run:{}", out.run_row_id));
    assert_eq!(f.items[0].kind, "waiting_input");
    assert!(!f.items[0].authorization_inferred);
    assert_eq!(f.counts.waiting_input, 1);
    assert_eq!(f.counts.authorization, 0);
}

#[test]
fn ack_never_changes_agent_state_and_new_event_resurfaces() {
    let db = memdb();
    // 事件受理时间必须相对真实时钟构造：ack() 用 now_iso() 记录确认时间，
    // 「新事件晚于确认才复活」的断言若用固定日期，时钟越过该日期后必然失效
    // （2026-11-03 实际踩中的时间炸弹）。
    let base = Utc::now();
    let at = |offset: chrono::Duration| (base + offset).to_rfc3339();
    let out = step(
        &db,
        "e1",
        "codex",
        "s1",
        Some("r1"),
        "failed",
        "测试失败",
        &at(chrono::Duration::days(-3)),
    );
    let run_id = out.run_row_id.clone();
    let f = feed_of(&db, "intervention");
    assert_eq!(f.items[0].kind, "failed");
    assert_eq!(f.counts.total, 1);

    ack(&db, &[format!("run:{}", run_id)]).unwrap();
    assert_eq!(run_status(&db, &run_id), "failed", "确认不得修改真实状态");
    let f = feed_of(&db, "intervention");
    assert!(f.items.is_empty());
    assert_eq!(f.counts.total, 0);
    let read: i64 = db
        .with_read(|c| {
            Ok(c.query_row(
                "SELECT is_read FROM notification_history WHERE ref_type='agent_run' AND ref_id=?1 AND kind='agent_failed'",
                params![run_id],
                |r| r.get(0),
            )?)
        })
        .unwrap();
    assert_eq!(read, 1, "确认轮次必须同时消除对应未读通知");

    // 新事件（受理时间晚于确认）使失败动作重新出现
    step(
        &db,
        "e2",
        "codex",
        "s1",
        Some("r1"),
        "failed",
        "再次失败",
        &at(chrono::Duration::minutes(1)),
    );
    let f = feed_of(&db, "intervention");
    assert_eq!(f.items.len(), 1, "新事件后已确认动作必须重新出现");
    assert!(!f.items[0].acked);
    assert_eq!(f.counts.total, 1);
    // 恢复确认：回到待处理（仍不改真实状态）
    unack(&db, &[format!("run:{}", run_id)]).unwrap();
    let f = feed_of(&db, "intervention");
    assert_eq!(f.items.len(), 1);
    assert!(!f.items[0].acked);
    assert_eq!(run_status(&db, &run_id), "failed");
}

#[test]
fn recovered_failure_stays_as_unread_notification_not_intervention() {
    let db = memdb();
    step(
        &db,
        "e1",
        "codex",
        "s1",
        Some("r1"),
        "failed",
        "构建失败",
        "2026-10-28T10:00:00+00:00",
    );
    // 同一轮次重新活跃（终态后新一轮）：旧失败通知仍未读，但轮次已不失败
    step(
        &db,
        "e2",
        "codex",
        "s1",
        Some("r1"),
        "running",
        "重新执行",
        "2026-10-28T10:05:00+00:00",
    );
    let f = feed_of(&db, "intervention");
    assert!(f.items.is_empty(), "已恢复的失败不再是需介入");
    assert_eq!(f.counts.failed, 0);
    assert_eq!(f.counts.notification, 1, "未读失败通知进入通知分类");
    assert_eq!(f.counts.total, 1);

    let n = feed_of(&db, "notification");
    assert_eq!(n.items.len(), 1);
    assert_eq!(n.items[0].kind, "failed");
    assert!(n.items[0].id.starts_with("notification:"));
    assert!(n.items[0].source_id == "codex");

    // 确认通知 → 已读 → 徽标归零
    ack(&db, &[n.items[0].id.clone()]).unwrap();
    assert_eq!(feed_of(&db, "notification").counts.notification, 0);
    assert_eq!(feed_of(&db, "intervention").counts.total, 0);
}

#[test]
fn unread_reminders_and_task_filter() {
    let db = memdb();
    task(&db, "t1", "交报告");
    reminder(&db, "n1", "t1", "2026-10-28T10:00:00+00:00");
    reminder(&db, "n2", "t1", "2026-10-28T10:01:00+00:00");
    let f = feed_of(&db, "notification");
    assert_eq!(f.items.len(), 2);
    assert!(f.items.iter().all(|i| i.kind == "reminder"));
    assert_eq!(f.counts.reminder, 2);
    assert_eq!(f.counts.notification, 2);
    assert_eq!(f.items[0].task_id.as_deref(), Some("t1"));
    assert_eq!(f.items[0].task_title.as_deref(), Some("交报告"));

    let filtered = feed(
        &db,
        &ActionFilter {
            category: Some("notification".into()),
            task_id: Some("t1".into()),
            ..Default::default()
        },
    )
    .unwrap();
    assert_eq!(filtered.filtered_total, 2);
    assert_eq!(filtered.counts.notification, 2, "计数不受筛选影响");

    ack(&db, &[f.items[0].id.clone()]).unwrap();
    let f = feed_of(&db, "notification");
    assert_eq!(f.items.len(), 1);
    assert_eq!(f.counts.reminder, 1);
    assert_eq!(f.counts.notification, 1);
}

#[test]
fn benchmark_selftest_and_mock_never_enter_actions() {
    let db = memdb();
    step(
        &db,
        "e1",
        "bench",
        "http-perf-1-s1",
        Some("http-perf-1-r1"),
        "failed",
        "压测失败",
        "2026-10-28T10:00:00+00:00",
    );
    step(
        &db,
        "e2",
        "codex",
        "taskdock-selftest-codex",
        Some("r1"),
        "waiting",
        "自测等待",
        "2026-10-28T10:00:00+00:00",
    );
    step(
        &db,
        "e3",
        "mock",
        "mock-s1",
        Some("mock-r1"),
        "failed",
        "模拟失败",
        "2026-10-28T10:00:00+00:00",
    );
    for category in ["intervention", "notification", "history"] {
        let f = feed_of(&db, category);
        assert!(f.items.is_empty(), "{category} 不得出现测试数据");
        assert_eq!(f.counts.total, 0);
        assert_eq!(f.counts.history, 0);
    }
}

#[test]
fn late_events_do_not_revert_current_action_state() {
    let db = memdb();
    step(
        &db,
        "e1",
        "codex",
        "s1",
        Some("r1"),
        "waiting",
        "等待输入",
        "2026-10-28T10:00:00+00:00",
    );
    // 受理更晚、但事件时间更旧的 running：不得把等待变成运行
    step(
        &db,
        "e2",
        "codex",
        "s1",
        Some("r1"),
        "running",
        "迟到运行",
        "2026-10-28T09:59:00+00:00",
    );
    let f = feed_of(&db, "intervention");
    assert_eq!(f.items.len(), 1);
    assert_eq!(f.items[0].kind, "waiting_input");
}
