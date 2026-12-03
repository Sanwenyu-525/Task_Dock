//! MCP 模块测试：授权、项目隔离、并发冲突、幂等、审计与 bridge 降级。分片 02/04。

use super::*;

#[test]
fn granted_agent_can_read_write_and_revocation_blocks_immediately() {
    let db = memdb();
    let (root, plan, revision) = make_rooted_project(&db, "读写授权项目");
    let (_, other_plan, other_revision) = make_rooted_project(&db, "未授权项目");
    let (agent, _) = make_agent(&db, "rw-grant", "project_rw");
    grant_project_capabilities(&db, &agent.row_id);
    let ctx = ctx_for(&db, &agent);

    // 未授权（按计划 ID 入参）：读 + 写都被拒
    let denied = rpc_err(
        &ctx,
        "taskdock_get_project",
        json!({ "project_id": other_plan }),
    );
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
    let loaded = call_ok(
        &ctx,
        "taskdock_get_project",
        json!({ "project_id": plan_b }),
    );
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
    let denied = rpc_err(
        &ctx,
        "taskdock_get_project",
        json!({ "project_id": other_plan }),
    );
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
    assert_eq!(second["activePlan"]["revision"], 1, "重放不得消耗 revision");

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
