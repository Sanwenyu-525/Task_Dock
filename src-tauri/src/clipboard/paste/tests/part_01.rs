//! 剪贴板粘贴队列测试：写入顺序、抢占检测、恢复、重试与工作线程。分片 01/03。

use super::*;

#[test]
fn text_image_text_keeps_order_and_never_claims_confirmed() {
    let io = FakeIo::new(5);
    let p = plan(&["a", "b", "c"], timing());
    let mut load = loader(&[("a", KIND_TEXT), ("b", KIND_IMAGE), ("c", KIND_TEXT)]);
    let cancel = AtomicBool::new(false);
    let outcome = run_plan(&io, &p, &cancel, &mut load, &mut noop_progress);
    assert_eq!(outcome.status, "completed");
    assert_eq!(outcome.sent, 3);
    assert_eq!(
        io.writes
            .borrow()
            .iter()
            .map(|t| t.as_str())
            .collect::<Vec<_>>(),
        vec!["a", "b", "c"]
    );
    assert_eq!(outcome.confirmed(), 0, "没有接收信号时绝不能标记 confirmed");
    assert_eq!(outcome.unverified(), 3);
    assert_eq!(
        outcome
            .states
            .iter()
            .filter(|(_, s)| *s == ItemState::Unverified)
            .count(),
        3
    );
    assert!(outcome.restored);
    // 观察窗口已分段可取消：按时间线窗口求和验证「图片的观察窗口比文本长」。
    // 窗口 = settle（等目标消费）+ interval（距下一次写入），与分段方式无关。
    let window_ms = |timeline: &Vec<String>, from: &str, to: &str| -> u64 {
        let start = timeline
            .iter()
            .position(|e| e == from)
            .expect("起始写入事件");
        let end = timeline
            .iter()
            .position(|e| e == to)
            .expect("下一次写入事件");
        timeline[start..end]
            .iter()
            .filter_map(|e| e.strip_prefix("sleep:"))
            .filter_map(|v| v.parse::<u64>().ok())
            .sum()
    };
    let timeline = io.timeline.borrow();
    let text_window = window_ms(&timeline, "write:a", "write:b");
    let image_window = window_ms(&timeline, "write:b", "write:c");
    drop(timeline);
    assert!(
        image_window > text_window,
        "图片的观察窗口应比文本长：image={image_window}ms text={text_window}ms"
    );
    // 等待窗口取 settle 与 interval 的并集（旧实现两者相加，单项成本约 1.5×interval）。
    assert_eq!(
        image_window, 1200,
        "图片窗口 = max(settle 600, interval 1200)"
    );
    assert!(
        text_window >= 350,
        "文本窗口仍不得低于 interval 350ms，不允许压到不可靠的固定 100ms"
    );
    let timeline = io.timeline.borrow();
    let last_write = timeline
        .iter()
        .rposition(|e| e == "write:c")
        .expect("最后一项写入");
    let restore = timeline.iter().rposition(|e| e == "restore").expect("恢复");
    assert!(
        timeline[last_write..restore]
            .iter()
            .any(|e| e.starts_with("sleep:")),
        "恢复前必须有独立收尾阶段"
    );
}

#[test]
fn each_write_is_guarded_by_the_last_own_content() {
    let io = FakeIo::new(7);
    let p = plan(&["a", "b"], timing());
    let mut load = loader(&[("a", KIND_TEXT), ("b", KIND_TEXT)]);
    let cancel = AtomicBool::new(false);
    let outcome = run_plan(&io, &p, &cancel, &mut load, &mut noop_progress);
    assert_eq!(outcome.sent, 2);
    let guards = io.guards.borrow();
    assert_eq!(
        guards[0], "content:原剪贴板",
        "首项写入以初始快照内容为守卫"
    );
    assert_eq!(guards[1], "content:a", "后续写入以自己的上一次写入为守卫");
    assert_eq!(
        io.restores.borrow()[0],
        "b",
        "只在自己最后一次写入仍可见时恢复"
    );
}

#[test]
fn cancel_preserves_unprocessed_items_and_still_finishes() {
    let io = FakeIo::new(1);
    let p = plan(&["a", "b", "c"], timing());
    let mut load = loader(&[("a", KIND_TEXT), ("b", KIND_TEXT), ("c", KIND_TEXT)]);
    let cancel = AtomicBool::new(false);
    let mut progress = |pr: &PasteProgress| {
        if pr.item_id == "a" && pr.state == ItemState::Settling {
            cancel.store(true, Ordering::SeqCst);
        }
    };
    let outcome = run_plan(&io, &p, &cancel, &mut load, &mut progress);
    assert_eq!(outcome.status, "cancelled");
    assert_eq!(outcome.sent, 1);
    assert_eq!(outcome.remaining, vec!["b".to_string(), "c".to_string()]);
    assert!(outcome.restored, "取消后仍需恢复原剪贴板");
    assert_eq!(io.applied.get(), 1, "取消后不得继续写入");
}

#[test]
fn sequence_race_between_check_and_write_never_overwrites() {
    let io = FakeIo::new(3);
    let p = plan(&["a"], timing());
    let mut load = loader(&[("a", KIND_TEXT)]);
    let cancel = AtomicBool::new(false);
    io.force_sequence_changed.set(true);
    let outcome = run_plan(&io, &p, &cancel, &mut load, &mut noop_progress);
    assert_eq!(outcome.status, "failed");
    assert!(outcome.user_took_over);
    assert_eq!(io.applied.get(), 0, "序列号不匹配时不允许实际写入");
    assert_eq!(io.restores.borrow().len(), 0, "用户接管后绝不恢复");
    assert!(outcome.notes.iter().any(|n| n.contains("未写入")));
}

#[test]
fn external_update_between_items_stops_without_restore() {
    let io = FakeIo::new(1);
    let p = plan(&["a", "b"], timing());
    let mut load = loader(&[("a", KIND_TEXT), ("b", KIND_TEXT)]);
    let cancel = AtomicBool::new(false);
    io.external_after_writes.set(1);
    let outcome = run_plan(&io, &p, &cancel, &mut load, &mut noop_progress);
    assert_eq!(outcome.status, "failed");
    assert!(outcome.user_took_over);
    assert_eq!(outcome.sent, 1);
    assert_eq!(io.applied.get(), 1);
    assert!(io.restores.borrow().is_empty());
}

#[test]
fn post_write_sequence_settling_does_not_abort_multi_item_paste() {
    let io = FakeIo::new(20);
    // 真实 Windows 会在 CloseClipboard 后继续递增序列号；内容仍是自己的写入
    io.settle_after_writes.set(usize::MAX);
    let p = plan(&["a", "b", "c"], timing());
    let mut load = loader(&[("a", KIND_TEXT), ("b", KIND_TEXT), ("c", KIND_TEXT)]);
    let cancel = AtomicBool::new(false);
    let outcome = run_plan(&io, &p, &cancel, &mut load, &mut noop_progress);
    assert_eq!(outcome.status, "completed");
    assert_eq!(outcome.sent, 3, "序列号自然增长不得中止后续项");
    assert!(!outcome.user_took_over);
    assert!(outcome.restored, "内容确认后仍应恢复原剪贴板");
    assert_eq!(io.applied.get(), 3);
}

#[test]
fn user_copy_after_write_blocks_key_and_preserves_new_content() {
    let io = FakeIo::new(30);
    io.takeover_before_send_after_writes.set(1);
    let p = plan(&["a", "b"], timing());
    let mut load = loader(&[("a", KIND_TEXT), ("b", KIND_TEXT)]);
    let cancel = AtomicBool::new(false);
    let outcome = run_plan(&io, &p, &cancel, &mut load, &mut noop_progress);
    assert_eq!(outcome.status, "failed");
    assert!(outcome.user_took_over);
    assert_eq!(outcome.sent, 0);
    assert_eq!(io.applied.get(), 1, "写入已发生，但按键不得发送");
    assert!(
        !io.timeline.borrow().iter().any(|e| e == "send"),
        "用户新复制的内容绝不能被 Ctrl+V 发出"
    );
    assert!(io.restores.borrow().is_empty(), "用户接管后绝不恢复");
    assert_eq!(
        outcome.remaining,
        vec!["a".to_string(), "b".to_string()],
        "未发送的条目不应当被标记为已消费"
    );
}

#[test]
fn focus_failure_keeps_item_pending() {
    let io = FakeIo::new(1);
    *io.focus_error.borrow_mut() = Some("焦点保护".into());
    let p = plan(&["a", "b"], timing());
    let mut load = loader(&[("a", KIND_TEXT), ("b", KIND_TEXT)]);
    let cancel = AtomicBool::new(false);
    let outcome = run_plan(&io, &p, &cancel, &mut load, &mut noop_progress);
    assert_eq!(outcome.status, "failed");
    assert_eq!(outcome.reason_code, Some("FOCUS_DENIED"));
    assert_eq!(outcome.remaining, vec!["a".to_string(), "b".to_string()]);
    assert_eq!(io.applied.get(), 0);
    assert_eq!(io.focus_calls.get(), 1, "启动时只主动激活一次");
}

#[test]
fn closed_target_fails_without_writes() {
    let io = FakeIo::new(1);
    io.target_alive.set(false);
    let p = plan(&["a"], timing());
    let mut load = loader(&[("a", KIND_TEXT)]);
    let cancel = AtomicBool::new(false);
    let outcome = run_plan(&io, &p, &cancel, &mut load, &mut noop_progress);
    assert_eq!(outcome.status, "failed");
    assert_eq!(io.writes.borrow().len(), 0);
}

#[test]
fn reused_or_unfocused_target_is_rejected_before_pressing_keys() {
    assert!(ensure_send_target(Some(42), 42, true).is_ok());
    let reused = ensure_send_target(Some(43), 42, true).unwrap_err();
    assert!(reused.to_string().contains("复用"), "{reused}");
    let gone = ensure_send_target(None, 42, true).unwrap_err();
    assert!(gone.to_string().contains("关闭"), "{gone}");
    let unfocused = ensure_send_target(Some(42), 42, false).unwrap_err();
    assert!(unfocused.to_string().contains("焦点"), "{unfocused}");
    assert!(ensure_target_pid(Some(42), 42).is_ok());
    assert!(ensure_target_pid(Some(7), 42).is_err());
    assert!(ensure_target_pid(None, 42).is_err());
}

#[test]
fn send_failure_marks_item_uncertain_and_never_auto_resends() {
    let io = FakeIo::new(1);
    io.send_fails.set(true);
    let p = plan(&["a", "b"], timing());
    let mut load = loader(&[("a", KIND_TEXT), ("b", KIND_TEXT)]);
    let cancel = AtomicBool::new(false);
    let outcome = run_plan(&io, &p, &cancel, &mut load, &mut noop_progress);
    assert_eq!(outcome.status, "failed");
    assert_eq!(outcome.reason_code, Some("PASTE_KEY_SEND_FAILED"));
    assert_eq!(outcome.sent, 0, "发送 API 失败不能计入已发送");
    assert_eq!(outcome.uncertain, vec!["a".to_string()]);
    assert_eq!(
        outcome.remaining,
        vec!["b".to_string()],
        "未处理项保留；不确定项单列，不能混回待处理队列被自动重发"
    );
    assert_eq!(io.applied.get(), 1);
    assert!(outcome.restored, "写入过剪贴板时仍应尝试恢复");
    assert_eq!(
        outcome
            .states
            .iter()
            .find(|(id, _)| id == "a")
            .map(|(_, s)| *s),
        Some(ItemState::Uncertain),
        "按键发送失败必须标记 uncertain，不能谎称成功也不能谎称完全失败"
    );
}

#[test]
fn user_switch_pauses_without_stealing_foreground() {
    let io = FakeIo::new(1);
    let p = plan(&["a", "b", "c", "d"], timing());
    let mut load = loader(&[
        ("a", KIND_TEXT),
        ("b", KIND_TEXT),
        ("c", KIND_TEXT),
        ("d", KIND_TEXT),
    ]);
    let cancel = AtomicBool::new(false);
    let mut progress = |pr: &PasteProgress| {
        if pr.item_id == "b" && pr.state == ItemState::Settling {
            io.foreground.set(false);
        }
    };
    let outcome = run_plan(&io, &p, &cancel, &mut load, &mut progress);
    assert_eq!(outcome.status, "paused");
    assert_eq!(outcome.pause_reason, Some("user_switched"));
    assert_eq!(outcome.reason_code, Some("PASTE_PAUSED_USER_SWITCHED"));
    assert_eq!(outcome.sent, 2);
    assert_eq!(
        outcome.remaining,
        vec!["c".to_string(), "d".to_string()],
        "暂停必须保留全部未处理项"
    );
    assert_eq!(
        io.focus_calls.get(),
        1,
        "整个自动循环只允许一次主动激活（用户点开始那一次）"
    );
    assert_eq!(io.applied.get(), 2, "用户切走后不得再写入剪贴板");
}
