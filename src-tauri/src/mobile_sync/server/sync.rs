//! 手机接入服务：sync 领域。
//! 由 `server/mod.rs` 汇总；跨领域共享项见父模块。

use super::*;

/// 解析 `since` / `limit`；非法值按默认值处理，不把解析细节回给客户端。
pub(crate) fn parse_pull_query(query: Option<&str>) -> (i64, usize) {
    let mut since = 0i64;
    let mut limit = MAX_PULL_LIMIT;
    if let Some(raw) = query {
        for pair in raw.split('&') {
            let mut parts = pair.splitn(2, '=');
            let key = parts.next().unwrap_or("");
            let value = parts.next().unwrap_or("");
            match key {
                "since" => since = value.parse::<i64>().unwrap_or(0).max(0),
                "limit" => {
                    limit = value
                        .parse::<usize>()
                        .unwrap_or(MAX_PULL_LIMIT)
                        .clamp(1, MAX_PULL_LIMIT)
                }
                _ => {}
            }
        }
    }
    (since, limit)
}

/// GET /v1/changes：响应为加密信封，游标在查询参数里（不含业务数据）。
pub(crate) async fn handle_changes(
    req: Request<Incoming>,
    ctx: Arc<ServerCtx>,
    peer: SocketAddr,
) -> Response<Full<Bytes>> {
    let _permit = match acquire_inflight(&ctx).await {
        Ok(permit) => permit,
        Err(response) => return response,
    };
    let (device, token_hash) = match authenticate_request(&req, &ctx, peer).await {
        Ok(value) => value,
        Err(response) => return response,
    };
    // 链路 trace 在鉴权之后解析：trace 不参与设备信任判断，只做诊断关联。
    let trace = resolve_session_trace(&ctx.trace_sessions, &device.id, None);
    let (since, limit) = parse_pull_query(req.uri().query());
    let db = ctx.db.clone();
    let trace_for_task = trace.clone();
    let result = tokio::task::spawn_blocking(move || {
        pull_with_trace(&db, since, limit, Some(&trace_for_task))
    })
    .await;
    let key = derive_key(&token_hash);

    match result {
        Ok(Ok(page)) => {
            let changes_len = page.changes.len();
            crate::diagnostics::event(
                crate::diagnostics::DiagLevel::Info,
                "mobile_sync",
                "pull",
                "success",
            )
            .trace(&trace)
            .metadata("changes", serde_json::json!(changes_len))
            .emit();
            match serde_json::to_value(page) {
                Ok(value) => match encrypt_envelope(&key, AAD_PULL, &value) {
                    Ok(envelope) => json_response(StatusCode::OK, envelope),
                    Err(error) => {
                        tracing::warn!("手机同步响应加密失败: {error}");
                        api_error(
                            StatusCode::INTERNAL_SERVER_ERROR,
                            "internal_error",
                            "同步处理失败，请重试",
                        )
                    }
                },
                Err(error) => {
                    tracing::warn!("手机同步响应序列化失败: {error}");
                    api_error(
                        StatusCode::INTERNAL_SERVER_ERROR,
                        "internal_error",
                        "同步处理失败，请重试",
                    )
                }
            }
        }
        Ok(Err(error)) => {
            crate::diagnostics::event(
                crate::diagnostics::DiagLevel::Warn,
                "mobile_sync",
                "pull",
                "failed",
            )
            .trace(&trace)
            .from_error(&error)
            .emit();
            tracing::warn!("手机同步拉取失败: {error}");
            api_error(
                StatusCode::INTERNAL_SERVER_ERROR,
                "internal_error",
                "同步处理失败，请重试",
            )
        }
        Err(join_error) => {
            crate::diagnostics::event(
                crate::diagnostics::DiagLevel::Error,
                "mobile_sync",
                "pull",
                "failed",
            )
            .trace(&trace)
            .metadata("join", serde_json::json!(join_error.to_string()))
            .emit();
            tracing::warn!("手机同步拉取任务异常: {join_error}");
            api_error(
                StatusCode::INTERNAL_SERVER_ERROR,
                "internal_error",
                "同步处理失败，请重试",
            )
        }
    }
}

/// POST /v1/ops：请求与响应都是加密信封；op_id 幂等，冲突不覆盖。
pub(crate) async fn handle_ops(
    req: Request<Incoming>,
    ctx: Arc<ServerCtx>,
    peer: SocketAddr,
) -> Response<Full<Bytes>> {
    let _permit = match acquire_inflight(&ctx).await {
        Ok(permit) => permit,
        Err(response) => return response,
    };
    let (device, token_hash) = match authenticate_request(&req, &ctx, peer).await {
        Ok(value) => value,
        Err(response) => return response,
    };
    let body = match read_body(req, SYNC_MAX_BODY).await {
        Ok(body) => body,
        Err(response) => return response,
    };
    let key = derive_key(&token_hash);
    let envelope: serde_json::Value = match serde_json::from_slice(&body) {
        Ok(value) => value,
        Err(_) => {
            return api_error(
                StatusCode::BAD_REQUEST,
                "invalid_request",
                "请求必须是加密信封 JSON",
            )
        }
    };
    let data = match decrypt_envelope(&key, AAD_PUSH, &envelope) {
        Ok(value) => value,
        Err(reason) => {
            // 不把解密失败细节回给客户端，只保留诊断日志（不含密文/密钥）。
            tracing::warn!("手机同步载荷解密失败: {reason}");
            return api_error(StatusCode::BAD_REQUEST, "invalid_request", "同步载荷无效");
        }
    };
    let request: PushRequest = match serde_json::from_value(data) {
        Ok(value) => value,
        Err(_) => {
            return api_error(
                StatusCode::BAD_REQUEST,
                "invalid_request",
                "同步载荷字段不完整",
            )
        }
    };
    if request.device_id != device.id {
        return api_error(
            StatusCode::FORBIDDEN,
            "permission_denied",
            "设备身份与令牌不匹配",
        );
    }
    if request.ops.len() > MAX_PUSH_OPS {
        return api_error(StatusCode::BAD_REQUEST, "invalid_request", "单批操作过多");
    }

    // 鉴权与设备身份确认后才解析链路 trace：外部传入值经 validate_external_id
    // 校验，非法丢弃并沿用/生成会话 trace；trace 不参与任何鉴权判断。
    let incoming_trace = request.trace_id.clone();
    let trace = resolve_session_trace(&ctx.trace_sessions, &device.id, incoming_trace.as_deref());
    let db = ctx.db.clone();
    let device_id = device.id.clone();
    let ops = request.ops;
    let trace_for_task = trace.clone();
    let result = tokio::task::spawn_blocking(move || {
        apply_push_with_trace(&db, &device_id, &ops, Some(&trace_for_task))
    })
    .await;
    match result {
        Ok(Ok(mut response)) => {
            // 回传会话解析后的合法 trace；非法请求值已在 resolve 阶段丢弃，不原样回显。
            response.trace_id = Some(trace.clone());
            let ack_len = response.ack.len();
            let conflict_len = response.conflicts.len();
            crate::diagnostics::event(
                crate::diagnostics::DiagLevel::Info,
                "mobile_sync",
                "push",
                "success",
            )
            .trace(&trace)
            .metadata("ack", serde_json::json!(ack_len))
            .metadata("conflicts", serde_json::json!(conflict_len))
            .emit();
            match serde_json::to_value(response) {
                Ok(value) => match encrypt_envelope(&key, AAD_PUSH, &value) {
                    Ok(envelope) => json_response(StatusCode::OK, envelope),
                    Err(error) => {
                        tracing::warn!("手机同步响应加密失败: {error}");
                        api_error(
                            StatusCode::INTERNAL_SERVER_ERROR,
                            "internal_error",
                            "同步处理失败，请重试",
                        )
                    }
                },
                Err(error) => {
                    tracing::warn!("手机同步响应序列化失败: {error}");
                    api_error(
                        StatusCode::INTERNAL_SERVER_ERROR,
                        "internal_error",
                        "同步处理失败，请重试",
                    )
                }
            }
        }
        Ok(Err(error)) => {
            crate::diagnostics::event(
                crate::diagnostics::DiagLevel::Warn,
                "mobile_sync",
                "push",
                "failed",
            )
            .trace(&trace)
            .from_error(&error)
            .emit();
            tracing::warn!("手机同步写入失败: {error}");
            api_error(
                StatusCode::INTERNAL_SERVER_ERROR,
                "internal_error",
                "同步处理失败，请重试",
            )
        }
        Err(join_error) => {
            crate::diagnostics::event(
                crate::diagnostics::DiagLevel::Error,
                "mobile_sync",
                "push",
                "failed",
            )
            .trace(&trace)
            .metadata("join", serde_json::json!(join_error.to_string()))
            .emit();
            tracing::warn!("手机同步写入任务异常: {join_error}");
            api_error(
                StatusCode::INTERNAL_SERVER_ERROR,
                "internal_error",
                "同步处理失败，请重试",
            )
        }
    }
}
