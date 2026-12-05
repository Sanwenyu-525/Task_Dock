//! 外部 MCP 管理：persistence 领域。
//! 由 `external_mcp/mod.rs` 汇总；跨领域共享项见父模块。

use super::*;

// ── 持久化 ─────────────────────────────────────────────────────────

pub(crate) const SERVER_COLUMNS: &str =
    "id, name, transport, command, args_json, env_json, enabled, \
    allow_high_risk, status, last_error, server_info_json, tools_json, resources_json, \
    prompts_json, last_connected_at, created_at, updated_at";

pub(crate) fn read_server(conn: &Connection, id: &str) -> AppResult<ExternalMcpServer> {
    let row = conn
        .query_row(
            &format!("SELECT {SERVER_COLUMNS} FROM external_mcp_servers WHERE id=?1"),
            [id],
            |r| {
                let args: Vec<String> =
                    serde_json::from_str(&r.get::<_, String>(4)?).unwrap_or_default();
                let env_raw: String = r.get(5)?;
                let tools_raw: String = r.get(11)?;
                let resources_raw: String = r.get(12)?;
                let prompts_raw: String = r.get(13)?;
                let trusted = r.get::<_, i64>(7)? != 0;
                let tool_values: Vec<Value> = serde_json::from_str(&tools_raw).unwrap_or_default();
                let resource_values: Vec<Value> =
                    serde_json::from_str(&resources_raw).unwrap_or_default();
                let prompt_values: Vec<Value> =
                    serde_json::from_str(&prompts_raw).unwrap_or_default();
                Ok(ExternalMcpServer {
                    id: r.get(0)?,
                    name: r.get(1)?,
                    transport: r.get(2)?,
                    command: r.get(3)?,
                    args,
                    env: mask_env(&env_raw),
                    enabled: r.get::<_, i64>(6)? != 0,
                    allow_high_risk: trusted,
                    status: r.get(8)?,
                    last_error: r.get(9)?,
                    server_info: serde_json::from_str(&r.get::<_, String>(10)?)
                        .unwrap_or(json!({})),
                    tools: parse_tools(tool_values, trusted),
                    resources: parse_resources(resource_values),
                    prompts: parse_prompts(prompt_values),
                    last_connected_at: r.get(14)?,
                    created_at: r.get(15)?,
                    updated_at: r.get(16)?,
                })
            },
        )
        .optional()?
        .ok_or_else(|| AppError::NotFound(format!("外部 MCP Server 不存在: {id}")))?;
    Ok(row)
}

pub fn list_servers_impl(db: &Db) -> AppResult<Vec<ExternalMcpServer>> {
    db.with_read(|conn| {
        let mut stmt = conn.prepare(&format!(
            "SELECT {SERVER_COLUMNS} FROM external_mcp_servers ORDER BY updated_at DESC, name"
        ))?;
        let ids = stmt
            .query_map([], |r| r.get::<_, String>(0))?
            .collect::<Result<Vec<_>, _>>()?;
        ids.iter()
            .map(|id| read_server(conn, id))
            .collect::<AppResult<Vec<_>>>()
    })
}

/// 保存：环境变量值合并语义——输入值为空且键已存在时保留旧密文；
/// 配置变更（命令/参数/env）会清空旧能力快照，避免展示过期工具。
pub fn save_server_impl(db: &Db, input: McpServerInput) -> AppResult<ExternalMcpServer> {
    let name = check_text(&input.name, "Server 名称", 80)?;
    let command = check_text(&input.command, "启动命令", 1024)?;
    if input.args.len() > 32 {
        return Err(AppError::Validation("启动参数最多 32 个".into()));
    }
    for arg in &input.args {
        if arg.chars().count() > 512 || arg.contains('\0') {
            return Err(AppError::Validation("启动参数过长或含非法字符".into()));
        }
    }
    if input.env.len() > 32 {
        return Err(AppError::Validation("环境变量最多 32 个".into()));
    }
    let now = now_iso();
    db.with_conn(|conn| {
        let existing = match &input.id {
            Some(id) => Some(read_server(conn, id)?),
            None => None,
        };
        let old_env: Vec<(String, String)> = match &existing {
            Some(server) => {
                let raw: String = conn.query_row(
                    "SELECT env_json FROM external_mcp_servers WHERE id=?1",
                    [&server.id],
                    |r| r.get(0),
                )?;
                decode_env(&raw).unwrap_or_default()
            }
            None => Vec::new(),
        };
        let mut pairs: Vec<(String, String)> = Vec::new();
        for entry in &input.env {
            let key = check_env_key(&entry.key)?;
            if entry.value.chars().count() > MAX_ENV_VALUE {
                return Err(AppError::Validation(format!(
                    "环境变量 {key} 的值超过 {MAX_ENV_VALUE} 字符"
                )));
            }
            let value = if entry.value.is_empty() {
                old_env
                    .iter()
                    .find(|(k, _)| *k == key)
                    .map(|(_, v)| v.clone())
                    .unwrap_or_default()
            } else {
                entry.value.clone()
            };
            pairs.push((key, value));
        }
        let env_json = encode_env(pairs)?;
        let args_json = serde_json::to_string(&input.args)?;
        let config_changed = existing.as_ref().is_none_or(|server| {
            server.command != command
                || server.args != input.args
                || server.env.len() != input.env.len()
                || server.env.iter().any(|e| {
                    !input
                        .env
                        .iter()
                        .any(|i| i.key == e.key && !i.value.is_empty())
                })
        });
        if let Some(server) = &existing {
            conn.execute(
                "UPDATE external_mcp_servers SET name=?2, command=?3, args_json=?4, env_json=?5, \
                 status=CASE WHEN ?6 THEN 'unknown' ELSE status END, \
                 last_error=CASE WHEN ?6 THEN '' ELSE last_error END, \
                 tools_json=CASE WHEN ?6 THEN '[]' ELSE tools_json END, \
                 resources_json=CASE WHEN ?6 THEN '[]' ELSE resources_json END, \
                 prompts_json=CASE WHEN ?6 THEN '[]' ELSE prompts_json END, \
                 server_info_json=CASE WHEN ?6 THEN '{}' ELSE server_info_json END, \
                 updated_at=?7 WHERE id=?1",
                params![
                    server.id,
                    name,
                    command,
                    args_json,
                    env_json,
                    i64::from(config_changed),
                    now
                ],
            )?;
            read_server(conn, &server.id)
        } else {
            let id = uuid::Uuid::new_v4().to_string();
            conn.execute(
                "INSERT INTO external_mcp_servers(id,name,transport,command,args_json,env_json,enabled,allow_high_risk,status,last_error,server_info_json,tools_json,resources_json,prompts_json,last_connected_at,created_at,updated_at)
                 VALUES (?1,?2,'stdio',?3,?4,?5,1,0,'unknown','','{}','[]','[]','[]',NULL,?6,?6)",
                params![id, name, command, args_json, env_json, now],
            )?;
            read_server(conn, &id)
        }
    })
}

pub fn delete_server_impl(db: &Db, id: &str) -> AppResult<bool> {
    db.with_conn(|conn| {
        let n = conn.execute("DELETE FROM external_mcp_servers WHERE id=?1", [id])?;
        if n == 0 {
            return Err(AppError::NotFound(format!("外部 MCP Server 不存在: {id}")));
        }
        Ok(true)
    })
}

pub fn set_enabled_impl(db: &Db, id: &str, enabled: bool) -> AppResult<ExternalMcpServer> {
    db.with_conn(|conn| {
        read_server(conn, id)?;
        conn.execute(
            "UPDATE external_mcp_servers SET enabled=?2, status=?3, updated_at=?4 WHERE id=?1",
            params![
                id,
                i64::from(enabled),
                if enabled { "unknown" } else { "disabled" },
                now_iso()
            ],
        )?;
        read_server(conn, id)
    })
}

pub fn set_allow_high_risk_impl(db: &Db, id: &str, allow: bool) -> AppResult<ExternalMcpServer> {
    db.with_conn(|conn| {
        read_server(conn, id)?;
        conn.execute(
            "UPDATE external_mcp_servers SET allow_high_risk=?2, updated_at=?3 WHERE id=?1",
            params![id, i64::from(allow), now_iso()],
        )?;
        read_server(conn, id)
    })
}

pub(crate) fn connect_with_db(
    db: &Db,
    server: &ExternalMcpServer,
    connect_timeout: Duration,
) -> AppResult<(
    Session,
    Value,
    String,
    Vec<McpToolInfo>,
    Vec<McpResourceInfo>,
    Vec<McpPromptInfo>,
)> {
    if !server.enabled {
        return Err(AppError::Validation(
            "Server 已禁用；请先启用再测试连接".into(),
        ));
    }
    let env = db.with_read(|conn| {
        let raw: String = conn.query_row(
            "SELECT env_json FROM external_mcp_servers WHERE id=?1",
            [&server.id],
            |r| r.get(0),
        )?;
        decode_env(&raw)
    })?;
    let mut session = Session::start(&server.command, &server.args, &env, connect_timeout)
        .map_err(AppError::Validation)?;
    let (server_info, protocol) = session
        .negotiate()
        .map_err(|e| AppError::Validation(format!("MCP 初始化失败: {e}")))?;
    let tools_raw = session
        .list_all("tools/list", "tools")
        .map_err(|e| AppError::Validation(format!("读取工具列表失败: {e}")))?;
    let resources_raw = session
        .list_all("resources/list", "resources")
        .map_err(|e| AppError::Validation(format!("读取资源列表失败: {e}")))?;
    let prompts_raw = session
        .list_all("prompts/list", "prompts")
        .map_err(|e| AppError::Validation(format!("读取提示词列表失败: {e}")))?;
    Ok((
        session,
        server_info,
        protocol,
        parse_tools(tools_raw, server.allow_high_risk),
        parse_resources(resources_raw),
        parse_prompts(prompts_raw),
    ))
}

pub fn test_server_impl(db: &Db, id: &str) -> AppResult<McpConnectionReport> {
    test_server_with_timeout(db, id, CONNECT_TIMEOUT)
}

/// 测试专用入口：允许缩短连接超时（超时/强杀用例）。
pub fn test_server_with_timeout(
    db: &Db,
    id: &str,
    connect_timeout: Duration,
) -> AppResult<McpConnectionReport> {
    let started = Instant::now();
    let server = db.with_read(|conn| read_server(conn, id))?;
    let result = connect_with_db(db, &server, connect_timeout);
    let duration_ms = started.elapsed().as_millis() as i64;
    match result {
        Ok((session, server_info, protocol, tools, resources, prompts)) => {
            drop(session);
            let now = now_iso();
            db.with_conn(|conn| {
                conn.execute(
                    "UPDATE external_mcp_servers SET status='ok', last_error='', \
                     server_info_json=?2, tools_json=?3, resources_json=?4, prompts_json=?5, \
                     last_connected_at=?6, updated_at=?6 WHERE id=?1",
                    params![
                        id,
                        serde_json::to_string(&server_info)?,
                        serde_json::to_string(&tools)?,
                        serde_json::to_string(&resources)?,
                        serde_json::to_string(&prompts)?,
                        now
                    ],
                )?;
                Ok::<_, AppError>(())
            })?;
            Ok(McpConnectionReport {
                ok: true,
                duration_ms,
                protocol_version: protocol,
                server_info,
                tools,
                resources,
                prompts,
                error: None,
            })
        }
        Err(error) => {
            let message = truncate_chars(&error.to_string(), 500);
            db.with_conn(|conn| {
                conn.execute(
                    "UPDATE external_mcp_servers SET status='failed', last_error=?2, \
                     server_info_json='{}', tools_json='[]', resources_json='[]', \
                     prompts_json='[]', updated_at=?3 WHERE id=?1",
                    params![id, message, now_iso()],
                )?;
                Ok::<_, AppError>(())
            })?;
            Ok(McpConnectionReport {
                ok: false,
                duration_ms,
                protocol_version: String::new(),
                server_info: json!({}),
                tools: Vec::new(),
                resources: Vec::new(),
                prompts: Vec::new(),
                error: Some(message),
            })
        }
    }
}
