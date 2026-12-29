//! 手机接入服务：pairing 领域。
//! 由 `server/mod.rs` 汇总；跨领域共享项见父模块。

use super::*;

pub(crate) async fn handle_pair(
    req: Request<Incoming>,
    ctx: Arc<ServerCtx>,
    peer: SocketAddr,
) -> Response<Full<Bytes>> {
    let _permit = match acquire_inflight(&ctx).await {
        Ok(p) => p,
        Err(resp) => return resp,
    };

    let body = match read_body(req, MAX_BODY).await {
        Ok(body) => body,
        Err(resp) => return resp,
    };
    let request: PairRequest = match serde_json::from_slice(&body) {
        Ok(request) => request,
        Err(_) => {
            return api_error(
                StatusCode::BAD_REQUEST,
                "invalid_request",
                "请求必须是 JSON，且包含 code / device_name / platform",
            )
        }
    };
    if request.code.trim().len() != 6 {
        return api_error(
            StatusCode::BAD_REQUEST,
            "invalid_request",
            "配对码必须是 6 位数字",
        );
    }

    let db = ctx.db.clone();
    let state = ctx.state.clone();
    let peer_ip = Some(peer.ip().to_string());
    let result =
        tokio::task::spawn_blocking(move || complete_pairing(&db, &state, request, peer_ip)).await;

    match result {
        Ok(Ok(outcome)) => json_response(
            StatusCode::OK,
            json!({
                "token": outcome.token,
                "device_id": outcome.device_id,
                "server_name": outcome.server_name,
                "api_version": outcome.api_version,
                "paired_at": outcome.paired_at,
            }),
        ),
        Ok(Err(PairFailure::InvalidCode)) => {
            tracing::info!("手机配对失败：配对码错误");
            api_error(
                StatusCode::UNAUTHORIZED,
                "invalid_code",
                "配对码错误，请核对桌面端显示",
            )
        }
        Ok(Err(PairFailure::TooManyAttempts)) => {
            tracing::warn!("手机配对失败：尝试次数过多");
            let mut resp = api_error(
                StatusCode::TOO_MANY_REQUESTS,
                "too_many_attempts",
                "尝试次数过多，请在桌面端重新生成配对码",
            );
            resp.headers_mut()
                .insert("Retry-After", hyper::header::HeaderValue::from_static("1"));
            resp
        }
        Ok(Err(PairFailure::Closed)) => api_error(
            StatusCode::CONFLICT,
            "pairing_closed",
            "配对已结束或已过期，请在桌面端重新生成配对码",
        ),
        Err(join_error) => {
            tracing::warn!("手机配对任务异常: {join_error}");
            api_error(
                StatusCode::INTERNAL_SERVER_ERROR,
                "internal_error",
                "配对处理失败，请重试",
            )
        }
    }
}

pub(crate) async fn handle_ping(
    req: Request<Incoming>,
    ctx: Arc<ServerCtx>,
    peer: SocketAddr,
) -> Response<Full<Bytes>> {
    let _permit = match acquire_inflight(&ctx).await {
        Ok(p) => p,
        Err(resp) => return resp,
    };
    let Some(token) = bearer_token(&req) else {
        return api_error(StatusCode::UNAUTHORIZED, "unauthorized", "缺少设备令牌");
    };
    let db = ctx.db.clone();
    let ip = Some(peer.ip().to_string());
    let device =
        tokio::task::spawn_blocking(move || authenticate_device(&db, &token, ip.as_deref())).await;

    match device {
        Ok(Ok(Some(device))) => {
            // Same-device address migration must verify the authenticated
            // desktop instance, not just the endpoint. Snapshot both display
            // identity fields in one lock; no anonymous identity exposure.
            let (instance_id, server_name) = {
                let inner = ctx.state.lock();
                (inner.instance_id.clone(), inner.server_name.clone())
            };
            json_response(
                StatusCode::OK,
                json!({
                    "ok": true,
                    "api_version": API_VERSION,
                    "server_name": server_name,
                    "instance_id": instance_id,
                    "device_id": device.id,
                    "device_name": device.name,
                    "now": chrono::Utc::now().to_rfc3339(),
                }),
            )
        },
        Ok(Ok(None)) => api_error(
            StatusCode::UNAUTHORIZED,
            "unauthorized",
            "设备令牌无效或已被撤销",
        ),
        Ok(Err(e)) => {
            tracing::warn!("手机心跳鉴权失败: {e}");
            api_error(
                StatusCode::INTERNAL_SERVER_ERROR,
                "internal_error",
                "服务器处理失败，请重试",
            )
        }
        Err(join_error) => {
            tracing::warn!("手机心跳任务异常: {join_error}");
            api_error(
                StatusCode::INTERNAL_SERVER_ERROR,
                "internal_error",
                "服务器处理失败，请重试",
            )
        }
    }
}
