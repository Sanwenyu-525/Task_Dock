//! 项目创建单元测试分片 02/02。

use super::*;

#[test]
fn retry_after_lost_response_recovers_result_and_keeps_directory() {
    let db = Db::open_in_memory().unwrap();
    let parent = temp_dir("retry-lost");
    let target = parent.join("proj");
    let mut input = request("丢响应项目", "req-lost-response");
    input.root_path = Some(target.to_string_lossy().to_string());
    input.directory_mode = DirectoryMode::CreateNew;
    let first = create(&db, input.clone()).unwrap();
    // 模拟「事务已提交，但进程在出清日志前崩溃」。
    journal_add(
        &db,
        &test_entry(target.to_string_lossy().as_ref(), JOURNAL_CREATED),
    )
    .unwrap();
    let retried = create(&db, input).unwrap();
    assert!(!retried.created);
    assert_eq!(retried.project.id, first.project.id);
    assert!(target.is_dir(), "已提交项目的目录不能被恢复删除");
    assert_eq!(recover_pending(&db).unwrap(), 0);
    assert!(target.is_dir());
    assert!(journal(&db).is_empty(), "已提交项目只出清日志");
    let _ = std::fs::remove_dir_all(&parent);
}

#[test]
fn legacy_event_without_digest_v2_still_replays() {
    let db = Db::open_in_memory().unwrap();
    let first = create(&db, request("旧事件项目", "req-legacy")).unwrap();
    // 人工降级事件：去掉 requestDigestV2，模拟旧版本写入的 project_created。
    let payload: String = db
        .with_read(|conn| {
            Ok(conn.query_row(
                "SELECT payload_json FROM project_events
                 WHERE kind = 'project_created' AND project_id = ?1",
                params![first.project.id],
                |r| r.get(0),
            )?)
        })
        .unwrap();
    let mut value: serde_json::Value = serde_json::from_str(&payload).unwrap();
    value.as_object_mut().unwrap().remove("requestDigestV2");
    db.with_transaction(|conn| {
        conn.execute(
            "UPDATE project_events SET payload_json = ?1
             WHERE kind = 'project_created' AND project_id = ?2",
            params![value.to_string(), first.project.id],
        )?;
        Ok::<_, AppError>(())
    })
    .unwrap();
    // 旧摘要命中 → 同一请求。
    let replay = create(&db, request("旧事件项目", "req-legacy")).unwrap();
    assert!(!replay.created);
    assert_eq!(replay.project.id, first.project.id);
    // 参数变化后旧摘要不同 → 必须冲突，不能因为「没有 V2」就一律放行。
    let conflict = create(&db, request("改过的名字", "req-legacy")).unwrap_err();
    assert!(matches!(conflict, AppError::Conflict(_)), "{conflict:?}");
}

#[test]
fn replay_does_not_switch_back_active_plan() {
    let db = Db::open_in_memory().unwrap();
    let first = create(&db, request("多计划项目", "req-plan-switch")).unwrap();
    let second_plan = crate::project_hub::service::create_project_plan(
        &db,
        crate::project_hub::service::CreatePlanInput {
            project_id: first.project.id.clone(),
            // 计划名跟随项目名，不支持单独命名（与 create_project_plan 的约束一致）。
            name: None,
            description: Some("第二方案".into()),
            target_date: None,
            status: Some("planning".into()),
            template_id: None,
            make_active: false,
        },
    )
    .unwrap();
    crate::project_hub::service::activate_plan(&db, &second_plan).unwrap();
    let replay = create(&db, request("多计划项目", "req-plan-switch")).unwrap();
    assert!(!replay.created);
    assert_eq!(
        replay.active_plan.id, second_plan,
        "重放只能读取当前 active 计划，不能切回创建时的计划"
    );
    let stored: String = db
        .with_read(|conn| {
            Ok(conn.query_row(
                "SELECT active_plan_id FROM workspace_projects WHERE id = ?1",
                params![first.project.id],
                |r| r.get(0),
            )?)
        })
        .unwrap();
    assert_eq!(stored, second_plan);
}

// ── 并发 ────────────────────────────────────────────────────────

#[test]
fn concurrent_same_request_id_creates_exactly_one_project() {
    let db = std::sync::Arc::new(Db::open_in_memory().unwrap());
    let input = request("并发项目", "req-concurrent");
    let handles: Vec<_> = (0..2)
        .map(|_| {
            let db = db.clone();
            let input = input.clone();
            std::thread::spawn(move || {
                create(&db, input)
                    .map(|result| (result.created, result.project.id))
                    .map_err(|error| error.to_string())
            })
        })
        .collect();
    let results: Vec<Result<(bool, String), String>> = handles
        .into_iter()
        .map(|handle| handle.join().unwrap())
        .collect();
    let winners = results
        .iter()
        .filter(|result| matches!(result, Ok((created, _)) if *created))
        .count();
    assert_eq!(winners, 1, "同一请求 ID 只能有一个创建者: {results:?}");
    let ids: HashSet<String> = results
        .iter()
        .filter_map(|result| result.as_ref().ok().map(|(_, id)| id.clone()))
        .collect();
    assert_eq!(ids.len(), 1, "两个响应必须指向同一个项目: {results:?}");
    let count: i64 = db
        .with_read(|conn| {
            conn.query_row("SELECT COUNT(*) FROM workspace_projects", [], |r| r.get(0))
                .map_err(AppError::from)
        })
        .unwrap();
    assert_eq!(count, 1);
}

#[test]
fn concurrent_create_new_never_duplicates_project_or_directory() {
    let db = std::sync::Arc::new(Db::open_in_memory().unwrap());
    let parent = temp_dir("concurrent-create-new");
    let target = parent.join("proj");
    let mut input = request("并发新目录", "req-concurrent-create-new");
    input.root_path = Some(target.to_string_lossy().to_string());
    input.directory_mode = DirectoryMode::CreateNew;
    let handles: Vec<_> = (0..2)
        .map(|_| {
            let db = db.clone();
            let input = input.clone();
            std::thread::spawn(move || {
                create(&db, input)
                    .map(|result| (result.created, result.project.id))
                    .map_err(|error| error.to_string())
            })
        })
        .collect();
    let results: Vec<Result<(bool, String), String>> = handles
        .into_iter()
        .map(|handle| handle.join().unwrap())
        .collect();
    // 目录只有一个赢家：另一个要么幂等命中，要么明确 Conflict；绝不出现两条项目记录。
    assert!(
        results.iter().any(|result| result.is_ok()),
        "至少有一个请求成功: {results:?}"
    );
    let count: i64 = db
        .with_read(|conn| {
            conn.query_row("SELECT COUNT(*) FROM workspace_projects", [], |r| r.get(0))
                .map_err(AppError::from)
        })
        .unwrap();
    assert_eq!(count, 1, "并发不得创建两条项目记录: {results:?}");
    assert!(target.is_dir(), "赢家的目录必须保留");
    assert!(journal(&db).is_empty(), "输家不得留下恢复日志");
    let _ = std::fs::remove_dir_all(&parent);
}

// ── 恢复日志：并发协调与故障注入 ────────────────────────────────

#[test]
fn recover_pending_skips_operation_still_in_flight() {
    let db = Db::open_in_memory().unwrap();
    let parent = temp_dir("journal-race");
    let target = parent.join("proj");
    let op_id = uuid::Uuid::new_v4().to_string();
    // 时刻 1：创建线程已写日志（pending），尚未建目录。
    let active = ActiveOp::begin(&op_id);
    journal_add(
        &db,
        &JournalEntry {
            op_id: op_id.clone(),
            path: target.to_string_lossy().to_string(),
            state: JOURNAL_PENDING.to_string(),
            pid: std::process::id(),
            lease_until_ms: now_ms() + JOURNAL_LEASE_MS,
            client_request_id: "req-race".into(),
            created_at: now_iso(),
        },
    )
    .unwrap();
    // 时刻 2：恢复线程运行。旧实现会把这条日志当成「目录不存在」清掉，
    // 于是时刻 3 崩溃后目录再也没人认领。
    assert_eq!(recover_pending(&db).unwrap(), 0);
    assert_eq!(journal(&db).len(), 1, "在途操作的日志不能被清理");
    // 时刻 3：创建线程建目录后崩溃。
    std::fs::create_dir(&target).unwrap();
    drop(active);
    // 重启后的恢复：这次可以安全回收。
    assert_eq!(recover_pending(&db).unwrap(), 1);
    assert!(!target.exists());
    assert!(journal(&db).is_empty());
    let _ = std::fs::remove_dir_all(&parent);
}

#[test]
fn journal_prune_keeps_entries_added_during_recovery() {
    let db = Db::open_in_memory().unwrap();
    let stale = test_entry("D:\\work\\a", JOURNAL_CREATED);
    journal_add(&db, &stale).unwrap();
    // 恢复开始时读到的快照。
    let snapshot = journal(&db);
    let disposed = vec![JournalKey::of(&snapshot[0])];
    // 恢复做磁盘核对期间，另一个创建操作追加了条目。
    let fresh = test_entry("D:\\work\\b", JOURNAL_PENDING);
    journal_add(&db, &fresh).unwrap();
    journal_prune(&db, &disposed).unwrap();
    let left = journal(&db);
    assert_eq!(left.len(), 1, "并发新增的条目不能被旧快照覆盖");
    assert_eq!(left[0].op_id, fresh.op_id);
}

#[test]
fn journal_entries_are_removed_by_operation_identity() {
    let db = Db::open_in_memory().unwrap();
    let first = test_entry("D:\\work\\same", JOURNAL_CREATED);
    let second = test_entry("D:\\work\\other", JOURNAL_CREATED);
    journal_add(&db, &first).unwrap();
    journal_add(&db, &second).unwrap();
    assert_eq!(journal(&db).len(), 2);
    journal_remove_op(&db, &first.op_id).unwrap();
    let left = journal(&db);
    assert_eq!(left.len(), 1);
    assert_eq!(left[0].op_id, second.op_id, "不同操作的条目互不覆盖");
}

#[test]
fn recover_drops_pending_entry_whose_directory_never_existed() {
    let db = Db::open_in_memory().unwrap();
    let parent = temp_dir("pending-missing");
    let never = parent.join("never-created");
    journal_add(
        &db,
        &test_entry(never.to_string_lossy().as_ref(), JOURNAL_PENDING),
    )
    .unwrap();
    assert_eq!(recover_pending(&db).unwrap(), 0);
    assert!(!never.exists(), "恢复不得创建目录");
    assert!(journal(&db).is_empty(), "无目录可清理时只丢弃条目");
    let _ = std::fs::remove_dir_all(&parent);
}

#[test]
fn recover_never_deletes_non_empty_directory() {
    let db = Db::open_in_memory().unwrap();
    let dir = temp_dir("recover-nonempty");
    std::fs::write(dir.join("user.txt"), b"data").unwrap();
    journal_add(
        &db,
        &test_entry(dir.to_string_lossy().as_ref(), JOURNAL_CREATED),
    )
    .unwrap();
    assert_eq!(recover_pending(&db).unwrap(), 0);
    assert!(dir.join("user.txt").exists(), "非空目录永不删除");
    assert!(journal(&db).is_empty(), "非空目录不再反复核对");
    let _ = std::fs::remove_dir_all(&dir);
}

#[test]
fn recover_respects_other_process_lease() {
    let db = Db::open_in_memory().unwrap();
    let parent = temp_dir("lease");
    let target = parent.join("proj");
    std::fs::create_dir(&target).unwrap();
    // 另一个进程刚写下的条目：租约内不得回收。
    let mut foreign = test_entry(target.to_string_lossy().as_ref(), JOURNAL_CREATED);
    foreign.pid = std::process::id().wrapping_add(1);
    foreign.lease_until_ms = now_ms() + JOURNAL_LEASE_MS;
    journal_add(&db, &foreign).unwrap();
    assert_eq!(recover_pending(&db).unwrap(), 0, "其他进程租约内不回收");
    assert!(target.is_dir());
    assert_eq!(journal(&db).len(), 1);
    // 租约到期：可以安全回收。
    let mut expired = foreign.clone();
    expired.lease_until_ms = now_ms() - 1;
    db.with_transaction(|conn| journal_write(conn, &[expired]))
        .unwrap();
    assert_eq!(recover_pending(&db).unwrap(), 1);
    assert!(!target.exists());
    let _ = std::fs::remove_dir_all(&parent);
}

#[test]
fn corrupt_journal_blocks_create_new_instead_of_losing_recovery_trail() {
    let db = Db::open_in_memory().unwrap();
    db.with_transaction(|conn| {
        conn.execute(
            "INSERT INTO application_settings (key, value, updated_at) VALUES (?1, ?2, ?3)",
            params![JOURNAL_KEY, "{not-json", now_iso()],
        )?;
        Ok::<_, AppError>(())
    })
    .unwrap();
    let parent = temp_dir("corrupt-journal");
    let target = parent.join("proj");
    let mut input = request("损坏日志", "req-corrupt");
    input.root_path = Some(target.to_string_lossy().to_string());
    input.directory_mode = DirectoryMode::CreateNew;
    let error = create(&db, input).unwrap_err();
    assert!(matches!(error, AppError::Unavailable(_)), "{error:?}");
    assert!(!target.exists(), "日志不可写时不能建目录");
    let _ = std::fs::remove_dir_all(&parent);
}

// ── 路径安全 ────────────────────────────────────────────────────

#[test]
fn path_policy_rejects_unc_relative_and_verbatim_paths() {
    let db = Db::open_in_memory().unwrap();
    for (index, raw) in [
        r"\\server\share\proj",
        r"\\?\C:\proj",
        r"relative\dir",
        r"C:proj",
    ]
    .iter()
    .enumerate()
    {
        let mut input = request("路径项目", &format!("req-path-{index}"));
        input.root_path = Some(raw.to_string());
        input.directory_mode = DirectoryMode::AttachExisting;
        let error = create(&db, input).unwrap_err();
        assert!(
            matches!(error, AppError::Validation(_)),
            "{raw} 应被拒绝，实际: {error:?}"
        );
    }
}

#[test]
fn path_comparison_normalizes_case_and_separators() {
    #[cfg(windows)]
    {
        assert!(same_path(r"D:\Work\Proj", r"d:/work/proj/"));
        assert!(same_path(r"D:\Work\Proj", r"D:\Work\Proj\"));
        assert!(!same_path(r"D:\Work", r"D:\Work2"));
        assert!(!same_path(r"D:\Work\Proj", r"D:\Work\Proj2"));
    }
    // 空路径永远不等于任何路径（避免「未设置目录」误判为同一位置）。
    assert!(!same_path("", r"D:\Work"));
    assert!(same_path("/var/work", "/var/work"));
}

#[test]
fn attach_existing_never_creates_directory() {
    let db = Db::open_in_memory().unwrap();
    let dir = temp_dir("attach-no-create");
    let missing = dir.join("absent");
    let mut input = request("离线关联", "req-attach-no-create");
    input.root_path = Some(missing.to_string_lossy().to_string());
    input.directory_mode = DirectoryMode::AttachExisting;
    let created = create(&db, input).unwrap();
    assert_eq!(created.provisioning_status, "attached_offline");
    assert!(!missing.exists(), "attach_existing 不得创建目录");
    assert!(journal(&db).is_empty());
    let _ = std::fs::remove_dir_all(&dir);
}

#[test]
fn create_new_writes_project_plan_and_task_graph_with_clean_foreign_keys() {
    let db = Db::open_in_memory().unwrap();
    let parent = temp_dir("integrity");
    let target = parent.join("proj");
    let mut input = request("完整性项目", "req-integrity");
    input.root_path = Some(target.to_string_lossy().to_string());
    input.directory_mode = DirectoryMode::CreateNew;
    input.draft.phases = vec![CreatePhaseInput {
        name: "阶段一".into(),
        description: String::new(),
        target_date: None,
        start_date: None,
        milestones: vec![],
    }];
    input.draft.features = vec![CreateFeatureInput {
        title: "功能一".into(),
        acceptance: "验收".into(),
        priority: None,
        phase_index: Some(0),
    }];
    input.draft.tasks = vec![CreateTaskInput {
        title: "任务一".into(),
        description: String::new(),
        phase_index: Some(0),
        due_at: None,
        priority: None,
    }];
    let created = create(&db, input).unwrap();

    let (fk_violations, task_project, task_phase, feature_phase, active) = db
        .with_read(|conn| {
            let fk: i64 =
                conn.query_row("SELECT COUNT(*) FROM pragma_foreign_key_check", [], |r| {
                    r.get(0)
                })?;
            let task_project: String = conn.query_row(
                "SELECT project_id FROM task_plan_links WHERE task_id =
                   (SELECT id FROM tasks WHERE title = '任务一')",
                [],
                |r| r.get(0),
            )?;
            let task_phase: String = conn.query_row(
                "SELECT phase_id FROM task_plan_links WHERE task_id =
                   (SELECT id FROM tasks WHERE title = '任务一')",
                [],
                |r| r.get(0),
            )?;
            let feature_phase: String = conn.query_row(
                "SELECT milestone_id FROM planning_features WHERE title = '功能一'",
                [],
                |r| r.get(0),
            )?;
            let active: String = conn.query_row(
                "SELECT active_plan_id FROM workspace_projects WHERE id = ?1",
                params![created.project.id],
                |r| r.get(0),
            )?;
            Ok((fk, task_project, task_phase, feature_phase, active))
        })
        .unwrap();
    assert_eq!(fk_violations, 0, "创建后不得有外键违规");
    assert_eq!(task_project, created.project.id, "任务归属项目根");
    assert!(!task_phase.is_empty(), "任务必须归属阶段");
    assert_eq!(feature_phase, task_phase, "功能与任务指向同一阶段");
    assert_eq!(
        active, created.active_plan.id,
        "active_plan_id 指向初始计划"
    );
    assert!(target.is_dir());
    let _ = std::fs::remove_dir_all(&parent);
}

#[test]
fn create_new_rejects_file_target_and_missing_parent() {
    let db = Db::open_in_memory().unwrap();
    let parent = temp_dir("create-new-guards");
    let file = parent.join("note.txt");
    std::fs::write(&file, b"x").unwrap();
    let mut by_file = request("文件目标", "req-create-new-file");
    by_file.root_path = Some(file.to_string_lossy().to_string());
    by_file.directory_mode = DirectoryMode::CreateNew;
    assert!(matches!(
        create(&db, by_file).unwrap_err(),
        AppError::Conflict(_)
    ));
    assert_eq!(std::fs::read(&file).unwrap(), b"x", "原有文件不得被改动");

    let mut missing_parent = request("缺失父目录", "req-create-new-parent");
    missing_parent.root_path = Some(
        parent
            .join("nope")
            .join("proj")
            .to_string_lossy()
            .to_string(),
    );
    missing_parent.directory_mode = DirectoryMode::CreateNew;
    let error = create(&db, missing_parent).unwrap_err();
    assert!(matches!(error, AppError::Validation(_)), "{error:?}");
    assert!(journal(&db).is_empty());
    let _ = std::fs::remove_dir_all(&parent);
}
