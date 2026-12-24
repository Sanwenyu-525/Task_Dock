//! 文件工作空间测试分片 02/03。

use super::*;

#[test]
fn geometry_round_trip_through_json() {
    let rect = WorkspaceGeometry {
        x: 10,
        y: 20,
        w: 1180,
        h: 760,
        maximized: true,
    };
    let value = serde_json::to_value(rect).unwrap();
    let back: WorkspaceGeometry = serde_json::from_value(value).unwrap();
    assert_eq!(rect, back);
    // 兼容早期只有矩形、没有 maximized 的 JSON
    let legacy: WorkspaceGeometry =
        serde_json::from_str(r#"{"x":1,"y":2,"w":900,"h":700}"#).unwrap();
    assert!(!legacy.maximized);
}

/// P0-02 契约：跨窗口「打开开发工作台」载荷与回执必须是 camelCase，
/// 且请求里同时带 requestId 与 devProjectId（两者语义不同，不能合并）。
#[test]
fn open_dev_workbench_payloads_are_camel_case() {
    let event = serde_json::to_string(&OpenDevWorkbenchEvent {
        request_id: 7,
        dev_project_id: "dev-1".into(),
    })
    .unwrap();
    assert!(event.contains("\"requestId\":7"), "{event}");
    assert!(event.contains("\"devProjectId\":\"dev-1\""), "{event}");

    let request = serde_json::to_string(&OpenDevWorkbenchRequest {
        request_id: 8,
        dev_project_id: "dev-2".into(),
    })
    .unwrap();
    assert!(request.contains("\"requestId\":8"), "{request}");

    // 成功回执：error 为 null，status 是权威终态字段
    let ack = serde_json::to_string(&OpenDevWorkbenchAckEvent {
        request_id: 7,
        ok: true,
        pending: false,
        status: ACK_STATUS_SUCCEEDED.into(),
        error: None,
    })
    .unwrap();
    assert!(ack.contains("\"requestId\":7"), "{ack}");
    assert!(ack.contains("\"ok\":true"), "{ack}");
    assert!(ack.contains("\"pending\":false"), "{ack}");
    assert!(ack.contains("\"status\":\"succeeded\""), "{ack}");
    assert!(ack.contains("\"error\":null"), "{ack}");

    // 失败回执必须带可读原因
    let failed = serde_json::to_string(&OpenDevWorkbenchAckEvent {
        request_id: 9,
        ok: false,
        pending: false,
        status: ACK_STATUS_FAILED.into(),
        error: Some("页面切换未生效".into()),
    })
    .unwrap();
    assert!(failed.contains("\"ok\":false"), "{failed}");
    assert!(failed.contains("\"status\":\"failed\""), "{failed}");
    assert!(failed.contains("页面切换未生效"), "{failed}");
}

/// status 缺省时按旧字段推导；非法状态直接拒绝，不能被当成成功。
#[test]
fn ack_status_derives_from_legacy_flags_and_rejects_unknown() {
    assert_eq!(
        normalize_ack_status(false, true, None).unwrap(),
        ACK_STATUS_PENDING
    );
    assert_eq!(
        normalize_ack_status(true, false, None).unwrap(),
        ACK_STATUS_SUCCEEDED
    );
    assert_eq!(
        normalize_ack_status(false, false, Some("")).unwrap(),
        ACK_STATUS_FAILED
    );
    assert_eq!(
        normalize_ack_status(true, false, Some(ACK_STATUS_CANCELLED)).unwrap(),
        ACK_STATUS_CANCELLED
    );
    assert!(normalize_ack_status(false, false, Some("done")).is_err());
}

/// 工作台导航目标：只接受已注册功能 ID，可选上下文去空白、拒绝控制字符。
#[test]
fn workbench_target_requires_known_tab_and_trims_context() {
    let target = normalize_workbench_target(Some(WorkbenchNavTarget {
        tab: " tasks ".into(),
        project_id: Some("  p1  ".into()),
        task_id: Some("   ".into()),
        object_id: None,
        sub: Some("notes".into()),
        ..Default::default()
    }))
    .unwrap();
    assert_eq!(target.tab, "tasks");
    assert_eq!(target.project_id.as_deref(), Some("p1"));
    assert_eq!(target.task_id, None);
    assert_eq!(target.sub.as_deref(), Some("notes"));

    let context = normalize_workbench_target(Some(WorkbenchNavTarget {
        source_id: Some(" codex ".into()),
        session_id: Some(" session-1 ".into()),
        ref_id: Some(" run-1 ".into()),
        dev_project_id: Some(" dev-1 ".into()),
        ..Default::default()
    }))
    .unwrap();
    assert_eq!(context.source_id.as_deref(), Some("codex"));
    assert_eq!(context.session_id.as_deref(), Some("session-1"));
    assert_eq!(context.ref_id.as_deref(), Some("run-1"));
    assert_eq!(context.dev_project_id.as_deref(), Some("dev-1"));
    assert!(normalize_workbench_target(Some(WorkbenchNavTarget {
        source_id: Some("invalid\nsource".into()),
        ..Default::default()
    }))
    .is_err());

    // 缺省目标 = 工作台首页
    assert_eq!(normalize_workbench_target(None).unwrap().tab, "home");

    // 未知目标/控制字符/超长 ID 一律拒绝，不静默改写
    for bad in ["", "tasks/../../etc", "unknown", "TASKS"] {
        assert!(
            normalize_workbench_target(Some(WorkbenchNavTarget {
                tab: bad.into(),
                ..Default::default()
            }))
            .is_err(),
            "tab {bad} 应被拒绝"
        );
    }
    assert!(normalize_workbench_target(Some(WorkbenchNavTarget {
        tab: "tasks".into(),
        project_id: Some("p\n1".into()),
        ..Default::default()
    }))
    .is_err());
    assert!(normalize_workbench_target(Some(WorkbenchNavTarget {
        tab: "tasks".into(),
        object_id: Some("x".repeat(129)),
        ..Default::default()
    }))
    .is_err());
}

/// 白名单必须与前端 `WORKBENCH_ROUTES` 对齐：漏一项就会把合法导航当「未知目标」拒绝
/// （R14 实测 `files` 被拒，主窗口只能绕过 rail 点进文件工作区）。
#[test]
fn workbench_tabs_match_frontend_routes() {
    let expected = [
        "home",
        "workbench",
        "workspace",
        "files",
        "tasks",
        "life",
        "vault",
        "agents",
        "apps",
        "widgets",
        "actions",
        "clipboard",
        "mobile",
        "inbox",
        "shelf",
        "workflows",
        "history",
        "roadmap",
        "capability",
        "component-library",
        "settings",
        "help",
        "diagnostics",
        "resource",
    ];
    assert_eq!(
        WORKBENCH_TABS,
        &expected[..],
        "新增/删除工作台路由时，Rust 白名单与 workbenchLayout.ts 的 WORKBENCH_ROUTES 必须同步"
    );
    for tab in expected {
        assert!(
            normalize_workbench_target(Some(WorkbenchNavTarget {
                tab: tab.into(),
                ..Default::default()
            }))
            .is_ok(),
            "tab {tab} 应被接受"
        );
    }
}

/// 胶囊全局搜索的跨窗定位载荷：camelCase 序列化、字段归一化，缺 category/id 直接拒绝。
#[test]
fn workbench_nav_locate_normalizes_and_serializes_camel_case() {
    let normalized = normalize_workbench_target(Some(WorkbenchNavTarget {
        tab: "tasks".into(),
        locate: Some(WorkbenchNavLocate {
            category: " tasks ".into(),
            id: " t1 ".into(),
            kind: Some(" task ".into()),
            parent_id: Some("  ".into()),
            workspace_project_id: Some(" wp-1 ".into()),
            keyword: Some(" 周报 ".into()),
        }),
        ..Default::default()
    }))
    .unwrap();
    let locate = normalized.locate.as_ref().expect("locate 应保留");
    assert_eq!(locate.category, "tasks");
    assert_eq!(locate.id, "t1");
    assert_eq!(locate.kind.as_deref(), Some("task"));
    assert_eq!(locate.parent_id, None);
    assert_eq!(locate.keyword.as_deref(), Some("周报"));

    let json = serde_json::to_string(&WorkbenchNavRequest {
        request_id: 12,
        target: normalized,
    })
    .unwrap();
    assert!(json.contains("\"locate\":{"), "{json}");
    assert!(json.contains("\"category\":\"tasks\""), "{json}");
    assert!(json.contains("\"workspaceProjectId\":\"wp-1\""), "{json}");
    // 缺省目标不含 locate（不改变既有载荷形状）
    let plain = serde_json::to_string(&WorkbenchNavTarget::default()).unwrap();
    assert!(!plain.contains("locate"), "{plain}");

    for bad in [
        WorkbenchNavLocate {
            category: "".into(),
            id: "t1".into(),
            ..Default::default()
        },
        WorkbenchNavLocate {
            category: "tasks".into(),
            id: "  ".into(),
            ..Default::default()
        },
        WorkbenchNavLocate {
            category: "tasks".into(),
            id: "t\n1".into(),
            ..Default::default()
        },
    ] {
        assert!(normalize_workbench_target(Some(WorkbenchNavTarget {
            tab: "tasks".into(),
            locate: Some(bad),
            ..Default::default()
        }))
        .is_err());
    }
}

/// 导航队列按顺序交付；回执会清掉尚未拉取的同号请求（防止窗口重载重复执行）。
#[test]
fn workbench_nav_queue_delivers_in_order_and_ack_clears_pending() {
    let _guard = NAV_TEST_LOCK
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner());
    clear_workbench_nav_queue();
    let first = enqueue_workbench_nav(
        WorkbenchNavTarget {
            tab: "tasks".into(),
            ..Default::default()
        },
        None,
    )
    .unwrap();
    let second = enqueue_workbench_nav(
        WorkbenchNavTarget {
            tab: "agents".into(),
            ..Default::default()
        },
        None,
    )
    .unwrap();
    assert!(second.request_id > first.request_id);

    let taken = take_pending_workbench_nav().expect("第一条应可拉取");
    assert_eq!(taken.request_id, first.request_id);
    assert_eq!(taken.target.tab, "tasks");
    // 未回执前重复拉取仍返回同一条（StrictMode 双执行/重载不丢请求）。
    assert_eq!(
        take_pending_workbench_nav().map(|req| req.request_id),
        Some(first.request_id)
    );

    // 事件快路径已经回执第二条之前，先回执第一条：队首推进到第二条。
    clear_pending_workbench_nav(first.request_id);
    assert_eq!(
        take_pending_workbench_nav().map(|req| req.target.tab),
        Some("agents".to_string())
    );

    // 事件快路径已经回执第二条：队列里的它必须被移除，重载时不再执行。
    clear_pending_workbench_nav(second.request_id);
    assert!(take_pending_workbench_nav().is_none());

    // 调用方预登记编号必须原样保留（回执可能先于命令响应到达）。
    let explicit = enqueue_workbench_nav(WorkbenchNavTarget::default(), Some(9001)).unwrap();
    assert_eq!(explicit.request_id, 9001);
    assert_eq!(take_pending_workbench_nav().unwrap().request_id, 9001);
    clear_pending_workbench_nav(9001);
    assert!(enqueue_workbench_nav(WorkbenchNavTarget::default(), Some(0)).is_err());

    let third = enqueue_workbench_nav(WorkbenchNavTarget::default(), None).unwrap();
    assert!(third.request_id > 9001);
    clear_workbench_nav_queue();
}

/// pending 不是终态：它必须移出交付队列（不阻塞后续导航），且最终回执只广播一次。
#[test]
fn workbench_nav_pending_unblocks_queue_and_final_ack_is_idempotent() {
    let _guard = NAV_TEST_LOCK
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner());
    clear_workbench_nav_queue();
    let (first, evicted) = enqueue_workbench_nav_inner(
        WorkbenchNavTarget {
            tab: "tasks".into(),
            ..Default::default()
        },
        Some(7301),
    )
    .unwrap();
    assert!(evicted.is_none());
    let (second, _) =
        enqueue_workbench_nav_inner(WorkbenchNavTarget::default(), Some(7302)).unwrap();
    assert_eq!(
        take_pending_workbench_nav().map(|req| req.request_id),
        Some(first.request_id)
    );

    let now = Instant::now();
    let (broadcast, expired) = {
        let mut queue = WORKBENCH_NAV
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        apply_workbench_nav_ack_locked(&mut queue, 7301, ACK_STATUS_PENDING, now)
    };
    assert!(broadcast);
    assert!(expired.is_empty());
    // 队首 pending 已让出：第二条可以立即交付，不会等到用户确认。
    assert_eq!(
        take_pending_workbench_nav().map(|req| req.request_id),
        Some(second.request_id)
    );

    // 重复 pending 仍广播（事件可能丢失），但生命周期状态不变。
    let (duplicate_pending, _) = {
        let mut queue = WORKBENCH_NAV
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        apply_workbench_nav_ack_locked(&mut queue, 7301, ACK_STATUS_PENDING, now)
    };
    assert!(duplicate_pending);
    {
        let queue = WORKBENCH_NAV
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        assert!(queue.awaiting.contains_key(&7301));
        assert_eq!(queue.pending.len(), 1);
    }

    let (final_broadcast, expired) = {
        let mut queue = WORKBENCH_NAV
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        apply_workbench_nav_ack_locked(
            &mut queue,
            7301,
            ACK_STATUS_SUCCEEDED,
            now + Duration::from_secs(1),
        )
    };
    assert!(final_broadcast);
    assert!(expired.is_empty());
    // 重复终态回执必须幂等：不再广播，也不重新进入任何生命周期集合。
    let (duplicate_final, _) = {
        let mut queue = WORKBENCH_NAV
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        apply_workbench_nav_ack_locked(
            &mut queue,
            7301,
            ACK_STATUS_SUCCEEDED,
            now + Duration::from_secs(2),
        )
    };
    assert!(!duplicate_final);
    {
        let queue = WORKBENCH_NAV
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        assert!(!queue.awaiting.contains_key(&7301));
        assert!(queue.terminal.iter().any(|item| item.request_id == 7301));
    }
    clear_workbench_nav_queue();
}
