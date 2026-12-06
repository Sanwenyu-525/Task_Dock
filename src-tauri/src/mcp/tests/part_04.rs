//! MCP 模块测试：授权、项目隔离、并发冲突、幂等、审计与 bridge 降级。分片 04/04。

use super::*;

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
    assert!(
        !kb_ids_of(&listed).contains(&"kb-ws".to_string()),
        "{listed}"
    );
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
    assert!(
        list_denied.message.contains("knowledge.read"),
        "{list_denied:?}"
    );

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
    let hits = call_ok(
        &ctx,
        "taskdock_search_knowledge",
        json!({ "query": "Beta" }),
    );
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
    assert!(
        scope_denied.message.contains("不在授权范围内"),
        "{scope_denied:?}"
    );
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
    assert!(
        !ids.contains(&"kb-orphan".to_string()),
        "未归属库不得被静默当成全局: {listed}"
    );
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
    assert!(
        !ids.contains(&"kb-b".to_string()),
        "无 B Grant 不得看到 B: {relisted}"
    );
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

    let page = call_ok(
        &ctx,
        "taskdock_search_knowledge",
        json!({ "query": "LeakMe" }),
    );
    assert_eq!(page["total"], 0, "不得命中未归属库: {page}");
    assert!(page["hits"].as_array().unwrap().is_empty(), "{page}");
    assert!(page["note"]
        .as_str()
        .unwrap()
        .contains("没有可读取的知识库"));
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
    // 任务上下文入口：context.read + tasks.read；readonly 读取项目私有的 t-ctx
    // 同样需要项目 A 的 Grant（不再有全局只读例外）。
    crate::mcp::permissions::grant(&db, &agent.row_id, "context.read", "").unwrap();
    crate::mcp::permissions::grant(&db, &agent.row_id, "tasks.read", "").unwrap();
    crate::mcp::auth::grant_project(&db, &agent.row_id, &project_a).unwrap();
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
    // readonly 也要逐项目 Grant：项目作用域的 Skill 清单/正文先按项目隔离。
    crate::mcp::auth::grant_project(&db, &agent.row_id, &project_a).unwrap();
    crate::mcp::auth::grant_project(&db, &agent.row_id, &project_b).unwrap();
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
    crate::mcp::permissions::grant(&db, &agent.row_id, "context.read", "").unwrap();
    crate::mcp::permissions::grant(&db, &agent.row_id, "tasks.read", "").unwrap();
    crate::mcp::auth::grant_project(&db, &agent.row_id, &project_a).unwrap();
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
    crate::mcp::permissions::grant(&db, &agent.row_id, "context.read", "").unwrap();
    crate::mcp::permissions::grant(&db, &agent.row_id, "tasks.read", "").unwrap();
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
    assert_eq!(
        denied.message, missing.message,
        "无权访问不得泄露任务存在性"
    );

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
    crate::mcp::permissions::grant(&db, &agent.row_id, "context.read", "").unwrap();
    crate::mcp::permissions::grant(&db, &agent.row_id, "tasks.read", "").unwrap();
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
fn task_context_readonly_also_requires_project_grant() {
    let db = memdb();
    let (project_a, _project_b) = seed_capability_fixture(&db);
    seed_scope_extras(&db);
    let agent = db
        .with_conn(|conn| crate::mcp::auth::find_active_agent_by_row_id(conn, "row-a"))
        .unwrap()
        .unwrap();
    crate::mcp::permissions::grant(&db, &agent.row_id, "knowledge.read", "").unwrap();
    crate::mcp::permissions::grant(&db, &agent.row_id, "context.read", "").unwrap();
    crate::mcp::permissions::grant(&db, &agent.row_id, "tasks.read", "").unwrap();
    // 只授予 A：readonly 读取项目私有任务同样需要项目 Grant，不再有全局只读例外。
    crate::mcp::auth::grant_project(&db, &agent.row_id, &project_a).unwrap();
    let ctx = ctx_for(&db, &agent);

    let ok_a = call_ok(
        &ctx,
        "taskdock_get_task_context",
        json!({ "task_id": "t-ctx", "query": "Alpha" }),
    );
    assert_eq!(ok_a["projectId"], project_a);

    // B 项目没有 Grant：与不存在任务同一文案，不泄露存在性。
    let denied_b = rpc_err(
        &ctx,
        "taskdock_get_task_context",
        json!({ "task_id": "t-b", "query": "Beta" }),
    );
    let missing = rpc_err(
        &ctx,
        "taskdock_get_task_context",
        json!({ "task_id": "no-such-task" }),
    );
    assert_eq!(denied_b.message, missing.message);

    // 多项目任务同时归属未授权的 B：任务内容整体不可读（项目私有数据必须覆盖
    // 全部关联项目 Grant），与不存在任务同一文案。
    let denied_multi = rpc_err(
        &ctx,
        "taskdock_get_task_context",
        json!({ "task_id": "t-multi", "query": "Alpha" }),
    );
    assert_eq!(denied_multi.message, missing.message);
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
    crate::capability::context::set_default_impl(&db, &profile.id).unwrap();
    let agent = db
        .with_conn(|conn| crate::mcp::auth::find_active_agent_by_row_id(conn, "row-a"))
        .unwrap()
        .unwrap();
    crate::mcp::permissions::grant(&db, &agent.row_id, "knowledge.read", "").unwrap();
    crate::mcp::permissions::grant(&db, &agent.row_id, "skills.read", "").unwrap();
    crate::mcp::permissions::grant(&db, &agent.row_id, "context.read", "").unwrap();
    crate::mcp::permissions::grant(&db, &agent.row_id, "tasks.read", "").unwrap();
    crate::mcp::auth::grant_project(&db, &agent.row_id, &project_a).unwrap();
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
    assert_eq!(
        ops[0].status,
        crate::agent_access::operations::OperationStatus::Committed
    );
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
    assert_eq!(
        op.status,
        crate::agent_access::operations::OperationStatus::Conflict
    );
    assert_eq!(op.error_code, "CONFLICT");
    let active = crate::agent_access::operations::active(
        &db,
        &crate::agent_access::operations::ActiveFilter::default(),
    )
    .unwrap();
    assert!(
        active.iter().all(|item| item.id != op.id),
        "冲突后不得残留 running"
    );
}
