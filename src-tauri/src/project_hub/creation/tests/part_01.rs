//! 项目创建单元测试分片 01/02。

use super::*;

#[test]
fn creates_project_root_and_active_plan_in_one_transaction() {
    let db = Db::open_in_memory().unwrap();
    let created = create(&db, request("统一项目", "req-1")).unwrap();
    assert!(created.created);
    assert_ne!(created.project.id, created.active_plan.id);
    assert_eq!(
        created.project.active_plan_id.as_deref(),
        Some(created.active_plan.id.as_str())
    );
    assert_eq!(created.active_plan.project_id, created.project.id);
    assert!(created.active_plan.is_active);
    assert_eq!(created.provisioning_status, "metadata_only");
    // 计划容器归属项目根，且只有一个 active
    let (plans, active) = db
        .with_read(|conn| {
            let total: i64 = conn.query_row(
                "SELECT COUNT(*) FROM planning_projects WHERE workspace_project_id = ?1",
                params![created.project.id],
                |r| r.get(0),
            )?;
            let active: i64 = conn.query_row(
                "SELECT COUNT(*) FROM planning_projects
                 WHERE workspace_project_id = ?1 AND is_active = 1",
                params![created.project.id],
                |r| r.get(0),
            )?;
            Ok((total, active))
        })
        .unwrap();
    assert_eq!((plans, active), (1, 1));
}

#[test]
fn idempotent_replay_returns_existing_without_duplicates() {
    let db = Db::open_in_memory().unwrap();
    let first = create(&db, request("幂等项目", "req-same")).unwrap();
    let second = create(&db, request("幂等项目", "req-same")).unwrap();
    assert!(!second.created);
    assert_eq!(first.project.id, second.project.id);
    assert_eq!(first.active_plan.id, second.active_plan.id);
    let count: i64 = db
        .with_read(|conn| {
            conn.query_row("SELECT COUNT(*) FROM workspace_projects", [], |r| r.get(0))
                .map_err(AppError::from)
        })
        .unwrap();
    assert_eq!(count, 1);
}

#[test]
fn same_request_id_with_different_params_conflicts() {
    let db = Db::open_in_memory().unwrap();
    create(&db, request("项目 A", "req-conflict")).unwrap();
    let error = create(&db, request("项目 B", "req-conflict")).unwrap_err();
    assert!(matches!(error, AppError::Conflict(_)), "{error:?}");
}

#[test]
fn metadata_only_rejects_root_path() {
    let db = Db::open_in_memory().unwrap();
    let mut input = request("元数据项目", "req-meta");
    input.root_path = Some("C:\\tmp".into());
    let error = create(&db, input).unwrap_err();
    assert!(matches!(error, AppError::Validation(_)), "{error:?}");
}

#[test]
fn attach_existing_allows_offline_path_but_rejects_file() {
    let db = Db::open_in_memory().unwrap();
    let dir = temp_dir("attach");
    let missing = dir.join("not-created");
    let mut offline = request("离线项目", "req-offline");
    offline.root_path = Some(missing.to_string_lossy().to_string());
    offline.directory_mode = DirectoryMode::AttachExisting;
    let created = create(&db, offline).unwrap();
    assert_eq!(created.provisioning_status, "attached_offline");
    assert!(!created.workspace.root_exists);

    let file = dir.join("note.txt");
    std::fs::write(&file, b"x").unwrap();
    let mut by_file = request("文件项目", "req-file");
    by_file.root_path = Some(file.to_string_lossy().to_string());
    by_file.directory_mode = DirectoryMode::AttachExisting;
    assert!(create(&db, by_file).is_err());
    let _ = std::fs::remove_dir_all(&dir);
}

#[test]
fn create_new_creates_directory_and_rejects_existing() {
    let db = Db::open_in_memory().unwrap();
    let parent = temp_dir("create-new");
    let target = parent.join("project");
    let mut input = request("新目录项目", "req-create-new");
    input.root_path = Some(target.to_string_lossy().to_string());
    input.directory_mode = DirectoryMode::CreateNew;
    let created = create(&db, input).unwrap();
    assert_eq!(created.provisioning_status, "created");
    assert!(target.is_dir());
    assert!(created.workspace.root_exists);
    // 已存在目录不能再次 create_new
    let mut again = request("重复目录", "req-create-new-2");
    again.root_path = Some(target.to_string_lossy().to_string());
    again.directory_mode = DirectoryMode::CreateNew;
    assert!(matches!(
        create(&db, again).unwrap_err(),
        AppError::Conflict(_)
    ));
    let _ = std::fs::remove_dir_all(&parent);
}

#[test]
fn failed_transaction_rolls_back_only_new_empty_directory() {
    let db = Db::open_in_memory().unwrap();
    let parent = temp_dir("rollback");
    let target = parent.join("boom");
    // 注入故障：删掉初始计划要写的表，使事务在目录创建后失败。
    db.with_transaction(|conn| {
        conn.execute_batch("DROP TABLE planning_milestones")?;
        Ok::<_, AppError>(())
    })
    .unwrap();
    let mut input = request("回滚项目", "req-rollback");
    input.root_path = Some(target.to_string_lossy().to_string());
    input.directory_mode = DirectoryMode::CreateNew;
    input.draft.phases = vec![CreatePhaseInput {
        name: "阶段".into(),
        description: String::new(),
        target_date: None,
        start_date: None,
        milestones: vec![],
    }];
    assert!(create(&db, input).is_err());
    assert!(!target.exists(), "失败后必须移除本次创建的空目录");
    assert!(journal(&db).is_empty(), "失败补偿后必须出清本操作的日志");
    let projects: i64 = db
        .with_read(|conn| {
            conn.query_row("SELECT COUNT(*) FROM workspace_projects", [], |r| r.get(0))
                .map_err(AppError::from)
        })
        .unwrap();
    assert_eq!(projects, 0);
    let _ = std::fs::remove_dir_all(&parent);
}

#[test]
fn recover_pending_removes_only_unreferenced_empty_directory() {
    let db = Db::open_in_memory().unwrap();
    let orphan = temp_dir("orphan").join("empty");
    std::fs::create_dir_all(&orphan).unwrap();
    journal_add(
        &db,
        &test_entry(orphan.to_string_lossy().as_ref(), JOURNAL_CREATED),
    )
    .unwrap();
    assert_eq!(recover_pending(&db).unwrap(), 1);
    assert!(!orphan.exists());

    // 有项目引用的目录只出清日志，不删除。
    let kept = temp_dir("kept");
    let mut input = request("引用项目", "req-kept");
    input.root_path = Some(kept.to_string_lossy().to_string());
    input.directory_mode = DirectoryMode::AttachExisting;
    let created = create(&db, input).unwrap();
    assert!(created.workspace.root_exists);
    // 模拟「事务已提交，但进程在出清日志前崩溃」。
    journal_add(
        &db,
        &test_entry(kept.to_string_lossy().as_ref(), JOURNAL_CREATED),
    )
    .unwrap();
    assert_eq!(recover_pending(&db).unwrap(), 0);
    assert!(kept.is_dir());
    assert!(journal(&db).is_empty(), "已引用目录只出清日志");
    let _ = std::fs::remove_dir_all(&kept);
}

#[test]
fn plan_id_resolves_to_project_root() {
    let db = Db::open_in_memory().unwrap();
    let created = create(&db, request("解析项目", "req-resolve")).unwrap();
    let resolved = db
        .with_read(|conn| {
            Ok(super::super::super::service::resolve_project_ref(
                conn,
                &created.active_plan.id,
            )?)
        })
        .unwrap()
        .expect("计划 ID 必须能反解析");
    assert_eq!(
        resolved,
        super::super::super::service::ProjectRef::Plan {
            plan_id: super::super::super::service::PlanId(created.active_plan.id.clone()),
            project_id: super::super::super::service::ProjectId(created.project.id.clone()),
        }
    );
}

// ── 幂等：重放不得有副作用 ──────────────────────────────────────

#[test]
fn attach_existing_keeps_directory_that_has_stale_journal_entry() {
    let db = Db::open_in_memory().unwrap();
    let dir = temp_dir("attach-stale-journal");
    // 模拟：该目录曾被一次失败的 create_new 创建（日志还在），用户随后选择「关联已有目录」。
    journal_add(
        &db,
        &test_entry(dir.to_string_lossy().as_ref(), JOURNAL_CREATED),
    )
    .unwrap();
    let mut input = request("关联已存在目录", "req-attach-stale");
    input.root_path = Some(dir.to_string_lossy().to_string());
    input.directory_mode = DirectoryMode::AttachExisting;
    let created = create(&db, input).unwrap();
    // 恢复扫描必须在事务提交之后：否则会把用户刚选的空目录当孤儿删掉。
    assert_eq!(created.provisioning_status, "attached");
    assert!(created.workspace.root_exists);
    assert!(dir.is_dir(), "用户选择关联的目录不得被恢复删除");
    assert!(journal(&db).is_empty(), "已处置条目必须出清");
    let _ = std::fs::remove_dir_all(&dir);
}

#[test]
fn create_new_replay_returns_existing_project_without_directory_conflict() {
    let db = Db::open_in_memory().unwrap();
    let parent = temp_dir("replay-create-new");
    let target = parent.join("project");
    let mut input = request("新目录重放", "req-replay-create-new");
    input.root_path = Some(target.to_string_lossy().to_string());
    input.directory_mode = DirectoryMode::CreateNew;
    let first = create(&db, input.clone()).unwrap();
    assert!(first.created);
    // 旧实现：第二次相同请求因为「目录已存在」在幂等查询之前返回 Conflict。
    let second = create(&db, input).unwrap();
    assert!(!second.created, "同一请求必须命中幂等");
    assert_eq!(first.project.id, second.project.id);
    assert_eq!(first.active_plan.id, second.active_plan.id);
    assert!(target.is_dir(), "重放不能删除已提交项目的目录");
    assert!(journal(&db).is_empty(), "重放不应留下恢复日志");
    let _ = std::fs::remove_dir_all(&parent);
}

#[test]
fn attach_existing_replay_ignores_current_directory_state() {
    let db = Db::open_in_memory().unwrap();
    let dir = temp_dir("replay-attach");
    let target = dir.join("ws");
    std::fs::create_dir_all(&target).unwrap();
    let mut input = request("关联重放", "req-replay-attach");
    input.root_path = Some(target.to_string_lossy().to_string());
    input.directory_mode = DirectoryMode::AttachExisting;
    let first = create(&db, input.clone()).unwrap();
    assert_eq!(first.provisioning_status, "attached");
    // 目录后来离线/被改名：重试仍然拿到原结果，而不是「工作目录不是文件夹」。
    std::fs::remove_dir(&target).unwrap();
    let second = create(&db, input).unwrap();
    assert!(!second.created);
    assert_eq!(second.project.id, first.project.id);
    assert!(!second.workspace.root_exists, "root_exists 反映当前事实");
    assert!(journal(&db).is_empty());
    let _ = std::fs::remove_dir_all(&dir);
}

#[test]
fn metadata_only_replay_has_no_side_effects() {
    let db = Db::open_in_memory().unwrap();
    let first = create(&db, request("元数据重放", "req-meta-replay")).unwrap();
    let second = create(&db, request("元数据重放", "req-meta-replay")).unwrap();
    assert!(!second.created);
    assert_eq!(first.project.id, second.project.id);
    assert_eq!(second.provisioning_status, "metadata_only");
    assert!(journal(&db).is_empty());
    let plans: i64 = db
        .with_read(|conn| {
            conn.query_row("SELECT COUNT(*) FROM planning_projects", [], |r| r.get(0))
                .map_err(AppError::from)
        })
        .unwrap();
    assert_eq!(plans, 1, "重放不得重复写初始计划");
}

// ── 幂等归属：作用域必须隔离主体 ────────────────────────────────

/// 建一个测试 Agent（mcp_agents 行），返回稳定主体 ID（agent_row_id）。
fn agent_row(db: &Db, agent_id: &str) -> String {
    db.with_conn(|conn| {
        let id = uuid::Uuid::new_v4().to_string();
        conn.execute(
            "INSERT INTO mcp_agents (id, agent_id, display_name, token_hash, scope, created_at, updated_at)
             VALUES (?1, ?2, ?3, 'test-token-hash', 'project_rw', ?4, ?4)",
            rusqlite::params![id, agent_id, agent_id, crate::agents::now_iso()],
        )
        .map_err(AppError::from)?;
        Ok(id)
    })
    .unwrap()
}

fn request_as(
    name: &str,
    client_request_id: &str,
    principal: RequestPrincipal,
) -> CreateProjectRequest {
    let mut input = request(name, client_request_id);
    input.principal = principal;
    input
}

/// 计数「请求归属行」，验证每个主体的请求独立落库。
fn request_rows(db: &Db, client_request_id: &str) -> i64 {
    db.with_read(|conn| {
        conn.query_row(
            "SELECT COUNT(*) FROM project_create_requests WHERE client_request_id = ?1",
            params![client_request_id],
            |r| r.get(0),
        )
        .map_err(AppError::from)
    })
    .unwrap()
}

#[test]
fn agent_replay_returns_own_project() {
    let db = Db::open_in_memory().unwrap();
    let a = agent_row(&db, "agent-a");
    let req = request_as("A 的项目", "shared-retry", RequestPrincipal::agent(&a));
    let first = create(&db, req.clone()).unwrap();
    assert!(first.created);
    // 同一 Agent 相同 requestId + 相同摘要：返回原项目。
    let retry = create(&db, req).unwrap();
    assert!(!retry.created, "同一 Agent 重试必须命中幂等");
    assert_eq!(retry.project.id, first.project.id);
    assert_eq!(retry.active_plan.id, first.active_plan.id);
    assert_eq!(request_rows(&db, "shared-retry"), 1);
}

#[test]
fn different_agents_same_request_id_are_isolated() {
    let db = Db::open_in_memory().unwrap();
    let a = agent_row(&db, "agent-a");
    let b = agent_row(&db, "agent-b");
    // Agent A 先创建。
    let mut req_a = request_as("同名项目", "cross-agent", RequestPrincipal::agent(&a));
    req_a.description = "A 的描述".into();
    let created_by_a = create(&db, req_a).unwrap();
    assert!(created_by_a.created);
    // Agent B 相同 requestId + 相同摘要：独立创建，绝不命中/接管 A 的项目。
    let mut req_b = request_as("同名项目", "cross-agent", RequestPrincipal::agent(&b));
    req_b.description = "A 的描述".into();
    let created_by_b = create(&db, req_b).unwrap();
    assert!(created_by_b.created, "不同 Agent 相同请求 ID 必须独立处理");
    assert_ne!(created_by_b.project.id, created_by_a.project.id);
    // Agent B 相同 requestId + 不同摘要：同样是 B 自己的新项目（B 第一次使用该请求 ID）。
    let mut req_b2 = request_as("B 改名", "other-req", RequestPrincipal::agent(&b));
    req_b2.description = "B 的描述".into();
    let second_of_b = create(&db, req_b2).unwrap();
    assert!(second_of_b.created);
    assert_ne!(second_of_b.project.id, created_by_a.project.id);
    assert_ne!(second_of_b.project.id, created_by_b.project.id);
    // 第三个主体 C 用相同 requestId + 不同摘要：同样独立处理。
    let c = agent_row(&db, "agent-c");
    let mut req_c = request_as("C 项目", "cross-agent", RequestPrincipal::agent(&c));
    req_c.description = "C 的描述".into();
    let created_by_c = create(&db, req_c).unwrap();
    assert!(created_by_c.created);
    assert_ne!(created_by_c.project.id, created_by_a.project.id);
    // 同一 Agent（B）重复使用自己的请求 ID 但换参数：Conflict（摘要不一致）。
    let mut req_b_conflict = request_as("B 再改", "other-req", RequestPrincipal::agent(&b));
    req_b_conflict.description = "B 又改".into();
    let conflict = create(&db, req_b_conflict).unwrap_err();
    assert!(matches!(conflict, AppError::Conflict(_)), "{conflict:?}");
    assert_eq!(request_rows(&db, "cross-agent"), 3, "A/B/C 各落一条归属");
}

#[test]
fn agent_never_replays_human_or_other_agent_request() {
    let db = Db::open_in_memory().unwrap();
    let b = agent_row(&db, "agent-b");
    // 本机人类先创建。
    let human = create(&db, request("人类项目", "shared-owner")).unwrap();
    // Agent B 用相同 requestId + 相同摘要重放：独立创建，不得获得人类的项目。
    let stolen = create(
        &db,
        request_as("人类项目", "shared-owner", RequestPrincipal::agent(&b)),
    )
    .unwrap();
    assert!(stolen.created, "Agent 不得通过重放接管人类创建的项目");
    assert_ne!(stolen.project.id, human.project.id);
}

#[test]
fn replay_hit_after_failed_authorization_keeps_original_project() {
    let db = Db::open_in_memory().unwrap();
    let a = agent_row(&db, "agent-a");
    let req = request_as("授权重试", "grant-retry", RequestPrincipal::agent(&a));
    // 第一次创建成功（模拟后续自动授权失败：这里先不授予）。
    let first = create(&db, req.clone()).unwrap();
    assert!(first.created);
    // 重试命中幂等 → 同一项目；此时补授权仍指向原项目，不会重复创建。
    let retry = create(&db, req).unwrap();
    assert!(!retry.created);
    assert_eq!(retry.project.id, first.project.id);
    crate::agent_access::permissions::grant_created_project(&db, &a, &first.project.id).unwrap();
    let granted: i64 = db
        .with_read(|conn| {
            conn.query_row(
                "SELECT COUNT(*) FROM mcp_agent_grants WHERE agent_row_id = ?1 AND project_id = ?2",
                params![a, first.project.id],
                |r| r.get(0),
            )
            .map_err(AppError::from)
        })
        .unwrap();
    assert_eq!(granted, 1, "授权只作用于创建者自己的项目");
}

#[test]
fn concurrent_same_request_id_agents_create_independently() {
    let db = std::sync::Arc::new(Db::open_in_memory().unwrap());
    let a = agent_row(&db, "agent-a");
    let b = agent_row(&db, "agent-b");
    let db_for_a = db.clone();
    let db_for_b = db.clone();
    let handle_a = std::thread::spawn(move || {
        create(
            &db_for_a,
            request_as("并发项目", "concurrent-req", RequestPrincipal::agent(&a)),
        )
    });
    let handle_b = std::thread::spawn(move || {
        create(
            &db_for_b,
            request_as("并发项目", "concurrent-req", RequestPrincipal::agent(&b)),
        )
    });
    let left = handle_a.join().unwrap().unwrap();
    let right = handle_b.join().unwrap().unwrap();
    assert_ne!(
        left.project.id, right.project.id,
        "并发同请求 ID 必须各自独立"
    );
    let total: i64 = db
        .with_read(|conn| {
            conn.query_row("SELECT COUNT(*) FROM workspace_projects", [], |r| r.get(0))
                .map_err(AppError::from)
        })
        .unwrap();
    assert_eq!(total, 2);
}

#[test]
fn agent_without_row_id_is_rejected_fail_closed() {
    let db = Db::open_in_memory().unwrap();
    let a = agent_row(&db, "agent-a");
    let created = create(
        &db,
        request_as("正常归属", "scope-ok", RequestPrincipal::agent(&a)),
    )
    .unwrap();
    assert!(created.created);
    // 身份缺行 ID（无法定位主体）：fail-closed，直接 Validation 拒绝，
    // 绝不静默当作本机人类处理（旧实现会丢失身份并落进人类历史兜底）。
    let error = create(
        &db,
        request_as("正常归属", "scope-ok", RequestPrincipal::agent("")),
    )
    .unwrap_err();
    assert!(matches!(error, AppError::Validation(_)), "{error:?}");
    assert!(error.user_message().contains("主体行 ID"), "{error:?}");
    // 有行 ID 的同请求不受影响：仍能独立创建。
    let retried = create(
        &db,
        request_as("正常归属", "scope-ok", RequestPrincipal::agent(&a)),
    )
    .unwrap();
    assert!(!retried.created, "有行 ID 的重试必须命中幂等");
    assert_eq!(retried.project.id, created.project.id);
}

/// Agent 请求绝不进入人类历史事件兜底：即使库里有 actor='user'、
/// clientRequestId 相同的旧事件（且无 v92 归属行），Agent 也必须新建，
/// 缺行 ID 的同请求必须被拒绝——跨主体重放通道彻底关闭。
#[test]
fn agent_never_enters_human_legacy_event_fallback() {
    let db = Db::open_in_memory().unwrap();
    let a = agent_row(&db, "agent-a");
    // 人类先创建，留下 actor='user' + clientRequestId='legacy-x' 的事件。
    let human = create(&db, request("人类项目", "legacy-x")).unwrap();
    assert!(human.created);
    // 模拟 v92 之前的旧环境：没有归属记录（project_create_requests）。
    db.with_transaction(|conn| {
        conn.execute(
            "DELETE FROM project_create_requests WHERE client_request_id = ?1",
            params!["legacy-x"],
        )
        .map_err(AppError::from)
    })
    .unwrap();
    // 有行 ID 的 Agent 用同一 requestId：Fresh（新建项目），绝不命中人类事件。
    let agent_created = create(
        &db,
        request_as("Agent 项目", "legacy-x", RequestPrincipal::agent(&a)),
    )
    .unwrap();
    assert!(
        agent_created.created,
        "Agent 必须独立创建，不得重放人类事件"
    );
    assert_ne!(agent_created.project.id, human.project.id);
    // 缺行 ID 的同请求：fail-closed Validation 拒绝（旧行为会落进人类兜底）。
    let error = create(
        &db,
        request_as("Agent 项目", "legacy-x", RequestPrincipal::agent("")),
    )
    .unwrap_err();
    assert!(matches!(error, AppError::Validation(_)), "{error:?}");
}

/// 事件 actor 与 payload.principal 必须反映真实主体：
/// Agent 创建 → actor='agent' + principalId=行 ID；人类创建 → actor='user'。
#[test]
fn creation_events_record_true_principal() {
    let db = Db::open_in_memory().unwrap();
    let a = agent_row(&db, "agent-a");
    // 人类创建。
    let human = create(&db, request("人类事件", "actor-human")).unwrap();
    let (human_actor, human_principal): (String, String) = db
        .with_read(|conn| {
            Ok(conn.query_row(
                "SELECT actor, json_extract(payload_json, '$.principal.principalId')
                 FROM project_events WHERE kind = 'project_created' AND project_id = ?1",
                params![human.project.id],
                |r| Ok((r.get(0)?, r.get(1)?)),
            )?)
        })
        .unwrap();
    assert_eq!(human_actor, "user", "本机人类创建的 actor 必须是 user");
    assert_eq!(human_principal, "local");
    // Agent 创建。
    let agent_created = create(
        &db,
        request_as("Agent 事件", "actor-agent", RequestPrincipal::agent(&a)),
    )
    .unwrap();
    let (agent_actor, kind, principal_id): (String, String, String) = db
        .with_read(|conn| {
            Ok(conn.query_row(
                "SELECT actor,
                        json_extract(payload_json, '$.principal.principalKind'),
                        json_extract(payload_json, '$.principal.principalId')
                 FROM project_events WHERE kind = 'project_created' AND project_id = ?1",
                params![agent_created.project.id],
                |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)),
            )?)
        })
        .unwrap();
    assert_eq!(agent_actor, "agent", "Agent 创建的 actor 必须是 agent");
    assert_eq!(kind, "registered_agent");
    assert_eq!(principal_id, a, "principalId 必须是真实主体行 ID");
}
