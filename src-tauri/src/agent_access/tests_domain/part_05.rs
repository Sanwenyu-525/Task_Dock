//! Phase 1 领域测试分片 05/06。

use super::*;

#[test]
fn comic_skill_snapshots_are_readable_across_mcp_cli_rest_and_bounded() {
    let db = memdb();
    let project = seed_project(&db, "ai_comic", "active", "");
    db.with_conn(|conn| {
        conn.execute(
            "INSERT INTO comic_skill_snapshots
               (id, project_id, source_skill_id, skill_name, declared_version, content_hash,
                content_snapshot, files_manifest_json, files_manifest_hash,
                snapshot_fingerprint, created_at)
             VALUES ('sk-1', ?1, 'skill-a', '漫剧分镜', '1.0', 'sh-1',
                     '# 分镜规则\n保持角色一致', '[{\"path\":\"SKILL.md\",\"isDir\":false},{\"path\":\"refs\",\"isDir\":true}]',
                     'mh-1', 'fp-1', '2026-01-02T00:00:00Z')",
            [&project],
        )?;
        conn.execute(
            "INSERT INTO comic_skill_snapshots
               (id, project_id, source_skill_id, skill_name, declared_version, content_hash,
                content_snapshot, files_manifest_json, files_manifest_hash,
                snapshot_fingerprint, created_at)
             VALUES ('sk-big', ?1, 'skill-big', '超大 Skill', '', 'sh-big',
                     ?2, '[]', 'mh-big', 'fp-big', '2026-01-03T00:00:00Z')",
            rusqlite::params![&project, "x".repeat(comic::MAX_AGENT_SKILL_SNAPSHOT_BYTES + 1)],
        )?;
        Ok(())
    })
    .unwrap();

    let (principal, token) = agent(
        &db,
        "comic-skill-read",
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
        "taskdock_comic_list_skill_snapshots",
        json!({"project_id": project}),
    );
    let items = list["items"].as_array().unwrap();
    assert_eq!(items.len(), 2);
    assert!(items.iter().all(|item| item.get("content").is_none()));
    let first = items.iter().find(|item| item["id"] == "sk-1").unwrap();
    assert_eq!(first["fileCount"], 1);

    let detail = mcp_ok(
        &ctx,
        "taskdock_comic_get_skill_snapshot",
        json!({"project_id": project, "snapshot_id": "sk-1"}),
    );
    assert_eq!(detail["content"], "# 分镜规则\n保持角色一致");
    assert_eq!(
        detail["contentBytes"],
        "# 分镜规则\n保持角色一致".len() as i64
    );
    assert_eq!(detail["snapshotFingerprint"], "fp-1");

    let oversized = mcp_err(
        &ctx,
        "taskdock_comic_get_skill_snapshot",
        json!({"project_id": project, "snapshot_id": "sk-big"}),
    );
    assert_eq!(oversized["error"], "VALIDATION_ERROR");

    let rest = DomainRestFixture::start(&db);
    let (status, body) = rest.get(
        &format!("/api/v1/projects/{project}/comic/skill-snapshots"),
        &token,
    );
    assert_eq!(status, 200, "{body}");
    assert_eq!(body["data"].as_array().unwrap().len(), 2);
    let (status, body) = rest.get(
        &format!("/api/v1/projects/{project}/comic/skill-snapshots/sk-1"),
        &token,
    );
    assert_eq!(status, 200, "{body}");
    assert_eq!(body["data"]["content"], detail["content"]);

    let cli = cli_domain_value(
        &db,
        &principal,
        "comic",
        "skill",
        vec![
            "get".into(),
            "--project-id".into(),
            project.clone(),
            "--snapshot-id".into(),
            "sk-1".into(),
        ],
        "",
        Some("comic.skill.get"),
    )
    .unwrap();
    assert_eq!(cli["content"], detail["content"]);

    let (status, api) = rest.get("/api/v1/openapi.json", &token);
    assert_eq!(status, 200, "{api}");
    assert!(
        api["data"]["paths"]["/api/v1/projects/{id}/comic/skill-snapshots/{snapshotId}"]["get"]
            .is_object(),
        "OpenAPI 必须登记 Skill 快照读取路由"
    );
}

/// 外部生成记录创建必须绑定真实提示词版本与项目；列表只返回摘要，不放大正文。

#[test]
fn comic_generation_runs_are_created_and_read_across_mcp_cli_rest() {
    let db = memdb();
    let project = seed_project(&db, "ai_comic", "active", "");
    seed_shot(&db, &project, "shot1");
    db.with_conn(|conn| {
        conn.execute(
            "INSERT INTO comic_prompt_templates
               (id, project_id, name, category, description, created_at, updated_at)
             VALUES ('tpl-g1', ?1, '生成模板', 'image_generation', '', '2026-01-01', '2026-01-01')",
            [&project],
        )?;
        conn.execute(
            "INSERT INTO comic_prompt_versions
               (id, template_id, version_no, content, variables_json, content_hash,
                change_note, is_default, created_at)
             VALUES ('pv-g1', 'tpl-g1', 1, '模板正文', '[]', 'hash-g1', '', 1, '2026-01-01')",
            [],
        )?;
        Ok(())
    })
    .unwrap();

    let (principal, token) = agent(
        &db,
        "generation",
        "project_rw",
        &["projects.read", "projects.write"],
        &[&project],
    );
    let ctx = ToolCtx {
        db: db.clone(),
        agent: agent_row(&db, &token),
        emit: collector(),
    };
    let base_args = json!({
        "project_id": project,
        "episode_id": "ep1",
        "shot_id": "shot1",
        "prompt_version_id": "pv-g1",
        "rendered_prompt_snapshot": "实际提示词\n保持角色一致",
        "model_provider": "openai",
        "model_name": "gpt-image-1",
        "model_version": "2026-01",
        "seed": "42",
        "external_job_id": "job-g1",
        "note": "P2-6 测试",
        "requestId": "gen-mcp-1",
    });

    let read_only = agent(
        &db,
        "generation-readonly",
        "project_rw",
        &["projects.read"],
        &[&project],
    );
    let read_ctx = ToolCtx {
        db: db.clone(),
        agent: agent_row(&db, &read_only.1),
        emit: collector(),
    };
    let denied = mcp_err(
        &read_ctx,
        "taskdock_comic_create_generation_run",
        base_args.clone(),
    );
    assert_eq!(denied["error"], "AGENT_ERROR");
    assert!(
        denied["message"]
            .as_str()
            .unwrap_or("")
            .contains("projects.write"),
        "{denied}"
    );

    let created = mcp_ok(
        &ctx,
        "taskdock_comic_create_generation_run",
        base_args.clone(),
    );
    assert!(created.get("renderedPromptSnapshot").is_none());
    assert_eq!(
        created["renderedPromptBytes"],
        "实际提示词\n保持角色一致".len() as i64
    );
    let replay = mcp_ok(&ctx, "taskdock_comic_create_generation_run", base_args);
    assert_eq!(
        replay["id"], created["id"],
        "同一 requestId 必须重放同一记录"
    );

    let list = mcp_ok(
        &ctx,
        "taskdock_comic_list_generation_runs",
        json!({"project_id": project, "episode_id": "ep1"}),
    );
    assert_eq!(list["page"]["total"], 1);
    let item = &list["items"][0];
    assert_eq!(item["id"], created["id"]);
    assert!(item.get("renderedPromptSnapshot").is_none());

    let rest = DomainRestFixture::start(&db);
    let (status, body) = rest.post(
        &format!("/api/v1/projects/{project}/comic/generation-runs"),
        &token,
        &json!({
            "episodeId": "ep1",
            "shotId": "shot1",
            "promptVersionId": "pv-g1",
            "renderedPromptSnapshot": "REST 实际提示词",
            "modelProvider": "openai",
            "modelName": "gpt-image-1",
            "modelVersion": "2026-01"
        }),
        "gen-rest-1",
    );
    assert_eq!(status, 201, "{body}");
    assert_eq!(body["data"]["episodeId"], "ep1");
    assert!(body["data"].get("renderedPromptSnapshot").is_none());

    let cli = cli_domain_value(
        &db,
        &principal,
        "comic",
        "generation",
        vec![
            "create".into(),
            "--project-id".into(),
            project.clone(),
            "--episode-id".into(),
            "ep1".into(),
            "--shot-id".into(),
            "shot1".into(),
            "--prompt-version-id".into(),
            "pv-g1".into(),
            "--rendered-prompt".into(),
            "CLI 实际提示词".into(),
            "--model-provider".into(),
            "openai".into(),
            "--model-name".into(),
            "gpt-image-1".into(),
            "--model-version".into(),
            "2026-01".into(),
            "--note".into(),
            "CLI 登记".into(),
        ],
        "gen-cli-1",
        Some("comic.generation.create"),
    )
    .unwrap();
    assert_eq!(cli["note"], "CLI 登记");

    let oversized = "字".repeat(comic::MAX_AGENT_GENERATION_PROMPT_BYTES + 1);
    let input = crate::commands::comic_workspace::ComicGenerationRecordInput {
        project_id: project.clone(),
        episode_id: "ep1".into(),
        shot_id: Some("shot1".into()),
        prompt_version_id: "pv-g1".into(),
        rendered_prompt_snapshot: oversized,
        skill_snapshot_id: None,
        model_provider: "openai".into(),
        model_name: "gpt-image-1".into(),
        model_version: "2026-01".into(),
        parameters_json: None,
        seed: String::new(),
        input_media_ids: None,
        external_job_id: String::new(),
        note: String::new(),
    };
    let err = comic::create_generation_with_guard(
        &db,
        &principal,
        &project,
        input,
        &crate::agent_access::store::NoGuard,
    )
    .unwrap_err();
    assert!(matches!(err, crate::error::AppError::Validation(_)));

    let (status, api) = rest.get("/api/v1/openapi.json", &token);
    assert_eq!(status, 200, "{api}");
    assert!(
        api["data"]["paths"]["/api/v1/projects/{id}/comic/generation-runs"]["post"].is_object(),
        "OpenAPI 必须登记生成记录创建"
    );
}

/// UI 保存分镜必须推进 revision，Agent 才能安全地基于新版本继续写入。

#[test]
fn comic_ui_shot_save_advances_revision_and_agent_writes_on_top() {
    let db = memdb();
    let project = seed_project(&db, "ai_comic", "active", "");
    seed_comic_media(&db, &project, "a");
    crate::commands::comic_workspace::comic_shot_save_impl(
        &db,
        Some("shot-a".into()),
        project.clone(),
        "ep-a".into(),
        None,
        "UI 保存的镜头".into(),
        None,
        None,
        "".into(),
        "".into(),
        "".into(),
        None,
        "todo".into(),
        None,
        "".into(),
        None,
    )
    .unwrap();

    let (_principal, token) = agent(
        &db,
        "comic-shot-ui-revision",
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
    assert_eq!(
        listed["items"][0]["revision"], 1,
        "UI 保存必须推进 revision"
    );
    assert_eq!(listed["items"][0]["description"], "UI 保存的镜头");

    let updated = mcp_ok(
        &ctx,
        "taskdock_comic_update_shot",
        json!({
            "project_id": project,
            "shot_id": "shot-a",
            "description": "Agent 基于 UI 版本继续",
            "expected_revision": 1,
            "requestId": "shot-after-ui-1",
        }),
    );
    assert_eq!(updated["revision"], 2);
    assert_eq!(updated["shot"]["description"], "Agent 基于 UI 版本继续");
}

/// 文件导入：指向项目 B 的资源时，注册 Agent 只能拿到统一错误，
/// 且错误里不能出现 B 的项目 ID / 资源 ID，也不能产生业务写入。

#[test]
fn file_import_hides_foreign_project_and_missing_resource_equally() {
    use std::path::Path;

    let db = memdb();
    let project_a = seed_project(&db, "novel", "active", "");
    let project_b = seed_project(&db, "novel", "active", "");
    seed_chapter_without_volume(&db, &project_a, "ch-a", "A 的正文");
    seed_chapter_without_volume(&db, &project_b, "ch-b", "B 的正文");

    let grant = super::ImportGrant {
        authorization_id: "policy-1".into(),
        capabilities: vec![mcp_perm::Capability::ProjectsWrite],
        project_id: project_a.clone(),
        agent_row_id: None,
        approved_by: "test".into(),
    };
    let doc = |chapter: &str, declared: &str| {
        let raw = json!({
            "schema": "taskdock.import/1",
            "kind": "novel.chapter.content.update",
            "base_revision": 0,
            "project_id": declared,
            "payload": { "chapter_id": chapter, "content": "越权覆盖" },
        })
        .to_string();
        super::sync::parse_external_document(&raw, Path::new("import.json")).unwrap()
    };
    let kind = "novel.chapter.content.update";
    let foreign =
        super::sync::effective_import_project(&db, Some(&grant), kind, &doc("ch-b", &project_a))
            .unwrap_err();
    let missing = super::sync::effective_import_project(
        &db,
        Some(&grant),
        kind,
        &doc("ch-missing", &project_a),
    )
    .unwrap_err();
    let foreign_declared =
        super::sync::effective_import_project(&db, Some(&grant), kind, &doc("ch-b", &project_b))
            .unwrap_err();

    assert_resource_unavailable(&foreign, &project_b);
    assert_eq!(
        foreign.user_message(),
        missing.user_message(),
        "不存在与跨项目必须同一文案"
    );
    assert_eq!(foreign.user_message(), foreign_declared.user_message());
    assert!(!foreign_declared.user_message().contains(&project_b));
    assert_eq!(chapter_content(&db, "ch-b"), "B 的正文", "导入不得产生写入");
}
// ── 开发事项：三入口一致性与并发/权限/校验 ─────────────────────────

#[test]
fn development_item_shared_read_chain_is_consistent_across_mcp_cli_rest() {
    let db = memdb();
    let project = seed_project(&db, "development", "active", "");
    let (principal, token) = agent(
        &db,
        "item-cross",
        "project_rw",
        &["projects.read", "projects.write"],
        &[&project],
    );
    let ctx = development_ctx(&db, &token);

    let created = mcp_ok(
        &ctx,
        "taskdock_development_save_item",
        json!({
            "project_id": project,
            "requestId": "mcp-item-create-1",
            "input": {
                "title": "跨入口事项",
                "stage": "验收",
                "status": "doing",
                "sort_order": 7,
                "metadata_json": "{\"source\":\"mcp\"}"
            }
        }),
    );
    assert_eq!(created["item"]["title"], "跨入口事项");
    assert_eq!(created["item"]["stage"], "验收");
    assert_eq!(created["item"]["status"], "doing");
    assert_eq!(created["item"]["sortOrder"], 7);
    assert_eq!(created["revision"], 1);
    let item_id = created["item"]["id"].as_str().unwrap().to_string();

    let cli = cli_principal(&principal);
    let cli_read = cli_get_item(&db, &cli, &project, &item_id).unwrap();
    assert_eq!(cli_read["id"], item_id);
    assert_eq!(cli_read["title"], "跨入口事项");
    assert_eq!(cli_read["revision"], 1);

    let rest = rest_principal(&principal);
    let rest_read = rest_call(
        &db,
        &rest,
        "GET",
        &["projects", &project, "development", "items", &item_id],
        HashMap::new(),
    )
    .0;
    assert_eq!(rest_read["id"], item_id);
    assert_eq!(rest_read["revision"], 1);

    let (list, page) = rest_call(
        &db,
        &rest,
        "GET",
        &["projects", &project, "development", "items"],
        HashMap::new(),
    );
    assert_eq!(page.unwrap().total, 1);
    assert_eq!(list.as_array().unwrap().len(), 1);
    assert_eq!(list[0]["id"], item_id);

    let mut doing = HashMap::new();
    doing.insert("status".to_string(), "doing".to_string());
    let (filtered, page) = rest_call(
        &db,
        &rest,
        "GET",
        &["projects", &project, "development", "items"],
        doing,
    );
    assert_eq!(page.unwrap().total, 1);
    assert_eq!(filtered[0]["id"], item_id);

    let ops = operations_of(&db, "taskdock_development_save_item");
    assert_eq!(ops.len(), 1);
    assert_eq!(ops[0].0, "development.item");
    assert_eq!(ops[0].1, item_id);
    assert_eq!(ops[0].2, project);
    assert_eq!(ops[0].3, "committed");
}
