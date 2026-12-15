//! 手机接入服务：远程动作通道（S4.1）。
//!
//! 只有两个端点：提交一个白名单动作、查询它的状态。动作本身由
//! `mobile_sync::remote_actions` 解析、限流、执行与审计，本文件只负责
//! HTTP 层（鉴权、读体、把拒绝原因翻译成状态码）。设计见
//! `docs/mobile/21-remote-actions.md`。

use super::*;

/// 动作请求体上限：`clipboard.push` 允许 10 万字符，JSON 转义后仍要留足余量。
const MAX_ACTION_BODY: usize = 1024 * 1024;

/// `POST /v1/actions`：Bearer 设备令牌 → 受理/拒绝。
///
/// 202 = 已受理（结果要再查）；400/429/503 = 拒绝，`error` 为稳定错误码。
pub(crate) async fn handle_action_submit(
    req: Request<Incoming>,
    ctx: Arc<ServerCtx>,
    peer: SocketAddr,
) -> Response<Full<Bytes>> {
    let device = match authenticate_request(&req, &ctx, peer).await {
        Ok((device, _token_hash)) => device,
        Err(response) => return response,
    };
    let settings = crate::db::Settings::load(&ctx.db).unwrap_or_default();
    if !settings.mobile_sync_enabled {
        return api_error(
            StatusCode::SERVICE_UNAVAILABLE,
            "mobile_sync_disabled",
            "手机接入未开启，无法执行远程动作",
        );
    }
    let body = match read_body(req, MAX_ACTION_BODY).await {
        Ok(bytes) => bytes,
        Err(response) => return response,
    };
    let value: serde_json::Value = match serde_json::from_slice(&body) {
        Ok(value) => value,
        Err(_) => {
            return api_error(
                StatusCode::BAD_REQUEST,
                "invalid_json",
                "请求体不是合法 JSON",
            )
        }
    };
    match ctx.actions.submit(&ctx.db, &device, &value) {
        Ok(outcome) => {
            // 只在受理成功时记一行「谁让桌面做了什么」；拒绝由 remote_actions 自己审计。
            tracing::info!(
                "手机远程动作已受理：{}{}（设备 {}）",
                outcome.action.kind,
                if outcome.deduplicated { "（幂等复用）" } else { "" },
                device.name
            );
            json_response(
                StatusCode::ACCEPTED,
                json!({
                    "action": outcome.action,
                    "deduplicated": outcome.deduplicated,
                }),
            )
        }
        Err(reject) => {
            let mut response = api_error(
                StatusCode::from_u16(reject.status).unwrap_or(StatusCode::BAD_REQUEST),
                reject.code,
                &reject.message,
            );
            if reject.status == 429 {
                let retry = extract_retry_seconds(&reject.message);
                if let Ok(value) = hyper::header::HeaderValue::from_str(&retry) {
                    response.headers_mut().insert("Retry-After", value);
                }
            }
            response
        }
    }
}

/// `GET /v1/actions/{id}`：只能查本设备提交的动作，其余一律 404。
pub(crate) async fn handle_action_status(
    req: Request<Incoming>,
    ctx: Arc<ServerCtx>,
    peer: SocketAddr,
    action_id: &str,
) -> Response<Full<Bytes>> {
    let device = match authenticate_request(&req, &ctx, peer).await {
        Ok((device, _token_hash)) => device,
        Err(response) => return response,
    };
    match ctx.actions.status(&device.id, action_id) {
        Some(action) => json_response(StatusCode::OK, json!({ "action": action })),
        None => api_error(
            StatusCode::NOT_FOUND,
            "not_found",
            "动作不存在或已过期（桌面重启后记录会清空）",
        ),
    }
}

/// 从限流文案里取剩余秒数（`…请 42 秒后重试`），取不到就退回 1。
fn extract_retry_seconds(message: &str) -> String {
    message
        .split_whitespace()
        .find_map(|word| word.parse::<u64>().ok())
        .unwrap_or(1)
        .to_string()
}