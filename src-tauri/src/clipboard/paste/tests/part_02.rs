//! 剪贴板粘贴队列测试：写入顺序、抢占检测、恢复、重试与工作线程。分片 02/03。

use super::*;

#[test]
fn foreground_loss_between_write_and_key_keeps_item_for_resume() {
    let io = FakeIo::new(1);
    io.drop_foreground_after_writes.set(1);
    let p = plan(&["a", "b"], timing());
    let mut load = loader(&[("a", KIND_TEXT), ("b", KIND_TEXT)]);
    let cancel = AtomicBool::new(false);
    let outcome = run_plan(&io, &p, &cancel, &mut load, &mut noop_progress);
    assert_eq!(outcome.status, "paused");
    assert_eq!(outcome.sent, 0, "按键未发出，不得计入已发送");
    assert_eq!(
        outcome.remaining,
        vec!["a".to_string(), "b".to_string()],
        "已写剪贴板但未发按键的条目仍在待处理队列，继续时会重写同一内容"
    );
    assert!(outcome.uncertain.is_empty(), "未发按键不属于结果不确定");
    assert_eq!(io.applied.get(), 1);
}

#[test]
fn hwnd_reuse_stops_with_distinct_reason_code() {
    let io = FakeIo::new(1);
    io.pid_override.set(Some(9999));
    let p = plan(&["a"], timing());
    let mut load = loader(&[("a", KIND_TEXT)]);
    let cancel = AtomicBool::new(false);
    let outcome = run_plan(&io, &p, &cancel, &mut load, &mut noop_progress);
    assert_eq!(outcome.status, "failed");
    assert_eq!(outcome.reason_code, Some("TARGET_HWND_REUSED"));
    assert_eq!(io.writes.borrow().len(), 0, "身份不符时绝不写入剪贴板");
}

#[test]
fn unavailable_item_is_recorded_as_skipped_state() {
    let io = FakeIo::new(1);
    let p = plan(&["a", "missing"], timing());
    let mut load = loader(&[("a", KIND_TEXT)]);
    let cancel = AtomicBool::new(false);
    let outcome = run_plan(&io, &p, &cancel, &mut load, &mut noop_progress);
    assert_eq!(
        outcome
            .states
            .iter()
            .find(|(id, _)| id == "missing")
            .map(|(_, s)| *s),
        Some(ItemState::Skipped),
        "读取失败必须留下 skipped 记录，不能静默消失"
    );
    assert!(outcome.notes.iter().any(|n| n.contains("已跳过")));
}

#[test]
fn unavailable_item_is_skipped_and_others_continue() {
    let io = FakeIo::new(1);
    let p = plan(&["a", "missing", "c"], timing());
    let mut load = loader(&[("a", KIND_TEXT), ("c", KIND_TEXT)]);
    let cancel = AtomicBool::new(false);
    let outcome = run_plan(&io, &p, &cancel, &mut load, &mut noop_progress);
    assert_eq!(outcome.status, "completed");
    assert_eq!(outcome.sent, 2);
    assert_eq!(outcome.skipped, 1);
    assert!(
        outcome.remaining.is_empty(),
        "内容不可用的条目已从待处理中移除，避免恢复任务时反复失败"
    );
    assert_eq!(outcome.states.len(), 3);
}

#[test]
fn restore_failure_is_reported_honestly() {
    let io = FakeIo::new(1);
    *io.restore_result.borrow_mut() = RestoreOutcome::KeepUserCopy;
    let p = plan(&["a"], timing());
    let mut load = loader(&[("a", KIND_TEXT)]);
    let cancel = AtomicBool::new(false);
    let outcome = run_plan(&io, &p, &cancel, &mut load, &mut noop_progress);
    assert!(!outcome.restored);
    assert!(outcome.notes.iter().any(|n| n.contains("未恢复")));
}

#[test]
fn per_type_intervals_and_settle_are_conservative() {
    let t = timing();
    assert_eq!(t.interval_for(KIND_TEXT), 350);
    assert_eq!(t.interval_for(KIND_IMAGE), 1200);
    assert_eq!(t.interval_for(KIND_HTML), 600);
    assert_eq!(t.interval_for(KIND_FILES), 900);
    assert_eq!(t.settle_for(KIND_IMAGE), 600);
    assert_eq!(t.settle_for(KIND_TEXT), 175);
    assert!(t.finishing_for(Some(KIND_IMAGE)) >= t.settle_for(KIND_IMAGE));

    let settings = Settings {
        clipboard_paste_interval_image_ms: 9999,
        ..Default::default()
    };
    let clamped = PasteTiming::from_settings(&settings);
    assert_eq!(clamped.image_ms, 5000, "间隔必须有上界，避免隐藏的无限等待");
}

#[test]
fn resumed_plan_does_not_retry_consumed_items() {
    let io = FakeIo::new(10);
    let mut p = plan(&["b", "c"], timing());
    p.sent_start = 1;
    p.total = 3;
    let mut load = loader(&[("b", KIND_TEXT), ("c", KIND_TEXT)]);
    let cancel = AtomicBool::new(false);
    let outcome = run_plan(&io, &p, &cancel, &mut load, &mut noop_progress);
    assert_eq!(outcome.sent, 3);
    assert!(outcome.remaining.is_empty());
    assert_eq!(io.writes.borrow().len(), 2, "只重发剩余项，不重发已消费项");
}

#[test]
fn unreadable_clipboard_is_retried_and_does_not_stop_the_job() {
    // 真机证据：采集线程/第三方程序短暂占用剪贴板会让 OpenClipboard 失败，
    // 旧实现把它当成「用户接管」，在第 2 项误停。
    let io = FakeIo::new(1);
    io.unavailable_reads.set(3);
    let p = plan(&["a", "b"], timing());
    let mut load = loader(&[("a", KIND_TEXT), ("b", KIND_TEXT)]);
    let cancel = AtomicBool::new(false);
    let outcome = run_plan(&io, &p, &cancel, &mut load, &mut noop_progress);
    assert_eq!(outcome.status, "completed");
    assert_eq!(outcome.sent, 2);
    assert!(!outcome.user_took_over, "读不到不等于用户接管");
    assert!(outcome.restored);
}

#[test]
fn persistently_unreadable_clipboard_stops_before_sending_keys() {
    let io = FakeIo::new(1);
    io.unavailable_reads.set(1000);
    let p = plan(&["a", "b"], timing());
    let mut load = loader(&[("a", KIND_TEXT), ("b", KIND_TEXT)]);
    let cancel = AtomicBool::new(false);
    let outcome = run_plan(&io, &p, &cancel, &mut load, &mut noop_progress);
    assert_eq!(outcome.status, "failed");
    assert_eq!(outcome.sent, 0);
    assert!(!outcome.user_took_over);
    assert!(
        outcome.notes.iter().any(|n| n.contains("无法读取剪贴板")),
        "notes={:?}",
        outcome.notes
    );
    assert!(
        !io.timeline.borrow().iter().any(|e| e == "send"),
        "无法确认剪贴板内容时绝不发送按键"
    );
    assert_eq!(
        outcome.remaining,
        vec!["a".to_string(), "b".to_string()],
        "按键未发送的条目不应当被标记为已消费"
    );
    assert!(outcome.restored, "写入过剪贴板且按键未发送时应恢复原内容");
    assert_eq!(io.restores.borrow().as_slice(), ["a".to_string()]);
}

#[test]
fn unverifiable_write_guard_stops_without_claiming_user_takeover() {
    // 只有 DIB/损坏图片格式导致无法解码时，写入守卫只能返回「无法验证」：
    // 既不能覆盖，也不能谎报成「剪贴板已被其他程序更新」。
    let io = FakeIo::new(7);
    io.guard_unverifiable.set(true);
    let p = plan(&["a", "b"], timing());
    let mut load = loader(&[("a", KIND_TEXT), ("b", KIND_TEXT)]);
    let cancel = AtomicBool::new(false);
    let outcome = run_plan(&io, &p, &cancel, &mut load, &mut noop_progress);
    assert_eq!(outcome.status, "failed");
    assert!(!outcome.user_took_over, "无法验证不等于用户接管");
    assert_eq!(outcome.sent, 0);
    assert_eq!(
        io.applied.get(),
        0,
        "无法验证时绝不能执行 EmptyClipboard/写入"
    );
    assert_eq!(
        outcome.remaining,
        vec!["a".to_string(), "b".to_string()],
        "未写入的条目必须保留在待处理列表"
    );
    assert!(
        outcome.notes.iter().any(|n| n.contains("无法验证")),
        "notes={:?}",
        outcome.notes
    );
    assert!(
        outcome
            .states
            .iter()
            .any(|(id, state)| id == "a" && *state == ItemState::Failed),
        "失败必须定位到第 1 项：{:?}",
        outcome.states
    );
    assert!(
        !io.timeline.borrow().iter().any(|e| e == "send"),
        "未写入时绝不发送按键"
    );
}

#[test]
fn unreadable_snapshot_is_reported_but_paste_continues_safely() {
    // 快照读不到 ≠ 剪贴板为空 ≠ 用户接管：序列号守卫仍能保证不覆盖未知内容。
    let io = FakeIo::new(3);
    io.snapshot_state.set(SnapshotState::Unreadable);
    *io.snapshot_payload.borrow_mut() = None;
    let p = plan(&["a", "b"], timing());
    let mut load = loader(&[("a", KIND_TEXT), ("b", KIND_TEXT)]);
    let cancel = AtomicBool::new(false);
    let outcome = run_plan(&io, &p, &cancel, &mut load, &mut noop_progress);
    assert_eq!(outcome.status, "completed");
    assert_eq!(outcome.sent, 2);
    assert!(!outcome.user_took_over);
    assert!(
        outcome
            .notes
            .iter()
            .any(|n| n.contains("粘贴前无法读取剪贴板")),
        "notes={:?}",
        outcome.notes
    );
}

#[test]
fn sequence_change_without_comparable_baseline_is_not_user_takeover() {
    // 粘贴前就取不到可比对内容时，序列号增长可能只是系统合成格式，
    // 只能如实报告「无法比较」，不能指控用户接管。
    let io = FakeIo::new(5);
    io.snapshot_state.set(SnapshotState::Unsupported);
    *io.snapshot_payload.borrow_mut() = None;
    io.seq.set(6);
    let p = plan(&["a", "b"], timing());
    let mut load = loader(&[("a", KIND_TEXT), ("b", KIND_TEXT)]);
    let cancel = AtomicBool::new(false);
    let outcome = run_plan(&io, &p, &cancel, &mut load, &mut noop_progress);
    assert_eq!(outcome.status, "failed");
    assert!(!outcome.user_took_over);
    assert_eq!(io.applied.get(), 0);
    assert!(
        outcome.notes.iter().any(|n| n.contains("无法比较")),
        "notes={:?}",
        outcome.notes
    );
}

#[test]
fn red_green_text_blue_pastes_each_item_in_order_with_exact_pixels() {
    use crate::clipboard::{image, store, CapturedContent, KIND_TEXT};
    let root = std::env::temp_dir().join(format!("td-paste-{}", uuid::Uuid::new_v4()));
    std::fs::create_dir_all(&root).unwrap();
    let db = Db::open_in_memory().unwrap();
    let settings = crate::db::Settings::default();

    let text = CapturedContent {
        kind: KIND_TEXT.into(),
        text: "文本 C".into(),
        html: String::new(),
        preview: String::new(),
        file_paths: vec![],
        image: None,
        // 与截图同一应用会话中的文字说明：「截图 A→文字→截图 B」必须保留顺序
        source_app: "snippingtool.exe".into(),
        source_title: "截图工具".into(),
        source_kind: "owner".into(),
        byte_size: 0,
    };
    let colors = [
        ([220u8, 40, 40, 255], 37u32, 23u32),
        ([40, 180, 80, 255], 53, 31),
        ([40, 80, 220, 255], 61, 17),
    ];
    let a = store::record_capture(
        &db,
        &root,
        &solid_capture(colors[0].0, colors[0].1, colors[0].2),
        &settings,
    )
    .unwrap();
    let b = store::record_capture(
        &db,
        &root,
        &solid_capture(colors[1].0, colors[1].1, colors[1].2),
        &settings,
    )
    .unwrap();
    let c = store::record_capture(&db, &root, &text, &settings).unwrap();
    let d = store::record_capture(
        &db,
        &root,
        &solid_capture(colors[2].0, colors[2].1, colors[2].2),
        &settings,
    )
    .unwrap();
    assert!(a.group_id.is_none(), "首张图片只成为候选");
    let gid = b.group_id.clone().expect("同来源第二张图片应与候选成组");
    let group = store::get_group(&db, &gid).unwrap();
    assert_eq!(
        group
            .items
            .iter()
            .map(|i| i.id.as_str())
            .collect::<Vec<_>>(),
        vec![
            a.item.id.as_str(),
            b.item.id.as_str(),
            c.item.id.as_str(),
            d.item.id.as_str()
        ],
        "A/B/C/D 顺序必须与复制顺序一致"
    );

    let mut p = plan(&[], timing());
    p.item_ids = group.items.iter().map(|i| i.id.clone()).collect();
    p.total = p.item_ids.len() as i64;
    let mut load = |id: &str| -> AppResult<LoadedPayload> {
        let item = store::get_item(&db, id)?;
        Ok(LoadedPayload {
            payload: payload_for_item(&db, &root, &item)?,
            kind: item.kind,
        })
    };
    let io = FakeIo::new(7);
    let cancel = AtomicBool::new(false);
    let outcome = run_plan(&io, &p, &cancel, &mut load, &mut noop_progress);
    assert_eq!(outcome.status, "completed");
    assert_eq!(outcome.sent, 4);
    assert_eq!(outcome.skipped, 0);
    assert!(outcome.restored);

    let payloads = io.payloads.borrow();
    assert_eq!(payloads.len(), 4);
    for (idx, (expected, w, h)) in colors.iter().enumerate() {
        let image_idx = if idx < 2 { idx } else { 3 };
        match &payloads[image_idx] {
            ClipboardPayload::Image {
                png, width, height, ..
            } => {
                assert_eq!((*width, *height), (*w, *h));
                let (rgba, pw, ph) = image::decode_png_rgba(png).unwrap();
                assert_eq!((pw, ph), (*w, *h));
                assert_eq!(&rgba[0..4], expected.as_slice());
                assert!(
                    rgba.chunks_exact(4).all(|px| px == expected.as_slice()),
                    "第 {} 张图片写入剪贴板的像素必须与复制时一致",
                    image_idx + 1
                );
            }
            other => panic!("第 {} 项应为图片，实际 {:?}", image_idx + 1, other),
        }
    }
    match &payloads[2] {
        ClipboardPayload::Text { text, html } => {
            assert_eq!(text, "文本 C");
            assert!(html.is_none());
        }
        other => panic!("第 3 项应为文本，实际 {:?}", other),
    }
    let timeline = io.timeline.borrow();
    let events: Vec<&str> = timeline
        .iter()
        .filter(|e| e.starts_with("write:") || e.as_str() == "send")
        .map(String::as_str)
        .collect();
    assert_eq!(events.len(), 8, "四项各一次写入 + 一次按键");
    for chunk in events.chunks(2) {
        assert!(chunk[0].starts_with("write:"));
        assert_eq!(chunk[1], "send", "必须逐项写入后立即粘贴，不能批量发送");
    }
    let _ = std::fs::remove_dir_all(&root);
}
