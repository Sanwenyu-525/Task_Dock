use super::*;
use crate::agent_access::{ActorKind, Identity, Source};
use std::sync::{Arc, Mutex};

fn principal() -> Principal {
    Principal {
        identity: Identity::RegisteredAgent,
        agent_row_id: None,
        agent_id: "codex".to_string(),
        actor_kind: ActorKind::Agent,
        source: Source::Mcp,
        session_key: "test-session".to_string(),
        read_only: false,
        import: None,
    }
}

fn input(action: &str, kind: &str) -> OperationInput<'static> {
    OperationInput {
        action: Box::leak(action.to_string().into_boxed_str()),
        resource_kind: Box::leak(kind.to_string().into_boxed_str()),
        resource_id: "",
        project_id: "",
        request_id: "",
        detail: "",
    }
}

/// 租约调度表是进程级共享状态：涉及它的用例必须串行，避免互相续租。
fn lease_test_lock() -> &'static std::sync::Mutex<()> {
    static LOCK: std::sync::OnceLock<std::sync::Mutex<()>> = std::sync::OnceLock::new();
    LOCK.get_or_init(|| std::sync::Mutex::new(()))
}

/// 直接登记到共享调度表（不启动后台线程，`tick_leases` 可确定性调用）。
fn track_for_test(id: &str) {
    let mut jobs = super::tracked().lock().unwrap();
    jobs.insert(id.to_string(), super::LeaseEntry { errors: 0 });
}

#[test]
fn start_creates_running_operation_with_lease() {
    let db = Db::open_in_memory().unwrap();
    let op = start(&db, &principal(), &input("task.create", "task")).unwrap();
    assert_eq!(op.status, OperationStatus::Running);
    assert_eq!(op.phase, OperationPhase::Started);
    assert_eq!(op.interface, "mcp");
    assert_eq!(op.actor_kind, "agent");
    assert!(op.lease_expires_at.is_some());
    let loaded = get(&db, &op.id).unwrap().unwrap();
    assert_eq!(loaded.id, op.id);
}

#[test]
fn complete_tx_binds_real_target_and_revision() {
    let db = Db::open_in_memory().unwrap();
    let op = start(&db, &principal(), &input("feature.create", "feature")).unwrap();
    let done = db
        .with_transaction(|conn| {
            complete_tx(
                conn,
                &op.id,
                &OperationResult::new()
                    .resource("feature", "feat-1")
                    .revision(Some(3))
                    .detail("created"),
            )
        })
        .unwrap()
        .expect("操作应存在");
    assert_eq!(done.status, OperationStatus::Committed);
    assert_eq!(done.phase, OperationPhase::Done);
    assert_eq!(done.resource_id, "feat-1");
    assert_eq!(done.revision, Some(3));
    assert!(done.finished_at.is_some());
    assert!(done.lease_expires_at.is_none());
}

#[test]
fn rolled_back_transaction_keeps_operation_running() {
    let db = Db::open_in_memory().unwrap();
    let op = start(&db, &principal(), &input("task.update", "task")).unwrap();
    let result: AppResult<()> = db.with_transaction(|conn| {
        complete_tx(conn, &op.id, &OperationResult::new().resource("task", "t1"))?;
        // 模拟业务写入失败：整个事务回滚，操作状态也不得提交。
        Err(AppError::Validation("业务校验失败".into()))
    });
    assert!(result.is_err());
    let loaded = get(&db, &op.id).unwrap().unwrap();
    assert_eq!(loaded.status, OperationStatus::Running);
    assert_eq!(loaded.resource_id, "");
}

#[test]
fn conflict_error_maps_to_conflict_status() {
    let db = Db::open_in_memory().unwrap();
    let op = start(&db, &principal(), &input("task.update", "task")).unwrap();
    let failed = fail(&db, &op.id, &AppError::Conflict("版本冲突".into()))
        .unwrap()
        .unwrap();
    assert_eq!(failed.status, OperationStatus::Conflict);
    assert_eq!(failed.error_code, "CONFLICT");
    assert!(failed.finished_at.is_some());
}

#[test]
fn stale_lease_marks_interrupted_but_fresh_stays_running() {
    let db = Db::open_in_memory().unwrap();
    let stale = start(&db, &principal(), &input("task.update", "task")).unwrap();
    let fresh = start(&db, &principal(), &input("task.update", "task")).unwrap();
    let past = (chrono::Utc::now() - chrono::Duration::seconds(5)).to_rfc3339();
    db.with_conn(|conn| {
        conn.execute(
            "UPDATE agent_operations SET lease_expires_at = ?2 WHERE id = ?1",
            rusqlite::params![stale.id, past],
        )
        .map_err(AppError::from)
    })
    .unwrap();
    let affected = interrupt_stale(&db).unwrap();
    assert_eq!(affected, 1);
    assert_eq!(
        get(&db, &stale.id).unwrap().unwrap().status,
        OperationStatus::Interrupted
    );
    assert_eq!(
        get(&db, &fresh.id).unwrap().unwrap().status,
        OperationStatus::Running
    );
}

#[test]
fn heartbeat_extends_lease_before_expiry() {
    let db = Db::open_in_memory().unwrap();
    let op = start(&db, &principal(), &input("import.scan", "import")).unwrap();
    let past = (chrono::Utc::now() - chrono::Duration::seconds(5)).to_rfc3339();
    db.with_conn(|conn| {
        conn.execute(
            "UPDATE agent_operations SET lease_expires_at = ?2 WHERE id = ?1",
            rusqlite::params![op.id, past],
        )
        .map_err(AppError::from)
    })
    .unwrap();
    assert!(heartbeat(&db, &op.id));
    assert_eq!(interrupt_stale(&db).unwrap(), 0);
}

#[test]
fn terminal_operation_is_not_reopened() {
    let db = Db::open_in_memory().unwrap();
    let op = start(&db, &principal(), &input("task.create", "task")).unwrap();
    fail(&db, &op.id, &AppError::Validation("参数错误".into())).unwrap();
    // 迟到的 completed 不得把 failed 改写为成功。
    let late = complete(&db, &op.id, &OperationResult::new().resource("task", "t1")).unwrap();
    assert!(late.is_none());
    assert_eq!(
        get(&db, &op.id).unwrap().unwrap().status,
        OperationStatus::Failed
    );
}

#[test]
fn active_and_history_queries_are_filtered() {
    let db = Db::open_in_memory().unwrap();
    let a = start(&db, &principal(), &input("task.create", "task")).unwrap();
    let b = start(&db, &principal(), &input("note.update", "note")).unwrap();
    complete(&db, &b.id, &OperationResult::new().resource("note", "n1")).unwrap();
    let active = active(&db, &ActiveFilter::default()).unwrap();
    assert_eq!(active.len(), 1);
    assert_eq!(active[0].id, a.id);
    let (history, page) = list(
        &db,
        &OperationQuery {
            resource_kind: Some("note".into()),
            ..Default::default()
        },
    )
    .unwrap();
    assert_eq!(history.len(), 1);
    assert_eq!(page.total, 1);
}

#[test]
fn same_resource_supports_multiple_agents() {
    let db = Db::open_in_memory().unwrap();
    let a = start(&db, &principal(), &input("task.update", "task")).unwrap();
    let mut other = principal();
    other.agent_id = "claude".into();
    let b = start(&db, &other, &input("task.update", "task")).unwrap();
    update_target(&db, &a.id, &OperationTarget::resource("task", "t-9")).unwrap();
    update_target(&db, &b.id, &OperationTarget::resource("task", "t-9")).unwrap();
    let ops = active(
        &db,
        &ActiveFilter {
            resource_kind: Some("task".into()),
            resource_id: Some("t-9".into()),
            ..Default::default()
        },
    )
    .unwrap();
    assert_eq!(ops.len(), 2);
    assert_ne!(ops[0].agent_id, ops[1].agent_id);
}

#[test]
fn cursor_sync_returns_each_change_once() {
    let db = Db::open_in_memory().unwrap();
    let first = start(&db, &principal(), &input("task.create", "task")).unwrap();
    let sync1 = sync_since(&db, None, 10).unwrap();
    assert_eq!(sync1.operations.len(), 1);
    let cursor = sync1.cursor.clone().unwrap();
    let second = start(&db, &principal(), &input("note.create", "note")).unwrap();
    let sync2 = sync_since(&db, Some(&cursor), 10).unwrap();
    assert_eq!(sync2.operations.len(), 1);
    assert_eq!(sync2.operations[0].id, second.id);
    let sync3 = sync_since(&db, sync2.cursor.as_ref(), 10).unwrap();
    assert!(sync3.operations.is_empty());
    assert_eq!(sync3.cursor.as_ref().unwrap().id, second.id);
    assert_ne!(first.id, second.id);
}

#[test]
fn prune_keeps_running_and_recent_terminal() {
    let db = Db::open_in_memory().unwrap();
    let running = start(&db, &principal(), &input("task.update", "task")).unwrap();
    let done = start(&db, &principal(), &input("task.update", "task")).unwrap();
    complete(&db, &done.id, &OperationResult::new()).unwrap();
    let old = (chrono::Utc::now() - chrono::Duration::days(60)).to_rfc3339();
    db.with_conn(|conn| {
        conn.execute(
            "UPDATE agent_operations SET updated_at = ?2 WHERE id = ?1",
            rusqlite::params![done.id, old],
        )
        .map_err(AppError::from)
    })
    .unwrap();
    assert_eq!(prune(&db, RETENTION_DAYS).unwrap(), 1);
    assert!(get(&db, &done.id).unwrap().is_none());
    assert!(get(&db, &running.id).unwrap().is_some());
}

#[test]
fn emission_happens_for_transitions_and_can_be_filtered_by_action() {
    let db = Db::open_in_memory().unwrap();
    let seen: Arc<Mutex<Vec<String>>> = Arc::new(Mutex::new(Vec::new()));
    let sink = seen.clone();
    set_emitter(Arc::new(move |op: AgentOperation| {
        sink.lock()
            .unwrap()
            .push(format!("{}|{}", op.action, op.status.as_str()));
    }));
    let mut input = input("test.emit.transition", "task");
    input.request_id = "req-emit";
    let op = start(&db, &principal(), &input).unwrap();
    complete(&db, &op.id, &OperationResult::new().resource("task", "t1")).unwrap();
    clear_emitter();
    let events: Vec<String> = seen
        .lock()
        .unwrap()
        .iter()
        .filter(|e| e.starts_with("test.emit.transition|"))
        .cloned()
        .collect();
    assert!(events.contains(&"test.emit.transition|running".to_string()));
    assert!(events.contains(&"test.emit.transition|committed".to_string()));
}

#[test]
fn four_interfaces_share_the_same_operation_contract() {
    // 跨入口契约：字段集合、状态/阶段取值、camelCase 必须一致。
    let mut keys: Option<Vec<String>> = None;
    for source in [Source::Cli, Source::Mcp, Source::Rest, Source::File] {
        let db = Db::open_in_memory().unwrap();
        let mut who = principal();
        who.source = source;
        let op = start(&db, &who, &input("task.update", "task")).unwrap();
        let done = complete(
            &db,
            &op.id,
            &OperationResult::new()
                .resource("task", "t-1")
                .revision(Some(2)),
        )
        .unwrap()
        .unwrap();
        let value = serde_json::to_value(&done).unwrap();
        let mut field_names: Vec<String> = value.as_object().unwrap().keys().cloned().collect();
        field_names.sort();
        match &keys {
            None => keys = Some(field_names),
            Some(expected) => assert_eq!(&field_names, expected, "入口 {source:?} 契约不一致"),
        }
        assert_eq!(done.interface, source.as_str());
        assert_eq!(value["status"], "committed");
        assert_eq!(value["phase"], "done");
        assert_eq!(value["resourceId"], "t-1");
        assert_eq!(value["revision"], 2);
    }
}

#[test]
fn rejected_import_is_recorded_as_failed_not_committed() {
    let db = Db::open_in_memory().unwrap();
    let mut who = principal();
    who.source = Source::File;
    let op = start(&db, &who, &input("import.reject", "task")).unwrap();
    let failed = fail_with(
        &db,
        &op.id,
        OperationStatus::Failed,
        "REJECTED",
        "人工拒绝：内容不符合规范",
    )
    .unwrap()
    .unwrap();
    assert_eq!(failed.status, OperationStatus::Failed);
    assert_eq!(failed.error_code, "REJECTED");
    // 已拒绝的操作不得再被迟到的 committed 覆盖。
    assert!(
        complete(&db, &op.id, &OperationResult::new().resource("task", "t-1"))
            .unwrap()
            .is_none()
    );
}

#[test]
fn detail_is_sanitized() {
    let sanitized = sanitize_detail("token=abc123 Bearer tdm_secret 正常说明");
    assert!(!sanitized.contains("abc123"));
    assert!(!sanitized.contains("tdm_secret"));
    assert!(sanitized.contains("正常说明"));
    assert!(sanitize_detail(&"x".repeat(600)).chars().count() <= 501);
}

#[test]
fn rest_write_paths_map_to_stable_actions() {
    assert_eq!(
        describe_rest_write("POST", "/api/v1/tasks"),
        Some(("task.create", "task"))
    );
    assert_eq!(
        describe_rest_write("PATCH", "/api/v1/tasks/t1"),
        Some(("task.update", "task"))
    );
    assert_eq!(describe_rest_write("GET", "/api/v1/tasks"), None);
    assert_eq!(rest_target_id("/api/v1/tasks/t1"), "t1");
    // 子动作路径必须回填真实任务 ID，不能因为末段是 complete 就丢 ID。
    assert_eq!(rest_target_id("/api/v1/tasks/t1/complete"), "t1");
    assert_eq!(rest_target_id("/api/v1/agents/handoffs/h1/accept"), "h1");
    assert_eq!(rest_target_id("/api/v1/sync/scan"), "");
}

#[test]
fn renewed_lease_is_not_swept_and_expired_one_is() {
    let db = Db::open_in_memory().unwrap();
    let renewed = start(&db, &principal(), &input("task.update", "task")).unwrap();
    let stale = start(&db, &principal(), &input("task.update", "task")).unwrap();
    let past = (chrono::Utc::now() - chrono::Duration::seconds(30)).to_rfc3339();
    db.with_conn(|conn| {
        conn.execute(
            "UPDATE agent_operations SET lease_expires_at = ?2 WHERE id = ?1",
            rusqlite::params![stale.id, past],
        )?;
        Ok(())
    })
    .unwrap();
    // 续租后扫描不得把刚续租的操作覆盖成 interrupted。
    assert!(heartbeat(&db, &renewed.id));
    let swept = interrupt_stale(&db).unwrap();
    assert_eq!(swept, 1, "只应清理真正过期的一条");
    assert_eq!(
        get(&db, &renewed.id).unwrap().unwrap().status,
        OperationStatus::Running
    );
    assert_eq!(
        get(&db, &stale.id).unwrap().unwrap().status,
        OperationStatus::Interrupted
    );
}

#[test]
fn shared_scheduler_renews_tracked_lease_and_releases_terminal() {
    // 共享调度器：登记 → 续租；终态后心跳不得复活，登记项自动注销。
    let _serial = lease_test_lock()
        .lock()
        .unwrap_or_else(|poison| poison.into_inner());
    let db = Db::open_in_memory().unwrap();
    let op = start(&db, &principal(), &input("sync.scan", "sync")).unwrap();
    let past = (chrono::Utc::now() - chrono::Duration::seconds(30)).to_rfc3339();
    db.with_conn(|conn| {
        conn.execute(
            "UPDATE agent_operations SET lease_expires_at = ?2 WHERE id = ?1",
            rusqlite::params![op.id, past],
        )?;
        Ok(())
    })
    .unwrap();
    track_for_test(&op.id);
    let tick = tick_leases(&db);
    assert_eq!(tick.renewed, 1, "登记的操作必须被续租");
    let renewed = get(&db, &op.id).unwrap().unwrap();
    assert!(
        renewed.lease_expires_at.as_deref().unwrap_or("") > past.as_str(),
        "续租必须把租约推到未来: {:?}",
        renewed.lease_expires_at
    );
    assert_eq!(interrupt_stale(&db).unwrap(), 0, "续租后不得被判定中断");

    // 终态不可被心跳复活：完成后再登记，tick 只注销，不改状态。
    complete(&db, &op.id, &OperationResult::new().resource("sync", "s-1")).unwrap();
    track_for_test(&op.id);
    let tick = tick_leases(&db);
    assert_eq!(tick.released, 1);
    assert_eq!(tracked_count(), 0, "终态操作必须从调度表注销");
    let after = get(&db, &op.id).unwrap().unwrap();
    assert_eq!(after.status, OperationStatus::Committed);
    assert!(after.lease_expires_at.is_none());
}

#[test]
fn bootstrap_sync_restores_old_running_operation_beyond_recent_history() {
    let db = Db::open_in_memory().unwrap();
    let running = start(&db, &principal(), &input("sync.scan", "sync")).unwrap();
    for index in 0..60 {
        let op = start(&db, &principal(), &input("task.update", "task")).unwrap();
        complete(
            &db,
            &op.id,
            &OperationResult::new().resource("task", &format!("t{index}")),
        )
        .unwrap();
    }
    // 把运行中操作的更新时间压到历史之前，模拟「启动后很久仍有未完成操作」。
    let old = (chrono::Utc::now() - chrono::Duration::hours(2)).to_rfc3339();
    db.with_conn(|conn| {
        conn.execute(
            "UPDATE agent_operations SET updated_at = ?2, started_at = ?2 WHERE id = ?1",
            rusqlite::params![running.id, old],
        )?;
        Ok(())
    })
    .unwrap();

    let sync = sync_since(&db, None, 20).unwrap();
    assert!(
        sync.operations.iter().any(|op| op.id == running.id),
        "首次同步必须包含仍然有效的运行中操作，即使它比最近历史更旧"
    );
    assert!(sync.has_more, "历史被截断时必须明确告知还有更多");
    // 游标之后不重复返回同一条。
    let next = sync_since(&db, sync.cursor.as_ref(), 100).unwrap();
    assert!(!next.operations.iter().any(|op| op.id == running.id));
}

#[test]
fn state_revision_advances_on_transitions_but_not_on_heartbeat() {
    let db = Db::open_in_memory().unwrap();
    let op = start(&db, &principal(), &input("task.update", "task")).unwrap();
    assert_eq!(op.state_revision, 1, "创建即版本 1");

    let target = update_target(&db, &op.id, &OperationTarget::resource("task", "t-1"))
        .unwrap()
        .unwrap();
    assert_eq!(target.state_revision, 2);

    let writing = update_phase(&db, &op.id, OperationPhase::Writing)
        .unwrap()
        .unwrap();
    assert_eq!(writing.state_revision, 3);

    // 心跳只续租：不推版本、不改 updated_at（否则会推动游标制造假事件）。
    let before = get(&db, &op.id).unwrap().unwrap();
    assert!(heartbeat(&db, &op.id));
    let after = get(&db, &op.id).unwrap().unwrap();
    assert_eq!(after.state_revision, before.state_revision);
    assert_eq!(after.updated_at, before.updated_at);
    assert_ne!(after.lease_expires_at, before.lease_expires_at);

    let done = complete(&db, &op.id, &OperationResult::new().resource("task", "t-1"))
        .unwrap()
        .unwrap();
    assert_eq!(done.state_revision, 4);
    assert!(
        done.state_revision > writing.state_revision,
        "版本必须单调递增"
    );
}

#[test]
fn operation_guard_completes_inside_business_transaction() {
    use crate::agent_access::store::WriteGuard;

    let db = Db::open_in_memory().unwrap();
    // 提交：业务与终态同时生效。
    let committed = start(&db, &principal(), &input("task.update", "task")).unwrap();
    let guard = OperationGuard::new(&committed.id);
    db.with_transaction(|conn| {
        guard.record_operation(conn, "task", "t-1")?;
        guard.complete(conn)
    })
    .unwrap();
    let done = get(&db, &committed.id).unwrap().unwrap();
    assert_eq!(done.status, OperationStatus::Committed);
    assert_eq!(done.resource_id, "t-1");
    assert_eq!(done.error_code, "");

    // 回滚：业务失败时终态一并回滚，绝不出现「业务失败但显示成功」。
    let rolled = start(&db, &principal(), &input("task.update", "task")).unwrap();
    let guard = OperationGuard::new(&rolled.id);
    let result: AppResult<()> = db.with_transaction(|conn| {
        guard.record_operation(conn, "task", "t-2")?;
        guard.complete(conn)?;
        Err(AppError::Validation("业务校验失败".into()))
    });
    assert!(result.is_err());
    assert_eq!(
        get(&db, &rolled.id).unwrap().unwrap().status,
        OperationStatus::Running,
        "业务回滚后操作必须保持 running"
    );
}

#[test]
fn late_completion_recovers_interrupted_without_repeating_business() {
    let db = Db::open_in_memory().unwrap();
    let op = start(&db, &principal(), &input("task.update", "task")).unwrap();
    // 模拟租约被误判（例如执行者短暂卡顿）：业务随后才真正提交。
    db.with_conn(|conn| {
            conn.execute(
                "UPDATE agent_operations
                    SET status='interrupted', phase='done', error_code='INTERRUPTED',
                        finished_at=?2, updated_at=?2, lease_expires_at=NULL, state_revision=state_revision+1
                  WHERE id=?1",
                rusqlite::params![op.id, crate::agents::now_iso()],
            )?;
            Ok(())
        })
        .unwrap();
    let recovered = complete(&db, &op.id, &OperationResult::new().resource("task", "t-9"))
        .unwrap()
        .expect("真实业务结果必须能纠正误判");
    assert_eq!(recovered.status, OperationStatus::Committed);
    assert!(recovered.detail.contains("业务提交后恢复"));
    assert_eq!(recovered.error_code, "");
    // 重复完成是幂等的：不再产生第二次终态写入。
    assert!(
        complete(&db, &op.id, &OperationResult::new().resource("task", "t-9"))
            .unwrap()
            .is_none()
    );
}

#[test]
fn append_detail_keeps_terminal_status() {
    let db = Db::open_in_memory().unwrap();
    let op = start(&db, &principal(), &input("import.create", "task")).unwrap();
    let done = complete(&db, &op.id, &OperationResult::new().resource("task", "t-1"))
        .unwrap()
        .unwrap();
    let updated = append_detail(&db, &op.id, "文件归档失败（数据库已提交）")
        .unwrap()
        .unwrap();
    assert_eq!(updated.status, OperationStatus::Committed);
    assert_eq!(updated.finished_at, done.finished_at, "完成时间不得被改写");
    assert!(updated.detail.contains("归档失败"));
    assert_eq!(updated.state_revision, done.state_revision + 1);
    // running 不接受详情追加（避免把过程状态当成终态结论）。
    let running = start(&db, &principal(), &input("task.update", "task")).unwrap();
    assert!(append_detail(&db, &running.id, "x").unwrap().is_none());
}

#[test]
fn keyset_sync_pages_through_identical_timestamps_without_gaps() {
    let db = Db::open_in_memory().unwrap();
    let mut ids = Vec::new();
    for _ in 0..5 {
        ids.push(
            start(&db, &principal(), &input("task.update", "task"))
                .unwrap()
                .id,
        );
    }
    // 同一时间戳：游标必须用 (updated_at, id) 复合键继续，不跳行也不重复。
    let ts = "2026-11-21T00:00:00+00:00".to_string();
    db.with_conn(|conn| {
        conn.execute(
            "UPDATE agent_operations SET updated_at = ?1",
            rusqlite::params![ts],
        )?;
        Ok(())
    })
    .unwrap();
    let mut cursor = Some(OperationCursor {
        updated_at: ts.clone(),
        id: String::new(),
    });
    let mut seen: Vec<String> = Vec::new();
    loop {
        let page = sync_since(&db, cursor.as_ref(), 2).unwrap();
        for op in &page.operations {
            seen.push(op.id.clone());
        }
        cursor = page.cursor.clone();
        if page.operations.is_empty() || !page.has_more {
            break;
        }
    }
    seen.sort();
    ids.sort();
    assert_eq!(seen, ids, "分页必须覆盖全部记录且不重复");
    assert_eq!(seen.len(), 5);
}

#[test]
fn bootstrap_restores_more_than_fifty_active_operations() {
    // 场景 D：活动操作超过历史查询上限（50）时必须全部恢复。
    let db = Db::open_in_memory().unwrap();
    let mut running = Vec::new();
    for _ in 0..120 {
        running.push(
            start(&db, &principal(), &input("task.update", "task"))
                .unwrap()
                .id,
        );
    }
    for index in 0..60 {
        let op = start(&db, &principal(), &input("task.update", "task")).unwrap();
        complete(
            &db,
            &op.id,
            &OperationResult::new().resource("task", &format!("done-{index}")),
        )
        .unwrap();
    }
    let sync = sync_since(&db, None, 50).unwrap();
    let restored: Vec<&String> = sync
        .operations
        .iter()
        .filter(|op| op.status == OperationStatus::Running)
        .map(|op| &op.id)
        .collect();
    assert_eq!(restored.len(), 120, "启动恢复不得遗漏任何活动操作");
    for id in &running {
        assert!(restored.contains(&id), "运行中操作 {} 未被恢复", id);
    }
    assert_eq!(sync.active_count, 120);
}

#[test]
fn two_agents_on_same_resource_do_not_share_lease() {
    let db = Db::open_in_memory().unwrap();
    let mut other = principal();
    other.agent_id = "claude".into();
    let a = start(&db, &principal(), &input("task.update", "task")).unwrap();
    let b = start(&db, &other, &input("task.update", "task")).unwrap();
    update_target(&db, &a.id, &OperationTarget::resource("task", "t-1")).unwrap();
    update_target(&db, &b.id, &OperationTarget::resource("task", "t-1")).unwrap();
    let past = (chrono::Utc::now() - chrono::Duration::seconds(30)).to_rfc3339();
    db.with_conn(|conn| {
        conn.execute(
            "UPDATE agent_operations SET lease_expires_at = ?2 WHERE id = ?1",
            rusqlite::params![b.id, past],
        )?;
        Ok(())
    })
    .unwrap();
    // 续租 A 不能顺带续租 B：租约是每个操作独立的。
    assert!(heartbeat(&db, &a.id));
    let b_after = get(&db, &b.id).unwrap().unwrap();
    assert_eq!(b_after.lease_expires_at.as_deref(), Some(past.as_str()));
    assert_eq!(interrupt_stale(&db).unwrap(), 1, "B 的租约仍然过期");
    assert_eq!(
        get(&db, &a.id).unwrap().unwrap().status,
        OperationStatus::Running
    );
}

#[test]
fn concurrent_heartbeat_and_complete_converge_to_committed() {
    // 并发：心跳与完成同时发生，终态必须稳定为 committed 且租约清空。
    let db = Arc::new(Db::open_in_memory().unwrap());
    let op = start(&db, &principal(), &input("task.update", "task")).unwrap();
    let mut handles = Vec::new();
    for _ in 0..4 {
        let db = db.clone();
        let id = op.id.clone();
        handles.push(std::thread::spawn(move || {
            for _ in 0..20 {
                let _ = heartbeat(&db, &id);
            }
        }));
    }
    let db2 = db.clone();
    let id2 = op.id.clone();
    let done = std::thread::spawn(move || {
        complete(&db2, &id2, &OperationResult::new().resource("task", "t-1")).unwrap()
    });
    for handle in handles {
        handle.join().unwrap();
    }
    let completed = done.join().unwrap().expect("完成必须成功");
    assert_eq!(completed.status, OperationStatus::Committed);
    let final_state = get(&db, &op.id).unwrap().unwrap();
    assert_eq!(final_state.status, OperationStatus::Committed);
    assert!(
        final_state.lease_expires_at.is_none(),
        "终态不得保留租约（否则会被误判为仍在运行）"
    );
}

#[test]
fn operations_table_declares_transient_backup_policy() {
    // 5.7：操作历史是短期运行状态（租约与执行进程绑定本机），必须显式登记为
    // 本地瞬时表：导出为空 section、恢复时忽略，恢复旧备份不会留下假 running。
    assert!(
        crate::commands::backup::is_local_transient_table("agent_operations"),
        "agent_operations 必须声明为本地瞬时表"
    );
    let rule = crate::commands::backup::table_rule("agent_operations")
        .expect("agent_operations 必须登记备份策略（否则注册表覆盖测试失败）");
    assert_eq!(rule.class, "cache");
    assert_eq!(rule.quick_policy, "none");
    assert!(rule.extended, "扩展表必须写空 section 以区分空表/缺表");
}
