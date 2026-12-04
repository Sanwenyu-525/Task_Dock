//! MCP 模块测试：授权、项目隔离、并发冲突、幂等、审计与 bridge 降级。分片 01/04。

use super::*;

// ── v94 项目身份契约：项目根读模型 / 计划聚合 ────────────────────────

/// 列表/详情/计划读工具必须暴露统一身份：projectId=根、planId=计划。
#[test]
fn project_tools_expose_root_identity_and_plan_roundtrip() {
    let db = memdb();
    let (agent, _) = make_agent(&db, "root-id", "project_rw");
    grant_project_capabilities(&db, &agent.row_id);
    let ctx = ctx_for(&db, &agent);

    let created = call_ok(
        &ctx,
        "taskdock_create_project",
        json!({ "name": "身份契约项目", "description": "desc", "requestId": "id-1" }),
    );
    let root = created["projectId"].as_str().unwrap().to_string();
    let plan_id = created["activePlanId"].as_str().unwrap().to_string();

    // 1) 列表返回根行：projectId=id=根、activePlanId 非空、无重复计划行。
    let listed = call_ok(&ctx, "taskdock_list_projects", json!({}));
    let rows = listed.as_array().unwrap();
    assert_eq!(
        rows.len(),
        1,
        "同一项目只应有一行（不再按计划行展开）: {rows:?}"
    );
    assert_eq!(rows[0]["projectId"], root);
    assert_eq!(rows[0]["id"], root, "兼容字段 id 必须等于项目根");
    assert_eq!(rows[0]["lifecycleStatus"], "active");
    assert_eq!(
        rows[0]["activePlanId"],
        plan_id.as_str(),
        "activePlanId 非空"
    );
    assert_eq!(rows[0]["planCount"], 1);
    assert_eq!(rows[0]["revision"], 1, "根 revision 从 1 起步");

    // 2) get_project 读根详情：projectId=根，plans 含 activePlanId 且元素带 planId/projectId。
    let detail = call_ok(&ctx, "taskdock_get_project", json!({ "project_id": root }));
    assert_eq!(detail["projectId"], root);
    assert_eq!(detail["id"], root);
    assert_eq!(detail["lifecycleStatus"], "active");
    assert_eq!(detail["activePlanId"], plan_id.as_str());
    let plans = detail["plans"].as_array().unwrap();
    assert_eq!(plans.len(), 1);
    assert_eq!(plans[0]["planId"], plan_id.as_str());
    assert_eq!(plans[0]["projectId"], root);
    assert_eq!(plans[0]["id"], plan_id.as_str(), "计划行 id 仍是计划 ID");
    assert_eq!(plans[0]["revision"], 1);

    // 3) get_plan 读计划摘要：planId=计划、projectId=根。
    let plan = call_ok(&ctx, "taskdock_get_plan", json!({ "plan_id": plan_id }));
    assert_eq!(plan["planId"], plan_id.as_str());
    assert_eq!(plan["projectId"], root);
    assert_eq!(plan["status"], "planning");
    assert_eq!(plan["revision"], 1);

    // 4) 身份防混用：传项目根 ID 调 get_plan → Validation 明确指路。
    let err = tool_err(&ctx, "taskdock_get_plan", json!({ "plan_id": root }));
    let message = err.to_string();
    assert!(message.contains("项目根 ID"), "{message}");
    assert!(message.contains("taskdock_get_project"), "{message}");

    // 5) 解析不出的 ID 与「存在但无权」使用同一外部语义，不形成存在性侧信道。
    let missing_plan = rpc_err(
        &ctx,
        "taskdock_get_plan",
        json!({ "plan_id": "no-such-plan" }),
    );
    assert_eq!(missing_plan.code, crate::mcp::protocol::ERR_FORBIDDEN);
    assert_eq!(missing_plan.message, "计划不存在或不可访问");
    let missing_root = rpc_err(
        &ctx,
        "taskdock_get_project",
        json!({ "project_id": "no-such-root" }),
    );
    assert_eq!(missing_root.code, crate::mcp::protocol::ERR_FORBIDDEN);
    assert_eq!(missing_root.message, "项目不存在或不可访问");
}

/// update_project 只写项目根聚合（根 revision / 生命周期），
/// update_plan 只写计划聚合（计划 revision / 执行状态），互不串写。
#[test]
fn update_project_targets_root_and_update_plan_targets_plan() {
    let db = memdb();
    let (root, plan, plan_revision) = make_rooted_project(&db, "聚合拆分项目");
    let (agent, _) = make_agent(&db, "agg", "project_rw");
    grant_project_capabilities(&db, &agent.row_id);
    auth::grant_project(&db, &agent.row_id, &root).unwrap();
    let ctx = ctx_for(&db, &agent);

    // 1) 用 projectId 更新根：lifecycle_status=archived → 根 lifecycle 变、
    //    计划执行状态不变；根 revision 递增、计划 revision 不变。
    let root_rev_before = root_revision(&db, &root);
    let updated = call_ok(
        &ctx,
        "taskdock_update_project",
        json!({
            "project_id": root,
            "expected_revision": root_rev_before,
            "lifecycle_status": "archived",
            "goal": "根目标",
        }),
    );
    assert_eq!(updated["lifecycleStatus"], "archived");
    assert_eq!(
        updated["revision"],
        root_rev_before + 1,
        "写成功根 revision +1"
    );
    assert_eq!(updated["projectId"], root);
    let plan_after_root_update = call_ok(&ctx, "taskdock_get_plan", json!({ "plan_id": plan }));
    assert_eq!(
        plan_after_root_update["status"], "planning",
        "归档不影响计划执行状态"
    );
    assert_eq!(
        plan_after_root_update["revision"], plan_revision,
        "根写不得消耗计划 revision"
    );

    // 2) 默认仍包含 archived 项目；include_archived=false 才排除。
    let listed = call_ok(&ctx, "taskdock_list_projects", json!({}));
    assert!(listed
        .as_array()
        .unwrap()
        .iter()
        .any(|r| r["projectId"] == root));
    let active_only = call_ok(
        &ctx,
        "taskdock_list_projects",
        json!({ "include_archived": false }),
    );
    assert!(!active_only
        .as_array()
        .unwrap()
        .iter()
        .any(|r| r["projectId"] == root));

    // 3) 传旧计划 ID → 归一根后更新成功，返回身份是根。
    let via_plan = call_ok(
        &ctx,
        "taskdock_update_project",
        json!({
            "project_id": plan,
            "expected_revision": root_rev_before + 1,
            "name": "经计划 ID 改根",
        }),
    );
    assert_eq!(via_plan["id"], root, "旧计划 ID 入参必须归一到根");
    assert_eq!(via_plan["projectId"], root);
    assert_eq!(via_plan["revision"], root_rev_before + 2);

    // 4) 旧执行状态字段被拒绝并指路 taskdock_update_plan；根与计划都不被改动。
    let err = tool_err(
        &ctx,
        "taskdock_update_project",
        json!({
            "project_id": root,
            "expected_revision": root_rev_before + 2,
            "status": "in_progress",
        }),
    );
    let message = err.to_string();
    assert!(message.contains("taskdock_update_plan"), "{message}");
    assert!(message.contains("in_progress"), "{message}");

    // 5) update_plan 改执行状态：计划 revision 递增，根 revision 与 lifecycle 不变。
    let root_rev_before_plan = root_revision(&db, &root);
    let plan_updated = call_ok(
        &ctx,
        "taskdock_update_plan",
        json!({
            "plan_id": plan,
            "expected_revision": plan_revision,
            "status": "in_progress",
        }),
    );
    assert_eq!(plan_updated["status"], "in_progress");
    assert_eq!(
        plan_updated["revision"],
        plan_revision + 1,
        "计划写 revision +1"
    );
    assert_eq!(
        root_revision(&db, &root),
        root_rev_before_plan,
        "计划执行状态不得改动项目根 revision"
    );
    let detail = call_ok(&ctx, "taskdock_get_project", json!({ "project_id": root }));
    assert_eq!(
        detail["lifecycleStatus"], "archived",
        "计划写不得改动项目生命周期"
    );
    assert_eq!(detail["activePlanId"], plan.as_str());

    // 6) update_plan 传项目根 ID → Validation 指路（身份防混用，写路径同样生效）。
    let err = tool_err(
        &ctx,
        "taskdock_update_plan",
        json!({ "plan_id": root, "expected_revision": 1, "status": "paused" }),
    );
    let message = err.to_string();
    assert!(message.contains("项目根 ID"), "{message}");
    assert!(message.contains("taskdock_update_project"), "{message}");

    // 7) lifecycle_status 与旧兼容字段 status 冲突 → Validation。
    let err = tool_err(
        &ctx,
        "taskdock_update_project",
        json!({
            "project_id": root,
            "expected_revision": root_rev_before + 2,
            "lifecycle_status": "active",
            "status": "archived",
        }),
    );
    assert!(err.to_string().contains("同时提供"), "{err}");
}

/// 计划写工具的资源身份：`resource_kind=plan`、`resource_id=PlanId`、
/// `project_id=项目根`、`revision=计划 revision`；事件 `kind=plan` 且带 planId。
#[test]
fn plan_update_records_plan_resource_identity_and_event() {
    use crate::agent_access::operations::{OperationQuery, OperationStatus};

    let db = memdb();
    let (root, plan, plan_revision) = make_rooted_project(&db, "计划资源身份");
    let (agent, _) = make_agent(&db, "plan-res", "project_rw");
    grant_project_capabilities(&db, &agent.row_id);
    auth::grant_project(&db, &agent.row_id, &root).unwrap();
    let (emit, log) = collector();
    let ctx = ToolCtx {
        db: db.clone(),
        agent: agent.clone(),
        emit,
    };

    let updated = call_ok(
        &ctx,
        "taskdock_update_plan",
        json!({
            "plan_id": plan,
            "expected_revision": plan_revision,
            "status": "in_progress",
        }),
    );
    assert_eq!(updated["revision"], plan_revision + 1);

    let query = OperationQuery {
        agent_id: Some("plan-res".into()),
        resource_kind: Some("plan".into()),
        ..Default::default()
    };
    let (ops, page) = crate::agent_access::operations::list(&db, &query).unwrap();
    assert_eq!(page.total, 1, "计划写只产生一条 plan 操作: {ops:?}");
    let op = &ops[0];
    assert_eq!(op.status, OperationStatus::Committed);
    assert_eq!(op.action, "taskdock_update_plan");
    assert_eq!(op.resource_id, plan, "resource_id 必须是 PlanId");
    assert_eq!(op.project_id, root, "计划操作必须同时记录所属项目根");
    assert_eq!(
        op.revision,
        Some(plan_revision + 1),
        "revision 是计划 revision，不是根 revision"
    );
    assert_ne!(
        op.resource_id, op.project_id,
        "不能把 PlanId 伪装成 ProjectId"
    );

    let events = log.lock().unwrap();
    let event = events
        .iter()
        .find(|e| e.kind == "plan")
        .expect("计划更新必须发 plan 事件");
    assert_eq!(event.plan_id.as_deref(), Some(plan.as_str()));
    assert_eq!(event.project_id.as_deref(), Some(root.as_str()));
    assert_eq!(event.revision, Some(plan_revision + 1));
}

/// 计划工具拒绝项目根字段：不能让调用方以为写成功。
#[test]
fn plan_update_rejects_project_root_fields() {
    let db = memdb();
    let (root, plan, plan_revision) = make_rooted_project(&db, "计划拒绝根字段");
    let (agent, _) = make_agent(&db, "plan-mirror", "project_rw");
    grant_project_capabilities(&db, &agent.row_id);
    auth::grant_project(&db, &agent.row_id, &root).unwrap();
    let ctx = ctx_for(&db, &agent);

    for field in ["name", "description", "target_date"] {
        let mut args = serde_json::Map::new();
        args.insert("plan_id".into(), json!(plan));
        args.insert("expected_revision".into(), json!(plan_revision));
        args.insert(field.into(), json!("值"));
        let err = tool_err(&ctx, "taskdock_update_plan", Value::Object(args));
        let message = err.to_string();
        assert!(message.contains(field), "{field} 必须被明确拒绝: {message}");
        assert!(
            message.contains("taskdock_update_project"),
            "{field} 拒绝时必须指路项目根工具: {message}"
        );
    }
    // 拒绝路径不得推进计划 revision。
    let plan_after = call_ok(&ctx, "taskdock_get_plan", json!({ "plan_id": plan }));
    assert_eq!(plan_after["revision"], plan_revision);
}

/// 根与计划是两个独立聚合：expected_revision 各自过期各自冲突。
#[test]
fn expected_revision_conflicts_are_per_aggregate() {
    let db = memdb();
    let (root, plan, plan_revision) = make_rooted_project(&db, "并发冲突项目");
    let (agent, _) = make_agent(&db, "conflict", "project_rw");
    grant_project_capabilities(&db, &agent.row_id);
    auth::grant_project(&db, &agent.row_id, &root).unwrap();
    let ctx = ctx_for(&db, &agent);

    // 根 revision 过期 → Conflict（携带当前根 revision）
    let root_rev = root_revision(&db, &root);
    let _ = call_ok(
        &ctx,
        "taskdock_update_project",
        json!({ "project_id": root, "expected_revision": root_rev, "name": "先写根" }),
    );
    let payload = tool_err_payload(
        &ctx,
        "taskdock_update_project",
        json!({ "project_id": root, "expected_revision": root_rev, "name": "迟到根写入" }),
    );
    assert_eq!(payload["error"], "CONFLICT");
    assert!(
        payload["message"].as_str().unwrap().contains("当前"),
        "{payload}"
    );

    // 计划 revision 过期 → Conflict（计划聚合自己的令牌）
    let _ = call_ok(
        &ctx,
        "taskdock_update_plan",
        json!({ "plan_id": plan, "expected_revision": plan_revision, "status": "in_progress" }),
    );
    let payload = tool_err_payload(
        &ctx,
        "taskdock_update_plan",
        json!({ "plan_id": plan, "expected_revision": plan_revision, "status": "paused" }),
    );
    assert_eq!(payload["error"], "CONFLICT");
    assert!(
        payload["message"].as_str().unwrap().contains("当前"),
        "{payload}"
    );
}

/// 计划工具与项目工具共用同一根授权：无 grant 拒绝、撤销立即生效。
#[test]
fn plan_tools_respect_grants_and_revocation() {
    let db = memdb();
    let (root_a, plan_a, _) = make_rooted_project(&db, "A 项目");
    let (root_b, plan_b, _) = make_rooted_project(&db, "B 项目");
    let (agent_a, _) = make_agent(&db, "plan-a", "project_rw");
    let (agent_b, _) = make_agent(&db, "plan-b", "project_rw");
    grant_project_capabilities(&db, &agent_a.row_id);
    grant_project_capabilities(&db, &agent_b.row_id);
    auth::grant_project(&db, &agent_a.row_id, &root_a).unwrap();
    auth::grant_project(&db, &agent_b.row_id, &root_b).unwrap();
    let ctx_a = ctx_for(&db, &agent_a);
    let ctx_b = ctx_for(&db, &agent_b);

    // 1) A 不能读/改 B 的计划（无 grant → FORBIDDEN）。
    let denied = rpc_err(&ctx_a, "taskdock_get_plan", json!({ "plan_id": plan_b }));
    assert_eq!(denied.code, crate::mcp::protocol::ERR_FORBIDDEN);
    let denied = rpc_err(
        &ctx_a,
        "taskdock_update_plan",
        json!({ "plan_id": plan_b, "expected_revision": 1, "status": "in_progress" }),
    );
    assert_eq!(denied.code, crate::mcp::protocol::ERR_FORBIDDEN);
    // B 改自己的计划成功（计划 revision +1）。
    let updated = call_ok(
        &ctx_b,
        "taskdock_update_plan",
        json!({ "plan_id": plan_b, "expected_revision": 1, "status": "in_progress" }),
    );
    assert_eq!(updated["revision"], 2);
    assert_eq!(updated["id"], plan_b, "update_plan 返回计划身份");
    assert_eq!(
        updated["workspace_project_id"], root_b,
        "计划行携带所属项目根"
    );

    // 2) 撤销授权后，对项目与计划的读写全部立即拒绝（无缓存窗口）。
    auth::revoke_project(&db, &agent_a.row_id, &root_a).unwrap();
    for (name, args) in [
        ("taskdock_get_plan", json!({ "plan_id": plan_a })),
        (
            "taskdock_update_plan",
            json!({ "plan_id": plan_a, "expected_revision": 1, "status": "paused" }),
        ),
        (
            "taskdock_update_project",
            json!({ "project_id": root_a, "expected_revision": 1, "name": "撤权后写入" }),
        ),
        ("taskdock_get_project", json!({ "project_id": root_a })),
    ] {
        let denied = rpc_err(&ctx_a, name, args);
        assert_eq!(
            denied.code,
            crate::mcp::protocol::ERR_FORBIDDEN,
            "{name} 撤权后必须拒绝"
        );
    }
}

// ── 工具发现 ─────────────────────────────────────────────────────────

#[test]
fn tool_defs_are_complete_and_unique() {
    let defs = crate::mcp::tools::tool_defs();
    assert!(defs.len() >= 18, "原始 18 个工具不得减少");
    for original in [
        "taskdock_list_projects",
        "taskdock_get_project",
        "taskdock_update_project",
        // v94 身份契约工具：计划聚合读写（旧工具不删除）。
        "taskdock_get_plan",
        "taskdock_update_plan",
        "taskdock_create_feature",
        "taskdock_get_feature",
        "taskdock_add_step",
        "taskdock_submit_for_review",
    ] {
        assert!(
            defs.iter().any(|d| d.name == original),
            "缺少既有工具 {original}"
        );
    }
    // 身份契约（v94）：description 必须写清 projectId=根 / planId=计划。
    for name in [
        "taskdock_list_projects",
        "taskdock_get_project",
        "taskdock_update_project",
    ] {
        let def = defs.iter().find(|d| d.name == name).unwrap();
        assert!(
            def.description.contains("项目根"),
            "{name} 描述必须写明 projectId=项目根 workspace_projects.id"
        );
    }
    for name in ["taskdock_get_plan", "taskdock_update_plan"] {
        let def = defs.iter().find(|d| d.name == name).unwrap();
        assert!(
            def.description.contains("planId=计划"),
            "{name} 描述必须写明 planId=计划 planning_projects.id"
        );
    }
    let mut names: Vec<_> = defs.iter().map(|d| d.name).collect();
    let total = names.len();
    names.sort_unstable();
    names.dedup();
    assert_eq!(names.len(), total, "工具名不得重复");
    assert!(defs.iter().all(|d| d.input_schema["type"] == "object"));
    // 写工具必须要求乐观并发令牌；例外为「创建 / 追加 / 关联」类工具，
    // 或使用 updated_at 作为并发令牌（任务）。
    let no_revision_required = [
        "taskdock_create_project",
        "taskdock_create_plan",
        "taskdock_save_milestone", // 创建无需版本，编辑时由写入口强制校验。
        "taskdock_create_feature",
        "taskdock_add_progress_note",
        "taskdock_link_agent_session",
        "taskdock_unlink_agent_session",
        "taskdock_create_task",
        "taskdock_link_project_task",
        "taskdock_unlink_project_task",
        "taskdock_create_note",
        "taskdock_link_note_task",
        "taskdock_add_task_progress",
        // 协作中心创建/追加/生成类工具：靠 requestId 幂等或内容去重防重复，
        // 不存在可校验的「当前版本」，与上面创建类工具同一豁免规则。
        "taskdock_collab_create_issue",
        "taskdock_collab_create_bug",
        "taskdock_collab_attach_evidence",
        "taskdock_collab_create_plan",
        "taskdock_collab_create_visualization",
        "taskdock_collab_create_visual_from_template",
        "taskdock_collab_create_workspace_visualization",
        "taskdock_collab_import_visual_asset",
        "taskdock_collab_generate_visualization",
        "taskdock_collab_create_prototype",
        "taskdock_collab_create_tasks_from_plan",
    ];
    for d in defs.iter().filter(|d| d.write) {
        // 无必填参数的写入工具（如创建笔记）可以省略 required 键，视为空集合。
        let req = d.input_schema["required"]
            .as_array()
            .cloned()
            .unwrap_or_default();
        let has_rev = req.iter().any(|v| v == "expected_revision");
        let has_updated = req.iter().any(|v| v == "expected_updated_at");
        if crate::collab::mcp_tools::visual_writes::is_owned(d.name)
            || d.name == "taskdock_collab_create_visual_from_template"
        {
            for required in ["workspace_project_id", "requestId"] {
                assert!(req.iter().any(|v| v == required), "{} 缺少 {required}", d.name);
            }
        }
        if let Some(op) = crate::agent_access::domain_mcp::write_operation(d.name) {
            assert!(
                req.iter().any(|v| v == "requestId"),
                "{} 缺少幂等键",
                d.name
            );
            assert_eq!(
                has_rev || has_updated,
                op.revision_required,
                "{} 的固定并发令牌要求与注册中心不符",
                d.name
            );
            continue;
        }
        assert!(
            has_rev || has_updated || no_revision_required.contains(&d.name),
            "{} 缺少并发令牌要求",
            d.name
        );
    }
}

#[test]
fn tools_list_over_protocol_exposes_all() {
    let payload = json!({"jsonrpc":"2.0","id":1,"method":"tools/list"});
    let resp =
        crate::mcp::protocol::handle_request_value(&payload, &|_, _| unreachable!()).unwrap();
    let tools = resp["result"]["tools"].as_array().unwrap();
    assert!(tools.len() >= 18);
    assert!(tools
        .iter()
        .any(|t| t["name"] == "taskdock_submit_for_review"));
}

// ── 授权与项目隔离 ───────────────────────────────────────────────────

#[test]
fn disabled_scope_is_denied_for_reads_and_writes() {
    let db = memdb();
    let (agent, _) = make_agent(&db, "a1", "disabled");
    let ctx = ctx_for(&db, &agent);
    let e = rpc_err(&ctx, "taskdock_list_projects", json!({}));
    assert_eq!(e.code, crate::mcp::protocol::ERR_FORBIDDEN);
    let e = rpc_err(
        &ctx,
        "taskdock_create_project",
        json!({ "name": "P", "requestId": "r1" }),
    );
    assert_eq!(e.code, crate::mcp::protocol::ERR_FORBIDDEN);
    // 拒绝也要留审计
    let n: i64 = db
        .with_conn(|c| {
            c.query_row(
                "SELECT COUNT(*) FROM mcp_audit_log WHERE authz = 0",
                [],
                |r| r.get(0),
            )
            .map_err(crate::error::AppError::from)
        })
        .unwrap();
    assert!(n >= 2, "授权拒绝应写审计: {n}");
}

#[test]
fn readonly_scope_can_read_but_not_write() {
    let db = memdb();
    let (agent, _) = make_agent(&db, "ro", "readonly");
    crate::mcp::permissions::grant(&db, &agent.row_id, "projects.read", "").unwrap();
    let ctx = ctx_for(&db, &agent);
    let _ = call_ok(&ctx, "taskdock_list_projects", json!({}));
    let e = rpc_err(&ctx, "taskdock_create_project", json!({ "name": "P" }));
    assert_eq!(e.code, crate::mcp::protocol::ERR_FORBIDDEN);
    assert!(e.message.contains("project_rw"));
}

#[test]
fn project_rw_without_grant_cannot_write_existing_project() {
    let db = memdb();
    let p = create_project_impl(&db, proj_input("用户项目")).unwrap();
    let (agent, _) = make_agent(&db, "rw", "project_rw");
    // 能力层：只给项目读取能力；项目 Grant 仍为空，用来验证项目隔离而非能力缺失。
    crate::mcp::permissions::grant(&db, &agent.row_id, "projects.read", "").unwrap();
    let ctx = ctx_for(&db, &agent);
    // v91 起拒绝消息携带的是授权键（项目根 ID），入参计划 ID 会被解析到根。
    let root = db
        .with_read(|conn| crate::project_hub::service::resolve_project_root(conn, &p.id))
        .unwrap()
        .unwrap();

    // project_rw 只读取已授权项目；未授权项目名称不能出现在列表中。
    let listed = call_ok(&ctx, "taskdock_list_projects", json!({}));
    assert_eq!(listed.as_array().unwrap().len(), 0);
    let e = rpc_err(&ctx, "taskdock_get_project", json!({ "project_id": p.id }));
    assert_eq!(e.code, crate::mcp::protocol::ERR_FORBIDDEN);
    // 写未授权项目 → 拒绝
    let e = rpc_err(
        &ctx,
        "taskdock_update_project",
        json!({
            "project_id": p.id,
            "expected_revision": p.revision,
            "name": "越权改名",
        }),
    );
    assert_eq!(e.code, crate::mcp::protocol::ERR_FORBIDDEN);
    assert!(e.message.contains(&root), "拒绝消息应包含项目根 id");
    // 内容未被改动
    let after = db
        .with_read(|c| crate::commands::planning::load_project_tx(c, &p.id))
        .unwrap();
    assert_eq!(after.name, "用户项目");
}

#[test]
fn project_isolation_between_agents() {
    let db = memdb();
    let p1 = create_project_impl(&db, proj_input("P1")).unwrap();
    let p2 = create_project_impl(&db, proj_input("P2")).unwrap();
    // v94 列表是项目根读模型：行身份与并发令牌都取项目根。
    let root1 = p1.workspace_project_id.clone().unwrap();
    let (agent_a, _) = make_agent(&db, "agent-a", "project_rw");
    let ctx_a = ctx_for(&db, &agent_a);
    grant_project_capabilities(&db, &agent_a.row_id);
    // agent-a 授权 P1
    auth::grant_project(&db, &agent_a.row_id, &p1.id).unwrap();

    let listed = call_ok(&ctx_a, "taskdock_list_projects", json!({}));
    assert_eq!(listed.as_array().unwrap().len(), 1);
    assert_eq!(listed[0]["projectId"], root1);
    assert_eq!(listed[0]["id"], root1, "兼容字段 id 必须等于项目根");
    let denied_read = rpc_err(
        &ctx_a,
        "taskdock_get_project",
        json!({ "project_id": p2.id }),
    );
    assert_eq!(denied_read.code, crate::mcp::protocol::ERR_FORBIDDEN);

    // P1 可写（项目根聚合写，令牌是根 revision）
    let _ = call_ok(
        &ctx_a,
        "taskdock_update_project",
        json!({
            "project_id": p1.id,
            "expected_revision": root_revision(&db, &root1),
            "description": "a 可写",
        }),
    );
    // P2 拒绝
    let e = rpc_err(
        &ctx_a,
        "taskdock_update_project",
        json!({
            "project_id": p2.id,
            "expected_revision": p2.revision,
            "description": "越权",
        }),
    );
    assert_eq!(e.code, crate::mcp::protocol::ERR_FORBIDDEN);
}

#[test]
fn project_rw_reads_are_limited_to_grants_and_revocation_is_immediate() {
    let db = memdb();
    let p1 = create_project_impl(&db, proj_input("可读项目")).unwrap();
    let p2 = create_project_impl(&db, proj_input("不可读项目")).unwrap();
    let f1 = create_feature_impl(
        &db,
        p1.id.clone(),
        crate::commands::planning::FeatureInput {
            title: "可读功能".into(),
            description: String::new(),
            acceptance_criteria: String::new(),
            status: None,
            priority: None,
            milestone_id: None,
            target_date: None,
        },
    )
    .unwrap();
    let f2 = create_feature_impl(
        &db,
        p2.id.clone(),
        crate::commands::planning::FeatureInput {
            title: "不可读功能".into(),
            description: String::new(),
            acceptance_criteria: String::new(),
            status: None,
            priority: None,
            milestone_id: None,
            target_date: None,
        },
    )
    .unwrap();
    let (agent_a, _) = make_agent(&db, "read-scope-a", "project_rw");
    crate::mcp::permissions::grant(&db, &agent_a.row_id, "projects.read", "").unwrap();
    auth::grant_project(&db, &agent_a.row_id, &p1.id).unwrap();
    let ctx_a = ctx_for(&db, &agent_a);
    let root1 = p1.workspace_project_id.clone().unwrap();

    let (agent_b, _) = make_agent(&db, "read-scope-b", "project_rw");
    crate::mcp::permissions::grant(&db, &agent_b.row_id, "projects.read", "").unwrap();
    auth::grant_project(&db, &agent_b.row_id, &p2.id).unwrap();
    let ctx_b = ctx_for(&db, &agent_b);
    let _ = call_ok(
        &ctx_b,
        "taskdock_link_agent_session",
        json!({
            "feature_id": f2.id,
            "agent_source": "claude-code",
            "session_id": "private-session",
        }),
    );

    let listed = call_ok(&ctx_a, "taskdock_list_projects", json!({}));
    assert_eq!(listed.as_array().unwrap().len(), 1);
    assert_eq!(listed[0]["projectId"], root1, "列表行身份是项目根");
    assert_eq!(
        call_ok(
            &ctx_a,
            "taskdock_list_features",
            json!({ "project_id": p1.id }),
        )
        .as_array()
        .unwrap()
        .len(),
        1
    );
    for (name, args) in [
        ("taskdock_list_features", json!({ "project_id": p2.id })),
        ("taskdock_get_feature", json!({ "feature_id": f2.id })),
    ] {
        let error = rpc_err(&ctx_a, name, args);
        assert_eq!(error.code, crate::mcp::protocol::ERR_FORBIDDEN);
    }
    let hidden_session_links = call_ok(
        &ctx_a,
        "taskdock_get_agent_links",
        json!({ "session_id": "private-session" }),
    );
    assert_eq!(hidden_session_links.as_array().unwrap().len(), 0);
    let visible_links = call_ok(
        &ctx_b,
        "taskdock_get_agent_links",
        json!({ "session_id": "private-session" }),
    );
    assert_eq!(visible_links.as_array().unwrap().len(), 1);

    // 撤销走统一入口：入参计划 ID 会被解析到项目根，授权即时失效。
    auth::revoke_project(&db, &agent_a.row_id, &p1.id).unwrap();
    assert_eq!(
        call_ok(&ctx_a, "taskdock_list_projects", json!({}))
            .as_array()
            .unwrap()
            .len(),
        0,
        "撤销项目授权后列表立即不再返回该项目"
    );
    assert_eq!(f1.project_id, p1.id);
}

// ── v91 统一授权键：项目根（计划 ID 只是入参兼容）──────────────────

#[test]
fn grant_project_with_plan_id_stores_project_root() {
    let db = memdb();
    let (root, plan, _) = make_rooted_project(&db, "根授权项目");
    let (agent, _) = make_agent(&db, "grant-root", "project_rw");

    let info = auth::grant_project(&db, &agent.row_id, &plan).unwrap();
    assert_eq!(
        info.granted_project_ids,
        vec![root.clone()],
        "计划 ID 入参必须落库为项目根授权键"
    );
    // 幂等：同根重复授予（换根 ID 入参）不产生第二行
    let info = auth::grant_project(&db, &agent.row_id, &root).unwrap();
    assert_eq!(
        info.granted_project_ids,
        vec![root],
        "按根重复授予必须保持幂等"
    );
}

#[test]
fn grant_project_with_unknown_id_is_validation_error() {
    let db = memdb();
    let (agent, _) = make_agent(&db, "grant-missing", "project_rw");
    let err = auth::grant_project(&db, &agent.row_id, "no-such-project").unwrap_err();
    assert!(
        matches!(err, crate::error::AppError::Validation(ref message) if message.contains("项目不存在")),
        "未存在 ID 应返回 Validation: {err:?}"
    );
    // 未落任何授权
    let info = crate::mcp::auth::list_agents(&db).unwrap();
    assert!(info
        .iter()
        .find(|item| item.id == agent.row_id)
        .unwrap()
        .granted_project_ids
        .is_empty());
}

#[test]
fn revoke_project_with_plan_id_clears_root_grant() {
    let db = memdb();
    let (root, plan, _) = make_rooted_project(&db, "撤权解析项目");
    let (agent, _) = make_agent(&db, "revoke-plan", "project_rw");
    auth::grant_project(&db, &agent.row_id, &root).unwrap();
    // 计划 ID 入参撤销：解析回同一根，授权被移除
    let info = auth::revoke_project(&db, &agent.row_id, &plan).unwrap();
    assert!(
        info.granted_project_ids.is_empty(),
        "按计划 ID 撤销必须删掉根上的授权: {:?}",
        info.granted_project_ids
    );
    // 重复撤销幂等；未知 ID 也按幂等处理（无可撤销的授权）
    let info = auth::revoke_project(&db, &agent.row_id, &plan).unwrap();
    assert!(info.granted_project_ids.is_empty(), "重复撤销应幂等");
    let info = auth::revoke_project(&db, &agent.row_id, "no-such-project").unwrap();
    assert!(
        info.granted_project_ids.is_empty(),
        "未知 ID 撤销应为幂等空操作"
    );
}
