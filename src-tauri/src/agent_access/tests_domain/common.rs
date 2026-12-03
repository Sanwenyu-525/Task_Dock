//! Phase 1 领域测试共享夹具。

use super::*;

pub(crate) fn memdb() -> Arc<Db> {
    Arc::new(Db::open_in_memory().unwrap())
}

pub(crate) fn seed_project(db: &Db, kind: &str, status: &str, root: &str) -> String {
    // 生产项目 ID 是 UUID；测试 ID 也不能把 kind 编进去，否则「错误信息泄露类型」
    // 的断言会被测试自身制造的字面量污染。
    let id = format!("p-{}", uuid::Uuid::new_v4());
    db.with_conn(|conn| {
        conn.execute(
            "INSERT INTO workspace_projects
               (id,name,kind,status,root_path,dev_project_id,note,created_at,updated_at)
             VALUES (?1,'领域测试项目',?2,?3,?4,NULL,'','2026-01-01','2026-01-01')",
            rusqlite::params![id, kind, status, root],
        )?;
        Ok(())
    })
    .unwrap();
    id
}

pub(crate) fn seed_chapter(db: &Db, project: &str, id: &str, content: &str) {
    db.with_conn(|conn| {
        conn.execute(
            "INSERT INTO novel_volumes
               (id, project_id, title, sort_order, created_at, updated_at)
             VALUES ('v1', ?1, '第一卷', 0, '2026-01-01', '2026-01-01')",
            [project],
        )
        .ok();
        conn.execute(
            "INSERT INTO novel_chapters
               (id, project_id, volume_id, title, content, word_count, sort_order, created_at, updated_at)
             VALUES (?1, ?2, 'v1', '第01章', ?3, 0, 0, '2026-01-01T00:00:00Z', '2026-01-01T00:00:00Z')",
            rusqlite::params![id, project, content],
        )?;
        Ok(())
    })
    .unwrap();
}

pub(crate) fn seed_shot(db: &Db, project: &str, id: &str) {
    db.with_conn(|conn| {
        conn.execute(
            "INSERT INTO comic_episodes
               (id, project_id, episode_no, title, synopsis, script, status, progress,
                character_ids_json, sort_order, created_at, updated_at)
             VALUES ('ep1', ?1, 1, '第1集', '梗概', 'SECRET SCRIPT', 'draft', 0, '[]', 0,
                '2026-01-01','2026-01-01')",
            [project],
        )?;
        conn.execute(
            "INSERT INTO comic_shots
               (id, project_id, episode_id, shot_no, description, character_ids_json,
                scene_id, dialogue, shot_size, camera_move, duration_sec, status,
                asset_refs_json, note, sort_order, created_at, updated_at)
             VALUES (?1, ?2, 'ep1', 1, '镜头', '[]', NULL, '', '', '', 0, 'todo',
                '[]', '', 0, '2026-01-01', '2026-01-01')",
            rusqlite::params![id, project],
        )?;
        Ok(())
    })
    .unwrap();
}

pub(crate) fn seed_media(db: &Db, project: &str, media: &str, path: &str) {
    db.with_conn(|conn| {
        conn.execute(
            "INSERT INTO comic_media_versions
               (id, project_id, shot_id, character_id, scene_id, file_path, media_kind,
                version_label, status, review_note, source, created_at, updated_at)
             VALUES (?1, ?2, 'shot1', NULL, NULL, ?3, 'image', 'v1', 'candidate', '',
                'imported', '2026-01-01T00:00:00Z', '2026-01-01T00:00:00Z')",
            rusqlite::params![media, project, path],
        )?;
        Ok(())
    })
    .unwrap();
}

/// 创建真实 RegisteredAgent；`caps` 为全局能力，`projects` 为显式项目授权。

pub(crate) fn agent(
    db: &Db,
    suffix: &str,
    scope: &str,
    caps: &[&str],
    projects: &[&str],
) -> (Principal, String) {
    let created = mcp_auth::create_agent(db, &format!("domain-{suffix}"), "领域测试 Agent")
        .expect("创建 Agent");
    mcp_auth::set_agent_scope(db, &created.info.id, scope).expect("设置 scope");
    for cap in caps {
        mcp_perm::grant(db, &created.info.id, cap, "").expect("授予能力");
    }
    for project in projects {
        mcp_auth::grant_project(db, &created.info.id, project).expect("授予项目");
    }
    let principal = Principal::agent(
        created.info.id.clone(),
        created.info.agent_id.clone(),
        Source::Mcp,
    );
    (principal, created.token)
}

pub(crate) fn agent_row(db: &Db, token: &str) -> crate::mcp::auth::McpAgentRow {
    db.with_conn(|conn| mcp_auth::find_agent_by_token(conn, token))
        .unwrap()
        .unwrap()
}

pub(crate) fn collector() -> crate::mcp::ChangeEmitter {
    Arc::new(|_| {})
}

pub(crate) fn call_mcp(ctx: &ToolCtx, name: &str, args: Value) -> Value {
    run_tool_call(ctx, name, &args).unwrap_or_else(|e| panic!("{name} RPC 失败: {e:?}"))
}

pub(crate) fn mcp_ok(ctx: &ToolCtx, name: &str, args: Value) -> Value {
    let result = call_mcp(ctx, name, args);
    assert_eq!(result["isError"], false, "{name}: {result}");
    serde_json::from_str(result["content"][0]["text"].as_str().unwrap()).unwrap()
}

pub(crate) fn mcp_err(ctx: &ToolCtx, name: &str, args: Value) -> Value {
    let result = call_mcp(ctx, name, args);
    assert_eq!(result["isError"], true, "{name}: {result}");
    serde_json::from_str(result["content"][0]["text"].as_str().unwrap()).unwrap()
}

pub(crate) fn operations_of(
    db: &Db,
    action: &str,
) -> Vec<(String, String, String, String, Option<i64>)> {
    db.with_read(|conn| {
        let mut stmt = conn.prepare(
            "SELECT resource_kind, resource_id, project_id, status, revision
             FROM agent_operations WHERE action = ?1 ORDER BY started_at, id",
        )?;
        let rows = stmt.query_map([action], |r| {
            Ok((
                r.get(0)?,
                r.get(1)?,
                r.get(2)?,
                r.get(3)?,
                r.get::<_, Option<i64>>(4)?,
            ))
        })?;
        let mut out = Vec::new();
        for row in rows {
            out.push(row?);
        }
        Ok(out)
    })
    .unwrap()
}

// ── Manifest 授权 ────────────────────────────────────────────────

pub(crate) struct DomainRestFixture {
    port: u16,
    _serial: std::sync::MutexGuard<'static, ()>,
}

impl DomainRestFixture {
    pub(crate) fn start(db: &Arc<Db>) -> Self {
        // 与既有 REST 生命周期测试使用同一把锁，避免进程级 runtime 互相覆盖。
        let serial = super::tests_v82_rest::serial();
        let _ = super::rest::stop();
        Self {
            port: super::tests_v82_rest::start_rest(db),
            _serial: serial,
        }
    }

    pub(crate) fn post(&self, path: &str, token: &str, input: &Value, key: &str) -> (u16, Value) {
        let body = serde_json::to_vec(input).unwrap();
        let (status, _, text) =
            super::tests_v82_rest::post(self.port, path, token, &body, Some(key));
        (status, serde_json::from_str(&text).unwrap())
    }

    pub(crate) fn put(&self, path: &str, token: &str, input: &Value, key: &str) -> (u16, Value) {
        let body = serde_json::to_vec(input).unwrap();
        let (status, _, text) =
            super::tests_v82_rest::put(self.port, path, token, &body, Some(key));
        (status, serde_json::from_str(&text).unwrap())
    }

    pub(crate) fn get(&self, path: &str, token: &str) -> (u16, Value) {
        let (status, _, text) = super::tests_v82_rest::get(self.port, path, Some(token), &[]);
        (status, serde_json::from_str(&text).unwrap())
    }
}

impl Drop for DomainRestFixture {
    fn drop(&mut self) {
        let _ = super::rest::stop();
    }
}

pub(crate) fn mcp_permission_denied(ctx: &ToolCtx, tool: &str, args: Value) {
    match run_tool_call(ctx, tool, &args) {
        Err(err) => assert_eq!(err.code, crate::mcp::protocol::ERR_FORBIDDEN, "{err:?}"),
        Ok(value) => {
            assert_eq!(value["isError"], true, "{value}");
            let error: Value =
                serde_json::from_str(value["content"][0]["text"].as_str().unwrap()).unwrap();
            assert_eq!(error["error"], "PERMISSION_DENIED", "{error}");
        }
    }
}

/// CLI 的业务映射与实际外层 OperationGuard；不启动另一个 CLI 进程。
#[allow(clippy::too_many_arguments)]

pub(crate) fn cli_domain_value(
    db: &Db,
    principal: &Principal,
    group: &str,
    sub: &str,
    args: Vec<String>,
    request_id: &str,
    write: Option<&str>,
) -> crate::error::AppResult<Value> {
    let mut cli_principal = principal.clone();
    cli_principal.source = Source::Cli;
    let mut args = args;
    let operation = write
        .filter(|_| cli_principal.identity != super::Identity::RegisteredAgent)
        .map(|id| {
            let def = registry::find_operation(id).unwrap();
            let project = args
                .windows(2)
                .find(|pair| pair[0] == "--project-id")
                .map(|pair| pair[1].as_str())
                .unwrap_or("");
            super::operations::try_start(
                db,
                &cli_principal,
                &super::operations::OperationInput {
                    action: def.id,
                    resource_kind: def.resource_kind,
                    resource_id: "",
                    project_id: project,
                    request_id,
                    detail: "",
                },
            )
            .expect("CLI 写入创建唯一操作")
        });
    let guard = super::operations::OperationGuard::new(
        operation
            .as_ref()
            .map(|op| op.id.clone())
            .unwrap_or_default(),
    );
    let result = super::domain_cli::execute(
        db,
        &cli_principal,
        group,
        sub,
        &mut args,
        request_id,
        None,
        None,
        &guard,
    );
    match result {
        Ok((value, _page)) => {
            assert!(args.is_empty(), "CLI 参数必须全部消费: {args:?}");
            if let Some(operation) = operation {
                let def = registry::find_operation(write.unwrap()).unwrap();
                super::operations::complete(
                    db,
                    &operation.id,
                    &super::operations::OperationResult::from_value(def.resource_kind, &value),
                )?;
            }
            Ok(value)
        }
        Err(err) => {
            if let Some(operation) = operation {
                super::operations::fail(db, &operation.id, &err)?;
            }
            Err(err)
        }
    }
}

pub(crate) fn assert_resource_unavailable(err: &crate::error::AppError, foreign_project: &str) {
    let code = super::error_code(err);
    assert_eq!(code, "FORBIDDEN", "{err:?}");
    assert_eq!(super::http_status(code), 403, "{err:?}");
    assert_eq!(err.user_message(), "资源不可访问", "错误文案必须统一");
    assert!(
        !format!("{err:?}").contains(foreign_project),
        "错误不得含外部项目 ID: {err:?}"
    );
}

/// MCP 失败载荷 `(error_code, message)`：兼容 RPC 错误与 isError 结果。

pub(crate) fn mcp_failure(ctx: &ToolCtx, tool: &str, args: Value) -> (String, String) {
    match run_tool_call(ctx, tool, &args) {
        Err(err) => {
            assert_eq!(
                err.code,
                crate::mcp::protocol::ERR_FORBIDDEN,
                "{tool}: {err:?}"
            );
            ("PERMISSION_DENIED".to_string(), err.message)
        }
        Ok(value) => {
            assert_eq!(value["isError"], true, "{tool}: {value}");
            let error: Value =
                serde_json::from_str(value["content"][0]["text"].as_str().unwrap()).unwrap();
            (
                error["error"].as_str().unwrap_or_default().to_string(),
                error["message"].as_str().unwrap_or_default().to_string(),
            )
        }
    }
}

pub(crate) fn seed_chapter_without_volume(db: &Db, project: &str, id: &str, content: &str) {
    db.with_conn(|conn| {
        conn.execute(
            "INSERT INTO novel_chapters
               (id, project_id, volume_id, title, content, word_count, sort_order,
                created_at, updated_at)
             VALUES (?1, ?2, NULL, '第01章', ?3, 0, 0,
                '2026-01-01T00:00:00Z', '2026-01-01T00:00:00Z')",
            rusqlite::params![id, project, content],
        )?;
        Ok(())
    })
    .unwrap();
}

pub(crate) fn seed_comic_media(db: &Db, project: &str, media: &str) {
    db.with_conn(|conn| {
        conn.execute(
            "INSERT INTO comic_episodes
               (id, project_id, episode_no, title, synopsis, script, status, progress,
                character_ids_json, sort_order, created_at, updated_at)
             VALUES (?1, ?2, 1, '第1集', '', '', 'draft', 0, '[]', 0,
                '2026-01-01T00:00:00Z', '2026-01-01T00:00:00Z')",
            rusqlite::params![format!("ep-{media}"), project],
        )?;
        conn.execute(
            "INSERT INTO comic_shots
               (id, project_id, episode_id, shot_no, description, character_ids_json,
                scene_id, dialogue, shot_size, camera_move, duration_sec, status,
                asset_refs_json, note, sort_order, created_at, updated_at)
             VALUES (?1, ?2, ?3, 1, '镜头', '[]', NULL, '', '', '', 0, 'todo',
                '[]', '', 0, '2026-01-01', '2026-01-01')",
            rusqlite::params![format!("shot-{media}"), project, format!("ep-{media}")],
        )?;
        conn.execute(
            "INSERT INTO comic_media_versions
               (id, project_id, shot_id, character_id, scene_id, file_path, media_kind,
                version_label, status, review_note, source, created_at, updated_at)
             VALUES (?1, ?2, ?3, NULL, NULL, '', 'image', 'v1', 'candidate', '',
                'imported', '2026-01-01T00:00:00Z', '2026-01-01T00:00:00Z')",
            rusqlite::params![media, project, format!("shot-{media}")],
        )?;
        Ok(())
    })
    .unwrap();
}

pub(crate) fn seed_comic_character(db: &Db, project: &str, id: &str, name: &str) {
    db.with_conn(|conn| {
        conn.execute(
            "INSERT INTO comic_characters
               (id, project_id, name, role, description, ref_image_path, sort_order,
                created_at, updated_at)
             VALUES (?1, ?2, ?3, '主角', '', '', 0,
                '2026-01-01T00:00:00Z', '2026-01-01T00:00:00Z')",
            rusqlite::params![id, project, name],
        )?;
        Ok(())
    })
    .unwrap();
}

pub(crate) fn seed_comic_scene(db: &Db, project: &str, id: &str, name: &str) {
    db.with_conn(|conn| {
        conn.execute(
            "INSERT INTO comic_scenes
               (id, project_id, name, description, ref_image_path, sort_order,
                created_at, updated_at)
             VALUES (?1, ?2, ?3, '', '', 0,
                '2026-01-01T00:00:00Z', '2026-01-01T00:00:00Z')",
            rusqlite::params![id, project, name],
        )?;
        Ok(())
    })
    .unwrap();
}

pub(crate) fn chapter_content(db: &Db, id: &str) -> String {
    db.with_read(|conn| {
        Ok(conn.query_row(
            "SELECT content FROM novel_chapters WHERE id = ?1",
            [id],
            |row| row.get(0),
        )?)
    })
    .unwrap()
}

pub(crate) fn committed_operations(db: &Db, action: &str) -> usize {
    operations_of(db, action)
        .into_iter()
        .filter(|(_, _, _, status, _)| status == "committed")
        .count()
}

/// 注册 Agent 只拥有项目 A：B 的真实资源 ID 与随机不存在的 ID 必须表现完全一致。

pub(crate) fn cli_principal(base: &Principal) -> Principal {
    let mut principal = base.clone();
    principal.source = Source::Cli;
    principal
}

pub(crate) fn rest_principal(base: &Principal) -> Principal {
    let mut principal = base.clone();
    principal.source = Source::Rest;
    principal
}

pub(crate) fn cli_call(
    db: &Db,
    principal: &Principal,
    action: &str,
    project: &str,
    extra: &[&str],
    request_id: &str,
) -> crate::error::AppResult<Value> {
    let mut args = vec![
        action.to_string(),
        "--project-id".to_string(),
        project.to_string(),
    ];
    args.extend(extra.iter().map(|value| value.to_string()));
    domain_cli::execute(
        db,
        principal,
        "development",
        "item",
        &mut args,
        request_id,
        None,
        None,
        &NoGuard,
    )
    .map(|(value, _)| value)
}

pub(crate) fn cli_save_item(
    db: &Db,
    principal: &Principal,
    project: &str,
    payload: Value,
    request_id: &str,
) -> crate::error::AppResult<Value> {
    cli_call(
        db,
        principal,
        "save",
        project,
        &["--payload", &payload.to_string()],
        request_id,
    )
}

pub(crate) fn cli_get_item(
    db: &Db,
    principal: &Principal,
    project: &str,
    item_id: &str,
) -> crate::error::AppResult<Value> {
    cli_call(db, principal, "get", project, &["--item-id", item_id], "")
}

pub(crate) fn rest_call(
    db: &Db,
    principal: &Principal,
    method: &str,
    rest: &[&str],
    query: HashMap<String, String>,
) -> (Value, Option<crate::agent_access::Page>) {
    domain_rest::handle(db, principal, method, rest, &query, b"", &NoGuard)
        .expect("领域路由必须命中")
        .unwrap()
}

pub(crate) fn development_ctx(db: &Arc<Db>, token: &str) -> ToolCtx {
    ToolCtx {
        db: db.clone(),
        agent: agent_row(db, token),
        emit: collector(),
    }
}

pub(crate) fn item_in_list(
    db: &Db,
    project: &str,
    id: &str,
) -> crate::commands::project_workspace::WorkspaceItem {
    workspace_item_list_impl(db, project)
        .unwrap()
        .into_iter()
        .find(|item| item.id == id)
        .expect("事项必须存在")
}
