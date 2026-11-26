//! MCP 模块测试：授权、项目隔离、并发冲突、幂等、审计、bridge 传输降级。
//!
//! 端到端（真实子进程 spawn `--mcp-server`）见 src-tauri/tests/mcp_e2e.rs。

use std::sync::{Arc, Mutex};

use serde_json::{json, Value};

use crate::commands::planning::{
    create_feature_impl, create_project_impl, create_project_outcome_impl, ProjectInput,
};
use crate::db::Db;
use crate::error::AppResult;
use crate::mcp::auth::{self, McpAgentRow, McpScope};
use crate::mcp::bridge::{ToolRpcError, TransportFailure};
use crate::mcp::tools::{run_tool_call, ToolCtx};
use crate::mcp::{write_transport_config, PlanningChanged};

fn memdb() -> Arc<Db> {
    Arc::new(Db::open_in_memory().unwrap())
}

fn collector() -> (crate::mcp::ChangeEmitter, Arc<Mutex<Vec<PlanningChanged>>>) {
    let log: Arc<Mutex<Vec<PlanningChanged>>> = Arc::new(Mutex::new(Vec::new()));
    let sink = log.clone();
    let emit: crate::mcp::ChangeEmitter = Arc::new(move |c| {
        sink.lock().unwrap().push(c);
    });
    (emit, log)
}

/// 建一个 Agent 并返回 (row, token)；scope 立即生效。
fn make_agent(db: &Db, agent_id: &str, scope: &str) -> (McpAgentRow, String) {
    let created = auth::create_agent(db, agent_id, "测试 Agent").unwrap();
    let token = created.token;
    auth::set_agent_scope(db, &created.info.id, scope).unwrap();
    let row = db
        .with_conn(|c| auth::find_agent_by_token(c, &token))
        .unwrap()
        .unwrap();
    (row, token)
}

fn ctx_for(db: &Arc<Db>, agent: &McpAgentRow) -> ToolCtx {
    let (emit, _) = collector();
    ToolCtx {
        db: db.clone(),
        agent: agent.clone(),
        emit,
    }
}

fn call_ok(ctx: &ToolCtx, name: &str, args: Value) -> Value {
    let result = run_tool_call(ctx, name, &args).unwrap_or_else(|e| {
        panic!("{name} 应成功，得到 RPC 错误: {e:?}");
    });
    assert_eq!(result["isError"], false, "{name} 业务失败: {result}");
    let text = result["content"][0]["text"].as_str().unwrap();
    serde_json::from_str(text).unwrap()
}

fn tool_err(ctx: &ToolCtx, name: &str, args: Value) -> crate::error::AppError {
    let result = run_tool_call(ctx, name, &args).expect("应为 isError result");
    assert_eq!(result["isError"], true, "应为业务失败 result: {result}");
    let text = result["content"][0]["text"].as_str().unwrap();
    let payload: Value = serde_json::from_str(text).unwrap();
    crate::error::AppError::Validation(payload["message"].as_str().unwrap().to_string())
}

/// 读取失败结果的原始 payload（含 `error` code）；`tool_err` 只保留消息文本。
fn tool_err_payload(ctx: &ToolCtx, name: &str, args: Value) -> Value {
    let result = run_tool_call(ctx, name, &args).expect("应为 isError result");
    assert_eq!(result["isError"], true, "应为业务失败 result: {result}");
    let text = result["content"][0]["text"].as_str().unwrap();
    serde_json::from_str(text).unwrap()
}

/// 功能当前 (status, revision)：失败调用后用于确认事务没有残留。
fn feature_state(db: &Db, feature_id: &str) -> (String, i64) {
    db.with_read(|conn| {
        let feature = crate::commands::planning::load_feature_tx(conn, feature_id)?;
        Ok((feature.status, feature.revision))
    })
    .unwrap()
}

/// 某功能的 planning_activity 行数；`kind` 为 None 时统计全部。
fn activity_rows(db: &Db, feature_id: &str, kind: Option<&str>) -> i64 {
    db.with_conn(|conn| {
        let count = match kind {
            Some(kind) => conn.query_row(
                "SELECT COUNT(*) FROM planning_activity WHERE feature_id = ?1 AND kind = ?2",
                rusqlite::params![feature_id, kind],
                |row| row.get::<_, i64>(0),
            ),
            None => conn.query_row(
                "SELECT COUNT(*) FROM planning_activity WHERE feature_id = ?1",
                rusqlite::params![feature_id],
                |row| row.get::<_, i64>(0),
            ),
        };
        count.map_err(crate::error::AppError::from)
    })
    .unwrap()
}

fn rpc_err(ctx: &ToolCtx, name: &str, args: Value) -> ToolRpcError {
    run_tool_call(ctx, name, &args).expect_err("应为 RPC 错误（授权拒绝）")
}

fn proj_input(name: &str) -> ProjectInput {
    ProjectInput {
        name: name.into(),
        description: String::new(),
        status: None,
        target_date: None,
    }
}

/// 创建「项目根 + 活动计划」，返回 (根 ID, 计划 ID, 计划 revision)。
/// v91 起授权键是项目根；业务工具入参兼容计划 ID。
fn make_rooted_project(db: &Db, name: &str) -> (String, String, i64) {
    let outcome = create_project_outcome_impl(db, proj_input(name)).unwrap();
    (
        outcome.project_id,
        outcome.active_plan_id,
        outcome.active_plan.revision,
    )
}

/// 授予项目创建/项目写全局能力（v90 能力层：创建项目与写项目根元数据必需）。
fn grant_project_capabilities(db: &Db, row_id: &str) {
    for capability in ["projects.create", "projects.write"] {
        crate::mcp::permissions::grant(db, row_id, capability, "").unwrap();
    }
}

/// 项目根当前 revision（v93：workspace_projects.revision，项目根聚合并发令牌）。
fn root_revision(db: &Db, root: &str) -> i64 {
    db.with_read(|conn| crate::project_hub::service::load_summary(conn, root))
        .unwrap()
        .revision
}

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
    assert_eq!(rows[0]["activePlanId"], plan_id.as_str(), "activePlanId 非空");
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

    // 5) 解析不出的 ID → NotFound（不伪造存在性，也不区分授权）。
    let payload = tool_err_payload(&ctx, "taskdock_get_plan", json!({ "plan_id": "no-such-plan" }));
    assert_eq!(payload["error"], "NOT_FOUND");
    let payload = tool_err_payload(
        &ctx,
        "taskdock_get_project",
        json!({ "project_id": "no-such-root" }),
    );
    assert_eq!(payload["error"], "NOT_FOUND");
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
    assert_eq!(updated["revision"], root_rev_before + 1, "写成功根 revision +1");
    assert_eq!(updated["projectId"], root);
    let plan_after_root_update = call_ok(&ctx, "taskdock_get_plan", json!({ "plan_id": plan }));
    assert_eq!(plan_after_root_update["status"], "planning", "归档不影响计划执行状态");
    assert_eq!(plan_after_root_update["revision"], plan_revision, "根写不得消耗计划 revision");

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
    assert_eq!(plan_updated["revision"], plan_revision + 1, "计划写 revision +1");
    assert_eq!(
        root_revision(&db, &root),
        root_rev_before_plan,
        "计划执行状态不得改动项目根 revision"
    );
    let detail = call_ok(&ctx, "taskdock_get_project", json!({ "project_id": root }));
    assert_eq!(detail["lifecycleStatus"], "archived", "计划写不得改动项目生命周期");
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
    assert_ne!(op.resource_id, op.project_id, "不能把 PlanId 伪装成 ProjectId");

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
    assert!(payload["message"].as_str().unwrap().contains("当前"), "{payload}");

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
    assert!(payload["message"].as_str().unwrap().contains("当前"), "{payload}");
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
        (
            "taskdock_get_plan",
            json!({ "plan_id": plan_a }),
        ),
        (
            "taskdock_update_plan",
            json!({ "plan_id": plan_a, "expected_revision": 1, "status": "paused" }),
        ),
        (
            "taskdock_update_project",
            json!({ "project_id": root_a, "expected_revision": 1, "name": "撤权后写入" }),
        ),
        (
            "taskdock_get_project",
            json!({ "project_id": root_a }),
        ),
    ] {
        let denied = rpc_err(&ctx_a, name, args);
        assert_eq!(denied.code, crate::mcp::protocol::ERR_FORBIDDEN, "{name} 撤权后必须拒绝");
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
    for name in ["taskdock_list_projects", "taskdock_get_project", "taskdock_update_project"] {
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
        if let Some(op) = crate::agent_access::domain_mcp::write_operation(d.name) {
            assert!(req.iter().any(|v| v == "requestId"), "{} 缺少幂等键", d.name);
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
    auth::grant_project(&db, &agent_a.row_id, &p1.id).unwrap();
    let ctx_a = ctx_for(&db, &agent_a);
    let root1 = p1.workspace_project_id.clone().unwrap();

    let (agent_b, _) = make_agent(&db, "read-scope-b", "project_rw");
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
    assert_eq!(info.granted_project_ids, vec![root], "按根重复授予必须保持幂等");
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
    assert!(info.granted_project_ids.is_empty(), "未知 ID 撤销应为幂等空操作");
}

#[test]
fn granted_agent_can_read_write_and_revocation_blocks_immediately() {
    let db = memdb();
    let (root, plan, revision) = make_rooted_project(&db, "读写授权项目");
    let (_, other_plan, other_revision) = make_rooted_project(&db, "未授权项目");
    let (agent, _) = make_agent(&db, "rw-grant", "project_rw");
    grant_project_capabilities(&db, &agent.row_id);
    let ctx = ctx_for(&db, &agent);

    // 未授权（按计划 ID 入参）：读 + 写都被拒
    let denied = rpc_err(&ctx, "taskdock_get_project", json!({ "project_id": other_plan }));
    assert_eq!(denied.code, crate::mcp::protocol::ERR_FORBIDDEN);
    let denied = rpc_err(
        &ctx,
        "taskdock_update_project",
        json!({
            "project_id": other_plan,
            "expected_revision": other_revision,
            "name": "越权改名",
        }),
    );
    assert_eq!(denied.code, crate::mcp::protocol::ERR_FORBIDDEN);

    // 按项目根授权后：读 + 写通过（入参用计划 ID，内部解析到同一根）
    auth::grant_project(&db, &agent.row_id, &root).unwrap();
    let loaded = call_ok(&ctx, "taskdock_get_project", json!({ "project_id": plan }));
    assert_eq!(loaded["projectId"], root, "详情身份是项目根");
    assert_eq!(loaded["id"], root, "兼容字段 id 必须等于项目根");
    let _ = call_ok(
        &ctx,
        "taskdock_update_project",
        json!({
            "project_id": plan,
            "expected_revision": revision,
            "name": "已授权改名",
        }),
    );

    // 撤销（计划 ID 入参）后立即拒绝：无缓存窗口
    auth::revoke_project(&db, &agent.row_id, &plan).unwrap();
    let denied = rpc_err(&ctx, "taskdock_get_project", json!({ "project_id": plan }));
    assert_eq!(denied.code, crate::mcp::protocol::ERR_FORBIDDEN);
    let denied = rpc_err(
        &ctx,
        "taskdock_update_project",
        json!({
            "project_id": plan,
            "expected_revision": 2,
            "name": "撤权后再写入",
        }),
    );
    assert_eq!(denied.code, crate::mcp::protocol::ERR_FORBIDDEN);
}

#[test]
fn deleting_project_root_cascades_grants() {
    let db = memdb();
    let (root, _, _) = make_rooted_project(&db, "级联清理项目");
    let (agent, _) = make_agent(&db, "cascade", "project_rw");
    auth::grant_project(&db, &agent.row_id, &root).unwrap();

    db.with_conn(|conn| {
        conn.execute(
            "DELETE FROM workspace_projects WHERE id = ?1",
            rusqlite::params![root],
        )
        .map_err(crate::error::AppError::from)
    })
    .unwrap();
    let remaining: i64 = db
        .with_read(|conn| {
            conn.query_row(
                "SELECT COUNT(*) FROM mcp_agent_grants WHERE agent_row_id = ?1",
                rusqlite::params![agent.row_id],
                |row| row.get(0),
            )
            .map_err(crate::error::AppError::from)
        })
        .unwrap();
    assert_eq!(remaining, 0, "删除项目根后授权必须随外键级联清理");
}

#[test]
fn multi_plan_project_grants_are_root_scoped() {
    let db = memdb();
    let (root, plan_a, _) = make_rooted_project(&db, "多计划项目");
    // 同一根下补一个第二计划（弱引用 workspace_project_id，无外键）
    let plan_b = "plan-b-multi";
    db.with_conn(|conn| {
        conn.execute(
            "INSERT INTO planning_projects
               (id, name, description, status, archived, sort_order, created_at, updated_at,
                revision, workspace_project_id, is_active)
             VALUES (?1, '第二计划', '', 'planning', 0, 99, ?2, ?2, 1, ?3, 0)",
            rusqlite::params![plan_b, crate::agents::now_iso(), root],
        )
        .map_err(crate::error::AppError::from)
    })
    .unwrap();
    let (agent, _) = make_agent(&db, "multi-plan", "project_rw");
    grant_project_capabilities(&db, &agent.row_id);
    // 只按计划 A 入参授权
    auth::grant_project(&db, &agent.row_id, &plan_a).unwrap();
    let ctx = ctx_for(&db, &agent);

    // 计划 B 与计划 A 同根：读 + 写被同一根授权覆盖，不是「按计划各自授权」
    let loaded = call_ok(&ctx, "taskdock_get_project", json!({ "project_id": plan_b }));
    assert_eq!(loaded["projectId"], root, "按计划 ID 读取返回根身份");
    let _ = call_ok(
        &ctx,
        "taskdock_update_project",
        json!({
            "project_id": plan_b,
            "expected_revision": 1,
            "name": "同根计划可写",
        }),
    );

    // 其他项目（另一个根）不被波及：授权不串项目
    let (_, other_plan, other_revision) = make_rooted_project(&db, "别的项目");
    let denied = rpc_err(&ctx, "taskdock_get_project", json!({ "project_id": other_plan }));
    assert_eq!(denied.code, crate::mcp::protocol::ERR_FORBIDDEN);
    let denied = rpc_err(
        &ctx,
        "taskdock_update_project",
        json!({
            "project_id": other_plan,
            "expected_revision": other_revision,
            "name": "越权改名",
        }),
    );
    assert_eq!(denied.code, crate::mcp::protocol::ERR_FORBIDDEN);
}

#[test]
fn update_project_requires_projects_write_capability() {
    let db = memdb();
    let (root, plan, revision) = make_rooted_project(&db, "能力校验项目");
    let (agent, _) = make_agent(&db, "no-cap", "project_rw");
    // 有项目根授权但没有 projects.write 能力 → 拒绝
    auth::grant_project(&db, &agent.row_id, &root).unwrap();
    let ctx = ctx_for(&db, &agent);
    let denied = rpc_err(
        &ctx,
        "taskdock_update_project",
        json!({
            "project_id": plan,
            "expected_revision": revision,
            "name": "无能力写入",
        }),
    );
    assert_eq!(denied.code, crate::mcp::protocol::ERR_FORBIDDEN);
    assert!(
        denied.message.contains("projects.write"),
        "拒绝应指明缺失的能力: {denied:?}"
    );
    // 内容未被改动
    let after = db
        .with_read(|c| crate::commands::planning::load_project_tx(c, &plan))
        .unwrap();
    assert_eq!(after.name, "能力校验项目");

    // 授予能力后同一调用通过
    grant_project_capabilities(&db, &agent.row_id);
    let updated = call_ok(
        &ctx,
        "taskdock_update_project",
        json!({
            "project_id": plan,
            "expected_revision": revision,
            "name": "有能力写入",
        }),
    );
    assert_eq!(updated["revision"], revision + 1);
}

// ── 撤销立即生效 ─────────────────────────────────────────────────────

#[test]
fn revocation_takes_effect_immediately() {
    let db = memdb();
    let (agent, token) = make_agent(&db, "revoke-me", "project_rw");
    assert!(db
        .with_conn(|c| auth::find_agent_by_token(c, &token))
        .unwrap()
        .is_some());
    auth::revoke_agent(&db, &agent.row_id).unwrap();
    assert!(
        db.with_conn(|c| auth::find_agent_by_token(c, &token))
            .unwrap()
            .is_none(),
        "撤销后同一 token 必须立即失效"
    );
    let ctx = ctx_for(&db, &agent);
    let error = rpc_err(&ctx, "taskdock_list_projects", json!({}));
    assert_eq!(error.code, crate::mcp::protocol::ERR_UNAUTHORIZED);
    // 重复撤销幂等
    auth::revoke_agent(&db, &agent.row_id).unwrap();
}

// ── 写路径：revision / 冲突 / 语义限制 ──────────────────────────────

#[test]
fn write_tools_enforce_expected_revision_and_bump() {
    let db = memdb();
    let (agent, _) = make_agent(&db, "writer", "project_rw");
    grant_project_capabilities(&db, &agent.row_id);
    let ctx = ctx_for(&db, &agent);

    // 缺 expected_revision → 明确错误
    let created = call_ok(
        &ctx,
        "taskdock_create_project",
        json!({ "name": "MCP 项目", "requestId": "c1" }),
    );
    // 创建结果返回项目根 + 计划摘要（camelCase），并发令牌在 activePlan.revision 上
    assert_eq!(created["activePlan"]["revision"], 1);
    // 业务更新走「项目当前计划」ID（created.id 是项目根，授权键也是根）
    let project_id = created["activePlanId"].as_str().unwrap().to_string();

    // 缺 expected_revision → 明确错误（不执行写）
    let err = tool_err(
        &ctx,
        "taskdock_update_project",
        json!({ "project_id": project_id, "name": "缺版本号" }),
    );
    assert!(err.to_string().contains("expected_revision"));

    // 创建后自动授权：可以直接更新
    let updated = call_ok(
        &ctx,
        "taskdock_update_project",
        json!({
            "project_id": project_id,
            "expected_revision": 1,
            "name": "MCP 项目 v2",
        }),
    );
    assert_eq!(updated["revision"], 2, "写成功 revision +1");

    // 过期 revision → Conflict（isError result，消息带当前 revision）
    let err = tool_err(
        &ctx,
        "taskdock_update_project",
        json!({
            "project_id": project_id,
            "expected_revision": 1,
            "name": "迟到写入",
        }),
    );
    assert!(
        err.to_string().contains("当前 2"),
        "冲突应带当前 revision: {err}"
    );
}

#[test]
fn feature_completed_is_user_only_and_submit_for_review_flow() {
    let db = memdb();
    let p = create_project_impl(&db, proj_input("P")).unwrap();
    let (agent, _) = make_agent(&db, "ag", "project_rw");
    auth::grant_project(&db, &agent.row_id, &p.id).unwrap();
    let ctx = ctx_for(&db, &agent);

    let f = call_ok(
        &ctx,
        "taskdock_create_feature",
        json!({ "project_id": p.id, "title": "登录" }),
    );
    assert_eq!(f["status"], "planned");
    assert_eq!(f["revision"], 1);
    let feature_id = f["id"].as_str().unwrap().to_string();
    // 创建功能自身会写一条 status_change（"" → planned），后续断言以它为基线。
    let created_activity = activity_rows(&db, &feature_id, None);
    assert_eq!(created_activity, 1);

    // A：planned 不是「开发中」，提交待验收必须先被状态冲突拒绝（不是长度校验）。
    let state_a = feature_state(&db, &feature_id);
    let payload = tool_err_payload(
        &ctx,
        "taskdock_submit_for_review",
        json!({
            "feature_id": feature_id,
            "expected_revision": f["revision"],
            "note": "尚未开工",
        }),
    );
    assert_eq!(payload["error"], "CONFLICT", "应为状态冲突: {payload}");
    assert!(
        payload["message"]
            .as_str()
            .unwrap()
            .contains("只有开发中的功能可以提交待验收"),
        "冲突应说明只有开发中的功能可提交待验收: {payload}"
    );
    assert_eq!(
        feature_state(&db, &feature_id),
        state_a,
        "A 失败不得改变状态或 revision"
    );
    assert_eq!(
        activity_rows(&db, &feature_id, None),
        created_activity,
        "A 失败不得写 activity"
    );

    // B：先用创建返回的 revision 置 in_progress，再用 2001 字符说明提交 →
    // 长度校验失败且事务回滚：状态、revision、activity 都保持失败前。
    let in_progress = call_ok(
        &ctx,
        "taskdock_update_feature",
        json!({
            "feature_id": feature_id,
            "expected_revision": f["revision"],
            "status": "in_progress",
        }),
    );
    assert_eq!(in_progress["status"], "in_progress");
    assert_eq!(in_progress["revision"], 2);
    let state_b = feature_state(&db, &feature_id);
    let activity_b = activity_rows(&db, &feature_id, None);
    assert_eq!(state_b, ("in_progress".to_string(), 2));
    assert_eq!(activity_b, created_activity + 1);

    let too_long = "n".repeat(2001);
    let payload = tool_err_payload(
        &ctx,
        "taskdock_submit_for_review",
        json!({
            "feature_id": feature_id,
            "expected_revision": in_progress["revision"],
            "note": too_long,
        }),
    );
    assert_eq!(
        payload["error"], "VALIDATION_ERROR",
        "超长说明应为校验失败: {payload}"
    );
    assert!(
        payload["message"].as_str().unwrap().contains("2000"),
        "长度校验错误应包含上限 2000: {payload}"
    );
    assert_eq!(
        feature_state(&db, &feature_id),
        state_b,
        "B 失败必须回滚状态与 revision"
    );
    assert_eq!(
        activity_rows(&db, &feature_id, None),
        activity_b,
        "B 失败不得新增 activity"
    );
    assert_eq!(
        activity_rows(&db, &feature_id, Some("note")),
        0,
        "失败提交不得写 note"
    );

    // C：in_progress + 合法说明 → review，revision 递增，写入 status_change 与 note。
    let submitted = call_ok(
        &ctx,
        "taskdock_submit_for_review",
        json!({
            "feature_id": feature_id,
            "expected_revision": in_progress["revision"],
            "note": "实现完成，请验收",
        }),
    );
    assert_eq!(submitted["status"], "review");
    assert_eq!(submitted["revision"], 3);
    assert_eq!(feature_state(&db, &feature_id), ("review".to_string(), 3));
    assert_eq!(
        activity_rows(&db, &feature_id, Some("status_change")),
        3,
        "创建、planned→in_progress、in_progress→review 各一条"
    );
    assert_eq!(
        activity_rows(&db, &feature_id, Some("note")),
        1,
        "提交说明应写入进度历史"
    );

    // D：Agent 不能直接把状态置 completed（验收完成由用户判定），失败不写库。
    let state_d = feature_state(&db, &feature_id);
    let activity_d = activity_rows(&db, &feature_id, None);
    let payload = tool_err_payload(
        &ctx,
        "taskdock_update_feature",
        json!({
            "feature_id": feature_id,
            "expected_revision": submitted["revision"],
            "status": "completed",
        }),
    );
    assert_eq!(
        payload["error"], "VALIDATION_ERROR",
        "应拒绝 completed: {payload}"
    );
    assert!(payload["message"].as_str().unwrap().contains("completed"));
    assert_eq!(
        feature_state(&db, &feature_id),
        state_d,
        "D 失败不得改状态或 revision"
    );
    assert_eq!(
        activity_rows(&db, &feature_id, None),
        activity_d,
        "D 失败不得写 activity"
    );

    // E：回到 in_progress 后用过期 revision 提交 → 版本冲突，且不覆盖当前状态。
    let reopened = call_ok(
        &ctx,
        "taskdock_update_feature",
        json!({
            "feature_id": feature_id,
            "expected_revision": submitted["revision"],
            "status": "in_progress",
        }),
    );
    assert_eq!(reopened["status"], "in_progress");
    assert_eq!(reopened["revision"], 4);
    let state_e = feature_state(&db, &feature_id);
    let activity_e = activity_rows(&db, &feature_id, None);
    let payload = tool_err_payload(
        &ctx,
        "taskdock_submit_for_review",
        json!({
            "feature_id": feature_id,
            "expected_revision": submitted["revision"],
            "note": "迟到提交",
        }),
    );
    assert_eq!(
        payload["error"], "CONFLICT",
        "过期 revision 应为冲突: {payload}"
    );
    assert!(
        payload["message"].as_str().unwrap().contains("版本冲突"),
        "应提示 revision 冲突: {payload}"
    );
    assert_eq!(
        feature_state(&db, &feature_id),
        state_e,
        "E 失败不得覆盖当前状态或 revision"
    );
    assert_eq!(
        activity_rows(&db, &feature_id, None),
        activity_e,
        "E 失败不得写 activity"
    );

    // F：失败调用后 activity 计数与 revision 与失败前一致（A/B/D/E 已逐项断言，
    // 这里再确认整体基线未被失败路径推进）。
    assert_eq!(activity_rows(&db, &feature_id, None), activity_e);
    assert_eq!(
        feature_state(&db, &feature_id),
        ("in_progress".to_string(), 4)
    );

    // 回归：空白说明按「无说明」处理，不写 note；已 review 再提交被状态冲突拒绝。
    let blank = call_ok(
        &ctx,
        "taskdock_submit_for_review",
        json!({
            "feature_id": feature_id,
            "expected_revision": reopened["revision"],
            "note": "   ",
        }),
    );
    assert_eq!(blank["status"], "review");
    assert_eq!(blank["revision"], 5);
    assert_eq!(
        activity_rows(&db, &feature_id, Some("note")),
        1,
        "空白说明不应写入日志"
    );
    let payload = tool_err_payload(
        &ctx,
        "taskdock_submit_for_review",
        json!({ "feature_id": feature_id, "expected_revision": blank["revision"] }),
    );
    assert_eq!(payload["error"], "CONFLICT");
    assert!(
        payload["message"].as_str().unwrap().contains("review"),
        "已 review 再提交应指明当前状态: {payload}"
    );
    assert_eq!(feature_state(&db, &feature_id), ("review".to_string(), 5));
}

#[test]
fn step_tools_go_through_feature_revision() {
    let db = memdb();
    let p = create_project_impl(&db, proj_input("P")).unwrap();
    let (agent, _) = make_agent(&db, "ag2", "project_rw");
    auth::grant_project(&db, &agent.row_id, &p.id).unwrap();
    let ctx = ctx_for(&db, &agent);
    let f = call_ok(
        &ctx,
        "taskdock_create_feature",
        json!({ "project_id": p.id, "title": "功能" }),
    );
    let feature_id = f["id"].as_str().unwrap().to_string();

    let with_step = call_ok(
        &ctx,
        "taskdock_add_step",
        json!({
            "feature_id": feature_id,
            "title": "设计",
            "expected_revision": f["revision"],
        }),
    );
    assert_eq!(with_step["revision"], 2);
    let step_id = with_step["steps"][0]["id"].as_str().unwrap().to_string();

    let done = call_ok(
        &ctx,
        "taskdock_update_step",
        json!({ "step_id": step_id, "expected_revision": 2, "done": true }),
    );
    assert_eq!(done["steps"][0]["done"], true);
    assert_eq!(done["revision"], 3);

    // 旧 revision 冲突
    let err = tool_err(
        &ctx,
        "taskdock_update_step",
        json!({ "step_id": step_id, "expected_revision": 2, "done": false }),
    );
    assert!(err.to_string().contains("当前 3"));
}

// ── request_id 幂等 ─────────────────────────────────────────────────

#[test]
fn same_request_id_replays_original_result_without_double_execute() {
    let db = memdb();
    let (agent, _) = make_agent(&db, "idem", "project_rw");
    grant_project_capabilities(&db, &agent.row_id);
    let ctx = ctx_for(&db, &agent);
    let args = json!({ "name": "幂等项目", "requestId": "req-42" });

    let first = call_ok(&ctx, "taskdock_create_project", args.clone());
    let second = call_ok(&ctx, "taskdock_create_project", args);
    assert_eq!(first["id"], second["id"], "同 request_id 应返回原结果");
    assert_eq!(
        second["activePlan"]["revision"], 1,
        "重放不得消耗 revision"
    );

    // 库内只有一个项目
    let count: i64 = db
        .with_conn(|c| {
            c.query_row("SELECT COUNT(*) FROM planning_projects", [], |r| r.get(0))
                .map_err(crate::error::AppError::from)
        })
        .unwrap();
    assert_eq!(count, 1, "重复请求不得重复执行");
    // 幂等成功记录只有一条
    let audits: i64 = db
        .with_conn(|c| {
            c.query_row(
                "SELECT COUNT(*) FROM mcp_audit_log WHERE action='taskdock_create_project' AND request_id='req-42' AND success=1",
                [], |r| r.get(0),
            )
            .map_err(crate::error::AppError::from)
        })
        .unwrap();
    assert_eq!(audits, 1, "幂等键唯一索引应只允许一条成功记录");
}

#[test]
fn same_request_id_with_different_arguments_is_rejected() {
    let db = memdb();
    let (agent, _) = make_agent(&db, "idem-conflict", "project_rw");
    grant_project_capabilities(&db, &agent.row_id);
    let ctx = ctx_for(&db, &agent);

    let first = call_ok(
        &ctx,
        "taskdock_create_project",
        json!({ "name": "参数 A", "requestId": "same-id" }),
    );
    let conflict = tool_err(
        &ctx,
        "taskdock_create_project",
        json!({ "name": "参数 B", "requestId": "same-id" }),
    );
    assert!(conflict.to_string().contains("不同参数"));
    let projects: Vec<String> = db
        .with_conn(|conn| {
            let mut statement = conn.prepare("SELECT name FROM planning_projects ORDER BY name")?;
            let rows = statement.query_map([], |row| row.get(0))?;
            rows.collect::<Result<Vec<_>, _>>()
                .map_err(crate::error::AppError::from)
        })
        .unwrap();
    assert_eq!(projects, vec!["参数 A"]);
    assert_eq!(first["activePlan"]["name"], "参数 A");
}

#[test]
fn request_id_is_scoped_to_agent_and_action() {
    let db = memdb();
    let (agent_a, _) = make_agent(&db, "idem-scope-a", "project_rw");
    let (agent_b, _) = make_agent(&db, "idem-scope-b", "project_rw");
    grant_project_capabilities(&db, &agent_a.row_id);
    grant_project_capabilities(&db, &agent_b.row_id);
    let ctx_a = ctx_for(&db, &agent_a);
    let ctx_b = ctx_for(&db, &agent_b);

    let project_a = call_ok(
        &ctx_a,
        "taskdock_create_project",
        json!({ "name": "Agent A 项目", "requestId": "shared" }),
    );
    // 功能挂在「项目当前计划」下（created.id 是项目根）
    let feature = call_ok(
        &ctx_a,
        "taskdock_create_feature",
        json!({
            "project_id": project_a["activePlanId"],
            "title": "Agent A 功能",
            "requestId": "shared",
        }),
    );
    let project_b = call_ok(
        &ctx_b,
        "taskdock_create_project",
        json!({ "name": "Agent B 项目", "requestId": "shared" }),
    );
    assert_ne!(project_a["id"], project_b["id"]);
    assert_eq!(feature["title"], "Agent A 功能");

    let counts = db
        .with_conn(|conn| {
            let projects: i64 =
                conn.query_row("SELECT COUNT(*) FROM planning_projects", [], |r| r.get(0))?;
            let features: i64 =
                conn.query_row("SELECT COUNT(*) FROM planning_features", [], |r| r.get(0))?;
            let audits: i64 = conn.query_row(
                "SELECT COUNT(*) FROM mcp_audit_log WHERE request_id='shared' AND success=1",
                [],
                |r| r.get(0),
            )?;
            Ok((projects, features, audits))
        })
        .unwrap();
    assert_eq!(counts, (2, 1, 3));
}

#[test]
fn concurrent_same_request_id_creates_one_project_and_one_success_audit() {
    let db = memdb();
    let (agent, _) = make_agent(&db, "idem-race", "project_rw");
    grant_project_capabilities(&db, &agent.row_id);
    let args = json!({ "name": "并发幂等", "requestId": "shared-request" });
    let threads = 12;

    let results = std::thread::scope(|scope| {
        let mut handles = Vec::new();
        for _ in 0..threads {
            let db = db.clone();
            let agent = agent.clone();
            let args = args.clone();
            handles.push(scope.spawn(move || {
                let (emit, _) = collector();
                let ctx = ToolCtx { db, agent, emit };
                call_ok(&ctx, "taskdock_create_project", args)
            }));
        }
        handles
            .into_iter()
            .map(|handle| handle.join().unwrap())
            .collect::<Vec<_>>()
    });

    let first_id = results[0]["id"].as_str().unwrap();
    assert!(results.iter().all(|value| value["id"] == first_id));
    let counts = db
        .with_conn(|conn| {
            let projects: i64 = conn.query_row("SELECT COUNT(*) FROM planning_projects", [], |r| r.get(0))?;
            let audits: i64 = conn.query_row(
                "SELECT COUNT(*) FROM mcp_audit_log
                 WHERE action='taskdock_create_project' AND request_id='shared-request' AND success=1",
                [],
                |r| r.get(0),
            )?;
            Ok((projects, audits))
        })
        .unwrap();
    assert_eq!(counts, (1, 1));
}

#[test]
fn replay_requires_current_scope_and_project_grant() {
    let db = memdb();
    let (agent, _) = make_agent(&db, "idem-revoke", "project_rw");
    grant_project_capabilities(&db, &agent.row_id);
    let ctx = ctx_for(&db, &agent);
    let created = call_ok(
        &ctx,
        "taskdock_create_project",
        json!({ "name": "授权后撤销", "requestId": "grant-replay" }),
    );

    db.with_conn(|conn| {
        conn.execute(
            "DELETE FROM mcp_agent_grants WHERE agent_row_id = ?1 AND project_id = ?2",
            rusqlite::params![agent.row_id, created["id"].as_str().unwrap()],
        )
        .map_err(crate::error::AppError::from)?;
        Ok(())
    })
    .unwrap();
    let denied = rpc_err(
        &ctx,
        "taskdock_create_project",
        json!({ "name": "授权后撤销", "requestId": "grant-replay" }),
    );
    assert_eq!(denied.code, crate::mcp::protocol::ERR_FORBIDDEN);

    auth::set_agent_scope(&db, &agent.row_id, "readonly").unwrap();
    let denied = rpc_err(
        &ctx,
        "taskdock_create_project",
        json!({ "name": "授权后撤销", "requestId": "grant-replay" }),
    );
    assert_eq!(denied.code, crate::mcp::protocol::ERR_FORBIDDEN);
}

#[test]
fn failed_audit_insert_rolls_back_mcp_business_write() {
    let db = memdb();
    let (agent, _) = make_agent(&db, "audit-fail", "project_rw");
    grant_project_capabilities(&db, &agent.row_id);
    let ctx = ctx_for(&db, &agent);
    db.with_conn(|conn| {
        conn.execute_batch(
            "CREATE TRIGGER reject_mcp_success_audit
             BEFORE INSERT ON mcp_audit_log
             WHEN NEW.action = 'taskdock_create_project' AND NEW.success = 1
             BEGIN SELECT RAISE(ABORT, 'injected audit failure'); END;",
        )
        .map_err(crate::error::AppError::from)
    })
    .unwrap();

    let error = run_tool_call(
        &ctx,
        "taskdock_create_project",
        &json!({ "name": "必须回滚", "requestId": "audit-failure" }),
    )
    .expect_err("审计无法持久化时写工具不应返回成功");
    assert_eq!(error.code, crate::mcp::protocol::INTERNAL_ERROR);
    let project_count: i64 = db
        .with_conn(|conn| {
            conn.query_row("SELECT COUNT(*) FROM planning_projects", [], |row| {
                row.get(0)
            })
            .map_err(crate::error::AppError::from)
        })
        .unwrap();
    assert_eq!(project_count, 0, "业务写入须随审计失败回滚");
}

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

// ── 传输文件与 stdio 降级 ───────────────────────────────────────────

/// 环境变量类测试的串行锁（cargo test 并行运行时避免 TASK_DOCK_DATA_DIR 竞争）。
static ENV_LOCK: Mutex<()> = Mutex::new(());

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
        root.join("..").join("outside.txt").to_string_lossy().to_string(),
    ] {
        let denied = rpc_err(
            &ctx,
            "taskdock_read_workspace_text",
            json!({ "path": path }),
        );
        assert_eq!(denied.code, crate::mcp::protocol::ERR_FORBIDDEN, "越界路径必须拒绝: {path}");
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
    assert!(crate::mcp::permissions::grant(
        &db,
        &agent.row_id,
        "knowledge.read",
        "missing-kb"
    )
    .is_err());
    let caps =
        crate::mcp::permissions::grant(&db, &agent.row_id, "knowledge.read", "kb-cap").unwrap();
    assert!(caps
        .iter()
        .any(|cap| cap.capability == "knowledge.read" && cap.resource_id == "kb-cap"));
}

// ── capability：Skill / Context Agent 工具（需求 5–9、19）────────────

fn seed_capability_fixture(db: &Db) -> (String, String) {
    let now = "2026-11-18T00:00:00Z";
    db.with_conn(|conn| {
        conn.execute(
            "INSERT INTO mcp_agents(id,agent_id,display_name,token_hash,scope,created_at,updated_at) \
             VALUES('row-a','agent-a','Agent A','hash','readonly',?1,?1)",
            [now],
        )?;
        for (id, name) in [("ws-a", "项目 A"), ("ws-b", "项目 B")] {
            conn.execute(
                "INSERT INTO workspace_projects(id,name,kind,root_path,dev_project_id,note,status,created_at,updated_at) \
                 VALUES(?1,?2,'general','',NULL,'','active',?3,?3)",
                rusqlite::params![id, name, now],
            )?;
        }
        conn.execute(
            "INSERT INTO tasks(id,title,description,priority,status,category,tags,advance_minutes,created_at,updated_at) \
             VALUES('t-ctx','章节检查','检查人物一致性',2,'pending','','[]',0,?1,?1)",
            [now],
        )?;
        conn.execute(
            "INSERT INTO workspace_task_links(project_id,task_id,created_at) VALUES('ws-a','t-ctx',?1)",
            [now],
        )?;
        conn.execute(
            "INSERT INTO knowledge_bases(id,name,description,kind,project_id,created_at,updated_at) \
             VALUES('kb-a','项目资料','','project','ws-a',?1,?1)",
            [now],
        )?;
        conn.execute(
            "INSERT INTO knowledge_documents(id,kb_id,title,source_kind,source_mode,source_path,mime,size_bytes,content,content_hash,status,error,chunk_count,indexed_at,created_at,updated_at) \
             VALUES('doc-a','kb-a','设定.md','file','reference','D:\\\\docs\\\\setting.md','text/markdown',12,'Alpha 项目约定','hash','indexed','',1,?1,?1,?1)",
            [now],
        )?;
        conn.execute(
            "INSERT INTO knowledge_chunks(doc_id,kb_id,ordinal,start_offset,content) \
             VALUES('doc-a','kb-a',0,0,'Alpha 项目约定')",
            [],
        )?;
        let skill_rows: [(&str, &str, &str, Option<&str>, Option<&str>, Option<&str>, i64, i64); 7] = [
            ("s-global", "全局技能", "global", None, None, None, 1, 0),
            ("s-pa", "项目 A 技能", "project", Some("ws-a"), None, None, 1, 0),
            ("s-pb", "项目 B 技能", "project", Some("ws-b"), None, None, 1, 0),
            ("s-ws", "工作区技能", "workspace", None, Some("ws-a"), None, 1, 0),
            ("s-agent", "Agent 专属", "agent", None, None, Some("row-a"), 1, 0),
            ("s-disabled", "禁用技能", "global", None, None, None, 0, 0),
            ("s-missing", "丢失技能", "global", None, None, None, 1, 1),
        ];
        for (id, name, scope, project, workspace, agent, enabled, missing) in skill_rows {
            conn.execute(
                "INSERT INTO capability_skills(id,name,description,source_kind,source_path,scope,project_id,workspace_id,agent_id,enabled,risk_level,risk_notes,version,format_ok,content,content_hash,missing,last_seen_at,created_at,updated_at) \
                 VALUES(?1,?2,'说明','discovered',?1,?3,?4,?5,?6,?7,'low','[]','1.0',1,'正文','hash',?8,?9,?9,?9)",
                rusqlite::params![id, name, scope, project, workspace, agent, enabled, missing, now],
            )?;
        }
        Ok::<_, crate::error::AppError>(())
    })
    .unwrap();
    ("ws-a".into(), "ws-b".into())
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
    assert_eq!(denied.message, missing.message, "存在性与授权失败必须统一文案");
    assert!(denied.message.contains("不存在或不可访问"));
}

// ── P1：MCP 知识库统一授权契约（第二轮收紧）─────────────────────────

/// 追加一个全局（personal）知识库 `kb-g` + 文档 `doc-g`，以及一个
/// 归属已丢失的 `kb-orphan`（kind='project' 但 project_id 为空）+ `doc-orphan`。
fn seed_knowledge_scope_extras(db: &Db) {
    let now = "2026-11-18T00:00:00Z";
    db.with_conn(|conn| {
        for (kb, kind, doc) in [
            ("kb-g", "personal", "doc-g"),
            ("kb-orphan", "project", "doc-orphan"),
        ] {
            conn.execute(
                "INSERT INTO knowledge_bases(id,name,description,kind,created_at,updated_at) \
                 VALUES(?1,?1,'',?2,?3,?3)",
                rusqlite::params![kb, kind, now],
            )?;
            conn.execute(
                "INSERT INTO knowledge_documents(id,kb_id,title,source_kind,source_mode,source_path,mime,size_bytes,content,content_hash,status,error,chunk_count,indexed_at,created_at,updated_at) \
                 VALUES(?1,?2,'全局笔记.md','file','reference','D:\\\\g\\\\note.md','text/markdown',12,?3,'h',  'indexed','',1,?4,?4,?4)",
                rusqlite::params![doc, kb, format!("Global 笔记 {doc}"), now],
            )?;
            conn.execute(
                "INSERT INTO knowledge_chunks(doc_id,kb_id,ordinal,start_offset,content) \
                 VALUES(?1,?2,0,0,?3)",
                rusqlite::params![doc, kb, format!("Global 笔记 {doc}")],
            )?;
        }
        Ok::<_, crate::error::AppError>(())
    })
    .unwrap();
}

fn kb_ids_of(listed: &Value) -> Vec<String> {
    listed["knowledgeBases"]
        .as_array()
        .unwrap()
        .iter()
        .filter_map(|b| b["id"].as_str().map(str::to_string))
        .collect()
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
    let search = rpc_err(&ctx, "taskdock_search_knowledge", json!({ "query": "Alpha" }));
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
    assert_eq!(denied_message(&ctx, "doc-a"), missing.message, "文案必须一致");
    // 全局库可读；搜索默认范围也只有全局库。
    let doc = call_ok(
        &ctx,
        "taskdock_get_knowledge_document",
        json!({ "document_id": "doc-g" }),
    );
    assert!(doc["content"].as_str().unwrap().contains("Global"));
    let hits = call_ok(&ctx, "taskdock_search_knowledge", json!({ "query": "Global" }));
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

fn denied_message(ctx: &ToolCtx, doc: &str) -> String {
    rpc_err(
        ctx,
        "taskdock_get_knowledge_document",
        json!({ "document_id": doc }),
    )
    .message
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
    assert!(!ids.contains(&"kb-b".to_string()), "无 B Grant 不得看到 B 私有库: {listed}");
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
    assert_eq!(denied.message, denied_message(&ctx, "doc-not-exist"), "文案必须一致");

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
    assert!(scope_denied.message.contains("不在授权范围内"), "{scope_denied:?}");
}

/// 契约 3b：`workspace` 类型知识库的 `workspace_id` 复用项目根 id，
/// 因此与 `project` 类型共用同一项目 Grant 语义，不能被全局授权直接放行。
#[test]
fn knowledge_workspace_base_uses_project_grant() {
    let db = memdb();
    let (project_a, _) = seed_capability_fixture(&db);
    let now = "2026-11-18T00:00:00Z";
    db.with_conn(|conn| {
        conn.execute(
            "INSERT INTO knowledge_bases(id,name,description,kind,workspace_id,created_at,updated_at) \
             VALUES('kb-ws','工作区资料','','workspace',?1,?2,?2)",
            rusqlite::params![project_a, now],
        )?;
        conn.execute(
            "INSERT INTO knowledge_documents(id,kb_id,title,source_kind,source_mode,source_path,mime,size_bytes,content,content_hash,status,error,chunk_count,indexed_at,created_at,updated_at) \
             VALUES('doc-ws','kb-ws','工作区笔记.md','file','reference','D:\\\\ws\\\\note.md','text/markdown',12,'Workspace 笔记','h','indexed','',1,?1,?1,?1)",
            [now],
        )?;
        conn.execute(
            "INSERT INTO knowledge_chunks(doc_id,kb_id,ordinal,start_offset,content) \
             VALUES('doc-ws','kb-ws',0,0,'Workspace 笔记')",
            [],
        )?;
        Ok::<_, crate::error::AppError>(())
    })
    .unwrap();
    let (agent, _) = make_agent(&db, "workspace-reader", "project_rw");
    crate::mcp::permissions::grant(&db, &agent.row_id, "knowledge.read", "").unwrap();
    let ctx = ctx_for(&db, &agent);

    // 无项目 Grant：workspace 库必须与 project 私有库一样被拒绝。
    let listed = call_ok(&ctx, "taskdock_list_knowledge_bases", json!({}));
    assert!(!kb_ids_of(&listed).contains(&"kb-ws".to_string()), "{listed}");
    let denied = rpc_err(
        &ctx,
        "taskdock_get_knowledge_document",
        json!({ "document_id": "doc-ws" }),
    );
    assert!(denied.message.contains("不存在或不可访问"), "{denied:?}");

    crate::mcp::auth::grant_project(&db, &agent.row_id, &project_a).unwrap();
    let relisted = call_ok(&ctx, "taskdock_list_knowledge_bases", json!({}));
    let entry = relisted["knowledgeBases"]
        .as_array()
        .unwrap()
        .iter()
        .find(|b| b["id"] == "kb-ws")
        .expect("授予项目后应看到工作区库");
    assert_eq!(entry["access"], "project", "{relisted}");
    let ok = call_ok(
        &ctx,
        "taskdock_get_knowledge_document",
        json!({ "document_id": "doc-ws" }),
    );
    assert!(ok["content"].as_str().unwrap().contains("Workspace"));
}

/// 契约 4：知识库级 Grant 与项目 Grant 相互独立——只放行该库，
/// 且不能用来枚举库清单。
#[test]
fn knowledge_base_grant_is_independent_and_minimal() {
    let db = memdb();
    seed_capability_fixture(&db);
    seed_scope_extras(&db);
    seed_knowledge_scope_extras(&db);
    let (agent, _) = make_agent(&db, "kb-granted", "project_rw");
    crate::mcp::permissions::grant(&db, &agent.row_id, "knowledge.read", "kb-b").unwrap();
    let ctx = ctx_for(&db, &agent);

    // 只有知识库级授权：列表（需要全局）仍然拒绝。
    let list_denied = rpc_err(&ctx, "taskdock_list_knowledge_bases", json!({}));
    assert!(list_denied.message.contains("knowledge.read"), "{list_denied:?}");

    // 该库可读，其他库不可读（哪怕同一项目）。
    let ok = call_ok(
        &ctx,
        "taskdock_get_knowledge_document",
        json!({ "document_id": "doc-b" }),
    );
    assert!(ok["content"].as_str().unwrap().contains("Beta"));
    let denied = rpc_err(
        &ctx,
        "taskdock_get_knowledge_document",
        json!({ "document_id": "doc-a" }),
    );
    assert!(denied.message.contains("不存在或不可访问"), "{denied:?}");

    // 搜索默认范围 = 该库；请求别的库按越权处理。
    let hits = call_ok(&ctx, "taskdock_search_knowledge", json!({ "query": "Beta" }));
    let hit_kbs: Vec<&str> = hits["hits"]
        .as_array()
        .unwrap()
        .iter()
        .filter_map(|h| h["knowledgeBaseId"].as_str())
        .collect();
    assert_eq!(hit_kbs, vec!["kb-b"], "{hits}");
    let scope_denied = rpc_err(
        &ctx,
        "taskdock_search_knowledge",
        json!({ "query": "Alpha", "kb_ids": ["kb-a"] }),
    );
    assert!(scope_denied.message.contains("不在授权范围内"), "{scope_denied:?}");
}

/// 契约 5：未归属（项目已删除）的知识库不会因为全局授权变成全局库。
#[test]
fn knowledge_global_grant_does_not_lift_orphaned_base() {
    let db = memdb();
    seed_capability_fixture(&db);
    seed_knowledge_scope_extras(&db);
    let (agent, _) = make_agent(&db, "global-orphan", "project_rw");
    crate::mcp::permissions::grant(&db, &agent.row_id, "knowledge.read", "").unwrap();
    let ctx = ctx_for(&db, &agent);

    let listed = call_ok(&ctx, "taskdock_list_knowledge_bases", json!({}));
    let ids = kb_ids_of(&listed);
    assert!(!ids.contains(&"kb-orphan".to_string()), "未归属库不得被静默当成全局: {listed}");
    let denied = rpc_err(
        &ctx,
        "taskdock_get_knowledge_document",
        json!({ "document_id": "doc-orphan" }),
    );
    assert!(denied.message.contains("不存在或不可访问"), "{denied:?}");

    // 显式知识库级授权后才可读（展示为 knowledge_base，而不是 global）。
    crate::mcp::permissions::grant(&db, &agent.row_id, "knowledge.read", "kb-orphan").unwrap();
    let ok = call_ok(
        &ctx,
        "taskdock_get_knowledge_document",
        json!({ "document_id": "doc-orphan" }),
    );
    assert!(ok["content"].as_str().unwrap().contains("Global"));
    let relisted = call_ok(&ctx, "taskdock_list_knowledge_bases", json!({}));
    let orphan_access = relisted["knowledgeBases"]
        .as_array()
        .unwrap()
        .iter()
        .find(|b| b["id"] == "kb-orphan")
        .map(|b| b["access"].as_str().unwrap_or_default().to_string());
    assert_eq!(orphan_access.as_deref(), Some("knowledge_base"));
}

/// 契约 6：`readonly` 只表示「不写」，不能越过项目隔离；项目私有库同样要求项目 Grant，
/// 且不能反向污染 `project_rw`（见契约 3）。
#[test]
fn knowledge_readonly_requires_project_grant() {
    let db = memdb();
    let (project_a, _) = seed_capability_fixture(&db);
    seed_scope_extras(&db);
    seed_knowledge_scope_extras(&db);
    let (agent, _) = make_agent(&db, "readonly-reader", "readonly");
    crate::mcp::permissions::grant(&db, &agent.row_id, "knowledge.read", "").unwrap();
    let ctx = ctx_for(&db, &agent);

    // 只有全局授权、没有项目 Grant：只能看到全局库，项目私有库与孤儿库都不可读。
    let listed = call_ok(&ctx, "taskdock_list_knowledge_bases", json!({}));
    let ids = kb_ids_of(&listed);
    assert_eq!(ids, vec!["kb-g".to_string()], "{listed}");
    for doc in ["doc-a", "doc-b", "doc-orphan"] {
        let denied = rpc_err(
            &ctx,
            "taskdock_get_knowledge_document",
            json!({ "document_id": doc }),
        );
        assert!(denied.message.contains("不存在或不可访问"), "{denied:?}");
    }

    // 显式授予项目 A 后，readonly 才能读 A 的私有库；B 仍然拒绝。
    crate::mcp::auth::grant_project(&db, &agent.row_id, &project_a).unwrap();
    let relisted = call_ok(&ctx, "taskdock_list_knowledge_bases", json!({}));
    let ids = kb_ids_of(&relisted);
    assert!(ids.contains(&"kb-a".to_string()), "{relisted}");
    assert!(ids.contains(&"kb-g".to_string()), "{relisted}");
    assert!(!ids.contains(&"kb-b".to_string()), "无 B Grant 不得看到 B: {relisted}");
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
}

/// 契约 7：可见库为空时返回空页，绝不退化成「搜索全部」。
#[test]
fn knowledge_search_never_expands_to_all_when_nothing_visible() {
    let db = memdb();
    let now = "2026-11-18T00:00:00Z";
    db.with_conn(|conn| {
        conn.execute(
            "INSERT INTO knowledge_bases(id,name,description,kind,created_at,updated_at) \
             VALUES('kb-lost','已失联','','project',?1,?1)",
            [now],
        )?;
        conn.execute(
            "INSERT INTO knowledge_documents(id,kb_id,title,source_kind,source_mode,mime,size_bytes,content,content_hash,status,error,chunk_count,created_at,updated_at) \
             VALUES('doc-lost','kb-lost','失联.md','text','imported','text/plain',6,'LeakMe','h','indexed','',0,?1,?1)",
            [now],
        )?;
        Ok::<_, crate::error::AppError>(())
    })
    .unwrap();
    let (agent, _) = make_agent(&db, "nothing-visible", "project_rw");
    crate::mcp::permissions::grant(&db, &agent.row_id, "knowledge.read", "").unwrap();
    let ctx = ctx_for(&db, &agent);

    let page = call_ok(&ctx, "taskdock_search_knowledge", json!({ "query": "LeakMe" }));
    assert_eq!(page["total"], 0, "不得命中未归属库: {page}");
    assert!(page["hits"].as_array().unwrap().is_empty(), "{page}");
    assert!(page["note"].as_str().unwrap().contains("没有可读取的知识库"));
}

#[test]
fn task_context_never_uses_orphaned_profile() {
    let db = memdb();
    let (project_a, _) = seed_capability_fixture(&db);
    let raw = serde_json::to_string(&crate::capability::context::ContextConfig {
        kb_ids: vec!["kb-a".into()],
        ..Default::default()
    })
    .unwrap();
    // 模拟项目已删除后的孤儿 Profile：project_id 置空，只保留原项目 id。
    db.with_conn(|conn| {
        conn.execute(
            "INSERT INTO capability_contexts(id,name,description,project_id,config_json,created_at,updated_at,scope_kind,orphan_project_id) \
             VALUES('orphan-ctx','孤儿上下文','',NULL,?1,?2,?2,'orphaned',?3)",
            rusqlite::params![raw, "2026-11-18T00:00:00Z", project_a],
        )?;
        Ok::<_, crate::error::AppError>(())
    })
    .unwrap();
    let (agent, _) = make_agent(&db, "orphan-profile-agent", "readonly");
    crate::mcp::permissions::grant(&db, &agent.row_id, "knowledge.read", "").unwrap();
    let ctx = ctx_for(&db, &agent);

    let context = call_ok(
        &ctx,
        "taskdock_get_task_context",
        json!({ "task_id": "t-ctx", "query": "Alpha" }),
    );
    assert!(
        context["contextProfileId"].is_null(),
        "孤儿 Profile 不得被 Agent 自动装配: {context}"
    );
}

#[test]
fn skill_tools_filter_by_scope_project_and_agent() {
    let db = memdb();
    let (project_a, project_b) = seed_capability_fixture(&db);
    let agent = db
        .with_conn(|conn| crate::mcp::auth::find_active_agent_by_row_id(conn, "row-a"))
        .unwrap()
        .unwrap();
    crate::mcp::permissions::grant(&db, &agent.row_id, "skills.read", "").unwrap();
    let ctx = ctx_for(&db, &agent);

    let list_a = call_ok(
        &ctx,
        "taskdock_list_skills",
        json!({ "project_id": project_a, "workspace_id": project_a }),
    );
    let names: Vec<&str> = list_a["skills"]
        .as_array()
        .unwrap()
        .iter()
        .filter_map(|s| s["name"].as_str())
        .collect();
    assert!(names.contains(&"全局技能"));
    assert!(names.contains(&"项目 A 技能"));
    assert!(names.contains(&"工作区技能"));
    assert!(names.contains(&"Agent 专属"));
    assert!(!names.contains(&"项目 B 技能"));
    assert!(!names.contains(&"禁用技能"));
    assert!(!names.contains(&"丢失技能"));

    let list_b = call_ok(
        &ctx,
        "taskdock_list_skills",
        json!({ "project_id": project_b, "workspace_id": project_b }),
    );
    let names_b: Vec<&str> = list_b["skills"]
        .as_array()
        .unwrap()
        .iter()
        .filter_map(|s| s["name"].as_str())
        .collect();
    assert!(names_b.contains(&"全局技能"));
    assert!(names_b.contains(&"项目 B 技能"));
    assert!(!names_b.contains(&"项目 A 技能"));
    assert!(!names_b.contains(&"工作区技能"));
    // agent 级 Skill 跟随 Agent 身份，不随项目变化（同一 Agent 仍可见）。
    assert!(names_b.contains(&"Agent 专属"));

    // 跨项目读取 Skill 正文必须被拒绝，且与不存在同一文案。
    let cross = rpc_err(
        &ctx,
        "taskdock_get_skill",
        json!({ "skill_id": "s-pb", "project_id": project_a }),
    );
    let missing = rpc_err(
        &ctx,
        "taskdock_get_skill",
        json!({ "skill_id": "no-such-skill", "project_id": project_a }),
    );
    assert_eq!(cross.message, missing.message);
    assert!(cross.message.contains("不存在或不可访问"));

    let own = call_ok(
        &ctx,
        "taskdock_get_skill",
        json!({ "skill_id": "s-pa", "project_id": project_a }),
    );
    assert_eq!(own["skill"]["name"], "项目 A 技能");
    assert_eq!(own["content"], "正文");
}

#[test]
fn task_context_uses_project_binding_and_skills() {
    let db = memdb();
    let (project_a, project_b) = seed_capability_fixture(&db);
    let agent = db
        .with_conn(|conn| crate::mcp::auth::find_active_agent_by_row_id(conn, "row-a"))
        .unwrap()
        .unwrap();
    crate::mcp::permissions::grant(&db, &agent.row_id, "knowledge.read", "").unwrap();
    crate::mcp::permissions::grant(&db, &agent.row_id, "skills.read", "").unwrap();
    let ctx = ctx_for(&db, &agent);

    let context = call_ok(
        &ctx,
        "taskdock_get_task_context",
        json!({ "task_id": "t-ctx", "query": "Alpha", "max_chars": 4000 }),
    );
    assert_eq!(context["task"]["id"], "t-ctx");
    assert_eq!(context["projectId"], project_a);
    assert!(context["contextProfileId"].is_null());
    let sections = context["bundle"]["sections"].as_array().unwrap();
    assert!(sections.iter().any(|s| s["kind"] == "knowledge"));
    assert!(sections.iter().any(|s| s["kind"] == "skills"));
    assert!(context["bundle"]["sources"]
        .as_array()
        .unwrap()
        .iter()
        .any(|s| s["kind"] == "knowledge"));
    assert!(context["policy"].as_str().unwrap().contains("安全默认"));

    // 任务不属于请求的项目：统一拒绝，不泄露任务存在性。
    let cross = rpc_err(
        &ctx,
        "taskdock_get_task_context",
        json!({ "task_id": "t-ctx", "project_id": project_b }),
    );
    let missing = rpc_err(
        &ctx,
        "taskdock_get_task_context",
        json!({ "task_id": "no-such-task" }),
    );
    assert_eq!(cross.message, missing.message);
}

/// 能力中心作用域夹具：B 的私有知识库 + 多项目关联任务（配合 `seed_capability_fixture`）。
fn seed_scope_extras(db: &Db) {
    let now = "2026-11-18T00:00:00Z";
    db.with_conn(|conn| {
        for id in ["t-b", "t-multi"] {
            conn.execute(
                "INSERT INTO tasks(id,title,description,priority,status,category,tags,advance_minutes,created_at,updated_at) \
                 VALUES(?1,?1,'',2,'pending','','[]',0,?2,?2)",
                rusqlite::params![id, now],
            )?;
        }
        conn.execute(
            "INSERT INTO workspace_task_links(project_id,task_id,created_at) VALUES('ws-b','t-b',?1)",
            [now],
        )?;
        for project in ["ws-a", "ws-b"] {
            conn.execute(
                "INSERT INTO workspace_task_links(project_id,task_id,created_at) VALUES(?1,'t-multi',?2)",
                rusqlite::params![project, now],
            )?;
        }
        conn.execute(
            "INSERT INTO knowledge_bases(id,name,description,kind,project_id,created_at,updated_at) \
             VALUES('kb-b','B 私有','','project','ws-b',?1,?1)",
            [now],
        )?;
        conn.execute(
            "INSERT INTO knowledge_documents(id,kb_id,title,source_kind,source_mode,source_path,mime,size_bytes,content,content_hash,status,error,chunk_count,indexed_at,created_at,updated_at) \
             VALUES('doc-b','kb-b','B 设定.md','file','reference','D:\\\\b\\\\setting.md','text/markdown',11,'Beta 项目私有','hash-b','indexed','',1,?1,?1,?1)",
            [now],
        )?;
        conn.execute(
            "INSERT INTO knowledge_chunks(doc_id,kb_id,ordinal,start_offset,content) \
             VALUES('doc-b','kb-b',0,0,'Beta 项目私有')",
            [],
        )?;
        Ok::<_, crate::error::AppError>(())
    })
    .unwrap();
}

#[test]
fn project_context_profile_rejects_cross_project_bindings() {
    let db = memdb();
    let (project_a, _project_b) = seed_capability_fixture(&db);
    seed_scope_extras(&db);
    let save = |project: Option<&str>, kb_ids: Vec<String>, task_ids: Vec<String>| {
        crate::capability::context::save_impl(
            &db,
            crate::capability::context::ContextInput {
                id: None,
                name: "作用域上下文".into(),
                description: String::new(),
                project_id: project.map(str::to_string),
                config: crate::capability::context::ContextConfig {
                    kb_ids,
                    task_ids,
                    ..Default::default()
                },
            },
        )
    };

    // 6) Profile A 绑定 B 的私有知识库：保存被拒绝。
    let err = save(Some(project_a.as_str()), vec!["kb-b".into()], Vec::new()).unwrap_err();
    assert!(err.to_string().contains("其他项目"), "{err}");
    // 7) Profile A 绑定属于 B 的任务：保存被拒绝。
    let err = save(Some(project_a.as_str()), Vec::new(), vec!["t-b".into()]).unwrap_err();
    assert!(err.to_string().contains("当前项目"), "{err}");
    // 8) 全局 Context 不能绑定项目私有知识。
    let err = save(None, vec!["kb-a".into()], Vec::new()).unwrap_err();
    assert!(err.to_string().contains("全局"), "{err}");

    // 装配阶段重新判定：直接写入历史配置（Profile A 绑定 B 的库），必须拒绝装配。
    let now = "2026-11-18T00:00:00Z";
    let legacy = serde_json::to_string(&crate::capability::context::ContextConfig {
        kb_ids: vec!["kb-b".into()],
        ..Default::default()
    })
    .unwrap();
    db.with_conn(|conn| {
        conn.execute(
            "INSERT INTO capability_contexts(id,name,description,project_id,config_json,created_at,updated_at) \
             VALUES('legacy-a','旧配置','','ws-a',?1,?2,?2)",
            rusqlite::params![legacy, now],
        )?;
        conn.execute(
            "INSERT INTO capability_contexts(id,name,description,project_id,config_json,created_at,updated_at) \
             VALUES('legacy-global','旧全局','',NULL,?1,?2,?2)",
            rusqlite::params![legacy, now],
        )?;
        Ok::<_, crate::error::AppError>(())
    })
    .unwrap();
    assert!(crate::capability::context::assemble_impl(
        &db,
        Some("legacy-a"),
        None,
        None,
        None,
        None,
        None
    )
    .is_err());
    assert!(
        crate::capability::context::assemble_impl(
            &db,
            Some("legacy-global"),
            None,
            None,
            None,
            None,
            None
        )
        .is_err(),
        "全局 Context 不得装配项目私有知识"
    );
}

#[test]
fn task_context_project_rw_requires_matching_project_grant() {
    let db = memdb();
    let (project_a, project_b) = seed_capability_fixture(&db);
    seed_scope_extras(&db);
    let (agent, _) = make_agent(&db, "ctx-rw", "project_rw");
    crate::mcp::permissions::grant(&db, &agent.row_id, "knowledge.read", "").unwrap();
    // 只授予 A；B 没有 Grant。
    crate::mcp::auth::grant_project(&db, &agent.row_id, &project_a).unwrap();
    let ctx = ctx_for(&db, &agent);

    // 1) 有 A Grant，读取 A 成功。
    let ok = call_ok(
        &ctx,
        "taskdock_get_task_context",
        json!({ "task_id": "t-ctx", "query": "Alpha" }),
    );
    assert_eq!(ok["projectId"], project_a);
    assert!(ok["bundle"]["sections"]
        .as_array()
        .unwrap()
        .iter()
        .any(|section| section["kind"] == "knowledge"));

    // 2) 有 A Grant、无 B Grant，读取 B 被拒绝。
    let denied = rpc_err(
        &ctx,
        "taskdock_get_task_context",
        json!({ "task_id": "t-b" }),
    );
    let missing = rpc_err(
        &ctx,
        "taskdock_get_task_context",
        json!({ "task_id": "no-such-task" }),
    );
    assert_eq!(denied.message, missing.message, "无权访问不得泄露任务存在性");

    // 4) 指定 project_id 但任务未关联该项目：拒绝且同文案。
    let mismatch = rpc_err(
        &ctx,
        "taskdock_get_task_context",
        json!({ "task_id": "t-ctx", "project_id": project_b }),
    );
    assert_eq!(mismatch.message, missing.message);

    // 任务关联 B、但项目无 Grant：即使显式指定也拒绝。
    let no_grant = rpc_err(
        &ctx,
        "taskdock_get_task_context",
        json!({ "task_id": "t-b", "project_id": project_b }),
    );
    assert_eq!(no_grant.message, missing.message);
}

#[test]
fn task_context_never_picks_a_project_silently_when_multiple_links() {
    let db = memdb();
    let (project_a, project_b) = seed_capability_fixture(&db);
    seed_scope_extras(&db);
    let (agent, _) = make_agent(&db, "ctx-multi", "project_rw");
    crate::mcp::permissions::grant(&db, &agent.row_id, "knowledge.read", "").unwrap();
    crate::mcp::auth::grant_project(&db, &agent.row_id, &project_a).unwrap();
    crate::mcp::auth::grant_project(&db, &agent.row_id, &project_b).unwrap();
    let ctx = ctx_for(&db, &agent);

    // 5) 任务关联 A、B，未指定项目时不得静默取第一个。
    let ambiguous = rpc_err(
        &ctx,
        "taskdock_get_task_context",
        json!({ "task_id": "t-multi" }),
    );
    assert!(
        ambiguous.message.contains("显式指定"),
        "应要求显式项目: {}",
        ambiguous.message
    );

    // 显式指定后按该项目装配，且只带该项目的知识。
    let ok = call_ok(
        &ctx,
        "taskdock_get_task_context",
        json!({ "task_id": "t-multi", "project_id": project_b, "query": "Beta" }),
    );
    assert_eq!(ok["projectId"], project_b);
    let knowledge = ok["bundle"]["sections"]
        .as_array()
        .unwrap()
        .iter()
        .find(|section| section["kind"] == "knowledge");
    assert!(knowledge.is_some(), "B 的项目库应进入装配");
}

#[test]
fn task_context_readonly_keeps_global_read_semantics() {
    let db = memdb();
    let (project_a, project_b) = seed_capability_fixture(&db);
    seed_scope_extras(&db);
    let agent = db
        .with_conn(|conn| crate::mcp::auth::find_active_agent_by_row_id(conn, "row-a"))
        .unwrap()
        .unwrap();
    crate::mcp::permissions::grant(&db, &agent.row_id, "knowledge.read", "").unwrap();
    let ctx = ctx_for(&db, &agent);

    // 3) readonly 维持既有全局只读语义：不逐项目 Grant，单项目任务可读。
    let ok_a = call_ok(
        &ctx,
        "taskdock_get_task_context",
        json!({ "task_id": "t-ctx", "query": "Alpha" }),
    );
    assert_eq!(ok_a["projectId"], project_a);
    let ok_b = call_ok(
        &ctx,
        "taskdock_get_task_context",
        json!({ "task_id": "t-b", "query": "Beta" }),
    );
    assert_eq!(ok_b["projectId"], project_b);

    // 多项目任务仍必须显式选择，不能按 first() 猜。
    let ambiguous = rpc_err(
        &ctx,
        "taskdock_get_task_context",
        json!({ "task_id": "t-multi" }),
    );
    assert!(ambiguous.message.contains("显式指定"));
    let explicit = call_ok(
        &ctx,
        "taskdock_get_task_context",
        json!({ "task_id": "t-multi", "project_id": project_a, "query": "Alpha" }),
    );
    assert_eq!(explicit["projectId"], project_a);
}

#[test]
fn task_context_profile_project_id_reaches_assembly() {
    let db = memdb();
    let (project_a, _project_b) = seed_capability_fixture(&db);
    seed_scope_extras(&db);
    let profile = crate::capability::context::save_impl(
        &db,
        crate::capability::context::ContextInput {
            id: None,
            name: "A 项目上下文".into(),
            description: String::new(),
            project_id: Some(project_a.clone()),
            config: crate::capability::context::ContextConfig {
                kb_ids: vec!["kb-a".into()],
                ..Default::default()
            },
        },
    )
    .unwrap();
    let agent = db
        .with_conn(|conn| crate::mcp::auth::find_active_agent_by_row_id(conn, "row-a"))
        .unwrap()
        .unwrap();
    crate::mcp::permissions::grant(&db, &agent.row_id, "knowledge.read", "").unwrap();
    crate::mcp::permissions::grant(&db, &agent.row_id, "skills.read", "").unwrap();
    let ctx = ctx_for(&db, &agent);

    // Profile 绑定的是项目私有知识库：只有 project_id 真正传到装配层才可能成功；
    // 丢失项目身份会被全局作用域拒绝。
    let ok = call_ok(
        &ctx,
        "taskdock_get_task_context",
        json!({ "task_id": "t-ctx", "query": "Alpha" }),
    );
    assert_eq!(ok["contextProfileId"], profile.id);
    assert_eq!(ok["projectId"], project_a);
    assert!(ok["bundle"]["sections"]
        .as_array()
        .unwrap()
        .iter()
        .any(|section| section["kind"] == "knowledge"));
}

// ── Agent 操作生命周期（v86）──────────────────────────────────────

/// 写工具：一次真实写入只产生一条 committed 操作；幂等重放不新建操作。
#[test]
fn write_tool_records_single_operation_and_replay_creates_none() {
    let db = memdb();
    let (agent, _) = make_agent(&db, "op-agent", "project_rw");
    grant_project_capabilities(&db, &agent.row_id);
    let ctx = ctx_for(&db, &agent);

    let created = call_ok(
        &ctx,
        "taskdock_create_project",
        json!({ "name": "操作项目", "requestId": "req-op-lifecycle" }),
    );
    let project_id = created["id"].as_str().unwrap().to_string();

    let query = crate::agent_access::operations::OperationQuery {
        agent_id: Some("op-agent".into()),
        resource_kind: Some("project".into()),
        ..Default::default()
    };
    let (ops, page) = crate::agent_access::operations::list(&db, &query).unwrap();
    assert_eq!(page.total, 1, "一次写入只能有一条操作记录: {ops:?}");
    assert_eq!(ops[0].status, crate::agent_access::operations::OperationStatus::Committed);
    assert_eq!(ops[0].interface, "mcp");
    assert_eq!(ops[0].action, "taskdock_create_project");
    assert_eq!(ops[0].resource_id, project_id);
    assert!(ops[0].finished_at.is_some());

    // 幂等重放：同 request_id + 同参数 → 返回原结果，不产生第二条操作。
    let replayed = call_ok(
        &ctx,
        "taskdock_create_project",
        json!({ "name": "操作项目", "requestId": "req-op-lifecycle" }),
    );
    assert_eq!(replayed["id"], created["id"]);
    let (ops_after, page_after) = crate::agent_access::operations::list(&db, &query).unwrap();
    assert_eq!(page_after.total, 1, "重放不得创建新操作: {ops_after:?}");
}

/// 写工具业务冲突：操作收敛为 conflict，且不残留 running。
#[test]
fn write_tool_conflict_marks_operation_conflict() {
    let db = memdb();
    let p = create_project_impl(&db, proj_input("冲突项目")).unwrap();
    let f = create_feature_impl(
        &db,
        p.id.clone(),
        crate::commands::planning::FeatureInput {
            title: "冲突功能".into(),
            description: String::new(),
            acceptance_criteria: String::new(),
            status: None,
            priority: None,
            milestone_id: None,
            target_date: None,
        },
    )
    .unwrap();
    let (agent, _) = make_agent(&db, "op-conflict", "project_rw");
    auth::grant_project(&db, &agent.row_id, &p.id).unwrap();
    let ctx = ctx_for(&db, &agent);

    let payload = tool_err_payload(
        &ctx,
        "taskdock_update_feature",
        json!({
            "feature_id": f.id,
            "title": "新标题",
            "expected_revision": 99,
        }),
    );
    assert_eq!(payload["error"], "CONFLICT");

    let query = crate::agent_access::operations::OperationQuery {
        agent_id: Some("op-conflict".into()),
        ..Default::default()
    };
    let (ops, _) = crate::agent_access::operations::list(&db, &query).unwrap();
    let op = ops.first().expect("冲突也应留下操作记录");
    assert_eq!(op.status, crate::agent_access::operations::OperationStatus::Conflict);
    assert_eq!(op.error_code, "CONFLICT");
    let active = crate::agent_access::operations::active(
        &db,
        &crate::agent_access::operations::ActiveFilter::default(),
    )
    .unwrap();
    assert!(active.iter().all(|item| item.id != op.id), "冲突后不得残留 running");
}
