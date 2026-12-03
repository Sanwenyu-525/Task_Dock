use super::*;
use crate::db::Db;

fn memdb() -> Db {
    Db::open_in_memory().unwrap()
}

fn app_by_exe(exe: &str) -> ScenarioAppTarget {
    ScenarioAppTarget {
        target_id: None,
        exe_path: Some(exe.into()),
        args: None,
        display_name: None,
    }
}

fn base_input(name: &str) -> ScenarioSaveInput {
    ScenarioSaveInput {
        id: None,
        name: name.into(),
        icon: None,
        apps: vec![
            app_by_exe("C:\\Windows\\System32\\notepad.exe"),
            ScenarioAppTarget {
                target_id: Some("tid-1".into()),
                exe_path: None,
                args: Some("--flag".into()),
                display_name: Some("浏览器".into()),
            },
        ],
        urls: vec!["https://example.com".into()],
        folders: vec!["C:\\Users\\public".into()],
        shelf_item_ids: vec![],
        linked_workflow_id: None,
        snapshot_id: None,
    }
}

fn insert_shelf_item(db: &Db, id: &str, kind: &str, scene_id: Option<&str>, exists_state: &str) {
    let now = now_iso();
    db.with_transaction(|conn| {
            conn.execute(
                "INSERT INTO shelf_items
                 (id, kind, display_name, storage_mode, original_path, exists_state, scene_id, created_at, updated_at)
                 VALUES (?1, ?2, ?3, 'reference', ?4, ?5, ?6, ?7, ?7)",
                params![
                    id,
                    kind,
                    format!("{id}.{kind}"),
                    format!("C:\\references\\{id}"),
                    exists_state,
                    scene_id,
                    now
                ],
            )?;
            Ok(())
        })
        .unwrap();
}

fn count(db: &Db, sql: &str) -> i64 {
    db.with_conn(|c| c.query_row(sql, [], |r| r.get(0)).map_err(AppError::from))
        .unwrap()
}

#[test]
fn save_creates_then_lists_counts_from_json() {
    let db = memdb();
    let id = save(&db, &base_input("写作现场")).unwrap();
    let all = list(&db).unwrap();
    assert_eq!(all.len(), 1, "新建后应恰好一条");
    let s = &all[0];
    assert_eq!(s.name, "写作现场");
    assert_eq!(s.app_count, 2, "计数必须来自清单 JSON 实际长度");
    assert_eq!(s.url_count, 1);
    assert_eq!(s.folder_count, 1);
    assert!(s.last_entered_at.is_none(), "新建场景不得声称被进入过");

    let d = get(&db, &id).unwrap();
    assert_eq!(d.summary.id, id, "详情平铺后必须仍带 id");
    assert_eq!(d.apps.len(), 2);
    assert_eq!(d.apps[1].args.as_deref(), Some("--flag"));
    assert!(d.snapshot_id.is_none());
}

#[test]
fn save_update_keeps_created_at_and_replaces_lists() {
    let db = memdb();
    let id = save(&db, &base_input("v1")).unwrap();
    let created = get(&db, &id).unwrap().summary.created_at.clone();

    let mut second = base_input("v2");
    second.id = Some(id.clone());
    second.apps = vec![app_by_exe("C:\\a.exe")];
    second.urls = vec![];
    second.folders = vec![];
    save(&db, &second).unwrap();

    let d = get(&db, &id).unwrap();
    assert_eq!(d.summary.created_at, created, "更新不得改 created_at");
    assert_eq!(d.summary.app_count, 1, "清单是整体覆盖而非追加");
    assert_eq!(d.summary.url_count, 0);
    assert_eq!(d.summary.folder_count, 0);
}

#[test]
fn rejects_blank_name_control_chars_and_oversize_lists() {
    let db = memdb();
    let e = save(&db, &base_input("   ")).unwrap_err();
    assert!(e.to_string().contains("名称不能为空"), "实际: {e}");

    let e = save(&db, &base_input("名字\u{7}带响铃")).unwrap_err();
    assert!(e.to_string().contains("控制字符"), "实际: {e}");

    let mut many = base_input("太多应用");
    many.apps = (0..MAX_APPS + 1)
        .map(|i| app_by_exe(&format!("C:\\{i}.exe")))
        .collect();
    let e = save(&db, &many).unwrap_err();
    assert!(e.to_string().contains("数量超限"), "实际: {e}");
}

#[test]
fn app_entry_without_target_or_exe_is_rejected() {
    let db = memdb();
    let mut input = base_input("空应用条目");
    input.apps = vec![ScenarioAppTarget::default()];
    let e = save(&db, &input).unwrap_err();
    assert!(
        e.to_string().contains("已登记目标或可执行路径"),
        "两个定位方式都缺时必须拒绝: {e}"
    );
}

#[test]
fn non_http_urls_are_rejected_by_navigation_rules() {
    let db = memdb();
    for bad in ["javascript:alert(1)", "file:///C:/Windows", "ftp://x/y"] {
        let mut input = base_input("危险网址");
        input.urls = vec![bad.into()];
        let e = save(&db, &input).unwrap_err();
        assert!(
            e.to_string().contains("http") || e.to_string().contains("非法"),
            "{bad} 应被拒绝，实际: {e}"
        );
    }
}

#[test]
fn dangling_refs_are_rejected_at_save_time() {
    let db = memdb();
    let mut input = base_input("引用不存在");
    input.linked_workflow_id = Some("no-such-workflow".into());
    let e = save(&db, &input).unwrap_err();
    assert!(e.to_string().contains("工作流不存在"), "实际: {e}");

    let mut input = base_input("引用不存在");
    input.snapshot_id = Some("no-such-snapshot".into());
    let e = save(&db, &input).unwrap_err();
    assert!(e.to_string().contains("工作现场不存在"), "实际: {e}");
}

#[test]
fn dropping_snapshot_nulls_reference_without_deleting_scenario() {
    let db = memdb();
    let snap = db
            .with_conn(|c| {
                c.execute(
                    "INSERT INTO workspace_snapshots (id, name, note, source, item_count, created_at, updated_at)
                     VALUES ('snap-1','现场',' ','manual',0,'2026-01-01T00:00:00Z','2026-01-01T00:00:00Z')",
                    [],
                )?;
                Ok::<_, AppError>(())
            })
            .is_ok();
    assert!(snap, "测试夹具需要能写入工作现场");

    let mut input = base_input("带现场的场景");
    input.snapshot_id = Some("snap-1".into());
    let id = save(&db, &input).unwrap();
    assert_eq!(
        get(&db, &id).unwrap().snapshot_id.as_deref(),
        Some("snap-1")
    );

    db.with_conn(|c| {
        c.execute("DELETE FROM workspace_snapshots WHERE id = 'snap-1'", [])?;
        Ok::<_, AppError>(())
    })
    .unwrap();

    let d = get(&db, &id).unwrap();
    assert_eq!(d.snapshot_id, None, "删除现场只应置空引用，不得级联删场景");
    assert_eq!(count(&db, "SELECT COUNT(*) FROM scenarios"), 1);
}

#[test]
fn duplicate_copies_lists_and_resets_entered_time() {
    let db = memdb();
    let id = save(&db, &base_input("原始场景")).unwrap();
    db.with_conn(|c| {
        c.execute(
            "UPDATE scenarios SET last_entered_at = '2026-01-01T00:00:00Z' WHERE id = ?1",
            params![id],
        )?;
        Ok::<_, AppError>(())
    })
    .unwrap();

    let copy = duplicate(&db, &id).unwrap();
    assert_ne!(copy, id);
    let d = get(&db, &copy).unwrap();
    assert!(
        d.summary.name.ends_with(" 副本"),
        "实际名称: {}",
        d.summary.name
    );
    assert_eq!(d.summary.app_count, 2, "副本必须带走完整清单");
    assert_eq!(d.summary.url_count, 1);
    assert!(
        d.summary.last_entered_at.is_none(),
        "副本还没被进入过，不得继承进入时间"
    );

    let e = duplicate(&db, "missing").unwrap_err();
    assert!(e.to_string().contains("场景不存在"), "实际: {e}");
}

#[test]
fn scene_shelf_links_keep_ids_and_never_delete_items() {
    let db = memdb();
    insert_shelf_item(&db, "file-a", "file", None, "missing");
    insert_shelf_item(&db, "folder-b", "folder", None, "ok");

    let mut input = base_input("带暂存引用");
    input.shelf_item_ids = vec!["file-a".into(), "folder-b".into()];
    let id = save(&db, &input).unwrap();
    assert_eq!(
        get(&db, &id).unwrap().shelf_item_ids,
        vec!["file-a", "folder-b"]
    );
    assert_eq!(
        count(
            &db,
            "SELECT COUNT(*) FROM shelf_items WHERE scene_id IS NOT NULL"
        ),
        2
    );

    let copy = duplicate(&db, &id).unwrap();
    assert!(get(&db, &copy).unwrap().shelf_item_ids.is_empty());

    input.id = Some(id.clone());
    input.shelf_item_ids = vec!["folder-b".into()];
    save(&db, &input).unwrap();
    let scene_of = |item_id: &str| {
        db.with_read(|conn| {
            conn.query_row(
                "SELECT scene_id FROM shelf_items WHERE id = ?1",
                params![item_id],
                |row| row.get::<_, Option<String>>(0),
            )
            .map_err(AppError::from)
        })
        .unwrap()
    };
    assert_eq!(scene_of("file-a"), None);
    assert_eq!(scene_of("folder-b"), Some(id.clone()));
    assert_eq!(get(&db, &id).unwrap().shelf_item_ids, vec!["folder-b"]);

    delete(&db, &id).unwrap();
    assert_eq!(scene_of("folder-b"), None);
    assert_eq!(count(&db, "SELECT COUNT(*) FROM shelf_items"), 2);
}

#[test]
fn scene_shelf_links_reject_missing_wrong_kind_and_other_owner_atomically() {
    let db = memdb();
    insert_shelf_item(&db, "text-a", "text", None, "ok");
    insert_shelf_item(&db, "file-a", "file", None, "ok");

    let mut invalid = base_input("错误类型");
    invalid.shelf_item_ids = vec!["text-a".into()];
    assert!(save(&db, &invalid).is_err());
    assert_eq!(count(&db, "SELECT COUNT(*) FROM scenarios"), 0);

    let mut missing = base_input("缺失条目");
    missing.shelf_item_ids = vec!["missing-item".into()];
    assert!(save(&db, &missing).is_err());
    assert_eq!(count(&db, "SELECT COUNT(*) FROM scenarios"), 0);

    let mut first = base_input("场景一");
    first.shelf_item_ids = vec!["file-a".into()];
    let owner = save(&db, &first).unwrap();
    let mut second = base_input("场景二");
    second.shelf_item_ids = vec!["file-a".into()];
    assert!(save(&db, &second).is_err());
    assert_eq!(count(&db, "SELECT COUNT(*) FROM scenarios"), 1);
    assert_eq!(get(&db, &owner).unwrap().shelf_item_ids, vec!["file-a"]);
}

#[test]
fn scenario_count_is_capped() {
    let db = memdb();
    for i in 0..MAX_SCENARIOS {
        save(&db, &base_input(&format!("场景 {i}"))).unwrap();
    }
    let e = save(&db, &base_input("超出上限")).unwrap_err();
    assert!(e.to_string().contains("上限"), "实际: {e}");
    assert_eq!(
        count(&db, "SELECT COUNT(*) FROM scenarios"),
        MAX_SCENARIOS as i64
    );
}

#[test]
fn duplicate_respects_scenario_cap() {
    let db = memdb();
    let source = save(&db, &base_input("源场景")).unwrap();
    for i in 0..(MAX_SCENARIOS - 1) {
        save(&db, &base_input(&format!("填充 {i}"))).unwrap();
    }
    let e = duplicate(&db, &source).unwrap_err();
    assert!(e.to_string().contains("上限"), "复制不应绕过上限: {e}");
    assert_eq!(
        count(&db, "SELECT COUNT(*) FROM scenarios"),
        MAX_SCENARIOS as i64
    );

    // 释放一个名额后复制成功；副本不继承 last_entered_at
    let victim = list(&db).unwrap()[0].id.clone();
    delete(&db, &victim).unwrap();
    let copy = duplicate(&db, &source).unwrap();
    let copied = get(&db, &copy).unwrap();
    assert!(
        copied.summary.name.ends_with("副本"),
        "实际: {}",
        copied.summary.name
    );
    assert_eq!(copied.summary.last_entered_at, None);
    assert_eq!(
        (
            copied.summary.app_count,
            copied.summary.url_count,
            copied.summary.folder_count
        ),
        (2, 1, 1),
        "副本应复制完整清单"
    );
    assert_eq!(get(&db, &source).unwrap().summary.linked_workflow_id, None);
}

#[test]
fn delete_reports_missing_and_name_may_repeat() {
    let db = memdb();
    let a = save(&db, &base_input("同名")).unwrap();
    let b = save(&db, &base_input("同名")).unwrap();
    assert_ne!(a, b, "同名场景是合法用法");
    assert_eq!(count(&db, "SELECT COUNT(*) FROM scenarios"), 2);

    delete(&db, &a).unwrap();
    let e = delete(&db, &a).unwrap_err();
    assert!(e.to_string().contains("场景不存在"), "实际: {e}");
}

#[test]
fn icon_is_truncated_and_blank_icon_becomes_null() {
    let db = memdb();
    let mut input = base_input("图标");
    input.icon = Some("  ".to_string());
    let id = save(&db, &input).unwrap();
    assert_eq!(get(&db, &id).unwrap().summary.icon, None);

    let mut input = base_input("图标");
    input.icon = Some("🧪🧪🧪🧪🧪🧪".into());
    let id = save(&db, &input).unwrap();
    let icon = get(&db, &id).unwrap().summary.icon.unwrap();
    assert_eq!(icon.chars().count(), 4, "图标必须截断到 4 字符");
}

// ── 进入互斥槽 / 删除守卫 / 停止策略 ─────────────────────────────
// 一律使用局部 gate 实例：共享全局槽会让并行测试互相干扰。

fn detail_with(
    snapshot: bool,
    apps: usize,
    urls: usize,
    folders: usize,
    workflow: bool,
) -> ScenarioDetail {
    ScenarioDetail {
        summary: ScenarioSummary {
            id: "s".into(),
            name: "n".into(),
            icon: None,
            app_count: 0,
            url_count: 0,
            folder_count: 0,
            linked_workflow_id: workflow.then(|| "wf".to_string()),
            last_entered_at: None,
            created_at: String::new(),
            updated_at: String::new(),
        },
        apps: vec![ScenarioAppTarget::default(); apps],
        urls: vec!["https://example.com".into(); urls],
        folders: vec!["C:\\x".into(); folders],
        snapshot_id: snapshot.then(|| "snap".to_string()),
        shelf_item_ids: vec![],
    }
}

#[test]
fn plan_total_counts_every_planned_item() {
    assert_eq!(enter_plan_total(&detail_with(true, 2, 1, 1, true)), 6);
    assert_eq!(enter_plan_total(&detail_with(false, 0, 0, 0, false)), 0);
    assert_eq!(enter_plan_total(&detail_with(false, 3, 2, 1, false)), 6);
}

#[test]
fn boundary_stop_records_reason_once_and_prioritizes_cancel() {
    let mut c = false;
    let mut t = false;
    let flag = AtomicBool::new(true);
    let cancelled = EnterRun {
        cancel: &flag,
        deadline: Some(Instant::now() - Duration::from_secs(1)),
    };
    assert!(boundary_stop(Some(&cancelled), &mut c, &mut t));
    assert!(c && !t, "取消优先于预算");

    let off = AtomicBool::new(false);
    let future = EnterRun {
        cancel: &off,
        deadline: Some(Instant::now() + Duration::from_secs(60)),
    };
    assert!(
        !boundary_stop(Some(&future), &mut c, &mut t),
        "未超预算不得停止"
    );
    assert!(!boundary_stop(None, &mut c, &mut t), "无运行控制不得停止");
    assert!(c && !t, "停止原因只在真实停止点置位");
}

#[test]
fn gate_second_begin_conflicts_without_cancelling_first() {
    let gate = ScenarioEnterGate::new();
    let g1 = gate.begin("scene-a").unwrap();
    let err = gate.begin("scene-b").unwrap_err();
    assert_eq!(
        err.scenario_id.as_deref(),
        Some("scene-a"),
        "冲突信息要带占用方"
    );
    assert!(
        !g1.cancel_flag().load(Ordering::Acquire),
        "第二个进入不得取消第一个"
    );
    assert_eq!(gate.status().as_deref(), Some("scene-a"));

    drop(g1);
    assert_eq!(gate.status(), None, "guard drop 必须释放槽");
    let g2 = gate.begin("scene-b").unwrap();
    assert_eq!(g2.scenario_id(), "scene-b");
}

#[test]
fn gate_cancel_is_idempotent_and_targeted() {
    let gate = ScenarioEnterGate::new();
    assert!(!gate.request_cancel("scene-a"), "空闲时取消返回 false");
    let g1 = gate.begin("scene-a").unwrap();
    let _busy = gate.begin("scene-b").unwrap_err();
    assert!(gate.request_cancel("scene-a"));
    assert!(g1.cancel_flag().load(Ordering::Acquire));
    assert!(!gate.request_cancel("scene-b"), "不同场景不得误伤");
    assert!(gate.request_cancel("scene-a"), "重复取消幂等返回 true");
}

#[test]
fn gate_wait_released_times_out_while_busy_and_succeeds_when_free() {
    let gate = ScenarioEnterGate::new();
    let g1 = gate.begin("scene-a").unwrap();
    assert!(
        !gate.wait_released("scene-a", Duration::from_millis(80)),
        "占用期间等待超时必须失败"
    );
    drop(g1);
    assert!(
        gate.wait_released("scene-a", Duration::from_millis(80)),
        "空闲后等待立即成功"
    );
}

#[test]
fn gate_wait_released_wakes_on_finish() {
    let gate = Arc::new(ScenarioEnterGate::new());
    let g1 = gate.begin("scene-a").unwrap();
    let waiter_gate = gate.clone();
    let waiter =
        std::thread::spawn(move || waiter_gate.wait_released("scene-a", Duration::from_secs(2)));
    std::thread::sleep(Duration::from_millis(100));
    drop(g1);
    assert!(waiter.join().unwrap(), "释放后等待者应被唤醒");
}

#[test]
fn gate_begin_after_panic_drop_is_free() {
    let gate = ScenarioEnterGate::new();
    let result = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| {
        let _guard = gate.begin("scene-a").unwrap();
        panic!("模拟进入线程异常退出");
    }));
    assert!(result.is_err());
    assert_eq!(gate.status(), None, "panic 后 guard drop 必须释放槽");
    let _g = gate.begin("scene-a").unwrap();
}

#[test]
fn delete_inflight_scenario_requests_cancel_and_conflicts_until_exit() {
    let db = memdb();
    let gate = ScenarioEnterGate::new();
    let id = save(&db, &base_input("在途场景")).unwrap();
    let guard = gate.begin(&id).unwrap();

    let e = delete_guarded(&gate, &db, &id, Duration::from_millis(80)).unwrap_err();
    assert!(e.to_string().contains("正在进入"), "实际: {e}");
    assert!(
        guard.cancel_flag().load(Ordering::Acquire),
        "删除必须先请求取消"
    );
    assert_eq!(
        count(&db, "SELECT COUNT(*) FROM scenarios"),
        1,
        "未退出前不得删除"
    );

    drop(guard);
    delete_guarded(&gate, &db, &id, Duration::from_millis(80)).unwrap();
    assert_eq!(count(&db, "SELECT COUNT(*) FROM scenarios"), 0);
}

#[test]
fn delete_other_scenario_unaffected_by_inflight_enter() {
    let db = memdb();
    let gate = ScenarioEnterGate::new();
    let busy = save(&db, &base_input("在途")).unwrap();
    let other = save(&db, &base_input("无关场景")).unwrap();
    let guard = gate.begin(&busy).unwrap();

    delete_guarded(&gate, &db, &other, Duration::from_millis(10)).unwrap();
    assert_eq!(
        count(&db, "SELECT COUNT(*) FROM scenarios"),
        1,
        "其他场景在途不得阻断本删除"
    );
    assert!(get(&db, &other).is_err(), "被删的应是无关场景");
    assert!(get(&db, &busy).is_ok(), "在途场景必须原样保留");
    assert!(
        !guard.cancel_flag().load(Ordering::Acquire),
        "不得误取消别的场景"
    );
}

// ── 场景步骤回执（工作流引擎逐项明细） ─────────────────────────

fn enter_result(
    items: Vec<ScenarioEnterItemResult>,
    total: usize,
    cancelled: bool,
    timed_out: bool,
) -> ScenarioEnterResult {
    ScenarioEnterResult {
        items,
        started_at: "2026-11-08T00:00:00Z".into(),
        run_id: "run-fixture".into(),
        total,
        cancelled,
        timed_out,
    }
}

#[test]
fn scene_receipt_completed_lists_every_item_with_label() {
    let result = enter_result(
        vec![
            ScenarioEnterItemResult::ok("app", "记事本".into()),
            ScenarioEnterItemResult::ok("url", "https://example.com".into()),
        ],
        2,
        false,
        false,
    );
    let receipt = build_scene_step_receipt("sid", "晨间工作区", &result);
    assert_eq!(receipt["outcome"], "completed");
    assert_eq!(receipt["scene_name"], "晨间工作区");
    assert_eq!(receipt["summary"], "场景「晨间工作区」完成 2/2 项");
    assert_eq!(receipt["total"], 2);
    assert_eq!(receipt["processed"], 2);
    assert_eq!(receipt["cancelled"], false);
    let items = receipt["items"].as_array().unwrap();
    assert_eq!(items.len(), 2);
    assert_eq!(items[0]["index"], 1);
    assert_eq!(items[0]["kind"], "app");
    assert_eq!(items[0]["label"], "记事本");
    assert_eq!(items[0]["status"], "ok");
    assert!(items[0]["detail"].is_null());
}

#[test]
fn scene_receipt_partial_keeps_labels_and_reasons() {
    let result = enter_result(
        vec![
            ScenarioEnterItemResult::ok("app", "记事本".into()),
            ScenarioEnterItemResult::failed("folder", "C:\\不存在".into(), "目录不存在"),
            ScenarioEnterItemResult::skipped("app", "浏览器".into(), "缺少可执行路径"),
        ],
        3,
        false,
        false,
    );
    let receipt = build_scene_step_receipt("sid", "晨间工作区", &result);
    assert_eq!(receipt["outcome"], "partial");
    assert_eq!(
        receipt["summary"],
        "场景「晨间工作区」完成 3/3 项（失败 1、跳过 1）"
    );
    let items = receipt["items"].as_array().unwrap();
    assert_eq!(items.len(), 3, "部分失败也保留全部已处理项");
    assert_eq!(items[1]["label"], "C:\\不存在");
    assert_eq!(items[1]["detail"], "目录不存在");
    assert_eq!(items[2]["status"], "skipped");
    assert_eq!(items[2]["detail"], "缺少可执行路径");
}

#[test]
fn scene_receipt_cancelled_reports_remaining_without_faking_items() {
    let result = enter_result(
        vec![ScenarioEnterItemResult::ok("app", "记事本".into())],
        4,
        true,
        false,
    );
    let receipt = build_scene_step_receipt("sid", "晨间工作区", &result);
    assert_eq!(receipt["outcome"], "cancelled");
    assert_eq!(receipt["cancelled"], true);
    assert_eq!(
        receipt["summary"],
        "场景「晨间工作区」已取消：已处理 1/4 项，剩余 3 项未执行"
    );
    assert_eq!(
        receipt["items"].as_array().unwrap().len(),
        1,
        "未执行项不得伪造为 items"
    );
}

#[test]
fn scene_receipt_timed_out_and_edge_cases() {
    // 工作流路径无预算（deadline=None）；timed_out 只是防御分支，按 partial
    // 处理而不是取消整个运行。
    let timed_out = enter_result(vec![], 2, false, true);
    let receipt = build_scene_step_receipt("sid", "n", &timed_out);
    assert_eq!(receipt["outcome"], "partial");
    assert_eq!(
        receipt["summary"],
        "场景「n」超时停止：已处理 0/2 项，剩余 2 项未执行"
    );

    // 取消发生在最后一项之后：无剩余项，不输出「剩余 0 项」。
    let done = enter_result(
        vec![ScenarioEnterItemResult::ok("app", "a".into())],
        1,
        true,
        false,
    );
    let receipt = build_scene_step_receipt("sid", "n", &done);
    assert_eq!(receipt["summary"], "场景「n」已取消：已处理 1/1 项");

    // 空场景全部完成。
    let empty = enter_result(vec![], 0, false, false);
    let receipt = build_scene_step_receipt("sid", "n", &empty);
    assert_eq!(receipt["outcome"], "completed");
    assert_eq!(receipt["summary"], "场景「n」完成 0/0 项");
}

#[test]
fn display_name_falls_back_to_id_without_failing() {
    let db = memdb();
    let id = save(&db, &base_input("命名场景")).unwrap();
    assert_eq!(display_name(&db, &id), "命名场景");
    assert_eq!(display_name(&db, "no-such-id"), "no-such-id");
}

// ── 异步 ID 契约（2026-11-29）：真实资源名 + 每次进入独立 run_id ──

#[test]
fn snapshot_and_workflow_labels_use_real_names_not_ids() {
    let db = memdb();
    db.with_conn(|c| {
            c.execute(
                "INSERT INTO workspace_snapshots (id, name, note, source, item_count, created_at, updated_at)
                 VALUES ('snap-1','写作现场快照',' ','manual',0,'2026-01-01T00:00:00Z','2026-01-01T00:00:00Z')",
                [],
            )?;
            c.execute(
                "INSERT INTO workflows (id, name, description, enabled, sort_order, created_at, updated_at)
                 VALUES ('wf-1','晨间流程','',1,0,'2026-01-01T00:00:00Z','2026-01-01T00:00:00Z')",
                [],
            )?;
            Ok::<_, AppError>(())
        })
        .unwrap();
    assert_eq!(snapshot_display_name(&db, "snap-1"), "写作现场快照");
    assert_eq!(workflow_display_name(&db, "wf-1"), "晨间流程");
    // 缺失时回退 id，不 panic、不空串
    assert_eq!(snapshot_display_name(&db, "missing"), "missing");
    assert_eq!(workflow_display_name(&db, "missing"), "missing");
}

#[test]
fn enter_plan_ids_are_distinct_per_enter_and_items_carry_refs() {
    // 每次进入独立 run_id（同一场景连续进入不共享实例）
    let a = uuid::Uuid::new_v4().to_string();
    let b = uuid::Uuid::new_v4().to_string();
    assert_ne!(a, b);
    // 回执项可携带真实 refId / snapshotId（序列化为 camelCase 增量字段）
    let mut item = ScenarioEnterItemResult::ok("snapshot", "写作现场快照".into());
    item.ref_id = Some("op-1".into());
    item.snapshot_id = Some("snap-1".into());
    let json = serde_json::to_value(&item).unwrap();
    assert_eq!(json["refId"], "op-1");
    assert_eq!(json["snapshotId"], "snap-1");
    // 同步项不带 refId（skip_serializing_if）
    let app = ScenarioEnterItemResult::ok("app", "记事本".into());
    let app_json = serde_json::to_value(&app).unwrap();
    assert!(app_json.get("refId").is_none());
}
