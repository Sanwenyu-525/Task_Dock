//! 游戏质量真实 MCP 调用、HTTP 服务、CLI 映射与文件扫描回归。

use super::*;
use crate::commands::game_content::{game_content_save_impl, GameContentSaveInput};

fn object(db: &Db, project: &str) -> String {
    game_content_save_impl(
        db,
        GameContentSaveInput {
            project_id: project.into(),
            object_type: "mechanic".into(),
            name: "冲刺机制".into(),
            ..Default::default()
        },
    )
    .unwrap()
    .id
}

#[test]
fn game_quality_cases_round_trip_cli_mcp_http_file_without_result_write() {
    let db = memdb();
    let project = seed_project(&db, "game", "active", "");
    let outside = seed_project(&db, "game", "active", "");
    let object_id = object(&db, &project);
    let foreign = object(&db, &outside);
    let (principal, token) = agent(
        &db,
        "quality-transports",
        "project_rw",
        &["projects.read", "projects.write"],
        &[&project],
    );
    let ctx = ToolCtx {
        db: db.clone(),
        agent: agent_row(&db, &token),
        emit: collector(),
    };
    let input =
        json!({"objectId":object_id,"title":"冲刺距离","steps":"触发冲刺","expected":"前进五米"});
    let args = vec![
        "save".into(),
        "--project-id".into(),
        project.clone(),
        "--payload".into(),
        input.to_string(),
    ];
    let created = cli_domain_value(
        &db,
        &principal,
        "game",
        "test-case",
        args.clone(),
        "quality-cli-create",
        Some("game.test_case.save"),
    )
    .unwrap();
    let replay = cli_domain_value(
        &db,
        &principal,
        "game",
        "test-case",
        args,
        "quality-cli-create",
        Some("game.test_case.save"),
    )
    .unwrap();
    assert_eq!(created, replay);
    assert_eq!(created["revision"], 1);
    assert_eq!(operations_of(&db, "game.test_case.save").len(), 1);

    let mut second = input.clone();
    second["title"] = json!("耐力消耗");
    let mcp = mcp_ok(
        &ctx,
        "taskdock_game_save_test_case",
        json!({"project_id":project,"requestId":"quality-mcp-create","input":second}),
    );
    assert_eq!(mcp["revision"], 1);
    let read = mcp_ok(
        &ctx,
        "taskdock_game_list_test_cases",
        json!({"project_id":project,"object_id":object_id}),
    );
    assert_eq!(read["page"]["total"], 2);

    let rest = DomainRestFixture::start(&db);
    let path = format!("/api/v1/projects/{project}/game/test-cases");
    let mut revision = input.clone();
    revision["caseId"] = created["id"].clone();
    revision["expectedRevision"] = json!(1);
    revision["title"] = json!("修订冲刺距离");
    let (status, saved) = rest.post(&path, &token, &revision, "quality-rest-revise");
    assert_eq!(status, 201, "{saved}");
    assert_eq!(saved["data"]["revision"], 2);
    let (status, replayed) = rest.post(&path, &token, &revision, "quality-rest-revise");
    assert_eq!(status, 201);
    assert_eq!(saved["data"], replayed["data"]);
    assert_eq!(
        rest.post(&path, &token, &input, "quality-rest-revise").0,
        409
    );
    assert_eq!(
        rest.post(&path, &token, &revision, "quality-rest-stale").0,
        409
    );
    let mut invalid = input.clone();
    invalid["objectId"] = json!(foreign);
    assert_eq!(rest.post(&path, &token, &invalid, "quality-foreign").0, 403);
    for field in ["automationKind", "source", "result", "projectId"] {
        let mut invalid = input.clone();
        invalid[field] = json!("automated");
        assert_eq!(
            rest.post(&path, &token, &invalid, &format!("quality-forged-{field}"))
                .0,
            400
        );
    }

    let dir = std::env::temp_dir().join(format!("taskdock-game-quality-{}", uuid::Uuid::new_v4()));
    let workspace = crate::agent_access::workspace::init(
        &db,
        Some(dir.to_str().unwrap()),
        Some("游戏文件入口验收"),
    )
    .unwrap();
    crate::agent_access::permissions::upsert_import_authorization(
        &db,
        &workspace.id,
        "inbox",
        crate::agent_access::permissions::ImportMode::Trusted,
        principal.agent_row_id.as_deref(),
        &["projects.write".into()],
        &project,
    )
    .unwrap();
    revision.as_object_mut().unwrap().remove("expectedRevision");
    revision["title"] = json!("文件修订冲刺距离");
    let envelope = json!({"schema":"taskdock.import/1","kind":"game.test_case.save","base_revision":2,
        "project_id":project,"payload":revision});
    std::fs::write(dir.join("inbox/case.json"), envelope.to_string()).unwrap();
    let scan = sync::scan(&db, &Principal::local(Source::Ui), &workspace).unwrap();
    assert_eq!(scan.imported, 1, "{scan:?}");
    assert_eq!(
        sync::scan(&db, &Principal::local(Source::Ui), &workspace)
            .unwrap()
            .imported,
        0
    );
    let read = rest.get(&format!("{path}?objectId={object_id}"), &token);
    assert_eq!(read.0, 200);
    assert!(read.1["data"]
        .as_array()
        .unwrap()
        .iter()
        .any(|case| case["revision"] == 3));
    let leases: i64 = db
        .with_read(|conn| {
            Ok(conn.query_row(
                "SELECT count(*) FROM agent_import_claims WHERE status='ok'",
                [],
                |row| row.get(0),
            )?)
        })
        .unwrap();
    assert_eq!(leases, 1, "文件只使用外层导入租约");

    for tool in [
        "taskdock_game_list_test_runs",
        "taskdock_game_list_acceptance",
    ] {
        let value = mcp_ok(
            &ctx,
            tool,
            json!({"project_id":project,"object_id":object_id}),
        );
        assert!(!value.to_string().contains("artifactPath"));
    }
    for operation in [
        "game.test_run.create",
        "game.test_execution.receipt.create",
        "game.acceptance.create",
        "game.delivery.verify",
    ] {
        assert!(
            registry::find_operation(operation).is_none(),
            "普通 Agent 不得获得 {operation}"
        );
    }
    db.with_conn(|conn| {
        conn.execute(
            "UPDATE workspace_projects SET status='archived' WHERE id=?1",
            [&project],
        )?;
        Ok(())
    })
    .unwrap();
    assert_eq!(rest.post(&path, &token, &input, "quality-archived").0, 403);
    assert_eq!(
        rest.get(&format!("{path}?objectId={object_id}"), &token).0,
        200
    );
}

#[test]
fn game_quality_read_contracts_and_current_authorization_cover_every_entry() {
    let db = memdb();
    let project = seed_project(&db, "game", "active", "");
    let object_id = object(&db, &project);
    let (principal, token) = agent(
        &db,
        "quality-reads",
        "project_rw",
        &["projects.read", "projects.write"],
        &[&project],
    );
    let ctx = ToolCtx {
        db: db.clone(),
        agent: agent_row(&db, &token),
        emit: collector(),
    };
    let rest = DomainRestFixture::start(&db);
    for (tool, route) in [
        ("taskdock_game_list_content_objects", "content"),
        ("taskdock_game_get_lifecycle", "lifecycle"),
        ("taskdock_game_get_lifecycle_history", "lifecycle/history"),
        ("taskdock_game_list_requirements", "requirements"),
        ("taskdock_game_list_test_facts", "test-facts"),
        ("taskdock_game_list_test_executions", "test-executions"),
        ("taskdock_game_list_release_scopes", "release-scopes"),
    ] {
        mcp_ok(&ctx, tool, json!({"project_id":project}));
        let result = rest.get(&format!("/api/v1/projects/{project}/game/{route}"), &token);
        assert_eq!(result.0, 200, "{route}: {}", result.1);
    }
    for resource in ["test-case", "test-run", "acceptance"] {
        cli_domain_value(
            &db,
            &principal,
            "game",
            resource,
            vec![
                "list".into(),
                "--project-id".into(),
                project.clone(),
                "--object-id".into(),
                object_id.clone(),
            ],
            "quality-read",
            None,
        )
        .unwrap();
    }
    let api = rest.get("/api/v1/openapi.json", &token).1;
    assert!(api["data"]["paths"]
        .get("/api/v1/projects/{id}/game/test-executions")
        .is_some());
    let (readonly, readonly_token) = agent(
        &db,
        "quality-readonly",
        "readonly",
        &["projects.read", "projects.write"],
        &[&project],
    );
    let input = json!({"objectId":object_id,"title":"只读拒绝"});
    assert_eq!(
        rest.post(
            &format!("/api/v1/projects/{project}/game/test-cases"),
            &readonly_token,
            &input,
            "readonly-write"
        )
        .0,
        403
    );
    assert!(cli_domain_value(
        &db,
        &readonly,
        "game",
        "test-case",
        vec![
            "save".into(),
            "--project-id".into(),
            project.clone(),
            "--payload".into(),
            input.to_string()
        ],
        "readonly-cli",
        Some("game.test_case.save")
    )
    .is_err());
    crate::mcp::auth::revoke_agent(&db, principal.agent_row_id.as_deref().unwrap()).unwrap();
    assert_eq!(
        rest.get(
            &format!("/api/v1/projects/{project}/game/test-facts"),
            &token
        )
        .0,
        401
    );
}

#[test]
fn game_delivery_keeps_existing_mcp_snake_case_input_compatible() {
    let camel =
        json!({"handoffId":"h","expectedHandoffRevision":1,"result":"partial","summary":"待核验"});
    let snake = json!({"handoff_id":"h","expected_handoff_revision":1,"result":"partial","summary":"待核验"});
    for input in [camel, snake] {
        let parsed: crate::agent_access::domains::game::SubmitDeliveryInput =
            serde_json::from_value(input).unwrap();
        assert_eq!(parsed.handoff_id, "h");
        assert_eq!(parsed.expected_handoff_revision, 1);
    }
    let forged = json!({"handoff_id":"h","expected_handoff_revision":1,"result":"partial","summary":"伪造","source":"observed"});
    assert!(
        serde_json::from_value::<crate::agent_access::domains::game::SubmitDeliveryInput>(forged)
            .is_err()
    );
}

#[test]
fn game_snapshot_projection_removes_nested_files_and_keeps_web_references() {
    let gate = json!({"evidenceSnapshots":[{"build":{"logPath":"C:/private/log.txt","artifactPath":"C:/private/game.bin"}}],
        "testFactSnapshots":[{"run":{"evidenceAsset":{"id":"asset","path":"C:/private/proof.png"}},
            "execution":{"receipt":{"artifactPath":"C:/private/game.bin"}}}]});
    let projected = crate::agent_access::domains::game::projection::for_agent(json!({"gate":gate,
        "activity":[{"gate":gate}],"evidence":[{"artifactRef":"file:///C:/private/game.bin"}],
        "targets":[{"details":[{"label":"构建产物","value":"C:/private/game.bin"},
            {"label":"发行产物","value":"https://example.invalid/game.zip"}]}]}));
    assert!(!projected.to_string().contains("C:/private"));
    assert!(!projected.to_string().contains("logPath"));
    assert!(projected
        .to_string()
        .contains("https://example.invalid/game.zip"));
    assert_eq!(
        projected["gate"]["testFactSnapshots"][0]["run"]["evidenceAsset"]["id"],
        "asset"
    );
}

#[path = "game_execution_access.rs"]
mod executions;
