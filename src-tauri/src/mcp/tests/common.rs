//! MCP 模块测试：授权、项目隔离、并发冲突、幂等、审计与 bridge 降级。共享夹具。

use super::*;

pub(crate) fn memdb() -> Arc<Db> {
    Arc::new(Db::open_in_memory().unwrap())
}

pub(crate) fn collector() -> (crate::mcp::ChangeEmitter, Arc<Mutex<Vec<PlanningChanged>>>) {
    let log: Arc<Mutex<Vec<PlanningChanged>>> = Arc::new(Mutex::new(Vec::new()));
    let sink = log.clone();
    let emit: crate::mcp::ChangeEmitter = Arc::new(move |c| {
        sink.lock().unwrap().push(c);
    });
    (emit, log)
}

/// 建一个 Agent 并返回 (row, token)；scope 立即生效。
pub(crate) fn make_agent(db: &Db, agent_id: &str, scope: &str) -> (McpAgentRow, String) {
    let created = auth::create_agent(db, agent_id, "测试 Agent").unwrap();
    let token = created.token;
    auth::set_agent_scope(db, &created.info.id, scope).unwrap();
    let row = db
        .with_conn(|c| auth::find_agent_by_token(c, &token))
        .unwrap()
        .unwrap();
    (row, token)
}

pub(crate) fn ctx_for(db: &Arc<Db>, agent: &McpAgentRow) -> ToolCtx {
    let (emit, _) = collector();
    ToolCtx {
        db: db.clone(),
        agent: agent.clone(),
        emit,
    }
}

pub(crate) fn call_ok(ctx: &ToolCtx, name: &str, args: Value) -> Value {
    let result = run_tool_call(ctx, name, &args).unwrap_or_else(|e| {
        panic!("{name} 应成功，得到 RPC 错误: {e:?}");
    });
    assert_eq!(result["isError"], false, "{name} 业务失败: {result}");
    let text = result["content"][0]["text"].as_str().unwrap();
    serde_json::from_str(text).unwrap()
}

pub(crate) fn tool_err(ctx: &ToolCtx, name: &str, args: Value) -> crate::error::AppError {
    let result = run_tool_call(ctx, name, &args).expect("应为 isError result");
    assert_eq!(result["isError"], true, "应为业务失败 result: {result}");
    let text = result["content"][0]["text"].as_str().unwrap();
    let payload: Value = serde_json::from_str(text).unwrap();
    crate::error::AppError::Validation(payload["message"].as_str().unwrap().to_string())
}

/// 读取失败结果的原始 payload（含 `error` code）；`tool_err` 只保留消息文本。
pub(crate) fn tool_err_payload(ctx: &ToolCtx, name: &str, args: Value) -> Value {
    let result = run_tool_call(ctx, name, &args).expect("应为 isError result");
    assert_eq!(result["isError"], true, "应为业务失败 result: {result}");
    let text = result["content"][0]["text"].as_str().unwrap();
    serde_json::from_str(text).unwrap()
}

/// 功能当前 (status, revision)：失败调用后用于确认事务没有残留。
pub(crate) fn feature_state(db: &Db, feature_id: &str) -> (String, i64) {
    db.with_read(|conn| {
        let feature = crate::commands::planning::load_feature_tx(conn, feature_id)?;
        Ok((feature.status, feature.revision))
    })
    .unwrap()
}

/// 某功能的 planning_activity 行数；`kind` 为 None 时统计全部。
pub(crate) fn activity_rows(db: &Db, feature_id: &str, kind: Option<&str>) -> i64 {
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

pub(crate) fn rpc_err(ctx: &ToolCtx, name: &str, args: Value) -> ToolRpcError {
    run_tool_call(ctx, name, &args).expect_err("应为 RPC 错误（授权拒绝）")
}

pub(crate) fn proj_input(name: &str) -> ProjectInput {
    ProjectInput {
        name: name.into(),
        description: String::new(),
        status: None,
        target_date: None,
    }
}

/// 创建「项目根 + 活动计划」，返回 (根 ID, 计划 ID, 计划 revision)。
/// v91 起授权键是项目根；业务工具入参兼容计划 ID。
pub(crate) fn make_rooted_project(db: &Db, name: &str) -> (String, String, i64) {
    let outcome = create_project_outcome_impl(db, proj_input(name)).unwrap();
    (
        outcome.project_id,
        outcome.active_plan_id,
        outcome.active_plan.revision,
    )
}

/// 授予项目创建/读取/写全局能力（v90 能力层：创建项目与写项目根元数据必需；
/// 项目清单另需 `projects.read`，与 REST/CLI 的读取入口保持一致）。
pub(crate) fn grant_project_capabilities(db: &Db, row_id: &str) {
    for capability in ["projects.create", "projects.read", "projects.write"] {
        crate::mcp::permissions::grant(db, row_id, capability, "").unwrap();
    }
}

/// 项目根当前 revision（v93：workspace_projects.revision，项目根聚合并发令牌）。
pub(crate) fn root_revision(db: &Db, root: &str) -> i64 {
    db.with_read(|conn| crate::project_hub::service::load_summary(conn, root))
        .unwrap()
        .revision
}

// ── 传输文件与 stdio 降级 ───────────────────────────────────────────

/// 环境变量类测试的串行锁（cargo test 并行运行时避免 TASK_DOCK_DATA_DIR 竞争）。
pub(crate) static ENV_LOCK: Mutex<()> = Mutex::new(());

// ── capability：Skill / Context Agent 工具（需求 5–9、19）────────────

pub(crate) fn seed_capability_fixture(db: &Db) -> (String, String) {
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

// ── P1：MCP 知识库统一授权契约（第二轮收紧）─────────────────────────

/// 追加一个全局（personal）知识库 `kb-g` + 文档 `doc-g`，以及一个
/// 归属已丢失的 `kb-orphan`（kind='project' 但 project_id 为空）+ `doc-orphan`。
pub(crate) fn seed_knowledge_scope_extras(db: &Db) {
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

pub(crate) fn kb_ids_of(listed: &Value) -> Vec<String> {
    listed["knowledgeBases"]
        .as_array()
        .unwrap()
        .iter()
        .filter_map(|b| b["id"].as_str().map(str::to_string))
        .collect()
}

pub(crate) fn denied_message(ctx: &ToolCtx, doc: &str) -> String {
    rpc_err(
        ctx,
        "taskdock_get_knowledge_document",
        json!({ "document_id": doc }),
    )
    .message
}

/// 能力中心作用域夹具：B 的私有知识库 + 多项目关联任务（配合 `seed_capability_fixture`）。
pub(crate) fn seed_scope_extras(db: &Db) {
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
