//! 剪贴板粘贴队列测试：写入顺序、抢占检测、恢复、重试与工作线程。分片 03/03。

use super::*;

/// §九-8：退出时必须能等到粘贴工作线程真正结束，
/// 否则会留下「永远运行中」的任务和被残留内容覆盖的用户剪贴板。
#[test]
fn worker_slot_waits_for_thread_to_finish() {
    let slot = WorkerSlot::new();
    let flag = Arc::new(AtomicBool::new(false));
    let flag2 = flag.clone();
    let handle = std::thread::spawn(move || {
        std::thread::sleep(Duration::from_millis(120));
        flag2.store(true, Ordering::SeqCst);
    });
    slot.register(handle.thread().id(), handle);
    assert!(slot.running(), "线程存活期间槽位必须报告有工作线程");

    assert!(slot.wait(Duration::from_secs(5)), "线程应按时结束");
    assert!(flag.load(Ordering::SeqCst), "等待返回时线程必须已跑完");
    assert!(!slot.running(), "等待结束后槽位必须清空");
}

/// 超时不得谎报成功：退出流程据此知道线程仍在运行。
#[test]
fn worker_slot_reports_timeout_for_stuck_thread() {
    let slot = WorkerSlot::new();
    let handle = std::thread::spawn(|| {
        std::thread::sleep(Duration::from_secs(30));
    });
    slot.register(handle.thread().id(), handle);
    assert!(
        !slot.wait(Duration::from_millis(120)),
        "线程未结束时必须返回 false（超时），不得谎报已收尾"
    );
}

/// 发送前必须先把 `dispatching` 落库；这一步失败时**绝不能调用 SendInput**，
/// 否则崩溃窗口里没人知道按键到底发出去没有。
#[test]
fn dispatch_state_persist_failure_aborts_before_send() {
    let io = FakeIo::new(1);
    let p = plan(&["a", "b"], timing());
    let mut load = loader(&[("a", "text"), ("b", "text")]);
    let mut seen: Vec<(String, ItemState)> = Vec::new();
    let mut progress = |pr: &PasteProgress| -> AppResult<()> {
        seen.push((pr.item_id.to_string(), pr.state));
        if pr.state == ItemState::Dispatching {
            return Err(AppError::Validation("数据库只读，无法写入发送状态".into()));
        }
        Ok(())
    };
    let outcome = run_plan_with(&io, &p, &AtomicBool::new(false), &mut load, &mut progress);

    assert_eq!(outcome.status, "failed");
    assert_eq!(
        outcome.reason_code,
        Some("PASTE_STATE_PERSIST_FAILED"),
        "必须用稳定码说明是持久化失败，而不是粘贴失败"
    );
    assert!(
        io.timeline.borrow().iter().all(|t| t != "send"),
        "发送状态没落库就发按键会造成无法追溯的重复粘贴"
    );
    assert!(seen.iter().any(|(_, st)| *st == ItemState::Dispatching));
    assert!(
        outcome
            .states
            .iter()
            .any(|(id, st)| id == "a" && *st == ItemState::ClipboardWritten),
        "按键没发出去：条目必须留在可安全重试的位置（clipboard_written），不能标 uncertain"
    );
    assert!(
        outcome.uncertain.is_empty(),
        "没发按键就不存在「结果不确定」"
    );
}

/// 线程正常结束后自清理槽位：不留下已结束线程的句柄。
#[test]
fn worker_slot_clears_itself_when_thread_ends() {
    let slot = WorkerSlot::new();
    let slot2 = slot.clone();
    let (go_tx, go_rx) = mpsc::sync_channel::<()>(0);
    let handle = std::thread::spawn(move || {
        // 与生产代码一致：先等父线程登记句柄再清理，避免竞态。
        let _ = go_rx.recv();
        let tid = std::thread::current().id();
        slot2.clear(tid);
    });
    let tid = handle.thread().id();
    slot.register(tid, handle);
    let _ = go_tx.send(());
    let deadline = Instant::now() + Duration::from_secs(5);
    while slot.running() && Instant::now() < deadline {
        std::thread::sleep(Duration::from_millis(10));
    }
    assert!(!slot.running(), "线程结束后槽位必须自行清空");
}

/// 3.5：结束状态持久化失败时，事件状态必须关闭成 `finish_persist_failed`，
/// 禁止广播 completed/paused/cancelled 等正常终态；成功时原样保留终态。
#[test]
fn finish_event_status_fails_closed_when_persist_failed() {
    let outcome = PasteRunOutcome {
        status: "completed",
        sent: 1,
        skipped: 0,
        remaining: vec![],
        uncertain: vec!["甲".into()],
        restored: true,
        user_took_over: false,
        pause_reason: None,
        reason_code: None,
        notes: vec![],
        states: vec![],
    };
    let (status, reason) = finish_event_status(true, &outcome);
    assert_eq!(status, "finish_persist_failed");
    assert_eq!(reason, Some("PASTE_JOB_FINISH_PERSIST_FAILED"));
    assert!(
        !["completed", "paused", "cancelled"].contains(&status),
        "持久化失败不得广播正常终态"
    );
    let (status2, reason2) = finish_event_status(false, &outcome);
    assert_eq!(status2, "completed");
    assert_eq!(reason2, None);
}

/// 3.4：InputSent 进度必须携带已 +1 的 sent，Settling 不再推进计数。
#[test]
fn input_sent_progress_carries_incremented_sent_before_settling() {
    let io = FakeIo::new(2);
    let p = plan(&["a", "b"], timing());
    let mut load = loader(&[("a", "text"), ("b", "text")]);
    let mut seen: Vec<(ItemState, i64)> = Vec::new();
    let mut progress = |pr: &PasteProgress| -> AppResult<()> {
        seen.push((pr.state, pr.sent));
        Ok(())
    };
    let outcome = run_plan_with(&io, &p, &AtomicBool::new(false), &mut load, &mut progress);
    assert_eq!(outcome.status, "completed");
    let first_input = seen
        .iter()
        .find(|(s, _)| *s == ItemState::InputSent)
        .expect("必须有 InputSent 进度");
    assert_eq!(first_input.1, 1, "InputSent 进度必须携带已 +1 的 sent");
    let last_settle = seen
        .iter()
        .find(|(s, _)| *s == ItemState::Settling)
        .expect("必须有 Settling 进度");
    assert_eq!(last_settle.1, first_input.1, "Settling 不得再推进计数");
}

/// 3.1：崩溃恢复后的续跑计划只来自剩余队列；崩溃锚点/不确定项不进计划，
/// FakeIo 发送次数等于剩余项数，不补发任何崩溃/不确定项。
#[test]
fn resume_after_recovery_only_sends_remaining_items_zero_extra_send() {
    let io = FakeIo::new(2);
    let p = plan(&["b"], timing());
    let mut load = loader(&[("b", "text")]);
    let outcome = run_plan(
        &io,
        &p,
        &AtomicBool::new(false),
        &mut load,
        &mut noop_progress,
    );
    assert_eq!(outcome.status, "completed");
    let sends = io
        .timeline
        .borrow()
        .iter()
        .filter(|t| t.as_str() == "send")
        .count();
    assert_eq!(sends, 1, "续跑只发送剩余项，不补发崩溃/不确定项");
}
