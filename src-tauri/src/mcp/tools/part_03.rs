use super::part_02::call_with_visual_files;
use super::*;

pub fn mcp_result(value: &Value, is_error: bool) -> Value {
    let text = serde_json::to_string_pretty(value).unwrap_or_else(|_| "{}".into());
    mcp_text_result(text, is_error)
}

pub fn mcp_text_result(text: String, is_error: bool) -> Value {
    json!({
        "content": [ { "type": "text", "text": text } ],
        "isError": is_error,
    })
}

/// 执行一次 tools/call：幂等重放 → 授权 → 执行 → 审计 → 广播 planning-changed。
/// 返回 MCP tools/call result；授权/身份失败以 Err(ToolRpcError) 交由协议层。
pub fn run_tool_call(
    ctx: &ToolCtx,
    name: &str,
    args: &Value,
) -> Result<Value, crate::mcp::bridge::ToolRpcError> {
    use crate::mcp::bridge::ToolRpcError;
    // 整次工具调用计时： early return / 失败路径由 Drop 兜底记录一次耗时。
    let _timer = crate::diagnostics::metrics::OperationTimer::new("mcp", "tool_call");
    let Some(def) = tool_defs().iter().find(|t| t.name == name) else {
        return Err(ToolRpcError {
            code: crate::mcp::protocol::INVALID_PARAMS,
            message: format!("未知工具: {name}（见 tools/list）"),
            data: Value::Null,
        });
    };
    let ctx = refreshed_context(ctx)?;
    // 统一执行边界：disabled/revoked 身份不得调用任何业务工具。
    // 放在这里而不是各工具内，避免新增工具遗忘 scope 校验。
    if ctx.agent.scope == auth::McpScope::Disabled {
        // 拒绝也写审计：disabled/revoked 尝试同样属于安全事件。审计写入失败时
        // 用统一错误返回，不静默吞掉。
        let request_id = request_id_of(args);
        audit_tool_failure(
            &ctx,
            name,
            &request_id,
            &ToolError::Authz("Agent 已被禁用或撤销".into()),
        )?;
        return Err(ToolRpcError {
            code: crate::mcp::protocol::ERR_FORBIDDEN,
            message: "Agent 已被禁用或撤销".into(),
            data: Value::Null,
        });
    }
    let request_id = request_id_of(args);

    if def.write {
        enum WriteResult {
            Fresh(CallOutcome),
            Replay(Value),
        }

        // ── 操作生命周期（v86）──
        // 幂等重放不得创建第二份 Operation：先做一次只读预检（索引命中），
        // 命中则本次请求不建操作；事务内仍会再校验一次，防并发竞态。
        let is_replay = if request_id.is_empty() {
            false
        } else {
            ctx.db
                .with_read(|conn| {
                    audit::find_replay_entry(conn, &ctx.agent.row_id, name, &request_id)
                })
                .map(|found| found.is_some())
                .unwrap_or(false)
        };
        let operation = if is_replay {
            None
        } else {
            let mut target = operation_target(name, args);
            // 计划写工具只带 plan_id：启动时先解析所属项目根，让「运行中」的操作记录
            // 也带正确 project_id（冲突/失败时前端能定位到项目）。解析失败留空，
            // 成功提交时由 OperationResult 再绑定。
            if target.0 == "plan" && target.2.is_empty() && !target.1.is_empty() {
                let plan_id = target.1.clone();
                let root = ctx
                    .db
                    .with_read(|conn| {
                        crate::project_hub::service::resolve_project_root(conn, &plan_id)
                    })
                    .ok()
                    .flatten()
                    .unwrap_or_default();
                target.2 = root;
            }
            // 领域写工具可能传项目根或计划 ID；运行中操作必须记录真实项目根。
            if crate::agent_access::domain_mcp::write_operation(name).is_some()
                && !target.2.is_empty()
            {
                let raw = target.2.clone();
                let root = ctx
                    .db
                    .with_read(|conn| {
                        crate::agent_access::permissions::resolve_project_root(conn, &raw)
                    })
                    .ok()
                    .flatten()
                    .unwrap_or_default();
                if !root.is_empty() {
                    target.2 = root;
                }
            }
            operations::try_start(
                &ctx.db,
                &Principal::agent(
                    ctx.agent.row_id.clone(),
                    ctx.agent.agent_id.clone(),
                    Source::Mcp,
                ),
                &operations::OperationInput {
                    action: name,
                    resource_kind: &target.0,
                    resource_id: &target.1,
                    project_id: &target.2,
                    request_id: &request_id,
                    detail: "",
                },
            )
        };
        let operation_id = operation
            .as_ref()
            .map(|op| op.id.clone())
            .unwrap_or_default();
        // 租约：`operations::start` 已把本进程操作登记到共享调度器，
        // 长工具执行期间由它统一续租（不为单次调用创建线程）。
        let mut completed_operation: Option<operations::AgentOperation> = None;

        let fingerprint = request_fingerprint(args);
        // 已进入写事务前的真实阶段（UI 显示「正在写入」，不是估算进度）。
        if !operation_id.is_empty() {
            let _ = operations::update_phase(
                &ctx.db,
                &operation_id,
                operations::OperationPhase::Writing,
            );
        }
        let mut tool_error = None;
        let mut visual_files = crate::collab::assets::PendingVisualFiles::default();
        let transaction = ctx.db.with_transaction(|conn| {
            let current_agent = auth::find_active_agent_by_row_id(conn, &ctx.agent.row_id)?;
            let Some(agent) = current_agent else {
                tool_error = Some(ToolError::Authz("Agent 凭据已撤销或不存在".into()));
                return Err(AppError::Validation("MCP Agent 已撤销".into()));
            };
            let tx_ctx = ToolCtx {
                db: ctx.db.clone(),
                agent,
                emit: ctx.emit.clone(),
            };

            if !request_id.is_empty() {
                if let Some(replay) =
                    audit::find_replay_entry(conn, &tx_ctx.agent.row_id, name, &request_id)?
                {
                    if let Err(error) = authorize_replay(&tx_ctx, conn, name, args, &replay) {
                        tool_error = Some(error);
                        return Err(AppError::Validation("MCP 重放授权失败".into()));
                    }
                    match fingerprint_from_audit_detail(&replay.detail) {
                        Some(saved) if saved == fingerprint.as_str() => {}
                        Some(_) => {
                            tool_error = Some(ToolError::Failed(AppError::Validation(
                                "requestId 已用于不同参数，请为新操作使用新的 requestId".into(),
                            )));
                            return Err(AppError::Validation("MCP requestId 参数冲突".into()));
                        }
                        None => {
                            tool_error = Some(ToolError::Failed(AppError::Validation(
                                "旧幂等记录没有参数摘要，无法安全重放；请使用新的 requestId".into(),
                            )));
                            return Err(AppError::Validation(
                                "MCP 旧 requestId 缺少参数摘要".into(),
                            ));
                        }
                    }
                    if replay.result_json.is_empty() {
                        tool_error = Some(ToolError::Failed(AppError::Validation(
                            "幂等审计结果为空，拒绝重新执行以避免重复写入".into(),
                        )));
                        return Err(AppError::Validation("MCP 幂等审计结果为空".into()));
                    }
                    let value = match serde_json::from_str(&replay.result_json) {
                        Ok(value) => value,
                        Err(_) => {
                            tool_error = Some(ToolError::Failed(AppError::Validation(
                                "幂等审计结果无法解析，拒绝重新执行".into(),
                            )));
                            return Err(AppError::Validation("MCP 幂等审计结果无法解析".into()));
                        }
                    };
                    return Ok(WriteResult::Replay(value));
                }
            }

            match call_with_visual_files(&tx_ctx, name, args, Some(conn), Some(&mut visual_files)) {
                Ok(outcome) => {
                    let result_json = serde_json::to_string(&outcome.value)?;
                    let revision = outcome.changed.as_ref().and_then(|c| c.revision);
                    let base_detail = match revision {
                        Some(rev) => format!("ok revision={rev}"),
                        None => "ok".to_string(),
                    };
                    let detail = if request_id.is_empty() {
                        base_detail
                    } else {
                        format!("{base_detail} request_sha256={fingerprint}")
                    };
                    let entry = AuditEntry {
                        agent_row_id: Some(&tx_ctx.agent.row_id),
                        agent_id: &tx_ctx.agent.agent_id,
                        action: name,
                        entity_type: outcome.entity_type,
                        entity_id: &outcome.entity_id,
                        request_id: &request_id,
                        success: true,
                        authz: true,
                        detail: &detail,
                        result_json: &result_json,
                    };
                    audit::write(conn, &entry)?;
                    // 操作完成与业务写入、审计**同一事务**提交：
                    // 业务回滚时 committed 一并回滚，不会出现「失败却显示成功」。
                    if !operation_id.is_empty() {
                        let mut result = operations::OperationResult::new()
                            .resource(outcome.entity_type, &outcome.entity_id)
                            .revision(revision);
                        if let Some(pid) = outcome
                            .changed
                            .as_ref()
                            .and_then(|c| c.project_id.as_deref())
                        {
                            result = result.project(pid);
                        }
                        match operations::complete_tx(conn, &operation_id, &result) {
                            Ok(done) => completed_operation = done,
                            // 操作状态写失败不得回滚已成功的业务写入：保持 running，
                            // 租约到期后由恢复逻辑收敛为 interrupted。
                            Err(err) => tracing::warn!(
                                operation_id = %operation_id,
                                "MCP 操作完成状态未能随业务提交: {err}"
                            ),
                        }
                    }
                    Ok(WriteResult::Fresh(outcome))
                }
                Err(error) => {
                    tool_error = Some(error);
                    Err(AppError::Validation("MCP 写事务失败，已回滚".into()))
                }
            }
        });

        // Keep newly written images only after the audited SQLite transaction is durable.
        // The guard remains armed on any business, audit, or commit failure.
        if transaction.is_ok() {
            visual_files.commit();
        }
        if let Some(error) = tool_error {
            if let ToolError::Failed(app_err) = &error {
                crate::diagnostics::metrics::record_failure("mcp", "tool_call", app_err);
            }
            // 业务事务已回滚：操作按真实错误收敛（冲突 → conflict，其余 → failed）。
            if !operation_id.is_empty() {
                let app_err = match &error {
                    ToolError::Authz(message) => AppError::Forbidden(message.clone()),
                    ToolError::Failed(AppError::Conflict(message)) => {
                        AppError::Conflict(message.clone())
                    }
                    ToolError::Failed(AppError::Validation(message)) => {
                        AppError::Validation(message.clone())
                    }
                    ToolError::Failed(AppError::NotFound(message)) => {
                        AppError::NotFound(message.clone())
                    }
                    ToolError::Failed(other) => AppError::Unavailable(other.user_message()),
                };
                let _ = operations::fail(&ctx.db, &operation_id, &app_err);
            }
            audit_tool_failure(&ctx, name, &request_id, &error)?;
            return tool_error_response(&ctx, error);
        }
        let result = transaction.map_err(|_| ToolRpcError {
            code: crate::mcp::protocol::INTERNAL_ERROR,
            message: "MCP 写入及其审计未能持久化，事务已回滚".into(),
            data: Value::Null,
        })?;
        return match result {
            WriteResult::Replay(value) => {
                if !operation_id.is_empty() {
                    // 预检后并发竞态退化为重放：如实记录，但绝不重复写业务数据。
                    let _ = operations::complete(
                        &ctx.db,
                        &operation_id,
                        &operations::OperationResult::new().detail("幂等重放，未重复写入"),
                    );
                }
                Ok(mcp_result(&value, false))
            }
            WriteResult::Fresh(outcome) => {
                if let Some(op) = &completed_operation {
                    operations::notify(&ctx.db, op);
                }
                if let Some(changed) = outcome.changed {
                    (ctx.emit)(changed);
                }
                Ok(mcp_result(&outcome.value, false))
            }
        };
    }

    match call(&ctx, name, args, None) {
        Ok(outcome) => {
            let entry = AuditEntry {
                agent_row_id: Some(&ctx.agent.row_id),
                agent_id: &ctx.agent.agent_id,
                action: name,
                entity_type: outcome.entity_type,
                entity_id: &outcome.entity_id,
                request_id: "",
                success: true,
                authz: true,
                detail: "ok",
                result_json: "",
            };
            ctx.db
                .with_conn(|conn| audit::write(conn, &entry))
                .map_err(|_| ToolRpcError {
                    code: crate::mcp::protocol::INTERNAL_ERROR,
                    message: "MCP 读取审计未能持久化".into(),
                    data: Value::Null,
                })?;
            if matches!(
                name,
                "taskdock_get_project_context" | "taskdock_get_relevant_context"
            ) {
                match arg_str(args, "format") {
                    Some("compact_json") => {
                        return Ok(mcp_text_result(outcome.value.to_string(), false))
                    }
                    Some("markdown") => {
                        if let Some(markdown) =
                            outcome.value.get("markdown").and_then(Value::as_str)
                        {
                            return Ok(mcp_text_result(markdown.to_string(), false));
                        }
                    }
                    _ => {}
                }
            }
            Ok(mcp_result(&outcome.value, false))
        }
        Err(error) => {
            if let ToolError::Failed(app_err) = &error {
                crate::diagnostics::metrics::record_failure("mcp", "tool_call", app_err);
            }
            audit_tool_failure(&ctx, name, "", &error)?;
            tool_error_response(&ctx, error)
        }
    }
}

pub fn audit_tool_failure(
    ctx: &ToolCtx,
    name: &str,
    request_id: &str,
    error: &ToolError,
) -> Result<(), crate::mcp::bridge::ToolRpcError> {
    use crate::mcp::bridge::ToolRpcError;
    let (detail, authz) = match error {
        ToolError::Authz(_) => ("authorization_denied".to_string(), false),
        ToolError::Failed(error) => (error.code().to_string(), true),
    };
    let entry = AuditEntry {
        agent_row_id: Some(&ctx.agent.row_id),
        agent_id: &ctx.agent.agent_id,
        action: name,
        entity_type: "",
        entity_id: "",
        request_id,
        success: false,
        authz,
        detail: &detail,
        result_json: "",
    };
    ctx.db
        .with_conn(|conn| audit::write(conn, &entry))
        .map_err(|_| ToolRpcError {
            code: crate::mcp::protocol::INTERNAL_ERROR,
            message: "MCP 操作失败，且失败审计未能持久化".into(),
            data: Value::Null,
        })
}

pub fn tool_error_response(
    ctx: &ToolCtx,
    error: ToolError,
) -> Result<Value, crate::mcp::bridge::ToolRpcError> {
    use crate::mcp::bridge::ToolRpcError;
    match error {
        ToolError::Authz(message) => Err(ToolRpcError {
            code: crate::mcp::protocol::ERR_FORBIDDEN,
            message,
            data: json!({ "agent_id": ctx.agent.agent_id }),
        }),
        ToolError::Failed(error) => {
            let message = error.user_message();
            Ok(mcp_result(
                &json!({ "error": error.code(), "message": message }),
                true,
            ))
        }
    }
}
