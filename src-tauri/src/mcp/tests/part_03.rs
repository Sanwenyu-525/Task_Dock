//! MCP 模块测试：授权、项目隔离、并发冲突、幂等、审计与 bridge 降级。分片 03/04。

use super::*;

// ── 审计与事件 ──────────────────────────────────────────────────────

#[test]
fn audits_record_reads_writes_and_failures_without_secrets() {
    let db = memdb();
    let p = create_project_impl(&db, proj_input("P")).unwrap();
    // v94：update_project 的审计对象是项目根（入参计划 ID 已归根）。
    let root = p.workspace_project_id.clone().unwrap();
    let (agent, token) = make_agent(&db, "aud", "project_rw");
    grant_project_capabilities(&db, &agent.row_id);
    auth::grant_project(&db, &agent.row_id, &p.id).unwrap();
    let ctx = ctx_for(&db, &agent);

    let _ = call_ok(&ctx, "taskdock_list_projects", json!({}));
    let _ = call_ok(
        &ctx,
        "taskdock_update_project",
        json!({ "project_id": p.id, "expected_revision": root_revision(&db, &root), "name": "X2" }),
    );
    // 一次业务失败（冲突）
    let _ = tool_err(
        &ctx,
        "taskdock_update_project",
        json!({ "project_id": p.id, "expected_revision": p.revision, "name": "X3" }),
    );
    let _ = tool_err(
        &ctx,
        "taskdock_create_project",
        json!({ "name": "日期校验失败", "target_date": "PRIVATE_DATE_SENTINEL" }),
    );

    let rows: Vec<(String, String, i64, i64, String, String)> = db
        .with_conn(|c| {
            let mut st = c
                .prepare(
                    "SELECT action, entity_id, success, authz, detail, result_json FROM mcp_audit_log ORDER BY rowid",
                )
                .map_err(crate::error::AppError::from)?;
            let rows = st
                .query_map([], |r| {
                    Ok((
                        r.get(0)?,
                        r.get(1)?,
                        r.get(2)?,
                        r.get(3)?,
                        r.get(4)?,
                        r.get(5)?,
                    ))
                })
                .map_err(crate::error::AppError::from)?;
            rows.collect::<Result<Vec<_>, _>>()
                .map_err(crate::error::AppError::from)
        })
        .unwrap();
    assert!(rows
        .iter()
        .any(|(a, _, s, z, _, _)| a == "taskdock_list_projects" && *s == 1 && *z == 1));
    assert!(rows
        .iter()
        .any(|(a, e, s, _, _, res)| a == "taskdock_update_project"
            && *s == 1
            && *e == root
            && res.contains("\"revision\":2")));
    assert!(rows
        .iter()
        .any(|(a, _, s, _, _, _)| a == "taskdock_update_project" && *s == 0));
    // 绝不含 token
    let all = rows.iter().map(|r| format!("{r:?}")).collect::<String>();
    assert!(!all.contains(&token), "审计不得包含 token 明文");
    assert!(
        !all.contains("PRIVATE_DATE_SENTINEL"),
        "审计错误详情不得包含用户提交的原始值"
    );
}

#[test]
fn successful_writes_emit_planning_changed() {
    let db = memdb();
    let (emit, log) = collector();
    let (agent, _) = make_agent(&db, "emit", "project_rw");
    grant_project_capabilities(&db, &agent.row_id);
    let ctx = ToolCtx {
        db: db.clone(),
        agent,
        emit,
    };
    let created = call_ok(
        &ctx,
        "taskdock_create_project",
        json!({ "name": "事件项目" }),
    );
    let events = log.lock().unwrap();
    assert_eq!(events.len(), 1, "一次写一个事件: {events:?}");
    assert_eq!(events[0].kind, "project");
    assert_eq!(
        events[0].project_id.as_deref(),
        Some(created["id"].as_str().unwrap())
    );
    assert_eq!(events[0].revision, Some(1));
}

// ── link / unlink / 查询工具 ────────────────────────────────────────

#[test]
fn link_unlink_roundtrip_and_filters() {
    let db = memdb();
    let p = create_project_impl(&db, proj_input("P")).unwrap();
    let f = create_feature_impl(
        &db,
        p.id.clone(),
        crate::commands::planning::FeatureInput {
            title: "功能".into(),
            description: String::new(),
            acceptance_criteria: String::new(),
            status: None,
            priority: None,
            milestone_id: None,
            target_date: None,
        },
    )
    .unwrap();
    let (agent, _) = make_agent(&db, "linker", "project_rw");
    auth::grant_project(&db, &agent.row_id, &p.id).unwrap();
    let ctx = ctx_for(&db, &agent);

    let linked = call_ok(
        &ctx,
        "taskdock_link_agent_session",
        json!({
            "feature_id": f.id,
            "agent_source": "claude-code",
            "session_id": "sess-1",
        }),
    );
    assert_eq!(linked[0]["status"], "linked");

    // 重复 link：upsert，不产生第二行
    let again = call_ok(
        &ctx,
        "taskdock_link_agent_session",
        json!({
            "feature_id": f.id,
            "agent_source": "claude-code",
            "session_id": "sess-1",
        }),
    );
    assert_eq!(again.as_array().unwrap().len(), 1);

    // 过滤查询
    let filtered = call_ok(
        &ctx,
        "taskdock_get_agent_links",
        json!({ "project_id": p.id, "agent_source": "claude-code" }),
    );
    assert_eq!(filtered.as_array().unwrap().len(), 1);

    // unlink → 标记 unlinked
    let unlinked = call_ok(
        &ctx,
        "taskdock_unlink_agent_session",
        json!({
            "feature_id": f.id,
            "agent_source": "claude-code",
            "session_id": "sess-1",
        }),
    );
    assert_eq!(unlinked[0]["status"], "unlinked");
    // 不存在的关联 unlink → 业务错误
    let err = tool_err(
        &ctx,
        "taskdock_unlink_agent_session",
        json!({
            "feature_id": f.id,
            "agent_source": "codex",
            "session_id": "nope",
        }),
    );
    assert!(err.to_string().contains("未找到关联记录"));
}

#[test]
fn unknown_tool_is_rpc_invalid_params() {
    let db = memdb();
    let (agent, _) = make_agent(&db, "x", "project_rw");
    let ctx = ctx_for(&db, &agent);
    let e = rpc_err(&ctx, "taskdock_delete_everything", json!({}));
    assert_eq!(e.code, crate::mcp::protocol::INVALID_PARAMS);
}

#[test]
fn transport_config_roundtrip() {
    let dir = std::env::temp_dir().join(format!("td-mcp-transport-{}", uuid::Uuid::new_v4()));
    write_transport_config(&dir, 52844, "tok-1", true).unwrap();
    let cfg: crate::mcp::McpTransport =
        serde_json::from_str(&std::fs::read_to_string(crate::mcp::transport_path(&dir)).unwrap())
            .unwrap();
    assert_eq!(
        (cfg.port, cfg.token.as_str(), cfg.enabled),
        (52844, "tok-1", true)
    );
    write_transport_config(&dir, 0, "", false).unwrap();
    let cfg: crate::mcp::McpTransport =
        serde_json::from_str(&std::fs::read_to_string(crate::mcp::transport_path(&dir)).unwrap())
            .unwrap();
    assert!(!cfg.enabled);
    std::fs::remove_dir_all(&dir).ok();
}

#[test]
fn post_json_fails_clearly_without_transport_file() {
    let _guard = ENV_LOCK.lock().unwrap_or_else(|e| e.into_inner());
    let dir = std::env::temp_dir().join(format!("td-mcp-absent-{}", uuid::Uuid::new_v4()));
    std::env::set_var("TASK_DOCK_DATA_DIR", &dir);
    let err = crate::mcp::bridge::post_json("{}").unwrap_err();
    std::env::remove_var("TASK_DOCK_DATA_DIR");
    match err {
        TransportFailure::Unreachable(msg) => {
            assert!(msg.contains("不存在"), "应明确说明文件不存在: {msg}");
        }
        other => panic!("应为 Unreachable: {other:?}"),
    }
    std::fs::remove_dir_all(&dir).ok();
}

#[test]
fn post_json_fails_when_disabled() {
    let _guard = ENV_LOCK.lock().unwrap_or_else(|e| e.into_inner());
    let dir = std::env::temp_dir().join(format!("td-mcp-disabled-{}", uuid::Uuid::new_v4()));
    write_transport_config(&dir, 12345, "t", false).unwrap();
    std::env::set_var("TASK_DOCK_DATA_DIR", &dir);
    let err = crate::mcp::bridge::post_json("{}").unwrap_err();
    std::env::remove_var("TASK_DOCK_DATA_DIR");
    match err {
        TransportFailure::Unreachable(msg) => assert!(msg.contains("未启用"), "{msg}"),
        other => panic!("应为 Unreachable: {other:?}"),
    }
    std::fs::remove_dir_all(&dir).ok();
}

#[test]
fn scope_flags_are_consistent() {
    assert!(!McpScope::Disabled.can_read());
    assert!(!McpScope::Disabled.can_write());
    assert!(McpScope::ReadOnly.can_read());
    assert!(!McpScope::ReadOnly.can_write());
    assert!(McpScope::ProjectRw.can_read());
    assert!(McpScope::ProjectRw.can_write());
}

#[test]
fn token_hash_is_stable_and_agent_lookup_works() -> AppResult<()> {
    let db = memdb();
    let created = auth::create_agent(&db, "lookup", "查询测试")?;
    assert!(created.token.starts_with("tdm_"));
    let row = db.with_conn(|c| auth::find_agent_by_token(c, &created.token))?;
    assert!(row.is_some(), "正确 token 应能解析身份");
    let wrong = db.with_conn(|c| auth::find_agent_by_token(c, "tdm_wrong"))?;
    assert!(wrong.is_none());
    assert!(
        !db.with_conn(|c| auth::has_project_grant(c, &row.unwrap().row_id, "p"))?,
        "无授权时应为 false"
    );
    Ok(())
}

#[test]
fn token_rotation_invalidates_the_previous_token_and_returns_the_same_identity() {
    let db = memdb();
    let created = auth::create_agent(&db, "rotate", "轮换测试").unwrap();
    let rotated = auth::rotate_agent_token(&db, &created.info.id).unwrap();

    assert_eq!(rotated.info.id, created.info.id);
    assert_ne!(rotated.token, created.token);
    let old = db
        .with_conn(|conn| auth::find_agent_by_token(conn, &created.token))
        .unwrap();
    let new = db
        .with_conn(|conn| auth::find_agent_by_token(conn, &rotated.token))
        .unwrap();
    assert!(old.is_none(), "轮换提交后旧 token 应立即失效");
    assert_eq!(new.unwrap().row_id, created.info.id);

    let stored_hash: String = db
        .with_conn(|conn| {
            conn.query_row(
                "SELECT token_hash FROM mcp_agents WHERE id = ?1",
                rusqlite::params![created.info.id],
                |row| row.get(0),
            )
            .map_err(crate::error::AppError::from)
        })
        .unwrap();
    assert_ne!(stored_hash, rotated.token);
    assert_eq!(stored_hash, auth::sha256_hex(&rotated.token));
}

#[test]
fn revoking_a_project_grant_blocks_the_next_read() {
    let db = memdb();
    let project = create_project_impl(&db, proj_input("撤权项目")).unwrap();
    let (agent, _) = make_agent(&db, "grant-revoke", "project_rw");
    auth::grant_project(&db, &agent.row_id, &project.id).unwrap();
    let ctx = ctx_for(&db, &agent);

    let loaded = call_ok(
        &ctx,
        "taskdock_get_project",
        json!({ "project_id": project.id }),
    );
    let root = project.workspace_project_id.clone().unwrap();
    assert_eq!(loaded["projectId"], root, "详情身份是项目根");
    assert_eq!(loaded["id"], root);

    let info = auth::revoke_project(&db, &agent.row_id, &project.id).unwrap();
    assert!(!info.granted_project_ids.contains(&project.id));
    let denied = rpc_err(
        &ctx,
        "taskdock_get_project",
        json!({ "project_id": project.id }),
    );
    assert_eq!(denied.code, crate::mcp::protocol::ERR_FORBIDDEN);
}

#[test]
fn audit_page_is_bounded_and_excludes_operation_payloads() {
    let db = memdb();
    let created = auth::create_agent(&db, "audit-ui", "审计 UI").unwrap();
    db.with_conn(|conn| {
        for index in 0..3 {
            crate::mcp::audit::write(
                conn,
                &crate::mcp::audit::AuditEntry {
                    agent_row_id: Some(&created.info.id),
                    agent_id: &created.info.agent_id,
                    action: "taskdock_update_project",
                    entity_type: "project",
                    entity_id: &format!("project-{index}"),
                    request_id: &format!("request-{index}"),
                    success: index != 1,
                    authz: index != 1,
                    detail: "PRIVATE_DETAIL_SENTINEL",
                    result_json: "PRIVATE_RESULT_SENTINEL",
                },
            )?;
        }
        Ok(())
    })
    .unwrap();

    let first = db
        .with_read(|conn| crate::mcp::audit::list_page(conn, 0, 2))
        .unwrap();
    let second = db
        .with_read(|conn| crate::mcp::audit::list_page(conn, 2, 2))
        .unwrap();
    assert_eq!(first.total, 3);
    assert_eq!(first.items.len(), 2);
    assert_eq!(second.items.len(), 1);
    assert_eq!(first.items[0].error_category, None);
    assert_eq!(
        first.items[1].error_category.as_deref(),
        Some("authorization_denied")
    );

    let public = serde_json::to_string(&first).unwrap();
    assert!(!public.contains("PRIVATE_DETAIL_SENTINEL"));
    assert!(!public.contains("PRIVATE_RESULT_SENTINEL"));
    assert!(!public.contains("request-"));

    let clamped = db
        .with_read(|conn| crate::mcp::audit::list_page(conn, 0, u32::MAX))
        .unwrap();
    assert_eq!(clamped.limit, 100);
}

// ── 资源能力授权（任务 / 笔记 / 工作流 / 文件工作区）────────────────

#[test]
fn task_tools_are_denied_by_default_and_unlocked_by_capability() {
    let db = memdb();
    let (agent, _) = make_agent(&db, "tasks-cap", "project_rw");
    let ctx = ctx_for(&db, &agent);

    // 默认最小权限：没有 capabilities 时列表直接拒绝（不是空列表）。
    let denied = rpc_err(&ctx, "taskdock_list_tasks", json!({}));
    assert_eq!(denied.code, crate::mcp::protocol::ERR_FORBIDDEN);

    crate::mcp::permissions::grant(&db, &agent.row_id, "tasks.read", "").unwrap();
    let list = call_ok(&ctx, "taskdock_list_tasks", json!({ "limit": 5 }));
    assert!(list.as_array().is_some());

    // 撤销后下一次调用立即拒绝，无需重启服务。
    crate::mcp::permissions::revoke(&db, &agent.row_id, "tasks.read", "").unwrap();
    let denied_again = rpc_err(&ctx, "taskdock_list_tasks", json!({}));
    assert_eq!(denied_again.code, crate::mcp::protocol::ERR_FORBIDDEN);
}

#[test]
fn task_write_requires_global_capability_and_rejects_stale_version() {
    let db = memdb();
    let (agent, _) = make_agent(&db, "tasks-write", "project_rw");
    crate::mcp::permissions::grant(&db, &agent.row_id, "tasks.read", "").unwrap();
    crate::mcp::permissions::grant(&db, &agent.row_id, "tasks.write", "").unwrap();
    let ctx = ctx_for(&db, &agent);

    let created = call_ok(
        &ctx,
        "taskdock_create_task",
        json!({ "title": "MCP 创建的任务", "description": "由 Agent 写入" }),
    );
    let task_id = created["id"].as_str().unwrap();
    let updated_at = created["updated_at"].as_str().unwrap();

    let conflict = tool_err(
        &ctx,
        "taskdock_update_task",
        json!({
            "task_id": task_id,
            "expected_updated_at": "2000-01-01T00:00:00.000Z",
            "title": "覆盖标题"
        }),
    );
    assert!(
        conflict.user_message().contains("已被其他操作更新"),
        "应明确返回冲突，而不是静默覆盖: {}",
        conflict.user_message()
    );

    let updated = call_ok(
        &ctx,
        "taskdock_update_task",
        json!({
            "task_id": task_id,
            "expected_updated_at": updated_at,
            "title": "MCP 更新后的任务"
        }),
    );
    assert_eq!(updated["title"], "MCP 更新后的任务");
    // 未传 description：保留原值，不得清空
    assert_eq!(updated["description"], "由 Agent 写入");
    assert_eq!(updated["status"], "pending");
}

#[test]
fn notes_are_owned_by_creator_and_private_to_other_agents() {
    let db = memdb();
    let (agent_a, _) = make_agent(&db, "notes-a", "project_rw");
    let (agent_b, _) = make_agent(&db, "notes-b", "project_rw");
    crate::mcp::permissions::grant(&db, &agent_a.row_id, "notes.write", "").unwrap();
    let ctx_a = ctx_for(&db, &agent_a);
    let ctx_b = ctx_for(&db, &agent_b);

    let created = call_ok(
        &ctx_a,
        "taskdock_create_note",
        json!({ "title": "开发笔记", "content": "分析结论：复用服务层。" }),
    );
    let note_id = created["id"].as_str().unwrap();

    let read_back = call_ok(&ctx_a, "taskdock_get_note", json!({ "note_id": note_id }));
    assert_eq!(read_back["content"], "分析结论：复用服务层。");

    // 另一个 Agent 默认不可读：这是私人笔记边界，不是“空结果”。
    let denied = rpc_err(&ctx_b, "taskdock_get_note", json!({ "note_id": note_id }));
    assert_eq!(denied.code, crate::mcp::protocol::ERR_FORBIDDEN);

    // 精确授权后 B 可以读，但不因一次授权获得全部笔记列表能力。
    crate::mcp::permissions::grant(&db, &agent_b.row_id, "notes.read", note_id).unwrap();
    let shared = call_ok(&ctx_b, "taskdock_get_note", json!({ "note_id": note_id }));
    assert_eq!(shared["id"], note_id);
    let list_denied = rpc_err(&ctx_b, "taskdock_list_notes", json!({}));
    assert_eq!(list_denied.code, crate::mcp::protocol::ERR_FORBIDDEN);
}

#[test]
fn workspace_read_is_confined_to_granted_root() {
    let db = memdb();
    let (agent, _) = make_agent(&db, "workspace", "project_rw");
    crate::mcp::permissions::grant(&db, &agent.row_id, "workspace.read", "").unwrap();
    let ctx = ctx_for(&db, &agent);

    let base = std::env::temp_dir().join(format!("taskdock-mcp-ws-{}", uuid::Uuid::new_v4()));
    let root = base.join("root");
    std::fs::create_dir_all(&root).unwrap();
    std::fs::write(root.join("inside.txt"), "hello workspace").unwrap();
    let outside = base.join("outside.txt");
    std::fs::write(&outside, "secret").unwrap();

    // 未授权根目录前，任何路径都拒绝。
    let denied = rpc_err(
        &ctx,
        "taskdock_read_workspace_text",
        json!({ "path": root.join("inside.txt").to_string_lossy() }),
    );
    assert_eq!(denied.code, crate::mcp::protocol::ERR_FORBIDDEN);

    crate::mcp::permissions::grant_root(&db, &agent.row_id, &root.to_string_lossy()).unwrap();
    let read = call_ok(
        &ctx,
        "taskdock_read_workspace_text",
        json!({ "path": root.join("inside.txt").to_string_lossy() }),
    );
    assert_eq!(read["content"], "hello workspace");

    // 越界路径（含 `..` 穿越与同级文件）必须拒绝。
    for path in [
        outside.to_string_lossy().to_string(),
        root.join("..")
            .join("outside.txt")
            .to_string_lossy()
            .to_string(),
    ] {
        let denied = rpc_err(
            &ctx,
            "taskdock_read_workspace_text",
            json!({ "path": path }),
        );
        assert_eq!(
            denied.code,
            crate::mcp::protocol::ERR_FORBIDDEN,
            "越界路径必须拒绝: {path}"
        );
    }

    let _ = std::fs::remove_dir_all(&base);
}

#[test]
fn audit_prune_clears_payload_before_metadata_and_keeps_retry_window() {
    let db = memdb();
    let created = auth::create_agent(&db, "audit-prune", "审计清理").unwrap();
    let now = chrono::Utc::now();
    let stamp = |days: i64| {
        (now - chrono::Duration::days(days))
            .format("%Y-%m-%dT%H:%M:%S%.3fZ")
            .to_string()
    };
    db.with_conn(|conn| {
        for (id, days, result, request) in [
            ("old-payload", 10i64, "{}", "req-old"),
            ("fresh", 3, "{}", "req-fresh"),
            ("very-old", 40, "", ""),
        ] {
            conn.execute(
                "INSERT INTO mcp_audit_log
                   (id, agent_row_id, agent_id, action, entity_type, entity_id, request_id,
                    success, authz, detail, result_json, created_at)
                 VALUES (?1, ?2, 'audit-prune', 'taskdock_update_project', 'project', '',
                         ?3, 1, 1, 'ok', ?4, ?5)",
                rusqlite::params![id, created.info.id, request, result, stamp(days)],
            )?;
        }
        Ok(())
    })
    .unwrap();

    let report = db
        .with_conn(|conn| crate::mcp::audit::prune(conn, 30, 7))
        .unwrap();
    assert_eq!(report.deleted_rows, 1, "只删除超出元数据保留期的行");
    assert_eq!(report.cleared_payloads, 1, "只清空超出幂等窗口的载荷");
    assert_eq!(report.replayable_rows, 1, "窗口内记录必须仍可重放");

    // 参数边界：载荷窗口不得大于元数据窗口。
    let invalid = db.with_conn(|conn| crate::mcp::audit::prune(conn, 7, 30));
    assert!(invalid.is_err());
}

#[test]
fn capability_grant_requires_known_capability_and_existing_resource() {
    let db = memdb();
    let (agent, _) = make_agent(&db, "caps-validate", "project_rw");
    assert!(crate::mcp::permissions::grant(&db, &agent.row_id, "root.everything", "").is_err());
    assert!(
        crate::mcp::permissions::grant(&db, &agent.row_id, "tasks.read", "missing-task").is_err(),
        "不存在的资源 id 不得登记授权"
    );
    let caps = crate::mcp::permissions::grant(&db, &agent.row_id, "tasks.read", "").unwrap();
    assert_eq!(caps.len(), 1);
    assert_eq!(caps[0].resource_id, "");

    // knowledge.read：知识库级授权必须指向真实知识库。
    db.with_conn(|c| {
        c.execute(
            "INSERT INTO knowledge_bases(id,name,description,kind,created_at,updated_at)
             VALUES('kb-cap','资料','','personal','2026-11-18T00:00:00Z','2026-11-18T00:00:00Z')",
            [],
        )?;
        Ok::<_, crate::error::AppError>(())
    })
    .unwrap();
    assert!(
        crate::mcp::permissions::grant(&db, &agent.row_id, "knowledge.read", "missing-kb").is_err()
    );
    let caps =
        crate::mcp::permissions::grant(&db, &agent.row_id, "knowledge.read", "kb-cap").unwrap();
    assert!(caps
        .iter()
        .any(|cap| cap.capability == "knowledge.read" && cap.resource_id == "kb-cap"));
}

#[test]
fn knowledge_document_existence_is_not_leaked() {
    let db = memdb();
    let (_, _) = seed_capability_fixture(&db);
    // 只授权 kb-a；doc-a 所属 kb-a 可读，插入一个 kb-b 文档用于「存在但无权限」。
    db.with_conn(|conn| {
        conn.execute(
            "INSERT INTO knowledge_bases(id,name,description,kind,created_at,updated_at) \
             VALUES('kb-b','其他库','','personal','2026-11-18T00:00:00Z','2026-11-18T00:00:00Z')",
            [],
        )?;
        conn.execute(
            "INSERT INTO knowledge_documents(id,kb_id,title,source_kind,source_mode,mime,size_bytes,content,content_hash,status,error,chunk_count,created_at,updated_at) \
             VALUES('doc-b','kb-b','秘密','text','imported','text/plain',4,'secret','h','indexed','',0,'2026-11-18T00:00:00Z','2026-11-18T00:00:00Z')",
            [],
        )?;
        Ok::<_, crate::error::AppError>(())
    })
    .unwrap();
    let (agent, _) = make_agent(&db, "leak-check", "readonly");
    crate::mcp::permissions::grant(&db, &agent.row_id, "knowledge.read", "kb-a").unwrap();
    let ctx = ctx_for(&db, &agent);

    let denied = rpc_err(
        &ctx,
        "taskdock_get_knowledge_document",
        json!({ "document_id": "doc-b" }),
    );
    let missing = rpc_err(
        &ctx,
        "taskdock_get_knowledge_document",
        json!({ "document_id": "does-not-exist" }),
    );
    assert_eq!(
        denied.message, missing.message,
        "存在性与授权失败必须统一文案"
    );
    assert!(denied.message.contains("不存在或不可访问"));
}

/// 契约 1：没有任何 `knowledge.read` 时，列表/搜索/详情全部拒绝。
#[test]
fn knowledge_tools_deny_without_read_grant() {
    let db = memdb();
    seed_capability_fixture(&db);
    seed_scope_extras(&db);
    seed_knowledge_scope_extras(&db);
    let (agent, _) = make_agent(&db, "no-knowledge-grant", "project_rw");
    let ctx = ctx_for(&db, &agent);

    let list = rpc_err(&ctx, "taskdock_list_knowledge_bases", json!({}));
    assert!(list.message.contains("knowledge.read"), "{list:?}");
    let search = rpc_err(
        &ctx,
        "taskdock_search_knowledge",
        json!({ "query": "Alpha" }),
    );
    assert!(search.message.contains("knowledge.read"), "{search:?}");
    let detail = rpc_err(
        &ctx,
        "taskdock_get_knowledge_document",
        json!({ "document_id": "doc-a" }),
    );
    assert!(detail.message.contains("不存在或不可访问"), "{detail:?}");
}

/// 契约 2：全局 `knowledge.read` 只覆盖全局库；项目私有库仍需该项目 Grant。
#[test]
fn knowledge_global_read_covers_only_global_bases() {
    let db = memdb();
    seed_capability_fixture(&db);
    seed_scope_extras(&db);
    seed_knowledge_scope_extras(&db);
    let (agent, _) = make_agent(&db, "global-reader", "project_rw");
    crate::mcp::permissions::grant(&db, &agent.row_id, "knowledge.read", "").unwrap();
    let ctx = ctx_for(&db, &agent);

    let listed = call_ok(&ctx, "taskdock_list_knowledge_bases", json!({}));
    let ids = kb_ids_of(&listed);
    assert_eq!(ids, vec!["kb-g".to_string()], "只应看到全局库: {listed}");
    assert_eq!(listed["knowledgeBases"][0]["access"], "global");

    // 项目私有库（哪怕没有任何项目归属差异）需要该项目 Grant，当前没有。
    for doc in ["doc-a", "doc-b"] {
        let denied = rpc_err(
            &ctx,
            "taskdock_get_knowledge_document",
            json!({ "document_id": doc }),
        );
        assert!(denied.message.contains("不存在或不可访问"), "{denied:?}");
    }
    let missing = rpc_err(
        &ctx,
        "taskdock_get_knowledge_document",
        json!({ "document_id": "doc-not-exist" }),
    );
    assert_eq!(
        denied_message(&ctx, "doc-a"),
        missing.message,
        "文案必须一致"
    );
    // 全局库可读；搜索默认范围也只有全局库。
    let doc = call_ok(
        &ctx,
        "taskdock_get_knowledge_document",
        json!({ "document_id": "doc-g" }),
    );
    assert!(doc["content"].as_str().unwrap().contains("Global"));
    let hits = call_ok(
        &ctx,
        "taskdock_search_knowledge",
        json!({ "query": "Global" }),
    );
    let hit_docs: Vec<&str> = hits["hits"]
        .as_array()
        .unwrap()
        .iter()
        .filter_map(|h| h["documentId"].as_str())
        .collect();
    assert_eq!(hit_docs, vec!["doc-g"], "搜索不得越界到项目私有库: {hits}");
    // 显式请求无权库：按「不在授权范围内」处理，不泄露其存在性。
    let denied = rpc_err(
        &ctx,
        "taskdock_search_knowledge",
        json!({ "query": "Beta", "kb_ids": ["kb-b"] }),
    );
    assert!(denied.message.contains("不在授权范围内"), "{denied:?}");
}

/// 契约 3：项目 Grant 只放行该项目私有库，不影响其他项目。
#[test]
fn knowledge_project_grant_scoped_to_granted_project() {
    let db = memdb();
    let (project_a, project_b) = seed_capability_fixture(&db);
    seed_scope_extras(&db);
    seed_knowledge_scope_extras(&db);
    let (agent, _) = make_agent(&db, "project-reader", "project_rw");
    crate::mcp::permissions::grant(&db, &agent.row_id, "knowledge.read", "").unwrap();
    // 只授予 A；B 没有 Grant。
    crate::mcp::auth::grant_project(&db, &agent.row_id, &project_a).unwrap();
    let ctx = ctx_for(&db, &agent);
    let _ = project_b;

    let listed = call_ok(&ctx, "taskdock_list_knowledge_bases", json!({}));
    let ids = kb_ids_of(&listed);
    assert!(ids.contains(&"kb-g".to_string()), "{listed}");
    assert!(ids.contains(&"kb-a".to_string()), "{listed}");
    assert!(
        !ids.contains(&"kb-b".to_string()),
        "无 B Grant 不得看到 B 私有库: {listed}"
    );
    let access = |id: &str| {
        listed["knowledgeBases"]
            .as_array()
            .unwrap()
            .iter()
            .find(|b| b["id"] == id)
            .map(|b| b["access"].as_str().unwrap_or_default().to_string())
            .unwrap_or_default()
    };
    assert_eq!(access("kb-a"), "project");
    assert_eq!(access("kb-g"), "global");

    // A 可读；B 与不存在同一文案，不泄露存在性。
    let ok = call_ok(
        &ctx,
        "taskdock_get_knowledge_document",
        json!({ "document_id": "doc-a" }),
    );
    assert!(ok["content"].as_str().unwrap().contains("Alpha"));
    let denied = rpc_err(
        &ctx,
        "taskdock_get_knowledge_document",
        json!({ "document_id": "doc-b" }),
    );
    assert!(denied.message.contains("不存在或不可访问"), "{denied:?}");
    assert_eq!(
        denied.message,
        denied_message(&ctx, "doc-not-exist"),
        "文案必须一致"
    );

    // 搜索按同一授权：A 可、B 拒绝。
    let hits = call_ok(
        &ctx,
        "taskdock_search_knowledge",
        json!({ "query": "Alpha", "kb_ids": ["kb-a"] }),
    );
    assert_eq!(hits["hits"].as_array().unwrap().len(), 1, "{hits}");
    let scope_denied = rpc_err(
        &ctx,
        "taskdock_search_knowledge",
        json!({ "query": "Beta", "kb_ids": ["kb-b"] }),
    );
    assert!(
        scope_denied.message.contains("不在授权范围内"),
        "{scope_denied:?}"
    );
}
