//! Phase 1 领域测试分片 06/06。

use super::*;

#[test]
fn development_item_cross_entry_update_and_revision_conflict() {
    let db = memdb();
    let project = seed_project(&db, "development", "active", "");
    let (principal, token) = agent(
        &db,
        "item-update",
        "project_rw",
        &["projects.read", "projects.write"],
        &[&project],
    );
    let cli = cli_principal(&principal);
    let rest = rest_principal(&principal);

    let created = cli_save_item(
        &db,
        &cli,
        &project,
        json!({
            "title": "CLI 创建",
            "stage": "待办",
            "status": "todo",
            "sort_order": 1,
            "metadata_json": "{\"createdBy\":\"cli\"}"
        }),
        "cli-item-create-1",
    )
    .unwrap();
    let item_id = created["item"]["id"].as_str().unwrap().to_string();
    assert_eq!(created["revision"], 1);

    let ctx = development_ctx(&db, &token);
    let updated = mcp_ok(
        &ctx,
        "taskdock_development_save_item",
        json!({
            "project_id": project,
            "requestId": "mcp-item-update-1",
            "input": {
                "id": item_id,
                "title": "MCP 更新",
                "expected_revision": 1
            }
        }),
    );
    assert_eq!(updated["revision"], 2);
    assert_eq!(updated["item"]["title"], "MCP 更新");
    assert_eq!(updated["item"]["stage"], "待办", "未传字段必须保持原值");
    assert_eq!(
        updated["item"]["metadataJson"], "{\"createdBy\":\"cli\"}",
        "未传 metadata 不能被重置"
    );

    let rest_read = rest_call(
        &db,
        &rest,
        "GET",
        &["projects", &project, "development", "items", &item_id],
        HashMap::new(),
    )
    .0;
    assert_eq!(rest_read["title"], "MCP 更新");
    assert_eq!(rest_read["revision"], 2);

    let ui = workspace_item_save_checked_impl(
        &db,
        Some(item_id.clone()),
        project.clone(),
        None,
        "桌面端更新".to_string(),
        Some("进行中".to_string()),
        Some("doing".to_string()),
        Some(2),
        Some("{\"createdBy\":\"ui\"}".to_string()),
        Some(2),
    )
    .unwrap();
    assert_eq!(ui.revision, 3);
    assert_eq!(ui.title, "桌面端更新");

    let stale = mcp_err(
        &ctx,
        "taskdock_development_save_item",
        json!({
            "project_id": project,
            "requestId": "mcp-item-stale-1",
            "input": {
                "id": item_id,
                "title": "旧版本覆盖",
                "expected_revision": 2
            }
        }),
    );
    assert!(
        stale["message"].as_str().unwrap().contains("版本冲突"),
        "{stale}"
    );
    let after_conflict = item_in_list(&db, &project, &item_id);
    assert_eq!(after_conflict.title, "桌面端更新", "冲突不能写入");
    assert_eq!(after_conflict.revision, 3);

    let fresh = mcp_ok(
        &ctx,
        "taskdock_development_save_item",
        json!({
            "project_id": project,
            "requestId": "mcp-item-update-2",
            "input": {
                "id": item_id,
                "status": "done",
                "expected_revision": 3
            }
        }),
    );
    assert_eq!(fresh["revision"], 4);
    assert_eq!(fresh["item"]["status"], "done");
    assert_eq!(fresh["item"]["title"], "桌面端更新", "未传 title 必须保持");
}

#[test]
fn development_item_request_id_is_idempotent() {
    let db = memdb();
    let project = seed_project(&db, "development", "active", "");
    let (principal, _) = agent(
        &db,
        "item-idem",
        "project_rw",
        &["projects.read", "projects.write"],
        &[&project],
    );
    let cli = cli_principal(&principal);
    let payload = json!({
        "title": "只创建一次",
        "status": "todo",
        "metadata_json": "{}"
    });

    let first = cli_save_item(&db, &cli, &project, payload.clone(), "cli-item-idem-1").unwrap();
    let second = cli_save_item(&db, &cli, &project, payload, "cli-item-idem-1").unwrap();
    assert_eq!(first["item"]["id"], second["item"]["id"]);
    let count: i64 = db
        .with_read(|conn| {
            Ok(conn.query_row(
                "SELECT COUNT(*) FROM workspace_items WHERE project_id = ?1",
                [&project],
                |row| row.get(0),
            )?)
        })
        .unwrap();
    assert_eq!(count, 1, "相同 requestId 只能产生一次业务写入");
    // NoGuard 不落 Operation；此处只验证幂等缓存避免重复业务写入。
}

#[test]
fn development_item_authorization_and_project_isolation() {
    let db = memdb();
    let project = seed_project(&db, "development", "active", "");
    let other = seed_project(&db, "development", "active", "");

    let (_no_grant, no_grant_token) = agent(
        &db,
        "item-no-grant",
        "project_rw",
        &["projects.read", "projects.write"],
        &[],
    );
    let no_grant_ctx = development_ctx(&db, &no_grant_token);
    let denied = mcp_err(
        &no_grant_ctx,
        "taskdock_development_save_item",
        json!({
            "project_id": project,
            "requestId": "no-grant-item-1",
            "input": {"title": "无授权", "status": "todo"}
        }),
    );
    assert!(
        denied["message"].as_str().unwrap().contains("授权"),
        "{denied}"
    );

    let (_readonly, readonly_token) = agent(
        &db,
        "item-readonly",
        "readonly",
        &["projects.read"],
        &[&project],
    );
    let readonly_ctx = development_ctx(&db, &readonly_token);
    let denied = mcp_err(
        &readonly_ctx,
        "taskdock_development_save_item",
        json!({
            "project_id": project,
            "requestId": "readonly-item-1",
            "input": {"title": "只读 Agent", "status": "todo"}
        }),
    );
    assert!(
        denied["message"].as_str().unwrap().contains("不允许写"),
        "{denied}"
    );

    let general = seed_project(&db, "general", "active", "");
    let (_general_agent, general_token) = agent(
        &db,
        "item-wrong-kind",
        "project_rw",
        &["projects.read", "projects.write"],
        &[&general],
    );
    let general_ctx = development_ctx(&db, &general_token);
    let wrong_kind = mcp_err(
        &general_ctx,
        "taskdock_development_save_item",
        json!({
            "project_id": general,
            "requestId": "wrong-kind-item-1",
            "input": {"title": "错误领域", "status": "todo"}
        }),
    );
    assert!(
        wrong_kind["message"]
            .as_str()
            .unwrap()
            .contains("项目类型不匹配"),
        "{wrong_kind}"
    );

    let archived = seed_project(&db, "development", "archived", "");
    let (_archived_agent, archived_token) = agent(
        &db,
        "item-archived",
        "project_rw",
        &["projects.read", "projects.write"],
        &[&archived],
    );
    let archived_ctx = development_ctx(&db, &archived_token);
    let archived_err = mcp_err(
        &archived_ctx,
        "taskdock_development_save_item",
        json!({
            "project_id": archived,
            "requestId": "archived-item-1",
            "input": {"title": "归档项目", "status": "todo"}
        }),
    );
    assert!(
        archived_err["message"].as_str().unwrap().contains("已归档"),
        "{archived_err}"
    );

    let (both, _both_token) = agent(
        &db,
        "item-both-projects",
        "project_rw",
        &["projects.read", "projects.write"],
        &[&project, &other],
    );
    let cross_item = workspace_item_save_checked_impl(
        &db,
        None,
        project.clone(),
        None,
        "A 项目事项".to_string(),
        None,
        Some("todo".to_string()),
        None,
        None,
        None,
    )
    .unwrap();
    let both_cli = cli_principal(&both);
    let cross_err = cli_save_item(
        &db,
        &both_cli,
        &other,
        json!({
            "id": cross_item.id,
            "title": "跨项目修改",
            "expected_revision": cross_item.revision
        }),
        "cross-project-item-1",
    )
    .unwrap_err();
    assert_eq!(cross_err.user_message(), "资源不可访问");

    let parent = workspace_item_save_checked_impl(
        &db,
        None,
        project,
        None,
        "A 项目父级".to_string(),
        None,
        Some("todo".to_string()),
        None,
        None,
        None,
    )
    .unwrap();
    let parent_err = cli_save_item(
        &db,
        &both_cli,
        &other,
        json!({
            "title": "跨项目子级",
            "parent_id": parent.id,
            "status": "todo"
        }),
        "cross-project-parent-1",
    )
    .unwrap_err();
    assert!(
        parent_err.user_message().contains("父级事项不属于当前项目"),
        "{parent_err}"
    );
}

#[test]
fn development_item_validates_fields_and_parent_cycles() {
    let db = memdb();
    let project = seed_project(&db, "development", "active", "");
    let (principal, _) = agent(
        &db,
        "item-validation",
        "project_rw",
        &["projects.read", "projects.write"],
        &[&project],
    );
    let cli = cli_principal(&principal);

    let empty = cli_save_item(
        &db,
        &cli,
        &project,
        json!({"title": "   ", "status": "todo"}),
        "valid-empty-title",
    )
    .unwrap_err();
    assert!(empty.user_message().contains("事项标题不能为空"), "{empty}");

    let long_title = "长".repeat(241);
    let long = cli_save_item(
        &db,
        &cli,
        &project,
        json!({"title": long_title, "status": "todo"}),
        "valid-long-title",
    )
    .unwrap_err();
    assert!(long.user_message().contains("超过 240 字符"), "{long}");

    let bad_status = cli_save_item(
        &db,
        &cli,
        &project,
        json!({"title": "坏状态", "status": "unknown"}),
        "valid-bad-status",
    )
    .unwrap_err();
    assert!(
        bad_status.user_message().contains("事项状态"),
        "{bad_status}"
    );

    let long_stage = "阶".repeat(65);
    let stage_err = cli_save_item(
        &db,
        &cli,
        &project,
        json!({"title": "长阶段", "stage": long_stage, "status": "todo"}),
        "valid-long-stage",
    )
    .unwrap_err();
    assert!(
        stage_err.user_message().contains("阶段超过 64 字符"),
        "{stage_err}"
    );

    let bad_json = cli_save_item(
        &db,
        &cli,
        &project,
        json!({"title": "坏 JSON", "metadata_json": "{", "status": "todo"}),
        "valid-bad-json",
    )
    .unwrap_err();
    assert!(bad_json.user_message().contains("合法 JSON"), "{bad_json}");

    let huge_metadata = json!({"x": "a".repeat(70 * 1024)}).to_string();
    let huge = cli_save_item(
        &db,
        &cli,
        &project,
        json!({"title": "大元数据", "metadata_json": huge_metadata, "status": "todo"}),
        "valid-huge-metadata",
    )
    .unwrap_err();
    assert!(huge.user_message().contains("超过大小上限"), "{huge}");

    let missing_parent = cli_save_item(
        &db,
        &cli,
        &project,
        json!({"title": "无父级", "parent_id": "missing-parent", "status": "todo"}),
        "valid-missing-parent",
    )
    .unwrap_err();
    assert!(
        missing_parent.user_message().contains("父级事项不存在"),
        "{missing_parent}"
    );

    let a = cli_save_item(
        &db,
        &cli,
        &project,
        json!({"title": "A", "status": "todo"}),
        "valid-cycle-a",
    )
    .unwrap();
    let b = cli_save_item(
        &db,
        &cli,
        &project,
        json!({"title": "B", "parent_id": a["item"]["id"], "status": "todo"}),
        "valid-cycle-b",
    )
    .unwrap();
    let cycle = cli_save_item(
        &db,
        &cli,
        &project,
        json!({
            "id": a["item"]["id"],
            "parent_id": b["item"]["id"],
            "expected_revision": a["revision"]
        }),
        "valid-cycle-update",
    )
    .unwrap_err();
    assert!(
        cycle.user_message().contains("事项层级不能形成循环"),
        "{cycle}"
    );

    let missing = cli_save_item(
        &db,
        &cli,
        &project,
        json!({
            "id": uuid::Uuid::new_v4().to_string(),
            "title": "不存在",
            "expected_revision": 0
        }),
        "valid-missing-item",
    )
    .unwrap_err();
    assert_eq!(missing.user_message(), "资源不可访问");
}

#[test]
fn other_workspace_kinds_still_share_item_core() {
    let db = memdb();
    for kind in ["general", "novel", "ai_comic", "game"] {
        let project = seed_project(&db, kind, "active", "");
        let created = workspace_item_save_checked_impl(
            &db,
            None,
            project.clone(),
            None,
            format!("{kind} 事项"),
            Some("阶段".to_string()),
            Some("doing".to_string()),
            Some(0),
            Some("{\"kind\":\"shared\"}".to_string()),
            None,
        )
        .unwrap();
        assert_eq!(created.revision, 1);
        let listed = workspace_item_list_impl(&db, &project).unwrap();
        assert_eq!(listed.len(), 1);
        assert_eq!(listed[0].title, format!("{kind} 事项"));
        assert_eq!(listed[0].revision, 1);
    }
}

#[test]
fn development_items_route_through_real_rest_with_idempotency_and_openapi() {
    let db = memdb();
    let project = seed_project(&db, "development", "active", "");
    let (principal, token) = agent(
        &db,
        "item-http",
        "project_rw",
        &["projects.read", "projects.write"],
        &[&project],
    );
    let rest = DomainRestFixture::start(&db);
    let base = format!("/api/v1/projects/{project}/development/items");

    let create = json!({
        "title": "HTTP 创建",
        "stage": "联调",
        "status": "todo",
        "sort_order": 3
    });
    let (status, created) = rest.post(&base, &token, &create, "http-item-create");
    assert_eq!(status, 201, "{created}");
    let item_id = created["data"]["item"]["id"].as_str().unwrap().to_string();
    assert_eq!(created["data"]["revision"], 1);
    assert_eq!(created["data"]["item"]["title"], "HTTP 创建");

    assert_eq!(rest.get(&base, &token).0, 200);
    let list = rest.get(&base, &token).1;
    assert_eq!(list["data"][0]["id"], item_id);
    let detail = rest.get(&format!("{base}/{item_id}"), &token).1;
    assert_eq!(detail["data"]["revision"], 1);

    let update = json!({
        "id": item_id,
        "title": "HTTP 更新",
        "status": "doing",
        "expected_revision": 1
    });
    let url = format!("{base}/{item_id}");
    let (status, updated) = rest.put(&url, &token, &update, "http-item-update");
    assert_eq!(status, 200, "{updated}");
    assert_eq!(updated["data"]["revision"], 2);
    assert_eq!(updated["data"]["item"]["title"], "HTTP 更新");

    let (status, replayed) = rest.post(&base, &token, &create, "http-item-create");
    assert_eq!(status, 201, "{replayed}");
    assert_eq!(replayed["meta"]["replayed"], true);
    assert_eq!(replayed["data"]["item"]["id"], item_id);
    let ops = operations_of(&db, "development.item.save");
    assert_eq!(ops.len(), 2, "创建与更新各一条权威 Operation");
    assert_eq!(ops[0].1, item_id);
    assert_eq!(ops[1].1, item_id);

    let stale = json!({
        "id": item_id,
        "title": "旧版本",
        "expected_revision": 1
    });
    assert_eq!(rest.put(&url, &token, &stale, "http-item-stale").0, 409);
    let (_, second) = rest.post(
        &base,
        &token,
        &json!({"title": "第二个事项", "status": "todo"}),
        "http-item-create-2",
    );
    let second_id = second["data"]["item"]["id"].as_str().unwrap();
    let mismatch = json!({
        "id": second_id,
        "title": "路径不一致",
        "expected_revision": 1
    });
    assert_eq!(
        rest.put(&url, &token, &mismatch, "http-item-mismatch").0,
        400
    );

    let (status, api) = rest.get("/api/v1/openapi.json", &token);
    assert_eq!(status, 200);
    let route = &api["data"]["paths"]["/api/v1/projects/{id}/development/items"];
    assert!(route["get"].is_object() && route["post"].is_object());
    let create_schema = &route["post"]["requestBody"]["content"]["application/json"]["schema"];
    assert_eq!(create_schema["required"], json!(["title"]));
    assert_eq!(create_schema["properties"]["title"]["maxLength"], 240);
    assert_eq!(
        create_schema["properties"]["status"]["enum"],
        json!(["todo", "doing", "blocked", "done", "archived"])
    );
    let item_route = &api["data"]["paths"]["/api/v1/projects/{id}/development/items/{itemId}"];
    assert!(item_route["get"].is_object() && item_route["put"].is_object());
    let update_schema = &item_route["put"]["requestBody"]["content"]["application/json"]["schema"];
    assert_eq!(
        update_schema["required"],
        json!(["id", "expected_revision"])
    );
    assert_eq!(update_schema["additionalProperties"], false);

    mcp_auth::revoke_project(&db, principal.agent_row_id.as_deref().unwrap(), &project).unwrap();
    assert_eq!(rest.get(&base, &token).0, 403);
    assert_eq!(
        rest.post(&base, &token, &create, "http-item-create").0,
        403,
        "重放必须按当前授权重新校验"
    );
}
