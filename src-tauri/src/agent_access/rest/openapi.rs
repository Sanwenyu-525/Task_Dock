//! OpenAPI 文档生成。

use super::*;

pub(crate) fn openapi() -> Value {
    let mut paths = serde_json::Map::new();
    for (method, path, summary) in domain_rest::game_adapter::routes() {
        let methods = paths.entry(*path).or_insert_with(|| json!({}));
        let mut operation = json!({
            "summary": summary,
            "responses": { "200": { "description": "统一 JSON 信封" } }
        });
        if let Some(body) = development_item_request_body(method, path) {
            operation["requestBody"] = body;
        }
        methods[method.to_lowercase()] = operation;
    }
    json!({
        "openapi": "3.0.3",
        "info": {
            "title": "Task Dock Agent API",
            "version": super::SCHEMA_VERSION,
            "description": "本地 Agent 访问接口；仅监听 127.0.0.1，需 Bearer token；请求/响应均为统一信封。"
        },
        "servers": [{ "url": "http://127.0.0.1:<agent_api_port>/api/v1" }],
        "security": [{ "bearerAuth": [] }],
        "components": {
            "securitySchemes": {
                "bearerAuth": { "type": "http", "scheme": "bearer" }
            }
        },
        "paths": Value::Object(paths),
    })
}

/// 项目 PATCH/创建门禁的入口级测试：直接驱动 `dispatch`，不绑端口。
/// 身份覆盖 HTTP 无法构造的 LocalHuman（REST 真实请求只会是 RegisteredAgent）。
#[cfg(test)]
mod project_patch_tests {
    use super::*;
    use std::str::FromStr;
    use std::time::Instant;

    fn rest_state(db: &Arc<Db>) -> RestState {
        RestState {
            db: db.clone(),
            port: 0,
            shutdown: Arc::new(Notify::new()),
            rate: Mutex::new(RateState {
                window: Instant::now(),
                count: 0,
            }),
        }
    }

    fn agent_with_capabilities(
        db: &Db,
        suffix: &str,
        capabilities: &[(&str, &str)],
    ) -> (Principal, String) {
        let created = auth::create_agent(db, &format!("rest-patch-{suffix}"), "REST PATCH 测试")
            .expect("创建 Agent");
        auth::set_agent_scope(db, &created.info.id, "project_rw").expect("设置 scope");
        for (capability, resource) in capabilities {
            crate::mcp::permissions::grant(db, &created.info.id, capability, resource)
                .expect("授予能力");
        }
        (
            Principal::agent(
                created.info.id.clone(),
                created.info.agent_id.clone(),
                Source::Rest,
            ),
            created.info.id,
        )
    }

    /// 项目根 + 关联计划（根/计划 ID 分离；grant 与授权都锚定项目根，v91/v92 规则）。
    /// 根与计划名称一致（兼容镜像状态，§七）；根 revision=5（v93）、计划 revision=3，
    /// 两个值刻意错开，便于断言两条聚合互不影响。
    fn seed_project(db: &Db, root_id: &str, plan_id: &str) {
        let now = crate::agents::now_iso();
        db.with_conn(|conn| {
            conn.execute(
                "INSERT INTO workspace_projects
                   (id, name, kind, status, root_path, dev_project_id, note, active_plan_id, created_at, updated_at, revision)
                 VALUES (?1, ?1, 'general', 'active', '', NULL, '', ?2, ?3, ?3, 5)",
                rusqlite::params![root_id, plan_id, now],
            )?;
            conn.execute(
                "INSERT INTO planning_projects
                   (id, name, workspace_project_id, is_active, revision, created_at, updated_at)
                 VALUES (?2, ?1, ?1, 1, 3, ?3, ?3)",
                rusqlite::params![root_id, plan_id, now],
            )?;
            Ok(())
        })
        .expect("写入项目根与计划");
    }

    /// 直读两条聚合的 revision（根列 / 计划列），用于断言互不影响。
    fn sql_revisions(db: &Db, root_id: &str, plan_id: &str) -> (i64, i64) {
        db.with_read(|conn| {
            Ok((
                conn.query_row(
                    "SELECT revision FROM workspace_projects WHERE id = ?1",
                    rusqlite::params![root_id],
                    |r| r.get(0),
                )
                .expect("根行存在"),
                conn.query_row(
                    "SELECT revision FROM planning_projects WHERE id = ?1",
                    rusqlite::params![plan_id],
                    |r| r.get(0),
                )
                .expect("计划行存在"),
            ))
        })
        .expect("读取 revision")
    }

    fn grant_project(db: &Db, row_id: &str, project: &str) {
        auth::grant_project(db, row_id, project).expect("授予项目根授权");
    }

    async fn call(
        state: &RestState,
        principal: &Principal,
        method: &'static str,
        path: &str,
        body: &Value,
    ) -> AppResult<Value> {
        let method = hyper::Method::from_str(method).expect("合法方法");
        let (data, _) = dispatch(
            state,
            principal,
            &method,
            path,
            &HashMap::new(),
            serde_json::to_vec(body).expect("序列化").as_slice(),
            &store::NoGuard,
        )
        .await?;
        Ok(data)
    }

    #[tokio::test]
    async fn agent_with_capability_and_grant_updates_project() {
        let db = Arc::new(Db::open_in_memory().expect("内存库"));
        seed_project(&db, "proj-patch", "plan-patch");
        let (principal, _) = agent_with_capabilities(&db, "ok", &[("projects.write", "")]);
        grant_project(
            &db,
            &principal.agent_row_id.as_deref().expect("row_id"),
            "proj-patch",
        );

        let data = call(
            &rest_state(&db),
            &principal,
            "PATCH",
            "/api/v1/projects/proj-patch",
            &json!({ "name": "改名后", "expectedRevision": 5 }),
        )
        .await
        .expect("有能力 + 授权必须成功");
        // 项目根聚合返回 ProjectSummary：id/revision 是项目根，不携带 PlanningProject 的 stats。
        assert_eq!(data["id"], json!("proj-patch"));
        assert_eq!(data["name"], json!("改名后"));
        assert_eq!(data["revision"], json!(6), "写成功根 revision +1");
        assert_eq!(data["activePlanId"], json!("plan-patch"));
        assert!(data["stats"].is_null(), "不再返回 PlanningProject");
    }

    #[tokio::test]
    async fn agent_without_grant_is_forbidden() {
        let db = Arc::new(Db::open_in_memory().expect("内存库"));
        seed_project(&db, "proj-nogrant", "plan-nogrant");
        // 有能力但无项目根授权 → 403（统一授权第三层）。
        let (principal, _) = agent_with_capabilities(&db, "nogrant", &[("projects.write", "")]);

        let err = call(
            &rest_state(&db),
            &principal,
            "PATCH",
            "/api/v1/projects/proj-nogrant",
            &json!({ "name": "越权改名" }),
        )
        .await
        .expect_err("无 grant 必须拒绝");
        assert_eq!(error_code(&err), "FORBIDDEN", "{err:?}");
        assert_eq!(http_status(error_code(&err)), 403);
    }

    #[tokio::test]
    async fn project_expected_revision_conflict_maps_to_409() {
        let db = Arc::new(Db::open_in_memory().expect("内存库"));
        seed_project(&db, "proj-conflict", "plan-conflict");
        let (principal, row_id) =
            agent_with_capabilities(&db, "conflict", &[("projects.write", "")]);
        grant_project(&db, &row_id, "proj-conflict");

        // 当前根 revision=5，过期期望值 → CONFLICT。
        let err = call(
            &rest_state(&db),
            &principal,
            "PATCH",
            "/api/v1/projects/proj-conflict",
            &json!({ "name": "迟到提交", "expectedRevision": 4 }),
        )
        .await
        .expect_err("过期 revision 必须冲突");
        assert_eq!(error_code(&err), "CONFLICT", "{err:?}");
        assert_eq!(http_status(error_code(&err)), 409);
    }

    #[tokio::test]
    async fn plan_expected_revision_conflict_maps_to_409() {
        let db = Arc::new(Db::open_in_memory().expect("内存库"));
        seed_project(&db, "proj-pconflict", "plan-pconflict");
        let (principal, row_id) =
            agent_with_capabilities(&db, "pconflict", &[("projects.write", "")]);
        grant_project(&db, &row_id, "proj-pconflict");

        // 当前计划 revision=3，过期期望值 → CONFLICT。
        let err = call(
            &rest_state(&db),
            &principal,
            "PATCH",
            "/api/v1/plans/plan-pconflict",
            &json!({ "status": "paused", "expectedRevision": 2 }),
        )
        .await
        .expect_err("过期计划 revision 必须冲突");
        assert_eq!(error_code(&err), "CONFLICT", "{err:?}");
        assert_eq!(http_status(error_code(&err)), 409);
    }

    #[tokio::test]
    async fn local_human_updates_lifecycle_directly() {
        let db = Arc::new(Db::open_in_memory().expect("内存库"));
        seed_project(&db, "proj-local", "plan-local");
        // 本机人类身份不要求能力/grant（统一授权：LocalHuman 直接过）。
        let principal = Principal::local(Source::Rest);

        let data = call(
            &rest_state(&db),
            &principal,
            "PATCH",
            "/api/v1/projects/proj-local",
            &json!({ "name": "本地改名", "lifecycleStatus": "archived", "expectedRevision": 5 }),
        )
        .await
        .expect("LocalHuman 直接成功");
        assert_eq!(data["name"], json!("本地改名"));
        assert_eq!(
            data["status"],
            json!("archived"),
            "status 字段返回项目根生命周期"
        );
    }

    #[tokio::test]
    async fn patch_project_rejects_plan_execution_status() {
        let db = Arc::new(Db::open_in_memory().expect("内存库"));
        seed_project(&db, "proj-compat", "plan-compat");
        let principal = Principal::local(Source::Rest);

        // 旧客户端把计划执行状态传进项目聚合：明确拒绝并指路计划聚合端点。
        let err = call(
            &rest_state(&db),
            &principal,
            "PATCH",
            "/api/v1/projects/proj-compat",
            &json!({ "status": "in_progress" }),
        )
        .await
        .expect_err("项目根不接受计划执行状态");
        assert_eq!(error_code(&err), "VALIDATION", "{err:?}");
        assert!(
            err.user_message().contains("PATCH /api/v1/plans/"),
            "错误必须指向计划聚合端点: {}",
            err.user_message()
        );
        assert_eq!(sql_revisions(&db, "proj-compat", "plan-compat"), (5, 3));

        // lifecycleStatus 与 status 同时出现且不一致 → Validation。
        let err = call(
            &rest_state(&db),
            &principal,
            "PATCH",
            "/api/v1/projects/proj-compat",
            &json!({ "lifecycleStatus": "active", "status": "archived" }),
        )
        .await
        .expect_err("两个字段不一致必须拒绝");
        assert_eq!(error_code(&err), "VALIDATION", "{err:?}");
        assert!(
            err.user_message().contains("不一致"),
            "错误必须说明字段冲突: {}",
            err.user_message()
        );
    }

    #[tokio::test]
    async fn patch_plan_by_plan_id_returns_planning_project() {
        let db = Arc::new(Db::open_in_memory().expect("内存库"));
        seed_project(&db, "proj-plan", "plan-plan");
        let (principal, row_id) = agent_with_capabilities(&db, "plan", &[("projects.write", "")]);
        grant_project(&db, &row_id, "proj-plan");

        let data = call(
            &rest_state(&db),
            &principal,
            "PATCH",
            "/api/v1/plans/plan-plan",
            &json!({ "status": "in_progress", "expectedRevision": 3 }),
        )
        .await
        .expect("计划聚合必须成功");
        // 计划聚合返回 PlanningProject（snake_case）：id/revision 是计划自身。
        assert_eq!(data["id"], json!("plan-plan"));
        assert_eq!(data["status"], json!("in_progress"));
        assert_eq!(data["revision"], json!(4), "计划 revision +1");
        assert_eq!(data["workspace_project_id"], json!("proj-plan"));
    }

    #[tokio::test]
    async fn plan_endpoints_are_strictly_plan_scoped() {
        let db = Arc::new(Db::open_in_memory().expect("内存库"));
        seed_project(&db, "proj-scope", "plan-scope");
        let principal = Principal::local(Source::Rest);

        // GET /plans/{planId}：严格计划 ID → 成功，返回计划自身身份。
        let plan = call(
            &rest_state(&db),
            &principal,
            "GET",
            "/api/v1/plans/plan-scope",
            &json!({}),
        )
        .await
        .expect("GET 计划 ID 必须成功");
        assert_eq!(plan["id"], json!("plan-scope"), "计划 ID 原样返回");
        assert_eq!(
            plan["projectId"],
            json!("proj-scope"),
            "projectId 是所属项目根"
        );

        // GET /plans/{projectId}：项目根 ID → Validation（不再静默取 active 计划）。
        let err = call(
            &rest_state(&db),
            &principal,
            "GET",
            "/api/v1/plans/proj-scope",
            &json!({}),
        )
        .await
        .expect_err("GET 项目根 ID 必须拒绝");
        assert_eq!(error_code(&err), "VALIDATION", "{err:?}");
        assert!(
            err.user_message().contains("项目根 ID"),
            "错误必须说明身份混用: {}",
            err.user_message()
        );

        // 未知 ID → NotFound。
        let err = call(
            &rest_state(&db),
            &principal,
            "GET",
            "/api/v1/plans/ghost-plan",
            &json!({}),
        )
        .await
        .expect_err("未知 ID 必须 NotFound");
        assert_eq!(error_code(&err), "NOT_FOUND", "{err:?}");

        // 未授权项目 → Forbidden（授权锚定项目根）。
        let (agent, _) = agent_with_capabilities(&db, "scope", &[("plans.read", "")]);
        let err = call(
            &rest_state(&db),
            &agent,
            "GET",
            "/api/v1/plans/plan-scope",
            &json!({}),
        )
        .await
        .expect_err("无 grant 必须拒绝");
        assert_eq!(error_code(&err), "FORBIDDEN", "{err:?}");

        // 当前计划仍可经 /plans/current 获取（语义明确的快捷入口）。
        let current = call(
            &rest_state(&db),
            &principal,
            "GET",
            "/api/v1/plans/current",
            &json!({}),
        )
        .await
        .expect("current 可用");
        assert_eq!(current["id"], json!("plan-scope"));
        assert_eq!(current["projectId"], json!("proj-scope"));
    }

    #[tokio::test]
    async fn empty_patch_is_rejected_without_bumping_revisions() {
        let db = Arc::new(Db::open_in_memory().expect("内存库"));
        seed_project(&db, "proj-empty", "plan-empty");
        let principal = Principal::local(Source::Rest);
        assert_eq!(sql_revisions(&db, "proj-empty", "plan-empty"), (5, 3));

        // 项目根：只有版本令牌、没有字段 → Validation，revision 不变。
        let err = call(
            &rest_state(&db),
            &principal,
            "PATCH",
            "/api/v1/projects/proj-empty",
            &json!({ "expectedRevision": 5 }),
        )
        .await
        .expect_err("空项目根补丁必须拒绝");
        assert_eq!(error_code(&err), "VALIDATION", "{err:?}");
        assert!(
            err.user_message().contains("没有可更新的字段"),
            "{}",
            err.user_message()
        );

        // 计划：同理。
        let err = call(
            &rest_state(&db),
            &principal,
            "PATCH",
            "/api/v1/plans/plan-empty",
            &json!({ "expectedRevision": 3 }),
        )
        .await
        .expect_err("空计划补丁必须拒绝");
        assert_eq!(error_code(&err), "VALIDATION", "{err:?}");
        assert_eq!(
            sql_revisions(&db, "proj-empty", "plan-empty"),
            (5, 3),
            "空补丁不得推进任何 revision"
        );
    }

    #[tokio::test]
    async fn patch_requires_expected_revision() {
        let db = Arc::new(Db::open_in_memory().expect("内存库"));
        seed_project(&db, "proj-norev", "plan-norev");
        let principal = Principal::local(Source::Rest);

        let err = call(
            &rest_state(&db),
            &principal,
            "PATCH",
            "/api/v1/projects/proj-norev",
            &json!({ "name": "无令牌改名" }),
        )
        .await
        .expect_err("缺少 expectedRevision 必须拒绝");
        assert_eq!(error_code(&err), "VALIDATION", "{err:?}");
        assert!(
            err.user_message().contains("expectedRevision"),
            "{}",
            err.user_message()
        );

        let err = call(
            &rest_state(&db),
            &principal,
            "PATCH",
            "/api/v1/plans/plan-norev",
            &json!({ "status": "paused" }),
        )
        .await
        .expect_err("缺少 expectedRevision 必须拒绝");
        assert_eq!(error_code(&err), "VALIDATION", "{err:?}");
        assert_eq!(sql_revisions(&db, "proj-norev", "plan-norev"), (5, 3));
    }

    #[tokio::test]
    async fn aggregates_only_accept_their_own_id_domain() {
        let db = Arc::new(Db::open_in_memory().expect("内存库"));
        seed_project(&db, "proj-agg", "plan-agg");
        let (principal, row_id) = agent_with_capabilities(&db, "agg", &[("projects.write", "")]);
        grant_project(&db, &row_id, "proj-agg");

        // PATCH /projects/{planId}：入参兼容计划 ID，归一到项目根成功。
        let data = call(
            &rest_state(&db),
            &principal,
            "PATCH",
            "/api/v1/projects/plan-agg",
            &json!({ "name": "经计划改根", "expectedRevision": 5 }),
        )
        .await
        .expect("项目聚合兼容计划 ID");
        assert_eq!(data["id"], json!("proj-agg"), "响应归一为项目根");

        // PATCH /plans/{rootId}：计划聚合不接受根 ID（严格 PlanId 语义）。
        let err = call(
            &rest_state(&db),
            &principal,
            "PATCH",
            "/api/v1/plans/proj-agg",
            &json!({ "status": "in_progress", "expectedRevision": 3 }),
        )
        .await
        .expect_err("计划聚合必须拒绝根 ID，不伪造计划行");
        // 错误类别锁定：严格身份判定是 Validation（4xx），
        // 绝不能退化为 DATABASE/500 这类把身份错误当基础设施故障的响应。
        assert!(
            matches!(err, AppError::Validation(_)),
            "根 ID 落在计划聚合必须是 Validation: {err:?}"
        );
        // 成功的根改名（根 5→6）+ 失败的计划请求不得改变任何 revision（计划 3）。
        assert_eq!(sql_revisions(&db, "proj-agg", "plan-agg"), (6, 3));
    }

    #[tokio::test]
    async fn patch_project_mirrors_name_to_plan_rows() {
        let db = Arc::new(Db::open_in_memory().expect("内存库"));
        seed_project(&db, "proj-mirror", "plan-mirror");
        let principal = Principal::local(Source::Rest);

        call(
            &rest_state(&db),
            &principal,
            "PATCH",
            "/api/v1/projects/proj-mirror",
            &json!({ "name": "根改名", "description": "根描述", "expectedRevision": 5 }),
        )
        .await
        .expect("LocalHuman 直接成功");
        // 兼容镜像：计划行的 name/description 同步为根字段（唯一事实源是项目根）。
        let mirrored: (String, String) = db
            .with_read(|conn| {
                conn.query_row(
                    "SELECT name, description FROM planning_projects WHERE id = ?1",
                    rusqlite::params!["plan-mirror"],
                    |r| Ok((r.get(0)?, r.get(1)?)),
                )
                .map_err(AppError::from)
            })
            .expect("计划行存在");
        assert_eq!(mirrored.0, "根改名", "计划行名称镜像根名称");
        assert_eq!(mirrored.1, "根描述", "计划行描述镜像根描述");
    }

    #[tokio::test]
    async fn patch_project_lifecycle_keeps_plan_execution_status() {
        let db = Arc::new(Db::open_in_memory().expect("内存库"));
        seed_project(&db, "proj-lc", "plan-lc");
        let principal = Principal::local(Source::Rest);

        let data = call(
            &rest_state(&db),
            &principal,
            "PATCH",
            "/api/v1/projects/proj-lc",
            &json!({ "lifecycleStatus": "archived", "expectedRevision": 5 }),
        )
        .await
        .expect("归档项目根成功");
        assert_eq!(data["status"], json!("archived"));
        let plan_status: String = db
            .with_read(|conn| {
                conn.query_row(
                    "SELECT status FROM planning_projects WHERE id = ?1",
                    rusqlite::params!["plan-lc"],
                    |r| r.get(0),
                )
                .map_err(AppError::from)
            })
            .expect("计划行存在");
        assert_eq!(plan_status, "planning", "项目根生命周期不影响计划执行状态");
    }

    #[tokio::test]
    async fn patch_plan_execution_status_keeps_root_lifecycle() {
        let db = Arc::new(Db::open_in_memory().expect("内存库"));
        seed_project(&db, "proj-exec", "plan-exec");
        let principal = Principal::local(Source::Rest);

        let data = call(
            &rest_state(&db),
            &principal,
            "PATCH",
            "/api/v1/plans/plan-exec",
            &json!({ "status": "completed", "expectedRevision": 3 }),
        )
        .await
        .expect("改计划执行状态成功");
        assert_eq!(data["id"], json!("plan-exec"));
        assert_eq!(data["status"], json!("completed"));
        let root_status: String = db
            .with_read(|conn| {
                conn.query_row(
                    "SELECT status FROM workspace_projects WHERE id = ?1",
                    rusqlite::params!["proj-exec"],
                    |r| r.get(0),
                )
                .map_err(AppError::from)
            })
            .expect("根行存在");
        assert_eq!(root_status, "active", "计划执行状态不改项目根生命周期");
    }

    #[tokio::test]
    async fn root_and_plan_revisions_are_independent() {
        let db = Arc::new(Db::open_in_memory().expect("内存库"));
        seed_project(&db, "proj-rev", "plan-rev");
        let principal = Principal::local(Source::Rest);
        assert_eq!(
            sql_revisions(&db, "proj-rev", "plan-rev"),
            (5, 3),
            "种子状态"
        );

        // 计划聚合只改执行状态：计划 revision +1，根 revision 不变。
        call(
            &rest_state(&db),
            &principal,
            "PATCH",
            "/api/v1/plans/plan-rev",
            &json!({ "status": "paused", "expectedRevision": 3 }),
        )
        .await
        .expect("计划聚合成功");
        assert_eq!(sql_revisions(&db, "proj-rev", "plan-rev"), (5, 4));

        // 项目聚合只改根字段：根 revision +1，计划 revision 不变（镜像不动计划版本）。
        call(
            &rest_state(&db),
            &principal,
            "PATCH",
            "/api/v1/projects/proj-rev",
            &json!({ "name": "只动根", "expectedRevision": 5 }),
        )
        .await
        .expect("项目聚合成功");
        assert_eq!(sql_revisions(&db, "proj-rev", "plan-rev"), (6, 4));
    }

    #[tokio::test]
    async fn get_patch_get_chain_stays_consistent() {
        let db = Arc::new(Db::open_in_memory().expect("内存库"));
        seed_project(&db, "proj-chain", "plan-chain");
        let (principal, row_id) = agent_with_capabilities(
            &db,
            "chain",
            &[("projects.read", ""), ("projects.write", "")],
        );
        grant_project(&db, &row_id, "proj-chain");
        let state = rest_state(&db);

        let before = call(
            &state,
            &principal,
            "GET",
            "/api/v1/projects/proj-chain",
            &json!({}),
        )
        .await
        .expect("GET 项目详情");
        assert_eq!(before["projectId"], json!("proj-chain"));
        assert_eq!(before["summary"]["revision"], json!(5));
        assert_eq!(before["summary"]["activePlanId"], json!("plan-chain"));

        let patched = call(
            &state,
            &principal,
            "PATCH",
            "/api/v1/projects/proj-chain",
            &json!({ "name": "链路改名", "expectedRevision": 5 }),
        )
        .await
        .expect("PATCH 成功");
        assert_eq!(patched["revision"], json!(6));

        let after = call(
            &state,
            &principal,
            "GET",
            "/api/v1/projects/proj-chain",
            &json!({}),
        )
        .await
        .expect("GET 项目详情");
        // GET 详情读模型（agent_access::service::ProjectSummary）的 revision
        // 与 PATCH 返回值同源（workspace_projects.revision）。
        assert_eq!(
            after["summary"]["revision"],
            json!(6),
            "revision 与 PATCH 返回一致"
        );
        assert_eq!(after["summary"]["name"], json!("链路改名"));
        assert_eq!(after["summary"]["activePlanId"], json!("plan-chain"));
        assert_eq!(after["summary"]["status"], json!("active"));
    }

    #[tokio::test]
    async fn plan_patch_requires_root_grant_but_local_human_passes() {
        let db = Arc::new(Db::open_in_memory().expect("内存库"));
        seed_project(&db, "proj-authz", "plan-authz");
        // Agent 有能力但无根 grant → FORBIDDEN（授权锚定项目根）。
        let (agent, _) = agent_with_capabilities(&db, "no-grant", &[("projects.write", "")]);
        let err = call(
            &rest_state(&db),
            &agent,
            "PATCH",
            "/api/v1/plans/plan-authz",
            &json!({ "status": "in_progress" }),
        )
        .await
        .expect_err("无 grant 必须拒绝");
        assert_eq!(error_code(&err), "FORBIDDEN", "{err:?}");
        assert_eq!(http_status(error_code(&err)), 403);

        // LocalHuman 直过：同一计划、同一补丁。
        let data = call(
            &rest_state(&db),
            &Principal::local(Source::Rest),
            "PATCH",
            "/api/v1/plans/plan-authz",
            &json!({ "status": "in_progress", "expectedRevision": 3 }),
        )
        .await
        .expect("LocalHuman 直接成功");
        assert_eq!(data["id"], json!("plan-authz"));
        assert_eq!(data["status"], json!("in_progress"));
        assert_eq!(data["revision"], json!(4), "拒绝路径不消耗计划 revision");
    }

    #[tokio::test]
    async fn create_new_is_rejected_and_creates_no_directory() {
        let db = Arc::new(Db::open_in_memory().expect("内存库"));
        let (principal, _) = agent_with_capabilities(&db, "gate", &[("projects.create", "")]);
        let parent =
            std::env::temp_dir().join(format!("td-rest-gate-{}", uuid::Uuid::new_v4().simple()));
        std::fs::create_dir_all(&parent).expect("建立父目录");
        let target = parent.join("不得创建");

        let err = call(
            &rest_state(&db),
            &principal,
            "POST",
            "/api/v1/projects",
            &json!({
                "name": "越权建目录",
                "rootPath": target.to_str().expect("utf8 路径"),
                "directoryMode": "create_new"
            }),
        )
        .await
        .expect_err("REST Agent 不得 create_new");
        assert_eq!(error_code(&err), "VALIDATION", "{err:?}");
        assert!(
            err.user_message().contains("create_new"),
            "错误必须明确拒绝 create_new: {}",
            err.user_message()
        );
        assert!(!target.exists(), "拒绝后不得落目录");
        std::fs::remove_dir_all(&parent).ok();
    }
}
