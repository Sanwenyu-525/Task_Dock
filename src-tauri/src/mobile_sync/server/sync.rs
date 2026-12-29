//! 手机接入服务：sync 领域。
//! 由 `server/mod.rs` 汇总；跨领域共享项见父模块。

use super::*;
use crate::mobile_sync::sync::{pull_with_remote_permit,apply_push_with_remote_permit,permit_rejection,PermitRejection};

pub(super) fn guard_response(error:&AppError)->Option<Response<Full<Bytes>>> {
    match permit_rejection(error)? {
        PermitRejection::Unauthorized=>Some(api_error(StatusCode::UNAUTHORIZED,"unauthorized","设备令牌无效或已被撤销")),
        PermitRejection::Disabled=>Some(api_error(StatusCode::FORBIDDEN,"sync_disabled","手机同步已关闭")),
        PermitRejection::Retry=>{
            let mut response=api_error(StatusCode::SERVICE_UNAVAILABLE,"sync_epoch_changed","同步数据正在恢复或版本已变化，请重试");
            response.headers_mut().insert("Retry-After",hyper::header::HeaderValue::from_static("1"));
            Some(response)
        }
    }
}

// Deterministic one-shot pause for a uniquely identified fixture peer only.
#[cfg(test)]
type AuthPause = (tokio::sync::oneshot::Sender<()>, tokio::sync::oneshot::Receiver<()>);
#[cfg(test)]
fn auth_pauses() -> &'static Mutex<HashMap<String, AuthPause>> {
    static PAUSES: std::sync::OnceLock<Mutex<HashMap<String, AuthPause>>> = std::sync::OnceLock::new();
    PAUSES.get_or_init(|| Mutex::new(HashMap::new()))
}
#[cfg(test)]
pub(crate) fn register_sync_auth_pause(device_id: &str) -> (tokio::sync::oneshot::Receiver<()>, tokio::sync::oneshot::Sender<()>) {
    let (reached_tx, reached_rx) = tokio::sync::oneshot::channel();
    let (resume_tx, resume_rx) = tokio::sync::oneshot::channel();
    assert!(auth_pauses().lock().unwrap().insert(device_id.to_owned(), (reached_tx,resume_rx)).is_none());
    (reached_rx,resume_tx)
}
#[cfg(test)]
async fn pause_after_sync_auth(device_id: &str) {
    let pause = auth_pauses().lock().unwrap().remove(device_id);
    if let Some((reached,resume)) = pause {
        let _ = reached.send(());
        let _ = tokio::time::timeout(Duration::from_secs(10),resume).await;
    }
}

/// 解析 `since` / `limit` / `entities`；非法值按默认值处理，不把解析细节回给客户端。
///
/// `entities` 是手机声明的附加实体能力（逗号分隔，兼容 `%2C` 编码），只保留白名单内的
/// 小说实体并去重保序；未知值静默忽略，不会报错也不会影响默认实体的下发。
pub(crate) fn parse_pull_query(query: Option<&str>) -> (i64, usize, Vec<String>) {
    let mut since = 0i64;
    let mut limit = MAX_PULL_LIMIT;
    let mut entities: Vec<String> = Vec::new();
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
                "entities" => {
                    let decoded = value.replace("%2C", ",").replace("%2c", ",");
                    for item in decoded.split(',') {
                        let name = item.trim();
                        if (crate::mobile_sync::novel_sync::is_entity(name) || name == "novel_annotation")
                            && !entities.iter().any(|existing| existing == name)
                        {
                            entities.push(name.to_string());
                        }
                    }
                }
                _ => {}
            }
        }
    }
    (since, limit, entities)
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
    let permit = match authenticate_sync_request(&req, &ctx, peer).await {
        Ok(value) => value,
        Err(response) => return response,
    };
    #[cfg(test)]
    pause_after_sync_auth(permit.device_id()).await;
    // 链路 trace 在鉴权之后解析：trace 不参与设备信任判断，只做诊断关联。
    let trace = resolve_session_trace(&ctx.trace_sessions, permit.device_id(), None);
    let (since, limit, entities) = parse_pull_query(req.uri().query());
    let db = ctx.db.clone();
    let trace_for_task = trace.clone();
    let key = derive_key(permit.token_hash());
    let result = tokio::task::spawn_blocking(move || {
        pull_with_remote_permit(&db,since,limit,Some(&trace_for_task),&entities,&permit)
    }).await;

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
            if let Some(response)=guard_response(&error) { return response; }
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
    let permit = match authenticate_sync_request(&req, &ctx, peer).await {
        Ok(value) => value,
        Err(response) => return response,
    };
    #[cfg(test)]
    pause_after_sync_auth(permit.device_id()).await;
    let body = match read_body(req, SYNC_MAX_BODY).await {
        Ok(body) => body,
        Err(response) => return response,
    };
    let key = derive_key(permit.token_hash());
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
    if request.device_id != permit.device_id() {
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
    let trace = resolve_session_trace(&ctx.trace_sessions, permit.device_id(), incoming_trace.as_deref());
    let db = ctx.db.clone();
    let ops = request.ops;
    let trace_for_task = trace.clone();
    let result = tokio::task::spawn_blocking(move || {
        apply_push_with_remote_permit(&db,&ops,Some(&trace_for_task),&permit)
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
            if let Some(response)=guard_response(&error) { return response; }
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

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parse_pull_query_reads_novel_capabilities_and_ignores_unknown() {
        // 不传 entities：与旧请求完全一致，只返回空能力列表。
        let (since, limit, entities) = parse_pull_query(Some("since=7&limit=50"));
        assert_eq!((since, limit), (7, 50));
        assert!(entities.is_empty());

        // 逗号分隔、重复项去重、未知项静默忽略、空白容忍。
        let (_, _, entities) = parse_pull_query(Some(
            "since=0&entities=novel_chapter,novel_project,evil,novel_chapter",
        ));
        assert_eq!(entities, vec!["novel_chapter", "novel_project"]);

        // 客户端对逗号做了 URL 编码（%2C / %2c）。
        let (_, _, entities) =
            parse_pull_query(Some("entities=novel_volume%2Cnovel_chapter%2Cnovel_project"));
        assert_eq!(entities, vec!["novel_volume", "novel_chapter", "novel_project"]);

        // 不传 query 或不传 entities 时能力列表为空。
        assert!(parse_pull_query(None).2.is_empty());
        assert!(parse_pull_query(Some("since=3")).2.is_empty());
    }
}
