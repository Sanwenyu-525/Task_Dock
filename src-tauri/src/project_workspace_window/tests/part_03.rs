//! 文件工作空间测试分片 03/03。

use super::*;

/// 等待确认超时：请求从 awaiting 清理并按失效处理，迟到终态不再广播。
#[test]
fn workbench_nav_await_timeout_expires_and_late_ack_is_ignored() {
    let _guard = NAV_TEST_LOCK
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner());
    clear_workbench_nav_queue();
    let (request, _) =
        enqueue_workbench_nav_inner(WorkbenchNavTarget::default(), Some(7311)).unwrap();
    let started = Instant::now();
    {
        let mut queue = WORKBENCH_NAV
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        let (broadcast, _) = apply_workbench_nav_ack_locked(
            &mut queue,
            request.request_id,
            ACK_STATUS_PENDING,
            started,
        );
        assert!(broadcast);
    }
    let later = started + WORKBENCH_NAV_AWAIT_TIMEOUT + Duration::from_secs(1);
    let (broadcast, expired) = {
        let mut queue = WORKBENCH_NAV
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        apply_workbench_nav_ack_locked(&mut queue, request.request_id, ACK_STATUS_PENDING, later)
    };
    assert!(!broadcast, "超时请求的迟到 pending 不应再广播");
    assert_eq!(expired, vec![request.request_id]);
    let (late_final, _) = {
        let mut queue = WORKBENCH_NAV
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        apply_workbench_nav_ack_locked(
            &mut queue,
            request.request_id,
            ACK_STATUS_SUCCEEDED,
            later + Duration::from_secs(1),
        )
    };
    assert!(!late_final, "超时后迟到终态应按幂等忽略");
    clear_workbench_nav_queue();
}

/// 队列满时淘汰最旧未交付请求，新目标优先；被淘汰的编号由调用方失败收敛。
#[test]
fn workbench_nav_queue_evicts_oldest_when_full() {
    let _guard = NAV_TEST_LOCK
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner());
    clear_workbench_nav_queue();
    let mut first_id = 0;
    for index in 0..WORKBENCH_NAV_QUEUE_MAX {
        let (request, evicted) =
            enqueue_workbench_nav_inner(WorkbenchNavTarget::default(), Some(7400 + index as i64))
                .unwrap();
        assert!(evicted.is_none());
        if index == 0 {
            first_id = request.request_id;
        }
    }
    let (newest, evicted) =
        enqueue_workbench_nav_inner(WorkbenchNavTarget::default(), Some(7499)).unwrap();
    assert_eq!(evicted.map(|req| req.request_id), Some(first_id));
    assert_eq!(
        take_pending_workbench_nav().map(|req| req.request_id),
        Some(first_id + 1)
    );
    assert_eq!(newest.request_id, 7499);
    clear_workbench_nav_queue();
}

/// 请求编号在 queued / awaiting / terminal 三个阶段都不可复用。
#[test]
fn workbench_nav_request_id_is_unique_across_lifecycle() {
    let _guard = NAV_TEST_LOCK
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner());
    clear_workbench_nav_queue();
    enqueue_workbench_nav(WorkbenchNavTarget::default(), Some(7501)).unwrap();
    assert!(
        enqueue_workbench_nav(WorkbenchNavTarget::default(), Some(7501)).is_err(),
        "queued 阶段不得复用编号"
    );
    {
        let mut queue = WORKBENCH_NAV
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        apply_workbench_nav_ack_locked(&mut queue, 7501, ACK_STATUS_PENDING, Instant::now());
    }
    assert!(
        enqueue_workbench_nav(WorkbenchNavTarget::default(), Some(7501)).is_err(),
        "awaiting 阶段不得复用编号"
    );
    {
        let mut queue = WORKBENCH_NAV
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        apply_workbench_nav_ack_locked(&mut queue, 7501, ACK_STATUS_CANCELLED, Instant::now());
    }
    assert!(
        enqueue_workbench_nav(WorkbenchNavTarget::default(), Some(7501)).is_err(),
        "terminal 阶段不得复用编号"
    );
    clear_workbench_nav_queue();
}

/// 窗口销毁：所有未终结请求（含 awaiting）都被取出，供调用方按 cancelled 收敛。
#[test]
fn workbench_nav_drain_returns_queued_and_awaiting_requests() {
    let _guard = NAV_TEST_LOCK
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner());
    clear_workbench_nav_queue();
    let first = enqueue_workbench_nav(WorkbenchNavTarget::default(), Some(7601)).unwrap();
    let second = enqueue_workbench_nav(WorkbenchNavTarget::default(), Some(7602)).unwrap();
    {
        let mut queue = WORKBENCH_NAV
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        apply_workbench_nav_ack_locked(
            &mut queue,
            first.request_id,
            ACK_STATUS_PENDING,
            Instant::now(),
        );
    }
    let mut drained: Vec<i64> = drain_workbench_nav_requests()
        .into_iter()
        .map(|req| req.request_id)
        .collect();
    drained.sort();
    assert_eq!(drained, vec![first.request_id, second.request_id]);
    {
        let queue = WORKBENCH_NAV
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        assert!(queue.pending.is_empty());
        assert!(queue.awaiting.is_empty());
        assert!(queue.terminal.is_empty());
    }
}

/// 旧 IPC 适配器必须把 requestId 暴露给调用方，否则无法等待真实回执。
#[test]
fn legacy_open_adapter_result_exposes_request_id() {
    let info = WorkspaceWindowInfo {
        opened: true,
        project_id: Some("p1".into()),
        request_id: Some(42),
    };
    let json = serde_json::to_string(&info).unwrap();
    assert!(json.contains("\"requestId\":42"), "{json}");
    assert!(json.contains("\"projectId\":\"p1\""), "{json}");
}

/// 跨窗口载荷必须是 camelCase，且 ack 的 status 是权威字段。
#[test]
fn workbench_nav_payloads_are_camel_case() {
    let request = serde_json::to_string(&WorkbenchNavRequest {
        request_id: 11,
        target: WorkbenchNavTarget {
            tab: "workspace".into(),
            project_id: Some("p1".into()),
            task_id: Some("t1".into()),
            object_id: None,
            sub: None,
            source_id: Some("codex".into()),
            session_id: Some("session1".into()),
            ref_id: Some("run1".into()),
            dev_project_id: Some("dev1".into()),
            locate: None,
        },
    })
    .unwrap();
    assert!(request.contains("\"requestId\":11"), "{request}");
    assert!(request.contains("\"projectId\":\"p1\""), "{request}");
    assert!(request.contains("\"taskId\":\"t1\""), "{request}");
    assert!(request.contains("\"sourceId\":\"codex\""), "{request}");
    assert!(request.contains("\"sessionId\":\"session1\""), "{request}");
    assert!(request.contains("\"refId\":\"run1\""), "{request}");
    assert!(request.contains("\"devProjectId\":\"dev1\""), "{request}");

    let ack = serde_json::to_string(&WorkbenchNavAckEvent {
        request_id: 11,
        status: ACK_STATUS_SUCCEEDED.into(),
        error: None,
    })
    .unwrap();
    assert!(ack.contains("\"requestId\":11"), "{ack}");
    assert!(ack.contains("\"status\":\"succeeded\""), "{ack}");
    assert!(ack.contains("\"error\":null"), "{ack}");

    let open = serde_json::to_string(&WorkbenchOpenResult {
        request_id: 12,
        created: true,
    })
    .unwrap();
    assert!(open.contains("\"requestId\":12"), "{open}");
    assert!(open.contains("\"created\":true"), "{open}");
}

// ── 工作台窗口外形（纯函数，不依赖 Win32）─────────────────────────────

#[test]
fn workbench_radius_clamps_and_falls_back() {
    // 与 `window_shape::set_radius` 同口径：0–40，NaN/无穷回落默认预设值。
    assert_eq!(clamp_workbench_radius(18.0), 18.0);
    assert_eq!(clamp_workbench_radius(-4.0), 0.0, "负半径等价直角");
    assert_eq!(clamp_workbench_radius(64.0), 40.0);
    assert_eq!(clamp_workbench_radius(f64::NAN), 18.0);
    assert_eq!(clamp_workbench_radius(f64::INFINITY), 18.0);
}

#[test]
fn maximized_workbench_uses_square_frame() {
    // 最大化必须铺满工作区：任何预设半径在这里都收敛成 0（直角）。
    assert_eq!(effective_workbench_radius(18.0, true), 0.0);
    assert_eq!(effective_workbench_radius(20.0, true), 0.0);
    // 还原后立即回到预设半径，不残留最大化期间的直角区域。
    assert_eq!(effective_workbench_radius(18.0, false), 18.0);
    assert_eq!(effective_workbench_radius(20.0, false), 20.0);
}

#[test]
fn frame_key_is_stable_only_for_identical_geometry() {
    let base = frame_key(18.0, 1280, 820, 1.25, false);
    assert_eq!(
        base,
        frame_key(18.0, 1280, 820, 1.25, false),
        "参数相同不重复应用"
    );
    assert_ne!(
        base,
        frame_key(18.0, 1280, 820, 1.25, true),
        "最大化状态必须重建"
    );
    assert_ne!(
        base,
        frame_key(20.0, 1280, 820, 1.25, false),
        "预设半径变化必须重建"
    );
    assert_ne!(
        base,
        frame_key(18.0, 944, 608, 1.25, false),
        "尺寸变化必须重建"
    );
    assert_ne!(
        base,
        frame_key(18.0, 1280, 820, 1.5, false),
        "DPI 变化必须重建"
    );
}

#[test]
fn frame_key_separates_radius_from_size_and_scale_bits() {
    // 位域互不重叠：半径上限 40px（40000 milli）只占低 16 位，缩放 12 位
    // （≤4095，含 100%/125%/150%/200%/300%），最大化占 1 位；常见尺寸/缩放
    // 不会与半径碰撞，也不会因为高位溢出退化成恒等。
    for width in [240u32, 944, 1280, 1920, 3440] {
        for height in [96u32, 608, 820, 1040, 1440] {
            for scale in [1.0f64, 1.25, 1.5, 2.0] {
                let square = frame_key(0.0, width, height, scale, true);
                let rounded = frame_key(18.0, width, height, scale, false);
                assert_ne!(square, rounded, "{width}x{height}@{scale}");
            }
        }
    }
}

#[test]
fn destroyed_window_resets_frame_state() {
    // 销毁清理：指纹归零后，同一个句柄被系统复用也不会误判「参数没变」。
    let key = frame_key(18.0, 1280, 820, 1.25, false);
    WORKBENCH_FRAME_KEY.store(key, Ordering::Relaxed);
    WORKBENCH_CORNER_MILLI.store(4_000, Ordering::Relaxed);
    reset_workbench_frame_state();
    assert_eq!(WORKBENCH_FRAME_KEY.load(Ordering::Relaxed), 0);
    assert_eq!(
        WORKBENCH_CORNER_MILLI.load(Ordering::Relaxed),
        2_000,
        "新窗口必须先回到圆弧，等前端确认 corner-shape 支持后再切超椭圆"
    );
}

#[test]
fn reapply_frame_keeps_frontend_corner_exponent() {
    // 同一窗口重新显示/聚焦（reapply_workbench_frame）只作废指纹：前端已下发的
    // squircle 指数不能被降回圆弧，否则原生圆弧会切掉 CSS 超椭圆弧、四角露白。
    let key = frame_key_with_corner(24.0, 4.0, 1200, 970, 1.25, false);
    WORKBENCH_FRAME_KEY.store(key, Ordering::Relaxed);
    WORKBENCH_CORNER_MILLI.store(4_000, Ordering::Relaxed);
    invalidate_workbench_frame_key();
    assert_eq!(WORKBENCH_FRAME_KEY.load(Ordering::Relaxed), 0);
    assert_eq!(
        WORKBENCH_CORNER_MILLI.load(Ordering::Relaxed),
        4_000,
        "reapply 必须沿用前端下发的连续圆角指数"
    );
    WORKBENCH_CORNER_MILLI.store(2_000, Ordering::Relaxed);
}

#[test]
fn frame_key_separates_circle_from_continuous_corner() {
    // 角部曲线必须进入指纹：否则切换预设（圆弧 ↔ 连续圆角）时缓存命中，
    // 窗口会保留上一形态的角部支撑像素（实测两者相差 8–9 物理像素）。
    let circle = frame_key_with_corner(22.0, 2.0, 1280, 820, 1.25, false);
    let squircle = frame_key_with_corner(22.0, 4.0, 1280, 820, 1.25, false);
    assert_ne!(circle, squircle, "曲线变化必须重建区域");
    assert_eq!(
        circle,
        frame_key(22.0, 1280, 820, 1.25, false),
        "不传曲线时沿用圆弧指纹，保证既有调用方语义不变"
    );
    assert_eq!(
        squircle,
        frame_key_with_corner(22.0, 4.0004, 1280, 820, 1.25, false),
        "浮点噪声不应触发重建"
    );
}

#[test]
fn workbench_corner_clamps_to_supported_range() {
    for (input, expected) in [
        (4.0, 4.0),
        (2.0, 2.0),
        (1.0, 2.0),
        (9.0, 6.0),
        (f64::NAN, 2.0),
        (f64::INFINITY, 6.0),
    ] {
        WORKBENCH_CORNER_MILLI.store((input * 1000.0) as u32, Ordering::Relaxed);
        let got = workbench_corner();
        assert!(
            (got - expected).abs() < 0.011,
            "corner {input} 期望 ~{expected}，实得 {got}"
        );
    }
    WORKBENCH_CORNER_MILLI.store(2_000, Ordering::Relaxed);
}
