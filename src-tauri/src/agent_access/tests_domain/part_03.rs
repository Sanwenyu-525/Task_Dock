//! Phase 1 领域测试分片 03/06。

use super::*;

#[test]
fn general_three_transports_share_revision_and_deny_revoked_idempotent_replay() {
    let db = memdb();
    let project = seed_project(&db, "general", "active", "");
    let (principal, token) = agent(
        &db,
        "general-transports",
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
    let (status, openapi) = rest.get("/api/v1/openapi.json", &token);
    assert_eq!(status, 200, "{openapi}");
    let methods = &openapi["data"]["paths"]["/api/v1/projects/{id}/general/milestones"];
    assert!(
        methods.get("get").is_some(),
        "同路径 GET 不得被 POST 覆盖: {methods}"
    );
    assert!(
        methods.get("post").is_some(),
        "同路径 POST 必须存在: {methods}"
    );
    let mcp_args = json!({
        "project_id": project, "requestId": "general-mcp-create",
        "input": {"title": "MCP 创建", "note": "三入口同一资源"},
    });
    let created = mcp_ok(&ctx, "taskdock_general_save_milestone", mcp_args.clone());
    let id = created["id"].as_str().unwrap();
    assert_eq!(created["revision"], 1);
    assert_eq!(
        operations_of(&db, "taskdock_general_save_milestone").len(),
        1
    );

    let cli_input = json!({"id": id, "title": "CLI 更新", "expected_revision": 1});
    let cli_args = vec![
        "save".into(),
        "--project-id".into(),
        project.clone(),
        "--payload".into(),
        cli_input.to_string(),
    ];
    let cli = cli_domain_value(
        &db,
        &principal,
        "general",
        "milestone",
        cli_args.clone(),
        "general-cli-update",
        Some("general.milestone.save"),
    )
    .unwrap();
    assert_eq!(cli["id"], id);
    assert_eq!(cli["revision"], 2);
    assert_eq!(cli["note"], "三入口同一资源");

    let path = format!("/api/v1/projects/{project}/general/milestones");
    let rest_input = json!({"id": id, "title": "REST 更新", "expected_revision": 2});
    let (status, saved) = rest.post(&path, &token, &rest_input, "general-rest-update");
    assert_eq!(status, 201, "{saved}");
    assert_eq!(saved["data"]["revision"], 3);
    let (status, replay) = rest.post(&path, &token, &rest_input, "general-rest-update");
    assert_eq!(status, 201, "{replay}");
    assert_eq!(replay["data"], saved["data"]);

    let read = mcp_ok(
        &ctx,
        "taskdock_general_list_milestones",
        json!({"project_id": project}),
    );
    assert_eq!(read["items"][0]["title"], "REST 更新");
    assert_eq!(read["items"][0]["revision"], 3);
    let cli_read = cli_domain_value(
        &db,
        &principal,
        "general",
        "milestone",
        vec!["list".into(), "--project-id".into(), project.clone()],
        "general-cli-read",
        None,
    )
    .unwrap();
    assert_eq!(cli_read[0]["revision"], 3);
    let (status, read) = rest.get(&path, &token);
    assert_eq!(status, 200, "{read}");
    assert_eq!(read["data"][0]["revision"], 3);
    let total: i64 = db
        .with_read(|conn| {
            Ok(conn.query_row(
                "SELECT COUNT(*) FROM general_milestones WHERE project_id=?1",
                [&project],
                |row| row.get(0),
            )?)
        })
        .unwrap();
    assert_eq!(total, 1, "更新与重放都不能生成第二个里程碑");

    mcp_auth::revoke_project(&db, principal.agent_row_id.as_deref().unwrap(), &project).unwrap();
    mcp_permission_denied(&ctx, "taskdock_general_save_milestone", mcp_args);
    let denied = cli_domain_value(
        &db,
        &principal,
        "general",
        "milestone",
        cli_args,
        "general-cli-update",
        Some("general.milestone.save"),
    )
    .unwrap_err();
    assert_eq!(super::error_code(&denied), "FORBIDDEN");
    let (status, denied) = rest.post(&path, &token, &rest_input, "general-rest-update");
    assert_eq!(status, 403, "撤权后同 Key 不能返回缓存成功: {denied}");
}

#[test]
fn game_registration_round_trips_across_transports_without_promoting_verification() {
    let db = memdb();
    let project = seed_project(&db, "game", "active", "");
    let (principal, token) = agent(
        &db,
        "game-transports",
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
    let build = mcp_ok(
        &ctx,
        "taskdock_game_create_build",
        json!({
            "project_id": project, "requestId": "game-build-register",
            "input": {"target": "Windows", "status": "success", "log_summary": "Agent 登记成功"},
        }),
    );
    assert_eq!(build["verificationStatus"], "unverified");
    assert_eq!(build["source"], "imported");
    assert_eq!(build["revision"], 1);
    assert_eq!(operations_of(&db, "taskdock_game_create_build").len(), 1);

    let path = format!("/api/v1/projects/{project}/game/tests");
    let input = json!({"build_id": build["id"], "title": "登记回归", "result": "passed"});
    let (status, test) = rest.post(&path, &token, &input, "game-test-register");
    assert_eq!(status, 201, "{test}");
    assert_eq!(test["data"]["verificationStatus"], "unverified");
    assert_eq!(test["data"]["buildId"], build["id"]);
    assert_eq!(test["data"]["revision"], 1);
    let (status, replay) = rest.post(&path, &token, &input, "game-test-register");
    assert_eq!(status, 201, "{replay}");
    assert_eq!(replay["data"], test["data"]);
    assert_eq!(operations_of(&db, "game.test.create").len(), 1);

    for sub in ["build", "test"] {
        let rows = cli_domain_value(
            &db,
            &principal,
            "game",
            sub,
            vec!["list".into(), "--project-id".into(), project.clone()],
            "game-cli-list",
            None,
        )
        .unwrap();
        assert_eq!(rows.as_array().unwrap().len(), 1);
        assert_eq!(rows[0]["verificationStatus"], "unverified");
    }
    let denied = mcp_err(
        &ctx,
        "taskdock_game_create_build",
        json!({
            "project_id": project, "requestId": "game-no-self-verify",
            "input": {"target": "Windows", "status": "success", "verification_status": "verified"},
        }),
    );
    assert!(denied.get("error").is_some(), "{denied}");
    let read = mcp_ok(
        &ctx,
        "taskdock_game_list_tests",
        json!({"project_id": project}),
    );
    assert_eq!(read["items"][0]["verificationStatus"], "unverified");
}

#[test]
fn development_transports_reject_other_task_evidence_and_read_back_real_links() {
    let db = memdb();
    let project = seed_project(&db, "development", "active", "");
    db.with_conn(|conn| {
        conn.execute(
            "INSERT INTO dws_workspace_probes
             (id, project_id, probed_at, git_status, branch, main_repo_path)
             VALUES ('probe-1', ?1, '2026-11-24', 'dirty', 'main', 'D:/private/repo')",
            [&project],
        )?;
        for task in ["dev-task-a", "dev-task-b"] {
            conn.execute(
                "INSERT INTO tasks (id, title, created_at, updated_at)
                 VALUES (?1, ?1, '2026-11-24', '2026-11-24')",
                [task],
            )?;
            conn.execute(
                "INSERT INTO workspace_task_links (project_id, task_id, created_at)
                 VALUES (?1, ?2, '2026-11-24')",
                rusqlite::params![project, task],
            )?;
            conn.execute(
                "INSERT INTO dev_handoff_packs
                 (id, task_id, title, version, content_md, created_at)
                 VALUES (?1, ?2, '真实交接', 1, '不得出现在证据摘要中的正文', '2026-11-24')",
                rusqlite::params![format!("pack-{task}"), task],
            )?;
            conn.execute(
                "INSERT INTO dev_acceptance_records
                 (id, subject_kind, subject_id, verdict, summary, evidence, created_at)
                 VALUES (?1, 'task', ?2, 'pass', '人工验收', '[]', '2026-11-24')",
                rusqlite::params![format!("accept-{task}"), task],
            )?;
        }
        Ok(())
    })
    .unwrap();
    let (principal, token) = agent(
        &db,
        "development-transports",
        "project_rw",
        &["projects.read", "projects.write", "tasks.read"],
        &[&project],
    );
    let ctx = ToolCtx {
        db: db.clone(),
        agent: agent_row(&db, &token),
        emit: collector(),
    };
    let rest = DomainRestFixture::start(&db);
    let snapshot = mcp_ok(
        &ctx,
        "taskdock_development_get_git_snapshot",
        json!({"project_id": project}),
    );
    assert_eq!(snapshot["status"], "dirty");
    assert_eq!(snapshot["branch"], "main");
    assert!(!snapshot.to_string().contains("D:/private/repo"));
    let path = format!("/api/v1/projects/{project}/development/task-links");
    let wrong_pack = json!({"task_id": "dev-task-a", "handoff_pack_id": "pack-dev-task-b"});
    let (status, denied) = rest.post(&path, &token, &wrong_pack, "dev-wrong-pack");
    assert_eq!(status, 403, "{denied}");
    mcp_permission_denied(
        &ctx,
        "taskdock_development_create_task_link",
        json!({
            "project_id": project, "requestId": "dev-wrong-acceptance",
            "input": {"task_id": "dev-task-a", "acceptance_record_id": "accept-dev-task-b"},
        }),
    );

    let link = mcp_ok(
        &ctx,
        "taskdock_development_create_task_link",
        json!({
            "project_id": project, "requestId": "dev-link-real-evidence",
            "input": {"task_id": "dev-task-a", "handoff_pack_id": "pack-dev-task-a",
                "acceptance_record_id": "accept-dev-task-a", "note": "只关联已有证据"},
        }),
    );
    assert_eq!(link["taskId"], "dev-task-a");
    let read = cli_domain_value(
        &db,
        &principal,
        "development",
        "task-evidence",
        vec![
            "list".into(),
            "--project-id".into(),
            project.clone(),
            "--task-id".into(),
            "dev-task-a".into(),
        ],
        "dev-cli-evidence",
        None,
    )
    .unwrap();
    let rows = read.as_array().unwrap();
    assert_eq!(rows.len(), 2);
    assert!(rows.iter().all(|row| row["linked"] == true));
    assert!(rows
        .iter()
        .any(|row| row["kind"] == "acceptance" && row["verdict"] == "pass"));
    assert!(!read.to_string().contains("不得出现在证据摘要中的正文"));
    assert!(!read.to_string().contains("dev-task-b"));
    let read_path =
        format!("/api/v1/projects/{project}/development/task-evidence?task_id=dev-task-a");
    let (status, read) = rest.get(&read_path, &token);
    assert_eq!(status, 200, "{read}");
    assert_eq!(read["data"].as_array().unwrap().len(), 2);
    assert!(read["data"]
        .as_array()
        .unwrap()
        .iter()
        .all(|row| row["linked"] == true));
    let count: i64 = db
        .with_read(|conn| {
            Ok(conn.query_row(
                "SELECT COUNT(*) FROM dws_task_links WHERE project_id=?1",
                [&project],
                |row| row.get(0),
            )?)
        })
        .unwrap();
    assert_eq!(count, 1, "拒绝的跨任务关联不得落库");
}

// ── P1-2：跨项目资源不可探测 ─────────────────────────────────────

/// 领域错误的最小可见性断言：错误码、HTTP 状态、用户文案，且不含外部项目 ID。

#[test]
fn cross_project_resource_ids_are_indistinguishable_from_missing_ids() {
    let db = memdb();
    let novel_a = seed_project(&db, "novel", "active", "");
    let novel_b = seed_project(&db, "novel", "active", "");
    seed_chapter_without_volume(&db, &novel_a, "ch-a", "A 的正文");
    seed_chapter_without_volume(&db, &novel_b, "ch-b", "B 的正文");
    let comic_a = seed_project(&db, "ai_comic", "active", "");
    let comic_b = seed_project(&db, "ai_comic", "active", "");
    seed_comic_media(&db, &comic_a, "m-a");
    seed_comic_media(&db, &comic_b, "m-b");
    seed_comic_character(&db, &comic_a, "char-a", "A 的角色");
    seed_comic_character(&db, &comic_b, "char-b", "B 的角色");
    seed_comic_scene(&db, &comic_a, "scene-a", "A 的场景");
    seed_comic_scene(&db, &comic_b, "scene-b", "B 的场景");

    let (principal, token) = agent(
        &db,
        "resource-isolation",
        "project_rw",
        &["projects.read", "projects.write"],
        &[&novel_a, &comic_a],
    );
    let ctx = ToolCtx {
        db: db.clone(),
        agent: agent_row(&db, &token),
        emit: collector(),
    };

    // 读：get / content.read；跨项目与不存在必须同一错误码与同一文案。
    for tool in [
        "taskdock_novel_get_chapter",
        "taskdock_novel_get_chapter_content",
    ] {
        let (foreign_code, foreign_msg) = mcp_failure(
            &ctx,
            tool,
            json!({"project_id": novel_a, "chapter_id": "ch-b"}),
        );
        let (missing_code, missing_msg) = mcp_failure(
            &ctx,
            tool,
            json!({"project_id": novel_a, "chapter_id": "ch-does-not-exist"}),
        );
        assert_eq!(foreign_code, "PERMISSION_DENIED", "{tool}");
        assert_eq!(foreign_code, missing_code, "{tool} 错误码必须一致");
        assert_eq!(foreign_msg, missing_msg, "{tool} 错误文案必须一致");
        assert_eq!(foreign_msg, "资源不可访问", "{tool}");
        assert!(
            !foreign_msg.contains(&novel_b),
            "{tool} 不得泄露外部项目 ID"
        );
        assert!(!foreign_msg.contains("ch-b"), "{tool} 不得回显资源 ID");
    }

    // 写：跨项目章节不得落库，也不得留下已提交 Operation。
    let (code, msg) = mcp_failure(
        &ctx,
        "taskdock_novel_update_chapter_content",
        json!({
            "project_id": novel_a,
            "chapter_id": "ch-b",
            "content": "越权覆盖",
            "expected_revision": 0,
            "requestId": "iso-novel-update",
        }),
    );
    assert_eq!(code, "PERMISSION_DENIED");
    assert_eq!(msg, "资源不可访问");
    assert!(!msg.contains(&novel_b));
    assert_eq!(
        chapter_content(&db, "ch-b"),
        "B 的正文",
        "跨项目写入不得落库"
    );
    assert_eq!(
        committed_operations(&db, "taskdock_novel_update_chapter_content"),
        0,
        "被拒绝的写入不得产生已提交 Operation"
    );
    // 本机直接调用同一核心：错误类型、状态码与文案必须一致。
    let direct = novel::update_chapter_content_with_guard(
        &db,
        &principal,
        &novel_a,
        "ch-b",
        "越权覆盖".into(),
        0,
        &crate::agent_access::store::NoGuard,
    )
    .unwrap_err();
    assert_resource_unavailable(&direct, &novel_b);

    // 漫剧：get / update / adopt
    let (code, msg) = mcp_failure(
        &ctx,
        "taskdock_comic_get_media_version",
        json!({"project_id": comic_a, "media_id": "m-b"}),
    );
    let (missing_code, missing_msg) = mcp_failure(
        &ctx,
        "taskdock_comic_get_media_version",
        json!({"project_id": comic_a, "media_id": "m-does-not-exist"}),
    );
    assert_eq!(code, "PERMISSION_DENIED");
    assert_eq!(code, missing_code);
    assert_eq!(msg, missing_msg);
    assert_eq!(msg, "资源不可访问");
    assert!(!msg.contains(&comic_b));

    for (tool, key, foreign, missing) in [
        (
            "taskdock_comic_get_character",
            "character_id",
            "char-b",
            "char-does-not-exist",
        ),
        (
            "taskdock_comic_get_scene",
            "scene_id",
            "scene-b",
            "scene-does-not-exist",
        ),
    ] {
        let args = |id: &str| {
            let mut value = json!({"project_id": comic_a});
            value[key] = json!(id);
            value
        };
        let (foreign_code, foreign_msg) = mcp_failure(&ctx, tool, args(foreign));
        let (missing_code, missing_msg) = mcp_failure(&ctx, tool, args(missing));
        assert_eq!(foreign_code, "PERMISSION_DENIED", "{tool}");
        assert_eq!(foreign_code, missing_code, "{tool} 错误码必须一致");
        assert_eq!(foreign_msg, missing_msg, "{tool} 错误文案必须一致");
        assert_eq!(foreign_msg, "资源不可访问", "{tool}");
        assert!(
            !foreign_msg.contains(&comic_b),
            "{tool} 不得泄露外部项目 ID"
        );
        assert!(!foreign_msg.contains(foreign), "{tool} 不得回显资源 ID");
    }

    let own_character = mcp_ok(
        &ctx,
        "taskdock_comic_get_character",
        json!({"project_id": comic_a, "character_id": "char-a"}),
    );
    assert_eq!(own_character["name"], "A 的角色");
    assert!(own_character["referenceImage"]["relativePath"].is_null());
    let own_scene = mcp_ok(
        &ctx,
        "taskdock_comic_get_scene",
        json!({"project_id": comic_a, "scene_id": "scene-a"}),
    );
    assert_eq!(own_scene["name"], "A 的场景");

    let (code, msg) = mcp_failure(
        &ctx,
        "taskdock_comic_save_media_version",
        json!({
            "project_id": comic_a,
            "media_id": "m-b",
            "version_label": "越权",
            "expected_revision": 0,
            "requestId": "iso-comic-update",
        }),
    );
    assert_eq!(code, "PERMISSION_DENIED");
    assert_eq!(msg, "资源不可访问");
    assert_eq!(
        committed_operations(&db, "taskdock_comic_save_media_version"),
        0
    );

    let (code, msg) = mcp_failure(
        &ctx,
        "taskdock_comic_adopt_media_version",
        json!({
            "project_id": comic_a,
            "media_id": "m-b",
            "expected_revision": 0,
            "requestId": "iso-comic-adopt",
        }),
    );
    assert_eq!(code, "PERMISSION_DENIED");
    assert_eq!(msg, "资源不可访问");
    assert_eq!(
        committed_operations(&db, "taskdock_comic_adopt_media_version"),
        0
    );
    let status: String = db
        .with_read(|conn| {
            Ok(conn.query_row(
                "SELECT status FROM comic_media_versions WHERE id = 'm-b'",
                [],
                |row| row.get(0),
            )?)
        })
        .unwrap();
    assert_eq!(status, "candidate", "跨项目 adopt 不得改变素材状态");

    // 列表过滤参数同样不得探测其他项目：B 的镜头/剧集与随机 ID 表现一致。
    let filter_args = |filter_key: &str, value: &str| {
        let mut args = serde_json::Map::new();
        args.insert("project_id".into(), json!(comic_a));
        args.insert(filter_key.to_string(), json!(value));
        Value::Object(args)
    };
    let filter_case =
        |ctx: &ToolCtx, tool: &str, filter_key: &str, foreign: &str, missing: &str| {
            let (foreign_code, foreign_msg) =
                mcp_failure(ctx, tool, filter_args(filter_key, foreign));
            let (missing_code, missing_msg) =
                mcp_failure(ctx, tool, filter_args(filter_key, missing));
            assert_eq!(foreign_code, "PERMISSION_DENIED", "{tool}");
            assert_eq!(foreign_code, missing_code, "{tool} 错误码必须一致");
            assert_eq!(foreign_msg, missing_msg, "{tool} 错误文案必须一致");
            assert!(!foreign_msg.contains("m-b"), "{tool} 不得回显外部资源 ID");
        };
    filter_case(
        &ctx,
        "taskdock_comic_list_media_versions",
        "shot_id",
        "shot-m-b",
        "shot-does-not-exist",
    );
    filter_case(
        &ctx,
        "taskdock_comic_list_shots",
        "episode_id",
        "ep-m-b",
        "ep-does-not-exist",
    );

    // 无项目授权：项目门禁必须先于任何资源读取，真实资源 ID 与随机 ID 表现一致。
    let (unauthorized, _) = agent(&db, "no-project", "project_rw", &["projects.read"], &[]);
    let foreign = novel::get_chapter(&db, &unauthorized, &novel_b, "ch-b").unwrap_err();
    let missing = novel::get_chapter(&db, &unauthorized, &novel_b, "ch-missing").unwrap_err();
    // 项目门禁错误由 `forbidden()` 产生（AppError::Agent / Forbidden 都映射 FORBIDDEN/403）。
    assert_eq!(super::error_code(&foreign), "FORBIDDEN", "{foreign:?}");
    assert_eq!(super::http_status("FORBIDDEN"), 403);
    assert_eq!(
        foreign.user_message(),
        missing.user_message(),
        "未授权项目不得先探测资源归属"
    );
}
