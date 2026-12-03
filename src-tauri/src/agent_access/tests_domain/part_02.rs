//! Phase 1 领域测试分片 02/06。

use super::*;

#[test]
fn ui_command_write_advances_revision_without_agent_baseline() {
    let db = memdb();
    let project = seed_project(&db, "novel", "active", "");
    seed_chapter(&db, &project, "ch1", "初始");
    // UI 命令层写入（真实入口）：应同步建立并推进 revision，而不是留下无基线 0。
    crate::commands::project_workspace::novel_chapter_save_content_impl(
        &db,
        "ch1",
        "UI 第一次写入".into(),
    )
    .unwrap();
    let (_, token) = agent(
        &db,
        "ui-revision",
        "project_rw",
        &["projects.read"],
        &[&project],
    );
    let ctx = ToolCtx {
        db: db.clone(),
        agent: agent_row(&db, &token),
        emit: collector(),
    };
    let first = mcp_ok(
        &ctx,
        "taskdock_novel_get_chapter",
        json!({"project_id": project, "chapter_id": "ch1"}),
    );
    assert_eq!(first["revision"], 1, "UI 首次写入必须建立 revision=1");
    assert!(!first["updatedAt"].as_str().unwrap_or("").is_empty());

    crate::commands::project_workspace::novel_chapter_save_content_impl(
        &db,
        "ch1",
        "UI 第二次写入".into(),
    )
    .unwrap();
    let second = mcp_ok(
        &ctx,
        "taskdock_novel_get_chapter",
        json!({"project_id": project, "chapter_id": "ch1"}),
    );
    assert_eq!(second["revision"], 2, "UI 再次写入必须继续推进 revision");
}

#[test]
fn comic_ui_save_advances_revision_and_agent_reads_it() {
    let db = memdb();
    let project = seed_project(&db, "ai_comic", "active", "");
    seed_shot(&db, &project, "shot1");
    seed_media(&db, &project, "m1", "shot.png");
    crate::commands::comic_workspace::comic_media_save_impl(
        &db,
        "m1",
        Some("UI 版本".into()),
        Some("candidate".into()),
        Some("UI 意见".into()),
    )
    .unwrap();
    let (_, token) = agent(
        &db,
        "comic-ui-revision",
        "project_rw",
        &["projects.read", "projects.write"],
        &[&project],
    );
    let ctx = ToolCtx {
        db: db.clone(),
        agent: agent_row(&db, &token),
        emit: collector(),
    };
    let first = mcp_ok(
        &ctx,
        "taskdock_comic_get_media_version",
        json!({"project_id": project, "media_id": "m1"}),
    );
    assert_eq!(first["revision"], 1, "Comic UI 写入必须建立 revision=1");
    crate::commands::comic_workspace::comic_media_save_impl(
        &db,
        "m1",
        Some("UI 版本 2".into()),
        Some("rejected".into()),
        Some("UI 意见 2".into()),
    )
    .unwrap();
    let second = mcp_ok(
        &ctx,
        "taskdock_comic_get_media_version",
        json!({"project_id": project, "media_id": "m1"}),
    );
    assert_eq!(second["revision"], 2, "Comic UI 再次写入必须推进 revision");
    assert_eq!(second["status"], "rejected");
}

#[test]
fn comic_episode_list_hides_script_and_media_list_hides_absolute_paths() {
    let db = memdb();
    let root = std::env::temp_dir().join(format!("taskdock-mcp-path-{}", uuid::Uuid::new_v4()));
    std::fs::create_dir_all(root.join("assets")).unwrap();
    let inside = root.join("assets").join("shot.png");
    std::fs::write(&inside, b"x").unwrap();
    let project = seed_project(&db, "ai_comic", "active", root.to_string_lossy().as_ref());
    seed_shot(&db, &project, "shot1");
    seed_media(&db, &project, "m1", inside.to_string_lossy().as_ref());
    let (_, token) = agent(
        &db,
        "minimal",
        "project_rw",
        &["projects.read", "projects.write"],
        &[&project],
    );
    let ctx = ToolCtx {
        db: db.clone(),
        agent: agent_row(&db, &token),
        emit: collector(),
    };
    let episodes = mcp_ok(
        &ctx,
        "taskdock_comic_list_episodes",
        json!({"project_id": project}),
    );
    let text = episodes.to_string();
    assert!(!text.contains("SECRET SCRIPT"), "剧集列表不得返回完整剧本");
    assert_eq!(episodes["page"]["total"], 1);

    let media = mcp_ok(
        &ctx,
        "taskdock_comic_list_media_versions",
        json!({"project_id": project}),
    );
    let text = media.to_string();
    assert!(
        !text.contains(root.to_string_lossy().as_ref()),
        "不得输出本机绝对目录"
    );
    assert_eq!(media["items"][0]["file"]["relativePath"], "assets/shot.png");
    assert_eq!(media["items"][0]["file"]["fileType"], "png");
    assert_eq!(media["items"][0]["revision"], 0);
    let _ = std::fs::remove_dir_all(root);
}

#[test]
fn mcp_lists_apply_default_and_capped_pagination() {
    let db = memdb();
    let project = seed_project(&db, "novel", "active", "");
    db.with_conn(|conn| {
        for i in 0..60 {
            conn.execute(
                "INSERT INTO novel_chapters
                   (id, project_id, volume_id, title, content, word_count, sort_order, created_at, updated_at)
                 VALUES (?1, ?2, NULL, ?3, '', 0, ?4, '2026-01-01', '2026-01-01')",
                rusqlite::params![format!("ch-{i:02}"), project, format!("第{i:02}章"), i],
            )?;
        }
        Ok(())
    })
    .unwrap();
    let (_, token) = agent(&db, "page", "project_rw", &["projects.read"], &[&project]);
    let ctx = ToolCtx {
        db: db.clone(),
        agent: agent_row(&db, &token),
        emit: collector(),
    };
    let page1 = mcp_ok(
        &ctx,
        "taskdock_novel_list_chapters",
        json!({"project_id": project}),
    );
    assert_eq!(page1["items"].as_array().unwrap().len(), 50);
    assert_eq!(page1["page"]["total"], 60);
    assert_eq!(page1["page"]["has_more"], true);
    assert_eq!(page1["page"]["next_offset"], 50);
    let page2 = mcp_ok(
        &ctx,
        "taskdock_novel_list_chapters",
        json!({"project_id": project, "limit": 50, "offset": 50}),
    );
    assert_eq!(page2["items"].as_array().unwrap().len(), 10);
    assert_eq!(page2["page"]["has_more"], false);
}

#[test]
fn mcp_comic_update_rejects_oversized_metadata_and_adopted_bypass() {
    let db = memdb();
    let project = seed_project(&db, "ai_comic", "active", "");
    seed_shot(&db, &project, "shot1");
    seed_media(&db, &project, "m1", "");
    let (_, token) = agent(
        &db,
        "comic-validate",
        "project_rw",
        &["projects.read", "projects.write"],
        &[&project],
    );
    let ctx = ToolCtx {
        db: db.clone(),
        agent: agent_row(&db, &token),
        emit: collector(),
    };
    let label_241 = "a".repeat(241);
    let err = mcp_err(
        &ctx,
        "taskdock_comic_save_media_version",
        json!({
            "project_id": project,
            "media_id": "m1",
            "version_label": label_241,
            "expected_revision": 0,
            "requestId": "too-long",
        }),
    );
    assert!(err["message"].as_str().unwrap().contains("240"), "{err}");

    let err = mcp_err(
        &ctx,
        "taskdock_comic_save_media_version",
        json!({
            "project_id": project,
            "media_id": "m1",
            "version_label": "v2",
            "status": "adopted",
            "expected_revision": 0,
            "requestId": "adopted-bypass",
        }),
    );
    assert!(
        err["message"].as_str().unwrap().contains("candidate"),
        "{err}"
    );

    let ok = mcp_ok(
        &ctx,
        "taskdock_comic_save_media_version",
        json!({
            "project_id": project,
            "media_id": "m1",
            "version_label": "v2",
            "status": "candidate",
            "review_note": "候选",
            "expected_revision": 0,
            "requestId": "candidate-ok",
        }),
    );
    assert_eq!(ok["media"]["status"], "candidate");
    assert_eq!(ok["revision"], 1);
}

#[test]
fn mcp_comic_adopt_advances_old_and_new_versions() {
    let db = memdb();
    let project = seed_project(&db, "ai_comic", "active", "");
    seed_shot(&db, &project, "shot1");
    seed_media(&db, &project, "m1", "");
    seed_media(&db, &project, "m2", "");
    let (_, token) = agent(
        &db,
        "adopt",
        "project_rw",
        &["projects.read", "projects.write"],
        &[&project],
    );
    let ctx = ToolCtx {
        db: db.clone(),
        agent: agent_row(&db, &token),
        emit: collector(),
    };
    mcp_ok(
        &ctx,
        "taskdock_comic_adopt_media_version",
        json!({"project_id": project, "media_id": "m1", "expected_revision": 0, "requestId": "adopt-1"}),
    );
    let m2 = mcp_ok(
        &ctx,
        "taskdock_comic_adopt_media_version",
        json!({"project_id": project, "media_id": "m2", "expected_revision": 0, "requestId": "adopt-2"}),
    );
    assert_eq!(m2["media"]["status"], "adopted");
    assert_eq!(m2["revision"], 1);
    let list = mcp_ok(
        &ctx,
        "taskdock_comic_list_media_versions",
        json!({"project_id": project, "shot_id": "shot1"}),
    );
    let items = list["items"].as_array().unwrap();
    let m1 = items.iter().find(|m| m["id"] == "m1").unwrap();
    assert_eq!(m1["status"], "candidate");
    assert_eq!(
        m1["revision"], 2,
        "被替换版本 revision 也必须推进（adopt 1 → 被替换 2）"
    );
    assert_eq!(items.iter().filter(|m| m["status"] == "adopted").count(), 1);
}

// ── 五领域续作：真实 MCP、loopback REST 与 CLI 参数映射 ─────────────

#[test]
fn deeper_resource_writes_share_cli_rest_mcp_versions_and_project_scope() {
    let db = memdb();
    let root = std::env::temp_dir().join(format!("taskdock-game-agent-{}", uuid::Uuid::new_v4()));
    std::fs::create_dir(&root).unwrap();
    let game = seed_project(&db, "game", "active", root.to_str().unwrap());
    let general = seed_project(&db, "general", "active", "");
    let other = seed_project(&db, "general", "active", "");
    let (principal, token) = agent(
        &db,
        "deeper-resources",
        "project_rw",
        &["projects.read", "projects.write"],
        &[&game, &general, &other],
    );
    let ctx = ToolCtx {
        db: db.clone(),
        agent: agent_row(&db, &token),
        emit: collector(),
    };
    let rest = DomainRestFixture::start(&db);

    let asset = mcp_ok(
        &ctx,
        "taskdock_game_save_asset",
        json!({
            "project_id": game, "requestId": "asset-register",
            "input": { "kind":"model", "name":"树", "relative_path":"assets/tree.glb" }
        }),
    );
    assert_eq!(asset["revision"], 1);
    assert_eq!(asset["relativePath"], "assets/tree.glb");
    let assets_path = format!("/api/v1/projects/{game}/game/assets");
    let asset_edit = json!({
        "id": asset["id"], "kind": "model", "name":"松树",
        "relative_path": "assets/tree.glb", "expected_revision": 1,
    });
    let (status, edited) = rest.post(&assets_path, &token, &asset_edit, "asset-edit");
    assert_eq!(status, 201, "{edited}");
    assert_eq!(edited["data"]["revision"], 2);
    let (status, replay) = rest.post(&assets_path, &token, &asset_edit, "asset-edit");
    assert_eq!(status, 201);
    assert_eq!(replay["data"], edited["data"]);
    assert_eq!(operations_of(&db, "game.asset.save").len(), 1);
    let (status, _) = rest.post(&assets_path, &token, &asset_edit, "asset-edit-stale");
    assert_eq!(status, 409);
    let rows = cli_domain_value(
        &db,
        &principal,
        "game",
        "asset",
        vec!["list".into(), "--project-id".into(), game.clone()],
        "asset-list",
        None,
    )
    .unwrap();
    assert_eq!(rows[0]["name"], "松树");
    assert_eq!(rows[0]["revision"], 2);
    assert!(!rows.to_string().contains(root.to_str().unwrap()));

    let material_path = format!("/api/v1/projects/{general}/general/materials");
    let input = json!({ "title":"需求说明", "url":"https://example.invalid/private-target", "note":"旧备注" });
    let (status, posted) = rest.post(&material_path, &token, &input, "material-register");
    assert_eq!(status, 201, "{posted}");
    let material = &posted["data"];
    assert_eq!(material["revision"], 1);
    assert!(!material.to_string().contains("private-target"));
    let id = material["id"].as_str().unwrap();
    let edit = json!({ "id": id, "title":"更新说明", "expected_revision": 1 });
    let cli_args = vec![
        "save".into(),
        "--project-id".into(),
        general.clone(),
        "--payload".into(),
        edit.to_string(),
    ];
    let edited = cli_domain_value(
        &db,
        &principal,
        "general",
        "material",
        cli_args.clone(),
        "material-edit",
        Some("general.material.save"),
    )
    .unwrap();
    assert_eq!(edited["revision"], 2);
    assert_eq!(edited["note"], "旧备注");
    let replay = cli_domain_value(
        &db,
        &principal,
        "general",
        "material",
        cli_args,
        "material-edit",
        Some("general.material.save"),
    )
    .unwrap();
    assert_eq!(replay, edited);
    assert_eq!(
        operations_of(&db, "general.material.save").len(),
        2,
        "REST 和 CLI 各提交一次"
    );
    let read = mcp_ok(
        &ctx,
        "taskdock_general_get_material",
        json!({"project_id": general, "material_id": id}),
    );
    assert_eq!(read, edited);
    let (status, read) = rest.get(&format!("{material_path}/{id}"), &token);
    assert_eq!(status, 200);
    assert_eq!(read["data"], edited);
    let (status, _) = rest.get(
        &format!("/api/v1/projects/{other}/general/materials/{id}"),
        &token,
    );
    assert_eq!(status, 403);

    let statuses = std::thread::scope(|scope| {
        let writers =
            [("writer-a", "同时修改甲"), ("writer-b", "同时修改乙")].map(|(key, title)| {
                let rest = &rest;
                let path = &material_path;
                let token = &token;
                scope.spawn(move || {
                    let input = json!({ "id": id, "expected_revision": 2, "title": title });
                    rest.post(path, token, &input, key).0
                })
            });
        writers.map(|handle| handle.join().unwrap())
    });
    let mut statuses = statuses;
    statuses.sort_unstable();
    assert_eq!(statuses, [201, 409]);
    let (status, read) = rest.get(&format!("{material_path}/{id}"), &token);
    assert_eq!(status, 200);
    assert_eq!(read["data"]["revision"], 3);
    assert!(matches!(
        read["data"]["title"].as_str(),
        Some("同时修改甲" | "同时修改乙")
    ));
    std::fs::remove_dir(root).unwrap();
}

#[test]
fn game_engine_confirmation_round_trips_and_recovers_committed_rest_write() {
    let db = memdb();
    let project = seed_project(&db, "game", "active", "");
    let other = seed_project(&db, "game", "active", "");
    let (principal, token) = agent(
        &db,
        "engine-confirmation",
        "project_rw",
        &["projects.read", "projects.write"],
        &[&project, &other],
    );
    let ctx = ToolCtx {
        db: db.clone(),
        agent: agent_row(&db, &token),
        emit: collector(),
    };
    let rest = DomainRestFixture::start(&db);
    let path = format!("/api/v1/projects/{project}/game/facts");
    assert_eq!(rest.get(&path, &token).1["data"], Value::Null);
    let create = json!({
        "project_id": project, "requestId": "engine-create",
        "input": {"engine":"godot", "engine_version":"4.5"}
    });
    let first = mcp_ok(&ctx, "taskdock_game_confirm_facts", create.clone());
    assert_eq!(first["revision"], 1);
    assert_eq!(first["detectionMethod"], "manual");
    assert_eq!(
        mcp_ok(&ctx, "taskdock_game_confirm_facts", create.clone()),
        first
    );
    assert!(first.get("evidence").is_none());

    let id = first["id"].as_str().unwrap();
    let cli_payload = json!({"id":id,"engine":"custom","expected_revision":1});
    let cli_args = vec![
        "confirm".into(),
        "--project-id".into(),
        project.clone(),
        "--payload".into(),
        cli_payload.to_string(),
    ];
    let edited = cli_domain_value(
        &db,
        &principal,
        "game",
        "facts",
        cli_args.clone(),
        "engine-cli",
        Some("game.facts.confirm"),
    )
    .unwrap();
    assert_eq!(edited["revision"], 2);
    assert_eq!(edited["engineVersion"], "");

    let update = json!({"id":id,"engine":"unreal","engine_version":"5.7","expected_revision":2});
    let key = "engine-rest";
    let (status, saved) = rest.post(&path, &token, &update, key);
    assert_eq!(status, 201, "{saved}");
    assert_eq!(saved["data"]["id"], id);
    assert_eq!(saved["data"]["revision"], 3);
    db.with_conn(|conn| {
        let changed = conn.execute(
            "UPDATE agent_request_cache SET state='committed', response_json=''
             WHERE idempotency_key=?1 AND operation_kind='game.facts'",
            [key],
        )?;
        assert_eq!(changed, 1, "确认应保存可恢复的业务资源指针");
        Ok(())
    })
    .unwrap();
    let row_id = principal.agent_row_id.as_deref().unwrap();
    mcp_perm::revoke(&db, row_id, "projects.read", "").unwrap();
    assert_eq!(rest.get(&path, &token).0, 403);
    let (status, recovered) = rest.post(&path, &token, &update, key);
    assert_eq!(status, 201, "{recovered}");
    assert_eq!(recovered["data"], saved["data"]);
    assert_eq!(recovered["meta"]["replayed"], true);
    mcp_perm::grant(&db, row_id, "projects.read", "").unwrap();
    assert_eq!(rest.get(&path, &token).1["data"], saved["data"]);
    assert_eq!(
        operations_of(&db, "game.facts.confirm").len(),
        2,
        "CLI 和 REST 各提交一次"
    );

    let (status, _) = rest.post(&path, &token, &update, "engine-stale");
    assert_eq!(status, 409);
    let other_path = format!("/api/v1/projects/{other}/game/facts");
    let (status, _) = rest.post(&other_path, &token, &update, "engine-wrong-project");
    assert_eq!(status, 403, "持有两个项目的授权也不能移用资源 ID");
    assert_eq!(rest.get(&other_path, &token).1["data"], Value::Null);
    let start = std::sync::Barrier::new(2);
    let mut results = std::thread::scope(|scope| {
        let writers = ["godot", "unity"].map(|engine| {
            let (rest, path, token, start) = (&rest, &other_path, &token, &start);
            scope.spawn(move || {
                start.wait();
                rest.post(path, token, &json!({"engine":engine}), engine).0
            })
        });
        writers.map(|writer| writer.join().unwrap())
    });
    results.sort_unstable();
    assert_eq!(results, [201, 400], "两个首次确认只允许提交一个");
    assert_eq!(rest.get(&other_path, &token).1["data"]["revision"], 1);

    let (status, api) = rest.get("/api/v1/openapi.json", &token);
    assert_eq!(status, 200);
    let route = &api["data"]["paths"]["/api/v1/projects/{id}/game/facts"];
    assert!(route["get"].is_object() && route["post"].is_object());

    mcp_auth::revoke_project(&db, principal.agent_row_id.as_deref().unwrap(), &project).unwrap();
    mcp_permission_denied(&ctx, "taskdock_game_confirm_facts", create);
    let denied = cli_domain_value(
        &db,
        &principal,
        "game",
        "facts",
        cli_args,
        "engine-cli",
        Some("game.facts.confirm"),
    )
    .unwrap_err();
    assert_eq!(super::error_code(&denied), "FORBIDDEN");
    assert_eq!(rest.post(&path, &token, &update, key).0, 403);
}

#[test]
fn development_build_trace_reads_only_linked_repo_records_without_exposing_paths() {
    let db = memdb();
    let root = std::env::temp_dir().join(format!("taskdock-build-trace-{}", uuid::Uuid::new_v4()));
    let build = "b01-desktop-r1";
    for (repo, status) in [("repo-a", "succeeded"), ("repo-b", "failed")] {
        let dir = root
            .join(repo)
            .join("tmp")
            .join("integration")
            .join("builds")
            .join(build);
        std::fs::create_dir_all(&dir).unwrap();
        std::fs::write(
            dir.join("build.json"),
            json!({
                "id": build,
                "status": status,
                "platform": "desktop",
                "commit": "a".repeat(40),
                "exitCode": 0,
                "finishedAt": "2026-11-25T10:00:00Z",
                "dirty": false,
                "tasks": ["private-ledger-task"],
                "logPath": "D:/private-log",
                "artifacts": [{"path": "D:/private-artifact", "name":"secret-artifact-name"}],
            })
            .to_string(),
        )
        .unwrap();
    }
    let project = seed_project(&db, "development", "active", "");
    db.with_transaction(|conn| {
        for (repository, task) in [("repo-a", "own-task"), ("repo-b", "untouchable-task")] {
            let path = root.join(repository);
            conn.execute(
                "INSERT INTO dev_projects (id, name, root_path, created_at, updated_at)
                 VALUES (?1, ?1, ?2, '2026-11-25', '2026-11-25')",
                rusqlite::params![repository, path.to_str().unwrap()],
            )?;
            conn.execute(
                "INSERT INTO tasks (id, title, created_at, updated_at)
                 VALUES (?1, ?1, '2026-11-25', '2026-11-25')", [task],
            )?;
            conn.execute(
                "INSERT INTO workspace_task_links (project_id, task_id, created_at)
                 VALUES (?1, ?2, '2026-11-25')", rusqlite::params![project, task],
            )?;
            conn.execute(
                "INSERT INTO dws_task_links (id, project_id, dev_project_id, task_id, build_id, created_at, updated_at)
                 VALUES (?1, ?2, ?1, ?3, ?4, '2026-11-25', '2026-11-25')",
                rusqlite::params![repository, project, task, build],
            )?;
        }
        conn.execute(
            "INSERT INTO dws_task_links (id, project_id, dev_project_id, task_id, build_id, created_at, updated_at)
             VALUES ('unsafe', ?1, 'repo-a', 'own-task', '../private-escalation', '2026-11-25', '2026-11-25')",
            [&project],
        )?;
        Ok(())
    }).unwrap();
    let (principal, token) = agent(
        &db,
        "trace-boundary",
        "project_rw",
        &["projects.read"],
        &[&project],
    );
    mcp_perm::grant(
        &db,
        principal.agent_row_id.as_deref().unwrap(),
        "tasks.read",
        "own-task",
    )
    .unwrap();
    let ctx = ToolCtx {
        db: db.clone(),
        agent: agent_row(&db, &token),
        emit: collector(),
    };
    let response = mcp_ok(
        &ctx,
        "taskdock_development_list_build_trace",
        json!({"project_id": project, "task_id":"own-task", "limit":1}),
    );
    assert_eq!(response["page"]["total"], 2);
    assert_eq!(response["items"][0]["record"]["status"], "succeeded");
    assert_eq!(response["items"][0]["record"]["artifactCount"], 1);
    let text = response.to_string();
    for excluded in [
        "private-log",
        "private-artifact",
        "secret-artifact-name",
        "private-ledger-task",
        "verdict",
    ] {
        assert!(!text.contains(excluded), "{excluded}");
    }
    let rest = DomainRestFixture::start(&db);
    let (status, data) = rest.get(
        &format!("/api/v1/projects/{project}/development/build-trace?task_id=own-task&offset=1"),
        &token,
    );
    assert_eq!(status, 200, "{data}");
    assert!(data["data"][0]["buildId"].is_null());
    assert!(data["data"][0]["record"].is_null());
    let (status, _) = rest.get(
        &format!("/api/v1/projects/{project}/development/build-trace?task_id=untouchable-task"),
        &token,
    );
    assert_eq!(status, 403);
    let local = Principal::local(Source::Cli);
    let args = vec![
        "list".into(),
        "--project-id".into(),
        project.clone(),
        "--task-id".into(),
        "untouchable-task".into(),
    ];
    assert_eq!(
        cli_domain_value(
            &db,
            &local,
            "development",
            "build-trace",
            args.clone(),
            "trace-other-repo",
            None
        )
        .unwrap()[0]["record"]["status"],
        "failed"
    );
    let file = root
        .join("repo-b/tmp/integration/builds")
        .join(build)
        .join("build.json");
    for invalid in [
        json!({"id":"other-build","status":"succeeded"}).to_string(),
        json!({"id":build,"status":"succeeded","private":"x".repeat(512 * 1024)}).to_string(),
    ] {
        std::fs::write(&file, invalid).unwrap();
        assert!(cli_domain_value(
            &db,
            &local,
            "development",
            "build-trace",
            args.clone(),
            "trace-invalid-record",
            None
        )
        .unwrap()[0]["record"]
            .is_null());
    }
    let web_build = "b02-web-r1";
    let web_dir = root.join("repo-b/tmp/integration/builds").join(web_build);
    std::fs::create_dir(&web_dir).unwrap();
    std::fs::write(
        web_dir.join("build.json"),
        json!({"id":web_build,"status":"interrupted","platform":"web"}).to_string(),
    )
    .unwrap();
    db.with_conn(|conn| {
        conn.execute(
            "UPDATE dws_task_links SET build_id=?1 WHERE id='repo-b'",
            [web_build],
        )?;
        Ok(())
    })
    .unwrap();
    let web = cli_domain_value(
        &db,
        &local,
        "development",
        "build-trace",
        args,
        "trace-web",
        None,
    )
    .unwrap();
    assert_eq!(web[0]["record"]["status"], "interrupted");
    assert_eq!(web[0]["record"]["platform"], "web");
    std::fs::remove_dir_all(root).unwrap();
}
