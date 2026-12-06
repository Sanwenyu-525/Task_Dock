//! MCP 模块测试：外部 Agent 访问体系（ADR-0028）第三轮收口。
//!
//! 覆盖：readonly 不再绕过项目 Grant、任务上下文 Capability 与分段过滤、
//! Skill 项目作用域 Grant、manifest 路径脱敏。

use super::*;

use crate::db::Db;

fn grant_all_read_capabilities(db: &Db, row_id: &str) {
    for capability in [
        "projects.read",
        "tasks.read",
        "knowledge.read",
        "skills.read",
        "context.read",
    ] {
        crate::mcp::permissions::grant(db, row_id, capability, "").unwrap();
    }
}

#[test]
fn readonly_project_reads_require_project_grant_everywhere() {
    let db = memdb();
    let (project_a, _project_b) = seed_capability_fixture(&db);
    seed_scope_extras(&db);
    let agent = db
        .with_conn(|conn| crate::mcp::auth::find_active_agent_by_row_id(conn, "row-a"))
        .unwrap()
        .unwrap();
    grant_all_read_capabilities(&db, &agent.row_id);
    let ctx = ctx_for(&db, &agent);

    // 有能力但无项目 Grant：项目清单可读为空（发现能力存在），但项目私有数据拒绝。
    let listed = call_ok(&ctx, "taskdock_list_projects", json!({}));
    assert!(listed.as_array().unwrap().is_empty());

    let denied_project = rpc_err(
        &ctx,
        "taskdock_get_project",
        json!({ "project_id": project_a }),
    );
    assert_eq!(denied_project.code, crate::mcp::protocol::ERR_FORBIDDEN);
    assert_eq!(denied_project.message, "项目不存在或不可访问");

    // 任务正文与任务上下文都按任务归属收口：项目 A 未授权时不可读。
    let denied_task = rpc_err(&ctx, "taskdock_get_task", json!({ "task_id": "t-ctx" }));
    assert_eq!(denied_task.code, crate::mcp::protocol::ERR_FORBIDDEN);
    let tasks = call_ok(&ctx, "taskdock_list_tasks", json!({}));
    assert!(
        tasks.as_array().unwrap().is_empty(),
        "项目私有任务不得出现在全局任务列表: {tasks}"
    );
    let denied_context = rpc_err(
        &ctx,
        "taskdock_get_task_context",
        json!({ "task_id": "t-ctx" }),
    );
    assert_eq!(denied_context.message, "任务不存在或不可访问");

    // Skill 项目作用域在无 Grant 时统一「不存在或不可访问」。
    let denied_skills = rpc_err(
        &ctx,
        "taskdock_list_skills",
        json!({ "project_id": project_a, "workspace_id": project_a }),
    );
    assert_eq!(denied_skills.message, "项目不存在或不可访问");

    // 知识库：无 Grant 时知识库级访问拒绝，且与不存在同文案。
    let denied_doc = rpc_err(
        &ctx,
        "taskdock_get_knowledge_document",
        json!({ "document_id": "doc-a" }),
    );
    assert!(denied_doc.message.contains("不可访问"), "{denied_doc:?}");

    // 授予项目 A 后，同一 readonly 身份可读项目私有数据，但仍不能写。
    crate::mcp::auth::grant_project(&db, &agent.row_id, &project_a).unwrap();
    let listed = call_ok(&ctx, "taskdock_list_projects", json!({}));
    assert_eq!(listed.as_array().unwrap().len(), 1);
    let project = call_ok(
        &ctx,
        "taskdock_get_project",
        json!({ "project_id": project_a }),
    );
    assert_eq!(project["projectId"], project_a);
    let task = call_ok(&ctx, "taskdock_get_task", json!({ "task_id": "t-ctx" }));
    assert_eq!(task["title"], "章节检查");
    let context = call_ok(
        &ctx,
        "taskdock_get_task_context",
        json!({ "task_id": "t-ctx", "query": "Alpha" }),
    );
    assert_eq!(context["projectId"], project_a);
    let skills = call_ok(
        &ctx,
        "taskdock_list_skills",
        json!({ "project_id": project_a, "workspace_id": project_a }),
    );
    assert!(!skills["skills"].as_array().unwrap().is_empty());

    // readonly 的写仍被拒绝：Grant 不会提升 scope。
    let denied_write = rpc_err(
        &ctx,
        "taskdock_update_project",
        json!({
            "project_id": project_a,
            "expected_revision": 1,
            "name": "只读不能写",
        }),
    );
    assert_eq!(denied_write.code, crate::mcp::protocol::ERR_FORBIDDEN);
}

#[test]
fn task_context_capabilities_are_not_interchangeable_and_filter_sections() {
    let db = memdb();
    let (project_a, _project_b) = seed_capability_fixture(&db);
    seed_scope_extras(&db);
    let now = "2026-11-18T00:00:00Z";
    // 历史 Profile：A 项目下绑定 B 的私有知识/Skill/任务。保存路径会拒绝，
    // 这里直接写库模拟旧数据，验证装配层重新判定而不是信任 Profile。
    let legacy = serde_json::to_string(&crate::capability::context::ContextConfig {
        kb_ids: vec!["kb-b".into()],
        skill_ids: vec!["s-pb".into()],
        task_ids: vec!["t-b".into()],
        mcp_tools: Vec::new(),
        rules: String::new(),
    })
    .unwrap();
    db.with_conn(|conn| {
        conn.execute(
            "INSERT INTO capability_contexts(id,name,description,project_id,config_json,created_at,updated_at,is_default) \
             VALUES('ctx-legacy-a','历史 A 配置','',?1,?2,?3,?3,1)",
            rusqlite::params![project_a, legacy, now],
        )?;
        Ok::<_, crate::error::AppError>(())
    })
    .unwrap();

    let (agent, _) = make_agent(&db, "ctx-caps", "project_rw");
    crate::mcp::auth::grant_project(&db, &agent.row_id, &project_a).unwrap();
    crate::mcp::permissions::grant(&db, &agent.row_id, "tasks.read", "").unwrap();
    let ctx = ctx_for(&db, &agent);

    // 缺 context.read：不能因为 tasks.read 存在就放行。
    let no_context = rpc_err(
        &ctx,
        "taskdock_get_task_context",
        json!({ "task_id": "t-ctx" }),
    );
    assert!(
        no_context.message.contains("context.read"),
        "{no_context:?}"
    );

    crate::mcp::permissions::grant(&db, &agent.row_id, "context.read", "").unwrap();
    // 撤销 tasks.read 后：入口必须按任务能力拒绝，且不泄露存在性。
    crate::mcp::permissions::revoke(&db, &agent.row_id, "tasks.read", "").unwrap();
    let no_tasks = rpc_err(
        &ctx,
        "taskdock_get_task_context",
        json!({ "task_id": "t-ctx" }),
    );
    assert_eq!(no_tasks.message, "任务不存在或不可访问");
    crate::mcp::permissions::grant(&db, &agent.row_id, "tasks.read", "").unwrap();

    // 有 context.read + tasks.read + Grant A；Profile 中 B 的资源全部被剔除。
    crate::mcp::permissions::grant(&db, &agent.row_id, "knowledge.read", "").unwrap();
    crate::mcp::permissions::grant(&db, &agent.row_id, "skills.read", "").unwrap();
    let context = call_ok(
        &ctx,
        "taskdock_get_task_context",
        json!({ "task_id": "t-ctx", "query": "Alpha" }),
    );
    assert_eq!(context["contextProfileId"], "ctx-legacy-a");
    assert_eq!(context["projectId"], project_a);
    let sections = context["bundle"]["sections"].as_array().unwrap();
    assert!(
        sections
            .iter()
            .all(|section| section["kind"] != "knowledge"),
        "跨项目知识不得进入装配: {context}"
    );
    assert!(
        sections.iter().all(|section| section["kind"] != "skills"),
        "跨项目 Skill 不得进入装配: {context}"
    );
    let omitted: Vec<&str> = context["omittedKinds"]
        .as_array()
        .unwrap()
        .iter()
        .filter_map(Value::as_str)
        .collect();
    assert!(omitted.contains(&"knowledge"), "{context}");
    assert!(omitted.contains(&"skills"), "{context}");
    assert!(omitted.contains(&"tasks"), "{context}");
    // 当前任务仍在（入口已单独验证），不会被 profile 的越权任务挤掉。
    assert_eq!(context["task"]["id"], "t-ctx", "{context}");
}

#[test]
fn mixed_authorization_reports_each_omitted_kind_once_and_keeps_allowed_resources() {
    let db = memdb();
    let (project_a, _project_b) = seed_capability_fixture(&db);
    seed_scope_extras(&db);
    let now = "2026-11-18T00:00:00Z";
    let config = serde_json::to_string(&crate::capability::context::ContextConfig {
        kb_ids: vec!["kb-a".into(), "kb-b".into()],
        skill_ids: vec!["s-pa".into(), "s-pb".into()],
        task_ids: vec!["t-ctx".into(), "t-b".into()],
        mcp_tools: Vec::new(),
        rules: String::new(),
    })
    .unwrap();
    db.with_conn(|conn| {
        conn.execute(
            "INSERT INTO capability_contexts(id,name,description,project_id,config_json,created_at,updated_at,is_default) \
             VALUES('ctx-mixed','混合授权','',?1,?2,?3,?3,1)",
            rusqlite::params![project_a, config, now],
        )?;
        Ok::<_, crate::error::AppError>(())
    })
    .unwrap();

    let (agent, _) = make_agent(&db, "mixed-caps", "project_rw");
    crate::mcp::auth::grant_project(&db, &agent.row_id, &project_a).unwrap();
    grant_all_read_capabilities(&db, &agent.row_id);
    let ctx = ctx_for(&db, &agent);
    let context = call_ok(
        &ctx,
        "taskdock_get_task_context",
        json!({ "task_id": "t-ctx", "query": "Alpha" }),
    );

    // 允许资源仍在装配中：kb-a / s-pa / t-ctx。
    let section_kinds: Vec<&str> = context["bundle"]["sections"]
        .as_array()
        .unwrap()
        .iter()
        .filter_map(|section| section["kind"].as_str())
        .collect();
    assert!(section_kinds.contains(&"knowledge"), "{context}");
    assert!(section_kinds.contains(&"skills"), "{context}");
    assert_eq!(context["task"]["id"], "t-ctx", "{context}");

    // 只记录一次，且每个类型都因「请求中包含被过滤资源」而记录，
    // 不依赖过滤后集合是否为空。
    let omitted: Vec<&str> = context["omittedKinds"]
        .as_array()
        .unwrap()
        .iter()
        .filter_map(Value::as_str)
        .collect();
    for kind in ["knowledge", "skills", "tasks"] {
        assert_eq!(
            omitted.iter().filter(|value| **value == kind).count(),
            1,
            "omittedKinds 应且只应记录一次 {kind}: {context}"
        );
    }

    // 来源清单保留 ID/标签，但不得携带本机路径；被拒绝的资源名称/ID 不得出现。
    let sources = context["bundle"]["sources"].as_array().unwrap();
    assert!(sources.iter().any(|source| source["id"] == "doc-a"));
    assert!(sources.iter().all(|source| source.get("path").is_none()));
    let serialized = context.to_string();
    assert!(
        !serialized.contains("setting.md"),
        "不得泄露知识原始路径: {serialized}"
    );
    assert!(
        !serialized.contains("doc-b"),
        "不得泄露被拒知识: {serialized}"
    );
    assert!(
        !serialized.contains("s-pb") && !serialized.contains("项目 B 技能"),
        "不得泄露被拒 Skill: {serialized}"
    );
    assert!(
        !serialized.contains("t-b") && !serialized.contains("B 私有"),
        "不得泄露被拒任务/知识库: {serialized}"
    );
}

#[test]
fn skill_knowledge_search_and_document_exports_do_not_include_local_paths() {
    let db = memdb();
    let (project_a, _project_b) = seed_capability_fixture(&db);
    let (agent, _) = make_agent(&db, "path-safe", "project_rw");
    crate::mcp::auth::grant_project(&db, &agent.row_id, &project_a).unwrap();
    grant_all_read_capabilities(&db, &agent.row_id);
    let ctx = ctx_for(&db, &agent);

    let skill = call_ok(
        &ctx,
        "taskdock_get_skill",
        json!({ "skill_id": "s-pa", "project_id": project_a }),
    );
    assert_eq!(skill["skill"]["id"], "s-pa");
    assert!(skill.get("sourcePath").is_none(), "{skill}");
    assert!(!skill.to_string().contains("source_path"), "{skill}");

    let search = call_ok(
        &ctx,
        "taskdock_search_knowledge",
        json!({ "query": "Alpha", "kb_ids": ["kb-a"] }),
    );
    let hits = search["hits"].as_array().unwrap();
    assert!(!hits.is_empty(), "{search}");
    assert!(
        hits.iter().all(|hit| hit.get("sourcePath").is_none()),
        "知识搜索不得返回 sourcePath: {search}"
    );
    assert!(
        !search.to_string().contains("setting.md"),
        "知识搜索不得返回原始文件路径: {search}"
    );

    let doc = call_ok(
        &ctx,
        "taskdock_get_knowledge_document",
        json!({ "document_id": "doc-a" }),
    );
    assert_eq!(doc["documentId"], "doc-a");
    assert!(doc.get("sourcePath").is_none(), "{doc}");
    assert!(
        !doc.to_string().contains("setting.md"),
        "知识文档不得返回原始文件路径: {doc}"
    );
}

#[test]
fn project_resources_never_export_root_path_even_when_granted() {
    let db = memdb();
    let dir = std::env::temp_dir().join(format!("td-proj-path-{}", uuid::Uuid::new_v4()));
    std::fs::create_dir_all(&dir).unwrap();
    let outcome = create_project_outcome_impl(&db, proj_input("项目路径脱敏")).unwrap();
    let project_id = outcome.project_id;
    db.with_conn(|conn| {
        conn.execute(
            "UPDATE workspace_projects SET root_path=?2 WHERE id=?1",
            rusqlite::params![project_id, dir.to_string_lossy().to_string()],
        )
        .map_err(crate::error::AppError::from)?;
        Ok(())
    })
    .unwrap();
    let root_path = dir.to_string_lossy().to_string();
    let (agent, _) = make_agent(&db, "project-path-agent", "readonly");
    crate::mcp::permissions::grant(&db, &agent.row_id, "projects.read", "").unwrap();
    crate::mcp::auth::grant_project(&db, &agent.row_id, &project_id).unwrap();
    let principal = crate::agent_access::Principal::agent(
        agent.row_id.clone(),
        agent.agent_id.clone(),
        crate::agent_access::Source::Mcp,
    );

    let detail_uri = format!("taskdock://projects/{project_id}");
    let detail =
        crate::agent_access::mcp_tools::read_resource(&db, &principal, &detail_uri).unwrap();
    let body = detail["contents"][0]["text"].as_str().unwrap();
    let detail: Value = serde_json::from_str(body).unwrap();
    assert!(
        !body.contains(&root_path),
        "项目详情不得返回本机根目录: {body}"
    );
    assert!(detail.get("rootPath").is_none(), "{detail}");
    assert!(detail["summary"].get("rootPath").is_none(), "{detail}");
    assert!(
        detail
            .get("project")
            .and_then(|p| p.get("rootPath"))
            .is_none(),
        "{detail}"
    );

    let listed =
        crate::agent_access::mcp_tools::read_resource(&db, &principal, "taskdock://projects")
            .unwrap();
    let body = listed["contents"][0]["text"].as_str().unwrap();
    assert!(!body.contains(&root_path), "{body}");
    let rows: Value = serde_json::from_str(body).unwrap();
    assert!(
        rows.as_array()
            .unwrap()
            .iter()
            .all(|row| row.get("rootPath").is_none()),
        "{rows}"
    );
}

#[test]
fn manifest_paths_are_redacted_without_workspace_read() {
    let db = memdb();
    let dir = std::env::temp_dir().join(format!("td-ws-{}", uuid::Uuid::new_v4()));
    std::fs::create_dir_all(&dir).unwrap();
    let row =
        crate::agent_access::workspace::init(&db, Some(dir.to_str().unwrap()), Some("脱敏测试"))
            .unwrap();
    assert!(!row.root_path.is_empty());

    let (agent, _) = make_agent(&db, "manifest-agent", "readonly");
    let principal = crate::agent_access::Principal::agent(
        agent.row_id.clone(),
        agent.agent_id.clone(),
        crate::agent_access::Source::Mcp,
    );

    let denied =
        crate::agent_access::mcp_tools::read_resource(&db, &principal, "taskdock://manifest")
            .unwrap();
    let content = denied["contents"][0]["text"].as_str().unwrap();
    let manifest: Value = serde_json::from_str(content).unwrap();
    assert!(manifest.get("root_path").is_none(), "{manifest}");
    assert!(
        manifest["filesystem"].get("import_dirs").is_none(),
        "{manifest}"
    );

    crate::mcp::permissions::grant(&db, &agent.row_id, "workspace.read", "").unwrap();
    let allowed =
        crate::agent_access::mcp_tools::read_resource(&db, &principal, "taskdock://manifest")
            .unwrap();
    let content = allowed["contents"][0]["text"].as_str().unwrap();
    let manifest: Value = serde_json::from_str(content).unwrap();
    assert_eq!(manifest["root_path"].as_str().unwrap(), row.root_path);
    assert!(manifest["filesystem"]["import_dirs"].is_array());
}
