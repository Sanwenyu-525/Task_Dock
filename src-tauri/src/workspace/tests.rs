use super::*;
use crate::db::Db;

fn memdb() -> Db {
    Db::open_in_memory().unwrap()
}

fn task(db: &Db) -> String {
    let id = uuid::Uuid::new_v4().to_string();
    db.with_conn(|c| {
            c.execute(
                "INSERT INTO tasks (id, title, created_at, updated_at) VALUES (?1, '现场任务', 'now', 'now')",
                params![id],
            )?;
            Ok::<_, AppError>(())
        })
        .unwrap();
    id
}

fn item(kind: &str, name: &str) -> SnapshotItemInput {
    match kind {
        "url" => SnapshotItemInput {
            item_kind: kind.into(),
            display_name: name.into(),
            url: "https://example.com/doc".into(),
            ..Default::default()
        },
        "directory" => SnapshotItemInput {
            item_kind: kind.into(),
            display_name: name.into(),
            path: std::env::temp_dir().to_string_lossy().to_string(),
            ..Default::default()
        },
        _ => SnapshotItemInput {
            item_kind: kind.into(),
            display_name: name.into(),
            exe_path: "C:\\Windows\\notepad.exe".into(),
            ..Default::default()
        },
    }
}

fn capture(task_id: Option<&str>, items: Vec<SnapshotItemInput>) -> CaptureInput {
    CaptureInput {
        task_id: task_id.map(|s| s.to_string()),
        name: "测试现场".into(),
        note: "说明".into(),
        source: None,
        items,
        window_hwnds: vec![],
    }
}

#[test]
fn create_list_and_delete_snapshot() {
    let db = memdb();
    let t = task(&db);
    let detail = create_snapshot(&db, &capture(Some(&t), vec![item("url", "文档")])).unwrap();
    assert_eq!(detail.summary.item_count, 1);
    assert_eq!(detail.summary.task_id.as_deref(), Some(t.as_str()));
    assert_eq!(detail.items[0].item_kind, "url");
    let list = list_snapshots(&db, Some(&t)).unwrap();
    assert_eq!(list.len(), 1);
    assert_eq!(list[0].task_title.as_deref(), Some("现场任务"));
    rename_snapshot(&db, &detail.summary.id, "新名称", "新说明").unwrap();
    assert_eq!(
        get_snapshot(&db, &detail.summary.id).unwrap().summary.name,
        "新名称"
    );
    delete_snapshot(&db, &detail.summary.id).unwrap();
    assert!(get_snapshot(&db, &detail.summary.id).is_err());
}

#[test]
fn invalid_items_rejected() {
    let db = memdb();
    // 非 http(s) 协议
    let mut bad = item("url", "危险");
    bad.url = "file:///C:/Windows/system32/cmd.exe".into();
    assert!(create_snapshot(&db, &capture(None, vec![bad])).is_err());
    // 相对路径
    let mut bad = item("directory", "相对");
    bad.path = "some/relative".into();
    assert!(create_snapshot(&db, &capture(None, vec![bad])).is_err());
    // 未知类型
    assert!(create_snapshot(&db, &capture(None, vec![item("window", "x")])).is_err());
    // 未知任务
    assert!(create_snapshot(&db, &capture(Some("nope"), vec![item("url", "x")])).is_err());
}

#[test]
fn items_are_deduped_and_capped() {
    let db = memdb();
    let same = vec![item("url", "文档"), item("url", "文档")];
    let d = create_snapshot(&db, &capture(None, same)).unwrap();
    assert_eq!(d.items.len(), 1, "同身份条目去重");
    let many: Vec<_> = (0..(MAX_ITEMS_PER_SNAPSHOT + 1))
        .map(|i| {
            let mut it = item("url", &format!("文档{}", i));
            it.url = format!("https://example.com/{}", i);
            it
        })
        .collect();
    assert!(
        create_snapshot(&db, &capture(None, many)).is_err(),
        "超过上限应拒绝"
    );
}

#[test]
fn deleting_task_keeps_snapshot_but_detaches() {
    let db = memdb();
    let t = task(&db);
    let d = create_snapshot(&db, &capture(Some(&t), vec![item("url", "文档")])).unwrap();
    db.with_conn(|c| {
        c.execute("DELETE FROM tasks WHERE id = ?1", params![t])?;
        Ok::<_, AppError>(())
    })
    .unwrap();
    let got = get_snapshot(&db, &d.summary.id).unwrap();
    assert!(
        got.summary.task_id.is_none(),
        "删除任务不销毁现场，降级为独立快照"
    );
}

#[test]
fn capture_from_task_copies_targets_and_rejects_empty() {
    let db = memdb();
    let t = task(&db);
    assert!(capture_from_task(&db, &t, "空", "").is_err());
    let target = target_resolver::save_target(
        &db,
        &target_resolver::TargetInput {
            target_type: "url".into(),
            display_name: "文档".into(),
            url: "https://example.com".into(),
            ..Default::default()
        },
    )
    .unwrap();
    db.with_conn(|c| {
            c.execute(
                "INSERT INTO task_navigation_targets (id, task_id, target_id, display_order, is_default, launch_behavior, created_at)
                 VALUES (?1, ?2, ?3, 0, 0, 'default', 'now')",
                params![uuid::Uuid::new_v4().to_string(), t, target.id],
            )?;
            Ok::<_, AppError>(())
        })
        .unwrap();
    let d = capture_from_task(&db, &t, "自动现场", "说明").unwrap();
    assert_eq!(d.summary.source, "task");
    assert_eq!(d.items.len(), 1);
    assert_eq!(d.items[0].target_id.as_deref(), Some(target.id.as_str()));
}

#[test]
fn prune_keeps_newest() {
    let db = memdb();
    for i in 0..5 {
        let mut input = capture(None, vec![item("url", &format!("文档{}", i))]);
        input.items[0].url = format!("https://example.com/{}", i);
        create_snapshot(&db, &input).unwrap();
    }
    let report = prune_snapshots(&db, 2).unwrap();
    assert_eq!(report.removed, 3);
    assert!(!report.over_capacity);
    assert_eq!(list_snapshots(&db, None).unwrap().len(), 2);
}

fn seed_snapshot(db: &Db, task_id: Option<&str>, name: &str) -> String {
    let id = uuid::Uuid::new_v4().to_string();
    db.with_conn(|c| {
            c.execute(
                "INSERT INTO workspace_snapshots
                   (id, task_id, name, note, source, item_count, created_at, updated_at)
                 VALUES (?1, ?2, ?3, '', 'manual', 0, '2026-10-28T10:00:00+00:00', '2026-10-28T10:00:00+00:00')",
                params![id, task_id, name],
            )?;
            Ok::<_, AppError>(())
        })
        .unwrap();
    id
}

#[test]
fn prune_protects_task_linked_and_prefers_oldest_unlinked() {
    let db = memdb();
    let t = task(&db);
    let mut linked = Vec::new();
    let mut unlinked = Vec::new();
    for i in 0..3 {
        linked.push(seed_snapshot(&db, Some(&t), &format!("任务现场{}", i)));
    }
    for i in 0..5 {
        unlinked.push(seed_snapshot(&db, None, &format!("独立现场{}", i)));
    }
    let report = prune_snapshots(&db, 4).unwrap();
    assert_eq!(report.removed, 4);
    assert_eq!(report.protected, 3);
    assert_eq!(report.remaining, 4);
    assert!(!report.over_capacity);
    let left: Vec<String> = list_snapshots(&db, None)
        .unwrap()
        .into_iter()
        .map(|s| s.id)
        .collect();
    for id in &linked {
        assert!(left.contains(id), "任务关联现场不得被自动清理");
    }
    assert!(
        left.contains(unlinked.last().unwrap()),
        "保留最新的未关联现场"
    );
    assert!(!left.contains(&unlinked[0]), "优先清理最旧的未关联现场");
}

#[test]
fn prune_reports_capacity_when_protected_exceed_quota() {
    let db = memdb();
    let t = task(&db);
    for i in 0..3 {
        seed_snapshot(&db, Some(&t), &format!("任务现场{}", i));
    }
    let u1 = seed_snapshot(&db, None, "独立一");
    let u2 = seed_snapshot(&db, None, "独立二");
    let report = prune_snapshots(&db, 2).unwrap();
    assert_eq!(report.removed, 2, "未关联现场仍应被清理");
    assert_eq!(report.remaining, 3);
    assert!(report.over_capacity, "受保护现场超过配额必须明确提示");
    let warning = report.warning.unwrap();
    assert!(warning.contains("受保护") && warning.contains("上限"));
    assert_eq!(list_snapshots(&db, None).unwrap().len(), 3);
    let ids: Vec<String> = list_snapshots(&db, None)
        .unwrap()
        .into_iter()
        .map(|s| s.id)
        .collect();
    assert!(!ids.contains(&u1) && !ids.contains(&u2));
    // 再次清理不会删除任何任务现场
    let again = prune_snapshots(&db, 2).unwrap();
    assert_eq!(again.removed, 0);
    assert!(again.over_capacity);
    assert_eq!(list_snapshots(&db, None).unwrap().len(), 3);
}

#[test]
fn creating_101st_snapshot_never_deletes_task_scene() {
    let db = memdb();
    let t = task(&db);
    for i in 0..100 {
        seed_snapshot(&db, Some(&t), &format!("任务现场{}", i));
    }
    let detail = create_snapshot(&db, &capture(Some(&t), vec![item("url", "第101个")])).unwrap();
    let warning = detail
        .capacity_warning
        .expect("第 101 个受保护现场应返回容量提示");
    assert!(warning.contains("受保护"));
    assert_eq!(list_snapshots(&db, None).unwrap().len(), 101);
}

#[test]
fn deleting_task_makes_snapshot_prunable() {
    let db = memdb();
    let t = task(&db);
    let linked = seed_snapshot(&db, Some(&t), "将失去关联");
    let keep1 = seed_snapshot(&db, None, "独立一");
    let keep2 = seed_snapshot(&db, None, "独立二");
    db.with_conn(|c| {
        c.execute("DELETE FROM tasks WHERE id = ?1", params![t])?;
        Ok::<_, AppError>(())
    })
    .unwrap();
    let report = prune_snapshots(&db, 2).unwrap();
    assert_eq!(report.removed, 1);
    assert_eq!(report.protected, 0, "任务删除后现场自动解绑");
    let ids: Vec<String> = list_snapshots(&db, None)
        .unwrap()
        .into_iter()
        .map(|s| s.id)
        .collect();
    assert!(!ids.contains(&linked), "解绑后的旧现场可被清理");
    assert!(ids.contains(&keep1) && ids.contains(&keep2));
}

#[test]
fn prune_rolls_back_on_delete_failure() {
    let db = memdb();
    for i in 0..3 {
        seed_snapshot(&db, None, &format!("现场{}", i));
    }
    db.with_conn(|c| {
        c.execute_batch(
            "CREATE TRIGGER block_snapshot_delete BEFORE DELETE ON workspace_snapshots
                 BEGIN SELECT RAISE(ABORT, 'blocked by test'); END;",
        )?;
        Ok::<_, AppError>(())
    })
    .unwrap();
    let err = prune_snapshots(&db, 1);
    assert!(err.is_err(), "删除失败必须报错而不是假报成功");
    assert_eq!(
        list_snapshots(&db, None).unwrap().len(),
        3,
        "事务回滚后数据保持不变"
    );
    let fk_bad: i64 = db
        .with_read(|c| {
            Ok(
                c.query_row("SELECT COUNT(*) FROM pragma_foreign_key_check", [], |r| {
                    r.get(0)
                })?,
            )
        })
        .unwrap();
    assert_eq!(fk_bad, 0);
    db.with_conn(|c| {
        c.execute_batch("DROP TRIGGER block_snapshot_delete;")?;
        Ok::<_, AppError>(())
    })
    .unwrap();
    assert_eq!(prune_snapshots(&db, 1).unwrap().removed, 2);
}

#[test]
fn prune_is_noop_within_quota() {
    let db = memdb();
    seed_snapshot(&db, None, "一");
    seed_snapshot(&db, None, "二");
    let report = prune_snapshots(&db, 5).unwrap();
    assert_eq!(report.removed, 0);
    assert_eq!(report.remaining, 2);
    assert!(!report.over_capacity);
    assert!(report.warning.is_none());
}

#[test]
fn disabled_module_blocks_new_snapshots_but_keeps_history() {
    let db = memdb();
    let existing = seed_snapshot(&db, None, "已有现场");
    db.set_setting("workspace_enabled", serde_json::json!(false))
        .unwrap();
    assert!(create_snapshot(&db, &capture(None, vec![item("url", "x")])).is_err());
    assert!(
        ensure_workspace_enabled(&db, "恢复").is_err(),
        "恢复入口必须同样受开关约束"
    );
    db.set_setting("workspace_enabled", serde_json::json!(true))
        .unwrap();
    assert!(ensure_workspace_enabled(&db, "恢复").is_ok());
    let list = list_snapshots(&db, None).unwrap();
    assert_eq!(list.len(), 1);
    assert_eq!(list[0].id, existing, "停用模块不得删除历史");
}

fn restore_test_item(exe: &str) -> SnapshotItem {
    SnapshotItem {
        id: "item-1".into(),
        snapshot_id: "snap-1".into(),
        display_order: 0,
        item_kind: "application".into(),
        display_name: "记事本".into(),
        target_id: None,
        app_key: String::new(),
        exe_path: exe.into(),
        launch_args: String::new(),
        working_dir: String::new(),
        app_user_model_id: String::new(),
        url: String::new(),
        path: String::new(),
        agent_source_id: String::new(),
        agent_session_id: String::new(),
        window_title_hint: String::new(),
        window_class: "Notepad".into(),
        window_title: "无标题 - 记事本".into(),
        window_geometry: None,
        restore_note: String::new(),
        last_result: String::new(),
        last_verification: String::new(),
        last_restored_at: None,
    }
}

#[test]
fn focus_rejection_is_reported_as_failed_not_restored() {
    // 无效句柄模拟「系统拒绝置前/窗口已消失」：结果必须是 failed，
    // 且绝不能标成 window-confirmed。
    let item = restore_test_item("C:\\Windows\\notepad.exe");
    let w = window_manager::WindowInfo {
        hwnd: isize::MAX,
        pid: 0,
        title: "无标题 - 记事本".into(),
        class_name: "Notepad".into(),
        is_minimized: false,
        exe_path: Some("c:\\windows\\notepad.exe".into()),
    };
    let r = focus_existing_window(&item, &w, false);
    assert_eq!(r.outcome, "failed");
    assert_ne!(r.verification_level, "window-confirmed");
    assert!(r.reason.as_deref().unwrap_or("").contains("唤醒窗口失败"));
}

// ── 窗口几何（C5 收口）─────────────────────────────────────

fn sample_geometry() -> geometry::WindowGeometry {
    geometry::WindowGeometry {
        rect: geometry::GeometryRect {
            x: -1820,
            y: 200,
            w: 800,
            h: 600,
        },
        monitor: "\\\\.\\DISPLAY1".into(),
        monitor_rect: geometry::GeometryRect {
            x: -1920,
            y: 0,
            w: 1920,
            h: 1080,
        },
        scale: 1.25,
    }
}

#[test]
fn frontend_declared_geometry_is_dropped() {
    // 信任边界：几何只由后端按句柄实测，前端声明的几何必须被清空
    let db = memdb();
    let mut input = capture(None, vec![item("application", "记事本")]);
    input.items[0].window_geometry = Some(sample_geometry());
    let d = create_snapshot(&db, &input).unwrap();
    assert!(
        d.items[0].window_geometry.is_none(),
        "前端注入的几何不得落库"
    );
}

#[test]
fn window_geometry_round_trips_through_db() {
    let db = memdb();
    let input = capture(None, vec![item("url", "文档")]);
    let d = create_snapshot(&db, &input).unwrap();
    let item_id = d.items[0].id.clone();
    let json = geometry::geometry_json_text(Some(&sample_geometry()));
    db.with_conn(|c| {
        c.execute(
            "UPDATE workspace_snapshot_items SET window_geometry_json = ?1 WHERE id = ?2",
            params![json, item_id],
        )?;
        Ok::<_, AppError>(())
    })
    .unwrap();
    let got = get_snapshot(&db, &d.summary.id).unwrap();
    assert_eq!(
        got.items[0].window_geometry.as_ref(),
        Some(&sample_geometry())
    );
    // 损坏载荷 → None（如实降级，不 panic）
    db.with_conn(|c| {
        c.execute(
            "UPDATE workspace_snapshot_items SET window_geometry_json = '{broken' WHERE id = ?1",
            params![item_id],
        )?;
        Ok::<_, AppError>(())
    })
    .unwrap();
    let got = get_snapshot(&db, &d.summary.id).unwrap();
    assert!(got.items[0].window_geometry.is_none());
}

#[test]
fn append_reason_keeps_previous_note() {
    let mut r = RestoreItemResult {
        item_id: "i".into(),
        display_name: "n".into(),
        item_kind: "application".into(),
        outcome: "restored".into(),
        action: None,
        verification_level: "window-confirmed".into(),
        fallback_used: false,
        reason: Some("按进程/窗口类复用（标题已变化）".into()),
        geometry: None,
    };
    append_reason(&mut r, "已恢复窗口位置与尺寸");
    assert_eq!(
        r.reason.as_deref(),
        Some("按进程/窗口类复用（标题已变化）；已恢复窗口位置与尺寸")
    );
    r.reason = None;
    append_reason(&mut r, "显示器布局已变化，窗口已收敛到当前可见区域");
    assert_eq!(
        r.reason.as_deref(),
        Some("显示器布局已变化，窗口已收敛到当前可见区域")
    );
}

#[test]
fn geometry_state_serializes_snake_case() {
    let states = [
        (geometry::GeometryRestoreState::Applied, "applied"),
        (geometry::GeometryRestoreState::Converged, "converged"),
        (geometry::GeometryRestoreState::Skipped, "skipped"),
        (geometry::GeometryRestoreState::Failed, "failed"),
    ];
    for (state, text) in states {
        let v = serde_json::to_value(RestoreItemResult {
            geometry: Some(state),
            ..skipped(&restore_test_item("C:\\Windows\\notepad.exe"), "x")
        })
        .unwrap();
        assert_eq!(v["geometry"], text);
    }
    // 无几何数据时字段整体缺席（旧快照 UI 不展示几何行）
    let v = serde_json::to_value(skipped(&restore_test_item("x.exe"), "x")).unwrap();
    assert!(v.get("geometry").is_none());
}
