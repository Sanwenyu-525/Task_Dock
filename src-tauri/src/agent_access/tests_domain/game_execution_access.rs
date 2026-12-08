//! Agent 四入口只排队；受控结果只能由本机固定执行代码产生。
use super::*;
use crate::commands::game_content::*;
use crate::commands::game_workspace::game_build_save_impl;
use sha2::{Digest, Sha256};

#[test]
fn requests_share_authorization_and_request_ids_without_accepting_receipts() {
    let db = memdb();
    let root = std::env::temp_dir().join(format!(
        "taskdock-game-agent-execution-{}",
        uuid::Uuid::new_v4()
    ));
    std::fs::create_dir_all(&root).unwrap();
    let artifact = root.join("candidate.bin");
    std::fs::write(&artifact, b"controlled artifact").unwrap();
    let project = seed_project(&db, "game", "active", root.to_str().unwrap());
    let object_id = object(&db, &project);
    let version = game_content_design_version_create_impl(
        &db,
        GameContentDesignVersionInput {
            project_id: project.clone(),
            object_id: object_id.clone(),
            summary: None,
            author: None,
        },
    )
    .unwrap();
    let version = game_content_design_version_approve_impl(&db, &version.id).unwrap();
    let case = game_content_test_case_save_impl(
        &db,
        GameContentTestCaseInput {
            project_id: project.clone(),
            object_id: object_id.clone(),
            design_version_id: Some(version.id),
            title: "候选构建摘要一致".into(),
            steps: "读取已登记构建".into(),
            expected: "摘要匹配".into(),
            ..Default::default()
        },
    )
    .unwrap();
    let case = game_content_test_case_automation_set_impl(
        &db,
        &GameTestCaseAutomationInput {
            project_id: project.clone(),
            object_id: object_id.clone(),
            case_id: case.id,
            expected_revision: case.revision,
            automation_kind: "artifact_sha256".into(),
        },
    )
    .unwrap();
    let build = game_build_save_impl(
        &db,
        None,
        project.clone(),
        "Windows".into(),
        None,
        None,
        "success".into(),
        None,
        None,
        None,
        Some(artifact.to_string_lossy().into_owned()),
        None,
        None,
    )
    .unwrap();
    let (principal, token) = agent(
        &db,
        "execution-transports",
        "project_rw",
        &["projects.read", "projects.write"],
        &[&project],
    );
    let ctx = ToolCtx {
        db: db.clone(),
        agent: agent_row(&db, &token),
        emit: collector(),
    };
    let input = json!({"objectId":object_id,"caseId":case.id,"expectedCaseRevision":case.revision,
        "buildId":build.id,"expectedSha256":format!("{:x}",Sha256::digest(b"controlled artifact"))});
    let args = vec![
        "request".into(),
        "--project-id".into(),
        project.clone(),
        "--payload".into(),
        input.to_string(),
    ];
    let cli = cli_domain_value(
        &db,
        &principal,
        "game",
        "test-execution",
        args.clone(),
        "cli-execution",
        Some("game.test_execution.request"),
    )
    .unwrap();
    let replay = cli_domain_value(
        &db,
        &principal,
        "game",
        "test-execution",
        args,
        "cli-execution",
        Some("game.test_execution.request"),
    )
    .unwrap();
    assert_eq!(cli, replay);
    assert_eq!(cli["requestId"], "cli-execution");
    assert_eq!(cli["status"], "requested");
    assert_eq!(
        cli["actor"],
        format!("agent:{}", principal.agent_row_id.as_deref().unwrap())
    );
    let mcp = mcp_ok(
        &ctx,
        "taskdock_game_request_test_execution",
        json!({"project_id":project,"requestId":"mcp-execution","input":input}),
    );
    assert_eq!(mcp["requestId"], "mcp-execution");
    assert_eq!(mcp["receipt"], Value::Null);
    let rest = DomainRestFixture::start(&db);
    let path = format!("/api/v1/projects/{project}/game/test-executions");
    let (status, http) = rest.post(&path, &token, &input, "http-execution");
    assert_eq!(status, 201, "{http}");
    assert_eq!(http["data"]["requestId"], "http-execution");
    assert_eq!(http["data"]["receipt"], Value::Null);
    assert_eq!(
        rest.post(&path, &token, &input, "http-execution").1["data"],
        http["data"]
    );
    for field in [
        "actor",
        "source",
        "result",
        "executedBy",
        "receipt",
        "requestId",
    ] {
        let mut forged = input.clone();
        forged[field] = json!("forged");
        assert_eq!(
            rest.post(&path, &token, &forged, &format!("forge-{field}"))
                .0,
            400
        );
    }
    let workspace_dir = root.join("workspace");
    let workspace = crate::agent_access::workspace::init(
        &db,
        Some(workspace_dir.to_str().unwrap()),
        Some("执行请求导入"),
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
    std::fs::write(
        workspace_dir.join("inbox/request.json"),
        json!({"schema":"taskdock.import/1",
        "kind":"game.test_execution.request","project_id":project,"payload":input})
        .to_string(),
    )
    .unwrap();
    let scan = sync::scan(&db, &Principal::local(Source::Ui), &workspace).unwrap();
    assert_eq!(scan.imported, 1, "{scan:?}");
    let (requests, receipts): (i64, i64) = db
        .with_read(|conn| {
            Ok((
                conn.query_row(
                    "SELECT count(*) FROM game_test_execution_requests",
                    [],
                    |row| row.get(0),
                )?,
                conn.query_row(
                    "SELECT count(*) FROM game_test_execution_receipts",
                    [],
                    |row| row.get(0),
                )?,
            ))
        })
        .unwrap();
    assert_eq!((requests, receipts), (4, 0), "所有入口都只建立请求");
    let executed = game_test_execution_run_impl(&db, &project, "http-execution").unwrap();
    assert_eq!(executed.receipt.unwrap().result, "passed");
    let read = mcp_ok(
        &ctx,
        "taskdock_game_list_test_executions",
        json!({"project_id":project}),
    );
    assert!(!read.to_string().contains("artifactPath"));
    assert!(!read.to_string().contains(root.to_str().unwrap()));
    let runs = mcp_ok(
        &ctx,
        "taskdock_game_list_test_runs",
        json!({"project_id":project,"object_id":object_id}),
    );
    assert_eq!(runs["items"][0]["source"], "automated");
    let facts = mcp_ok(
        &ctx,
        "taskdock_game_list_test_facts",
        json!({"project_id":project}),
    );
    assert_eq!(facts["page"]["total"], 1);
    assert_eq!(facts["items"][0]["source"], "automated");

    // 桌面保留完整审批快照，Agent 的当前门禁和历史快照都必须裁掉路径。
    db.with_transaction(|conn| {
        conn.execute("INSERT INTO game_lifecycle_activity(project_id,revision,type,from_stage,to_stage,iteration,reason,actor,created_at)
            VALUES(?1,1,'iteration_started','concept','prototype',1,'隔离测试阶段','local','2026-12-07')",[&project])?;
        Ok(())
    }).unwrap();
    let mut revision = 1;
    for (kind, id) in [
        ("build", build.id.clone()),
        (
            "test",
            facts["items"][0]["factId"].as_str().unwrap().to_owned(),
        ),
    ] {
        let payload = json!({"expectedRevision":revision,"kind":kind,"title":"真实引用证据",
            "details":"记录固定SHA执行及构建","source":"隔离入口回归","referenceId":id});
        let state = cli_domain_value(
            &db,
            &principal,
            "game",
            "lifecycle",
            vec![
                "record".into(),
                "--project-id".into(),
                project.clone(),
                "--payload".into(),
                payload.to_string(),
            ],
            &format!("projection-{kind}"),
            Some("game.lifecycle.record"),
        )
        .unwrap();
        revision = state["revision"].as_i64().unwrap();
        assert!(!state.to_string().contains(root.to_str().unwrap()));
    }
    let desktop = db
        .with_read(|conn| {
            crate::commands::game_workspace::game_lifecycle_get_in_conn(conn, &project)
        })
        .unwrap();
    let desktop_gate = serde_json::to_value(desktop.gate).unwrap();
    assert!(desktop_gate.to_string().contains("artifactPath"));
    db.with_transaction(|conn| {
        conn.execute("UPDATE game_lifecycle_activity SET gate_json=?2 WHERE project_id=?1 AND revision=1",
            rusqlite::params![project,desktop_gate.to_string()])?;
        conn.execute("INSERT INTO game_tests(id,project_id,build_id,title,result,tested_at,created_at,updated_at)
            VALUES('projection-project-test',?1,?2,'项目测试','passed','2026-12-07','2026-12-07','2026-12-07')",
            rusqlite::params![project,build.id])?;
        Ok(())
    }).unwrap();
    for tool in [
        "taskdock_game_get_lifecycle",
        "taskdock_game_get_lifecycle_history",
    ] {
        let value = mcp_ok(&ctx, tool, json!({"project_id":project}));
        assert!(!value.to_string().contains("artifactPath"), "{value}");
        assert!(!value.to_string().contains("logPath"), "{value}");
        assert!(
            !value.to_string().contains(root.to_str().unwrap()),
            "{value}"
        );
    }
    let targets = mcp_ok(
        &ctx,
        "taskdock_game_list_requirement_targets",
        json!({"project_id":project,"kind":"test"}),
    );
    assert!(!targets.to_string().contains(root.to_str().unwrap()));
    assert!(targets.to_string().contains("路径已隐藏"));
}
