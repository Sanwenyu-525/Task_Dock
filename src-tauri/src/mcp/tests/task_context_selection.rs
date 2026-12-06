use super::*;
use crate::capability::context::{self, ContextConfig, ContextInput};

fn profile(db: &Db, project: Option<&str>, name: &str, kb_ids: Vec<String>) -> String {
    context::save_impl(
        db,
        ContextInput {
            id: None,
            name: name.to_string(),
            description: String::new(),
            project_id: project.map(str::to_string),
            config: ContextConfig {
                kb_ids,
                rules: name.to_string(),
                ..Default::default()
            },
        },
    )
    .unwrap()
    .id
}

#[test]
fn task_context_ui_and_mcp_use_bound_materials_after_another_profile_is_edited() {
    let db = memdb();
    let (project, _) = seed_capability_fixture(&db);
    let a = profile(&db, Some(&project), "绑定的编校规则", vec!["kb-a".into()]);
    let b = profile(&db, Some(&project), "另一套资料", vec![]);
    context::task_binding_set_impl(&db, "t-ctx", &a, Some(&project)).unwrap();
    context::set_default_impl(&db, &b).unwrap();
    context::save_impl(
        &db,
        ContextInput {
            id: Some(b.clone()),
            name: "最新编辑的 B".into(),
            description: String::new(),
            project_id: Some(project.clone()),
            config: ContextConfig {
                rules: "新的 B 规则".into(),
                ..Default::default()
            },
        },
    )
    .unwrap();
    let (agent, _) = make_agent(&db, "task-context-selection", "readonly");
    auth::grant_project(&db, &agent.row_id, &project).unwrap();
    for cap in ["context.read", "tasks.read", "knowledge.read"] {
        crate::mcp::permissions::grant(&db, &agent.row_id, cap, "").unwrap();
    }
    let ctx = ctx_for(&db, &agent);
    let input = json!({"task_id":"t-ctx","project_id":project,"query":"Alpha"});
    let preview = || {
        serde_json::to_value(
            context::task_preview_impl(&db, "t-ctx", Some(&project), Some("Alpha"), None).unwrap(),
        )
        .unwrap()
    };
    let local = preview();
    let external = call_ok(&ctx, "taskdock_get_task_context", input.clone());
    assert_eq!(local["profileId"], a);
    assert_eq!(local["profileSource"], "task_binding");
    assert_eq!(local["profileId"], external["contextProfileId"]);
    assert_eq!(local["profileSource"], external["profileSource"]);
    assert_eq!(local["sections"], external["bundle"]["sections"]);
    let source_ids = |sources: &Value| {
        sources
            .as_array()
            .unwrap()
            .iter()
            .map(|s| s["id"].as_str().unwrap().to_string())
            .collect::<Vec<_>>()
    };
    let ids = source_ids(&local["sources"]);
    assert!(ids.iter().any(|id| id == "doc-a"));
    assert!(ids.iter().any(|id| id == "t-ctx"));
    assert_eq!(ids, source_ids(&external["bundle"]["sources"]));

    // 已删除的工具快照应在两个入口都被跳过，其他有效资料仍可用。
    db.with_conn(|conn| {
        conn.execute(
            "UPDATE capability_contexts SET config_json=json_set(config_json, '$.mcpTools',
              json('[{\"serverId\":\"removed-server\",\"toolName\":\"read\"}]')) WHERE id=?1",
            [&a],
        )?;
        Ok(())
    })
    .unwrap();
    let after_removal = call_ok(&ctx, "taskdock_get_task_context", input.clone());
    assert_eq!(preview()["sections"], after_removal["bundle"]["sections"]);
    assert!(after_removal["omittedKinds"]
        .as_array()
        .unwrap()
        .contains(&json!("mcp")));

    crate::mcp::permissions::revoke(&db, &agent.row_id, "knowledge.read", "").unwrap();
    let restricted = call_ok(&ctx, "taskdock_get_task_context", input.clone());
    assert_eq!(restricted["contextProfileId"], a);
    assert!(restricted["omittedKinds"]
        .as_array()
        .unwrap()
        .contains(&json!("knowledge")));
    assert!(!source_ids(&restricted["bundle"]["sources"])
        .iter()
        .any(|id| id == "doc-a"));

    context::delete_impl(&db, &a).unwrap();
    let fallback = call_ok(&ctx, "taskdock_get_task_context", input.clone());
    assert_eq!(fallback["contextProfileId"], b);
    assert_eq!(fallback["profileSource"], "project_default");
    assert_eq!(preview()["profileId"], b);
    context::delete_impl(&db, &b).unwrap();
    profile(&db, Some(&project), "未指定的配置", vec![]);
    assert_eq!(preview()["profileSource"], "safe_default");
    assert!(call_ok(&ctx, "taskdock_get_task_context", input)["contextProfileId"].is_null());
}

#[test]
fn task_context_global_default_and_binding_stay_with_global_tasks() {
    let db = memdb();
    let (project, _) = seed_capability_fixture(&db);
    db.with_conn(|c| {
        c.execute("DELETE FROM workspace_task_links WHERE task_id='t-ctx'", [])?;
        Ok(())
    })
    .unwrap();
    let a = profile(&db, None, "全局任务默认配置", vec![]);
    context::set_default_impl(&db, &a).unwrap();
    let b = profile(&db, None, "任务单独配置", vec![]);
    let (agent, _) = make_agent(&db, "global-task-context", "readonly");
    for cap in ["context.read", "tasks.read"] {
        crate::mcp::permissions::grant(&db, &agent.row_id, cap, "").unwrap();
    }
    let ctx = ctx_for(&db, &agent);
    let input = json!({"task_id":"t-ctx"});
    assert_eq!(
        call_ok(&ctx, "taskdock_get_task_context", input.clone())["profileSource"],
        "global_default"
    );
    context::task_binding_set_impl(&db, "t-ctx", &b, None).unwrap();
    assert_eq!(
        context::task_preview_impl(&db, "t-ctx", None, None, None)
            .unwrap()
            .profile_id,
        Some(b.clone())
    );
    assert_eq!(
        call_ok(&ctx, "taskdock_get_task_context", input)["contextProfileId"],
        b
    );
    assert!(context::task_preview_impl(&db, "t-ctx", Some(&project), None, None).is_err());
}
