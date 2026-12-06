//! 外部 MCP 管理：policy 领域。
//! 由 `external_mcp/mod.rs` 汇总；跨领域共享项见父模块。

use super::*;

#[derive(Deserialize)]
struct ToolCallResult {
    content: Vec<ToolCallContent>,
    #[serde(rename = "isError", default)]
    is_error: bool,
}

// 只校验结果形状，不解释或执行工具返回内容。
#[derive(Deserialize)]
#[serde(tag = "type", rename_all = "snake_case")]
#[allow(dead_code)]
enum ToolCallContent {
    Text {
        text: String,
    },
    Image {
        data: String,
        #[serde(rename = "mimeType")]
        mime_type: String,
    },
    Audio {
        data: String,
        #[serde(rename = "mimeType")]
        mime_type: String,
    },
    Resource {
        resource: serde_json::Map<String, Value>,
    },
    ResourceLink {
        uri: String,
        name: String,
    },
}

// ── 统一风险授权与执行入口 ──────────────────────────────────────────

pub(crate) fn tool_risk_level(server: &ExternalMcpServer, tool_name: &str) -> String {
    server
        .tools
        .iter()
        .find(|t| t.name == tool_name)
        .map(|t| t.risk_level.clone())
        .unwrap_or_else(|| assess_tool_risk(tool_name, "", &Value::Null).0)
}

/// 执行一次工具调用（不含授权判定）：新建短连接 → negotiate → tools/call → 回收进程。
pub(crate) fn execute_tool_call(
    db: &Db,
    server: &ExternalMcpServer,
    tool_name: &str,
    args: &Value,
    timeout: Duration,
) -> AppResult<McpCallReport> {
    let started = Instant::now();
    let mut report = McpCallReport {
        ok: false,
        request_sent: false,
        indeterminate: false,
        duration_ms: 0,
        is_error: false,
        content: Value::Null,
        error: None,
    };
    let call_result = (|| -> Result<Value, AppError> {
        let env = db.with_read(|conn| {
            let raw: String = conn.query_row(
                "SELECT env_json FROM external_mcp_servers WHERE id=?1",
                [server.id.as_str()],
                |r| r.get(0),
            )?;
            decode_env(&raw)
        })?;
        let mut session = Session::start(&server.command, &server.args, &env, timeout)
            .map_err(AppError::Validation)?;
        session
            .negotiate()
            .map_err(|e| AppError::Validation(format!("MCP 初始化失败: {e}")))?;
        let result = session
            .request_observed(
                "tools/call",
                json!({ "name": tool_name, "arguments": args }),
                timeout,
            )
            .map_err(|(e, sent, definitive)| {
                report.request_sent = sent;
                report.indeterminate = sent && !definitive;
                AppError::Validation(format!("工具调用失败: {e}"))
            })?;
        report.request_sent = true;
        drop(session);
        Ok(result)
    })();

    report.duration_ms = started.elapsed().as_millis() as i64;
    match call_result {
        Ok(result) => match serde_json::from_value::<ToolCallResult>(result.clone()) {
            Ok(parsed) => {
                report.ok = true;
                report.is_error = parsed.is_error;
                let _ = parsed.content;
                if report.is_error {
                    report.error = Some("MCP 工具返回 isError=true".into());
                }
                report.content = result["content"].clone();
            }
            Err(_) => {
                report.indeterminate = true;
                report.error = Some("MCP 工具返回结构无效，无法确认执行结果".into());
            }
        },
        Err(error) => report.error = Some(truncate_chars(&error.to_string(), 500)),
    }
    Ok(report)
}

/// 记录一次调用（只存元数据，不存参数/返回正文/env 值）。
pub(crate) fn record_call(
    db: &Db,
    server_id: &str,
    tool_name: &str,
    report: &McpCallReport,
) -> AppResult<()> {
    let now = now_iso();
    db.with_conn(|conn| {
        conn.execute(
            "INSERT INTO external_mcp_calls(id,server_id,tool_name,success,duration_ms,error,created_at) \
             VALUES (?1,?2,?3,?4,?5,?6,?7)",
            params![
                uuid::Uuid::new_v4().to_string(),
                server_id,
                tool_name,
                i64::from(report.ok && !report.is_error),
                report.duration_ms,
                report.error.clone().unwrap_or_default(),
                now
            ],
        )?;
        let status = if report.error.is_some() { "failed" } else { "ok" };
        let last_error = report.error.clone().unwrap_or_default();
        conn.execute(
            "UPDATE external_mcp_servers SET status=?2, last_error=?3, updated_at=?4 WHERE id=?1",
            params![server_id, status, last_error, now],
        )?;
        Ok::<_, AppError>(())
    })
}

pub(crate) fn error_outcome(risk_level: &str, message: String) -> McpCallOutcome {
    McpCallOutcome {
        status: "error".into(),
        risk_level: risk_level.into(),
        requires_confirmation: false,
        authorization_id: None,
        confirmation_reason: String::new(),
        report: None,
        error: Some(message),
    }
}

/// 唯一风险授权与执行入口：禁用的 Server 在这里统一拒绝；Medium/Unknown 首次确认、
/// High 每次确认；前端布尔值、工具描述/名称、Recipe 的 `confirmed` 都不是授权依据。
pub fn call_tool_with_policy(
    db: &Db,
    server_id: &str,
    tool_name: &str,
    args_json: &str,
    subject: McpSubject,
    authorization_id: Option<&str>,
) -> AppResult<McpCallOutcome> {
    call_tool_with_policy_timeout(
        db,
        server_id,
        tool_name,
        args_json,
        subject,
        authorization_id,
        CALL_TIMEOUT,
    )
}

pub(crate) fn call_tool_with_policy_timeout(
    db: &Db,
    server_id: &str,
    tool_name: &str,
    args_json: &str,
    subject: McpSubject,
    authorization_id: Option<&str>,
    timeout: Duration,
) -> AppResult<McpCallOutcome> {
    // 入参校验：非法参数在启动子进程前拒绝，不落任何信任记录。
    let tool_name = match check_text(tool_name, "工具名称", 200) {
        Ok(name) => name,
        Err(e) => return Ok(error_outcome("unknown", e.to_string())),
    };
    if args_json.len() > MAX_ARGS_JSON {
        return Ok(error_outcome(
            "unknown",
            format!("参数 JSON 超过 {} KiB", MAX_ARGS_JSON / 1024),
        ));
    }
    let args: Value = if args_json.trim().is_empty() {
        json!({})
    } else {
        match serde_json::from_str(args_json) {
            Ok(value) => value,
            Err(e) => return Ok(error_outcome("unknown", format!("参数不是合法 JSON: {e}"))),
        }
    };
    if !args.is_object() {
        return Ok(error_outcome("unknown", "工具参数必须是 JSON 对象".into()));
    }

    let server = match db.with_read(|conn| read_server(conn, server_id)) {
        Ok(server) => server,
        Err(e) => {
            return Ok(McpCallOutcome {
                status: "denied".into(),
                risk_level: "unknown".into(),
                requires_confirmation: false,
                authorization_id: None,
                confirmation_reason: String::new(),
                report: None,
                error: Some(e.to_string()),
            });
        }
    };

    // SEC-03：禁用 Server 在所有执行入口统一拒绝，不发起连接、不写记录。
    if !server.enabled {
        return Ok(McpCallOutcome {
            status: "disabled".into(),
            risk_level: tool_risk_level(&server, &tool_name),
            requires_confirmation: false,
            authorization_id: None,
            confirmation_reason: "Server 已禁用；请先启用后再调用".into(),
            report: None,
            error: Some("Server 已禁用".into()),
        });
    }

    let risk_level = tool_risk_level(&server, &tool_name);
    let already_confirmed: bool = db.with_read(|conn| {
        let n: i64 = conn.query_row(
            "SELECT COUNT(*) FROM external_mcp_confirmed_tools WHERE server_id=?1 AND tool_name=?2",
            params![server_id, tool_name],
            |r| r.get(0),
        )?;
        Ok(n > 0)
    })?;
    let subject_kind = subject.subject_kind();

    enum Decision {
        Execute,
        NeedToken,
        Denied,
    }

    let decision = match risk_level.as_str() {
        "low" => Decision::Execute,
        "high" => match authorization_id {
            Some(token) => {
                let ok =
                    mcp_auth::consume(db, token, subject_kind, server_id, &tool_name, args_json)?;
                if ok {
                    Decision::Execute
                } else {
                    Decision::Denied
                }
            }
            None => Decision::NeedToken,
        },
        _ => {
            if already_confirmed {
                Decision::Execute
            } else {
                match authorization_id {
                    Some(token) => {
                        let ok = mcp_auth::consume(
                            db,
                            token,
                            subject_kind,
                            server_id,
                            &tool_name,
                            args_json,
                        )?;
                        if ok {
                            Decision::Execute
                        } else {
                            Decision::Denied
                        }
                    }
                    None => Decision::NeedToken,
                }
            }
        }
    };

    match decision {
        Decision::Denied => Ok(McpCallOutcome {
            status: "denied".into(),
            risk_level,
            requires_confirmation: true,
            authorization_id: None,
            confirmation_reason: "确认令牌无效、已过期或与本次调用不匹配".into(),
            report: None,
            error: Some("确认令牌无效、已过期或与本次调用不匹配".into()),
        }),
        Decision::NeedToken => {
            let token = mcp_auth::issue(
                db,
                subject_kind,
                server_id,
                &tool_name,
                args_json,
                &risk_level,
            )?;
            let reason = match risk_level.as_str() {
                "high" => "该工具可能修改数据或执行命令，每次调用都需要显式确认",
                _ => "该工具风险未知或可能产生副作用，首次调用需要显式确认",
            };
            Ok(McpCallOutcome {
                status: "confirmation_required".into(),
                risk_level,
                requires_confirmation: true,
                authorization_id: Some(token),
                confirmation_reason: reason.into(),
                report: None,
                error: None,
            })
        }
        Decision::Execute => {
            let report = execute_tool_call(db, &server, &tool_name, &args, timeout)?;
            // 成功且未返回 isError 才记录「首次确认」；失败不消耗确认额度；High 不写长期信任。
            if report.ok && !report.is_error && risk_level != "high" {
                let _ = db.with_conn(|conn| {
                    conn.execute(
                        "INSERT OR REPLACE INTO external_mcp_confirmed_tools(server_id,tool_name,confirmed_at) \
                         VALUES (?1,?2,?3)",
                        params![server_id, tool_name, now_iso()],
                    )?;
                    Ok::<_, AppError>(())
                });
            }
            let mut error = report.error.clone();
            let mut status = if report.indeterminate {
                "indeterminate"
            } else if !report.ok || report.is_error {
                "failed"
            } else {
                "ok"
            };
            if let Err(audit_error) = record_call(db, server_id, &tool_name, &report) {
                // 保留已知执行结果；记录失败必须阻止配方继续，但不能抹掉报告诱发重试。
                error = Some(format!(
                    "{}调用记录保存失败: {}",
                    error.map(|e| format!("{e}；")).unwrap_or_default(),
                    truncate_chars(&audit_error.to_string(), 300)
                ));
                if status == "ok" {
                    status = "failed";
                }
            }
            Ok(McpCallOutcome {
                status: status.into(),
                risk_level,
                requires_confirmation: false,
                authorization_id: None,
                confirmation_reason: String::new(),
                report: Some(report),
                error,
            })
        }
    }
}

/// 旧命令兼容入口：内部统一走 [`call_tool_with_policy`]。
///
/// 注意：`confirmed` 布尔值只是历史参数，**不再作为授权依据**；未持有有效令牌的
/// Medium/Unknown/High 调用会被策略拒绝。`commands.rs` 现有调用暂未传令牌，
/// 仅 Low 风险工具可经此入口直接执行。
pub fn call_tool_impl(
    db: &Db,
    id: &str,
    tool_name: &str,
    args_json: &str,
    _confirmed: bool,
) -> AppResult<McpCallReport> {
    call_tool_with_timeout(db, id, tool_name, args_json, _confirmed, CALL_TIMEOUT)
}

/// 测试专用入口：允许缩短调用超时（超时/强杀用例）。授权判定与生产入口一致。
pub fn call_tool_with_timeout(
    db: &Db,
    id: &str,
    tool_name: &str,
    args_json: &str,
    _confirmed: bool,
    timeout: Duration,
) -> AppResult<McpCallReport> {
    let outcome = call_tool_with_policy_timeout(
        db,
        id,
        tool_name,
        args_json,
        McpSubject::Direct,
        None,
        timeout,
    )?;
    match outcome.status.as_str() {
        "ok" | "failed" | "indeterminate" if outcome.report.is_some() => {
            Ok(outcome.report.unwrap())
        }
        _ => {
            let message = outcome.error.unwrap_or_else(|| {
                if outcome.confirmation_reason.is_empty() {
                    "调用被策略拒绝".into()
                } else {
                    outcome.confirmation_reason
                }
            });
            Err(AppError::Validation(message))
        }
    }
}

pub fn list_calls_impl(
    db: &Db,
    server_id: Option<&str>,
    offset: usize,
    limit: usize,
) -> AppResult<McpCallPage> {
    let limit = limit.clamp(1, 200);
    let server_id = server_id.map(str::trim).filter(|v| !v.is_empty());
    db.with_read(|conn| {
        let total: i64 = conn.query_row(
            "SELECT COUNT(*) FROM external_mcp_calls WHERE (?1 IS NULL OR server_id=?1)",
            params![server_id],
            |r| r.get(0),
        )?;
        let mut stmt = conn.prepare(
            "SELECT id, server_id, tool_name, success, duration_ms, error, created_at \
             FROM external_mcp_calls WHERE (?1 IS NULL OR server_id=?1) \
             ORDER BY created_at DESC, id DESC LIMIT ?2 OFFSET ?3",
        )?;
        let rows = stmt.query_map(params![server_id, limit as i64, offset as i64], |r| {
            Ok(McpCallRecord {
                id: r.get(0)?,
                server_id: r.get(1)?,
                tool_name: r.get(2)?,
                success: r.get::<_, i64>(3)? != 0,
                duration_ms: r.get(4)?,
                error: r.get(5)?,
                created_at: r.get(6)?,
            })
        })?;
        let items = rows.collect::<Result<Vec<_>, _>>()?;
        let has_more = offset.saturating_add(items.len()) < total as usize;
        Ok(McpCallPage {
            items,
            total,
            offset,
            limit,
            has_more,
        })
    })
}
