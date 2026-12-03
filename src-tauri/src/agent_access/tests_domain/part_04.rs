//! Phase 1 领域测试分片 04/06。

use super::*;

#[test]
fn comic_detail_reads_are_consistent_across_mcp_cli_rest() {
    let db = memdb();
    let project = seed_project(&db, "ai_comic", "active", "");
    seed_comic_character(&db, &project, "char-a", "林远");
    seed_comic_scene(&db, &project, "scene-a", "篮球场");
    let (principal, token) = agent(
        &db,
        "comic-detail-transports",
        "project_rw",
        &["projects.read"],
        &[&project],
    );
    let ctx = ToolCtx {
        db: db.clone(),
        agent: agent_row(&db, &token),
        emit: collector(),
    };

    let mcp_character = mcp_ok(
        &ctx,
        "taskdock_comic_get_character",
        json!({"project_id": project, "character_id": "char-a"}),
    );
    let cli_character = cli_domain_value(
        &db,
        &principal,
        "comic",
        "character",
        vec![
            "get".into(),
            "--project-id".into(),
            project.clone(),
            "--character-id".into(),
            "char-a".into(),
        ],
        "detail-character",
        None,
    )
    .unwrap();
    assert_eq!(
        mcp_character, cli_character,
        "MCP 与 CLI 必须返回同一角色详情"
    );
    assert_eq!(mcp_character["name"], "林远");

    let mcp_scene = mcp_ok(
        &ctx,
        "taskdock_comic_get_scene",
        json!({"project_id": project, "scene_id": "scene-a"}),
    );
    let cli_scene = cli_domain_value(
        &db,
        &principal,
        "comic",
        "scene",
        vec![
            "get".into(),
            "--project-id".into(),
            project.clone(),
            "--scene-id".into(),
            "scene-a".into(),
        ],
        "detail-scene",
        None,
    )
    .unwrap();
    assert_eq!(mcp_scene, cli_scene, "MCP 与 CLI 必须返回同一场景详情");
    assert_eq!(mcp_scene["name"], "篮球场");

    let rest = DomainRestFixture::start(&db);
    for (resource, id, expected_name) in [
        ("characters", "char-a", "林远"),
        ("scenes", "scene-a", "篮球场"),
    ] {
        let path = format!("/api/v1/projects/{project}/comic/{resource}/{id}");
        let (status, body) = rest.get(&path, &token);
        assert_eq!(status, 200, "{path}: {body}");
        assert_eq!(body["data"]["name"], expected_name, "{path}");
        let expected = if resource == "characters" {
            &mcp_character
        } else {
            &mcp_scene
        };
        assert_eq!(&body["data"], expected, "REST 与 MCP 必须返回同一详情");
    }

    let (status, api) = rest.get("/api/v1/openapi.json", &token);
    assert_eq!(status, 200, "{api}");
    for path in [
        "/api/v1/projects/{id}/comic/episodes/{episodeId}",
        "/api/v1/projects/{id}/comic/episodes/{episodeId}/script",
        "/api/v1/projects/{id}/comic/characters/{characterId}",
        "/api/v1/projects/{id}/comic/scenes/{sceneId}",
    ] {
        assert!(
            api["data"]["paths"][path]["get"].is_object(),
            "OpenAPI 必须登记 {path}"
        );
    }
}

/// 剧集详情与有界剧本分页在 MCP、CLI、REST 三个入口返回同一 DTO。

#[test]
fn comic_episode_detail_and_script_are_consistent_across_mcp_cli_rest() {
    let db = memdb();
    let project = seed_project(&db, "ai_comic", "active", "");
    seed_shot(&db, &project, "shot1");
    db.with_conn(|conn| {
        conn.execute(
            "UPDATE comic_episodes SET script = 'ABCDE中文剧本' WHERE id = 'ep1'",
            [],
        )?;
        Ok(())
    })
    .unwrap();
    let (_, token) = agent(
        &db,
        "comic-episode-detail",
        "project_rw",
        &["projects.read"],
        &[&project],
    );
    let ctx = ToolCtx {
        db: db.clone(),
        agent: agent_row(&db, &token),
        emit: collector(),
    };
    let p = Principal::local(Source::Cli);

    let mcp_detail = mcp_ok(
        &ctx,
        "taskdock_comic_get_episode",
        json!({"project_id": project, "episode_id": "ep1"}),
    );
    assert_eq!(mcp_detail["scriptBytes"], 17);
    assert_eq!(mcp_detail["hasScript"], true);
    assert!(mcp_detail.get("script").is_none(), "详情不得返回剧本正文");

    let mcp_script = mcp_ok(
        &ctx,
        "taskdock_comic_get_episode_script",
        json!({"project_id": project, "episode_id": "ep1", "offset": 0, "limit": 16}),
    );
    assert_eq!(mcp_script["script"], "ABCDE中文剧");
    assert_eq!(mcp_script["returnedBytes"], 14);
    assert_eq!(mcp_script["nextOffset"], 14);

    let cli_detail = cli_domain_value(
        &db,
        &p,
        "comic",
        "episode",
        vec![
            "get".into(),
            "--project-id".into(),
            project.clone(),
            "--episode-id".into(),
            "ep1".into(),
        ],
        "episode-detail",
        None,
    )
    .unwrap();
    assert_eq!(mcp_detail, cli_detail, "MCP 与 CLI 必须返回同一剧集详情");

    let cli_script = cli_domain_value(
        &db,
        &p,
        "comic",
        "episode",
        vec![
            "script".into(),
            "--project-id".into(),
            project.clone(),
            "--episode-id".into(),
            "ep1".into(),
            "--chunk-offset".into(),
            "0".into(),
            "--chunk-bytes".into(),
            "16".into(),
        ],
        "episode-script",
        None,
    )
    .unwrap();
    assert_eq!(mcp_script, cli_script, "MCP 与 CLI 必须返回同一分页");

    let rest = DomainRestFixture::start(&db);
    let (status, body) = rest.get(
        &format!("/api/v1/projects/{project}/comic/episodes/ep1"),
        &token,
    );
    assert_eq!(status, 200, "{body}");
    assert_eq!(body["data"], mcp_detail, "REST 与 MCP 必须返回同一剧集详情");

    let (status, body) = rest.get(
        &format!("/api/v1/projects/{project}/comic/episodes/ep1/script?offset=0&limit=16"),
        &token,
    );
    assert_eq!(status, 200, "{body}");
    assert_eq!(body["data"], mcp_script, "REST 与 MCP 必须返回同一分页");
}

/// 分镜写入在 MCP、CLI、REST 三个入口返回同一 DTO，并推进 revision。

#[test]
fn comic_shot_update_is_consistent_across_mcp_cli_rest() {
    let db = memdb();
    let project = seed_project(&db, "ai_comic", "active", "");
    seed_comic_media(&db, &project, "a");
    let (principal, token) = agent(
        &db,
        "comic-shot-write",
        "project_rw",
        &["projects.read", "projects.write"],
        &[&project],
    );
    let ctx = ToolCtx {
        db: db.clone(),
        agent: agent_row(&db, &token),
        emit: collector(),
    };

    let listed = mcp_ok(
        &ctx,
        "taskdock_comic_list_shots",
        json!({"project_id": project, "episode_id": "ep-a"}),
    );
    assert_eq!(listed["items"][0]["id"], "shot-a");
    assert_eq!(listed["items"][0]["revision"], 0);
    assert!(listed["items"][0].get("assetRefs").is_none());

    let mcp = mcp_ok(
        &ctx,
        "taskdock_comic_update_shot",
        json!({
            "project_id": project,
            "shot_id": "shot-a",
            "description": "MCP 写入镜头",
            "status": "doing",
            "duration_sec": 4.5,
            "expected_revision": 0,
            "requestId": "shot-mcp-1",
        }),
    );
    assert_eq!(mcp["revision"], 1);
    assert_eq!(mcp["shot"]["description"], "MCP 写入镜头");
    assert_eq!(mcp["shot"]["status"], "doing");

    let rest = DomainRestFixture::start(&db);
    let path = format!("/api/v1/projects/{project}/comic/shots/shot-a");
    let (status, body) = rest.put(
        &path,
        &token,
        &json!({"description": "REST 写入镜头", "expected_revision": 1}),
        "shot-rest-1",
    );
    assert_eq!(status, 200, "{body}");
    assert_eq!(body["data"]["revision"], 2);
    assert_eq!(body["data"]["shot"]["description"], "REST 写入镜头");

    let cli_args = vec![
        "update".into(),
        "--project-id".into(),
        project.clone(),
        "--shot-id".into(),
        "shot-a".into(),
        "--description".into(),
        "CLI 写入镜头".into(),
        "--expected-revision".into(),
        "2".into(),
    ];
    let cli = cli_domain_value(
        &db,
        &principal,
        "comic",
        "shot",
        cli_args.clone(),
        "shot-cli-1",
        Some("comic.shot.update"),
    )
    .unwrap();
    assert_eq!(cli["revision"], 3);
    assert_eq!(cli["shot"]["description"], "CLI 写入镜头");
    let replay = cli_domain_value(
        &db,
        &principal,
        "comic",
        "shot",
        cli_args,
        "shot-cli-1",
        Some("comic.shot.update"),
    )
    .unwrap();
    assert_eq!(replay["revision"], 3, "相同 requestId 必须复用提交结果");
    assert_eq!(replay["shot"]["description"], "CLI 写入镜头");

    // 旧 revision 必须冲突，且不覆盖 CLI 写入。
    let stale = mcp_err(
        &ctx,
        "taskdock_comic_update_shot",
        json!({
            "project_id": project,
            "shot_id": "shot-a",
            "description": "旧客户端覆盖",
            "expected_revision": 1,
            "requestId": "shot-stale-1",
        }),
    );
    assert_eq!(stale["error"], "CONFLICT");
    let listed = mcp_ok(
        &ctx,
        "taskdock_comic_list_shots",
        json!({"project_id": project, "episode_id": "ep-a"}),
    );
    assert_eq!(listed["items"][0]["description"], "CLI 写入镜头");

    let (status, api) = rest.get("/api/v1/openapi.json", &token);
    assert_eq!(status, 200, "{api}");
    assert!(
        api["data"]["paths"]["/api/v1/projects/{id}/comic/shots/{shotId}"]["put"].is_object(),
        "OpenAPI 必须登记 PUT 分镜路由"
    );
}

/// 剧本全文替换在 MCP、CLI、REST 三个入口返回同一摘要，推进 revision，
/// 不回显正文；空字符串可清空，旧 revision 必须冲突。

#[test]
fn comic_episode_script_update_is_consistent_across_mcp_cli_rest() {
    let db = memdb();
    let project = seed_project(&db, "ai_comic", "active", "");
    seed_comic_media(&db, &project, "a");
    let (principal, token) = agent(
        &db,
        "comic-script-write",
        "project_rw",
        &["projects.read", "projects.write"],
        &[&project],
    );
    let ctx = ToolCtx {
        db: db.clone(),
        agent: agent_row(&db, &token),
        emit: collector(),
    };

    let before = mcp_ok(
        &ctx,
        "taskdock_comic_get_episode",
        json!({"project_id": project, "episode_id": "ep-a"}),
    );
    assert_eq!(before["revision"], 0);
    assert_eq!(before["scriptBytes"], 0);
    assert_eq!(before["hasScript"], false);

    let mcp_content = "MCP 第一场\n第二场";
    let mcp = mcp_ok(
        &ctx,
        "taskdock_comic_update_episode_script",
        json!({
            "project_id": project,
            "episode_id": "ep-a",
            "content": mcp_content,
            "expected_revision": 0,
            "requestId": "script-mcp-1",
        }),
    );
    assert_eq!(mcp["revision"], 1);
    assert_eq!(mcp["episode"]["scriptBytes"], mcp_content.len() as i64);
    assert_eq!(mcp["episode"]["hasScript"], true);
    assert!(
        mcp["episode"].get("script").is_none(),
        "摘要不得回显剧本正文"
    );

    let rest = DomainRestFixture::start(&db);
    let path = format!("/api/v1/projects/{project}/comic/episodes/ep-a/script");
    let rest_content = "REST 版本";
    let (status, body) = rest.put(
        &path,
        &token,
        &json!({"content": rest_content, "expected_revision": 1}),
        "script-rest-1",
    );
    assert_eq!(status, 200, "{body}");
    assert_eq!(body["data"]["revision"], 2);
    assert_eq!(
        body["data"]["episode"]["scriptBytes"],
        rest_content.len() as i64
    );

    let cli_args = vec![
        "update-script".into(),
        "--project-id".into(),
        project.clone(),
        "--episode-id".into(),
        "ep-a".into(),
        "--content".into(),
        "CLI 版本".into(),
        "--expected-revision".into(),
        "2".into(),
    ];
    let cli = cli_domain_value(
        &db,
        &principal,
        "comic",
        "episode",
        cli_args.clone(),
        "script-cli-1",
        Some("comic.episode.script.update"),
    )
    .unwrap();
    assert_eq!(cli["revision"], 3);
    assert_eq!(cli["episode"]["scriptBytes"], "CLI 版本".len() as i64);
    let replay = cli_domain_value(
        &db,
        &principal,
        "comic",
        "episode",
        cli_args,
        "script-cli-1",
        Some("comic.episode.script.update"),
    )
    .unwrap();
    assert_eq!(replay["revision"], 3, "相同 requestId 必须复用提交结果");

    let stale = mcp_err(
        &ctx,
        "taskdock_comic_update_episode_script",
        json!({
            "project_id": project,
            "episode_id": "ep-a",
            "content": "旧客户端覆盖",
            "expected_revision": 1,
            "requestId": "script-stale-1",
        }),
    );
    assert_eq!(stale["error"], "CONFLICT");

    let script = mcp_ok(
        &ctx,
        "taskdock_comic_get_episode_script",
        json!({"project_id": project, "episode_id": "ep-a"}),
    );
    assert_eq!(script["script"], "CLI 版本");
    assert_eq!(script["totalBytes"], "CLI 版本".len() as i64);

    let cleared = cli_domain_value(
        &db,
        &principal,
        "comic",
        "episode",
        vec![
            "update-script".into(),
            "--project-id".into(),
            project.clone(),
            "--episode-id".into(),
            "ep-a".into(),
            "--content".into(),
            "".into(),
            "--expected-revision".into(),
            "3".into(),
        ],
        "script-clear-1",
        Some("comic.episode.script.update"),
    )
    .unwrap();
    assert_eq!(cleared["revision"], 4);
    assert_eq!(cleared["episode"]["scriptBytes"], 0);
    assert_eq!(cleared["episode"]["hasScript"], false);

    let (status, api) = rest.get("/api/v1/openapi.json", &token);
    assert_eq!(status, 200, "{api}");
    assert!(
        api["data"]["paths"]["/api/v1/projects/{id}/comic/episodes/{episodeId}/script"]["put"]
            .is_object(),
        "OpenAPI 必须登记 PUT 剧本路由"
    );
}

/// 提示词模板列表只返回元信息；版本正文通过独立读取返回，并受 240 KiB 上限。

#[test]
fn comic_prompts_are_readable_across_mcp_cli_rest_and_bounded() {
    let db = memdb();
    let project = seed_project(&db, "ai_comic", "active", "");
    db.with_conn(|conn| {
        conn.execute(
            "INSERT INTO comic_prompt_templates
               (id, project_id, name, category, description, created_at, updated_at)
             VALUES ('pt-1', ?1, '角色提示词', 'character_reference', '角色设定模板',
                     '2026-01-01T00:00:00Z', '2026-01-02T00:00:00Z')",
            [&project],
        )?;
        conn.execute(
            "INSERT INTO comic_prompt_versions
               (id, template_id, version_no, content, variables_json, content_hash,
                change_note, is_default, created_at)
             VALUES ('pv-1', 'pt-1', 1, '角色：{{name}}\n风格：{{style}}',
                     '[\"name\",\"style\"]', 'hash-1', '首版', 1,
                     '2026-01-02T00:00:00Z')",
            [],
        )?;
        conn.execute(
            "INSERT INTO comic_prompt_templates
               (id, project_id, name, category, description, created_at, updated_at)
             VALUES ('pt-big', ?1, '超大提示词', 'other', '',
                     '2026-01-01T00:00:00Z', '2026-01-03T00:00:00Z')",
            [&project],
        )?;
        conn.execute(
            "INSERT INTO comic_prompt_versions
               (id, template_id, version_no, content, variables_json, content_hash,
                change_note, is_default, created_at)
             VALUES ('pv-big', 'pt-big', 1, ?1, '[]', 'hash-big', '', 1,
                     '2026-01-03T00:00:00Z')",
            rusqlite::params!["x".repeat(comic::MAX_AGENT_PROMPT_BYTES + 1)],
        )?;
        Ok(())
    })
    .unwrap();

    let (principal, token) = agent(
        &db,
        "comic-prompt-read",
        "readonly",
        &["projects.read"],
        &[&project],
    );
    let ctx = ToolCtx {
        db: db.clone(),
        agent: agent_row(&db, &token),
        emit: collector(),
    };

    let list = mcp_ok(
        &ctx,
        "taskdock_comic_list_prompts",
        json!({"project_id": project}),
    );
    let items = list["items"].as_array().unwrap();
    assert_eq!(items.len(), 2);
    assert!(items.iter().all(|item| item.get("content").is_none()));
    assert!(items.iter().any(|item| item["id"] == "pt-1"));

    let detail = mcp_ok(
        &ctx,
        "taskdock_comic_get_prompt_version",
        json!({"project_id": project, "prompt_version_id": "pv-1"}),
    );
    assert_eq!(detail["content"], "角色：{{name}}\n风格：{{style}}");
    assert_eq!(detail["variables"], json!(["name", "style"]));
    assert_eq!(detail["templateName"], "角色提示词");

    let oversized = mcp_err(
        &ctx,
        "taskdock_comic_get_prompt_version",
        json!({"project_id": project, "prompt_version_id": "pv-big"}),
    );
    assert_eq!(oversized["error"], "VALIDATION_ERROR");

    let rest = DomainRestFixture::start(&db);
    let (status, body) = rest.get(&format!("/api/v1/projects/{project}/comic/prompts"), &token);
    assert_eq!(status, 200, "{body}");
    assert_eq!(body["data"].as_array().unwrap().len(), 2);
    let (status, body) = rest.get(
        &format!("/api/v1/projects/{project}/comic/prompts/pv-1"),
        &token,
    );
    assert_eq!(status, 200, "{body}");
    assert_eq!(body["data"]["content"], detail["content"]);

    let cli = cli_domain_value(
        &db,
        &principal,
        "comic",
        "prompt",
        vec![
            "get".into(),
            "--project-id".into(),
            project.clone(),
            "--prompt-version-id".into(),
            "pv-1".into(),
        ],
        "",
        Some("comic.prompt.get"),
    )
    .unwrap();
    assert_eq!(cli["content"], detail["content"]);

    let (status, api) = rest.get("/api/v1/openapi.json", &token);
    assert_eq!(status, 200, "{api}");
    assert!(
        api["data"]["paths"]["/api/v1/projects/{id}/comic/prompts/{promptVersionId}"]["get"]
            .is_object(),
        "OpenAPI 必须登记提示词版本读取路由"
    );
}
