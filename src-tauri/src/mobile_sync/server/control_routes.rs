//! 手机接入服务：control 领域（3B 手机被控的会话请求 / 票据 / 取消）。
//!
//! 端点与边界见 `docs/mobile/22-android-remote-control.md` §5：
//! - 全部要求 Bearer 设备令牌，且 `mobile_sync_enabled` 已开启；
//! - `request`：校验设备身份签名，创建 120s 待认证会话；
//! - `ticket`：校验并锁定手持本机认证 grant（≤60s、单次消费），返回绑定会话的投屏票据；
//! - `cancel`：手机取消尚未进入受控状态的会话。
//!
//! 这里不写库、不打日志记录请求体 / 签名 / grant / 票据；错误只回稳定错误码。

use super::*;

use serde::Deserialize;

use crate::db::Settings;
use crate::mobile_sync::cast;
use crate::mobile_sync::control::protocol::{SessionRequestBody, TicketRequestBody};
use crate::mobile_sync::control::ControlError;

/// 控制路由请求体上限：与 22 号文档一致 4KB（会话请求 + Ed25519 签名 + grant），不放大攻击面。
const MAX_CONTROL_BODY: usize = 4 * 1024;

#[derive(Debug, Deserialize)]
struct CancelBody {
    session_id: String,
    #[serde(default)]
    reason: String,
}

fn control_error_response(error: ControlError) -> Response<Full<Bytes>> {
    let status = StatusCode::from_u16(error.status()).unwrap_or(StatusCode::BAD_REQUEST);
    api_error(status, error.code(), error.message())
}

/// 鉴权 + 解析 JSON 请求体的共用前置；失败直接返回错误响应。
async fn authorize_control_request(
    req: Request<Incoming>,
    ctx: &Arc<ServerCtx>,
    peer: SocketAddr,
) -> Result<(MobileDevice, serde_json::Value), Response<Full<Bytes>>> {
    let (device, _token_hash) = authenticate_request(&req, ctx, peer).await?;
    let settings = Settings::load(&ctx.db).unwrap_or_default();
    if !settings.mobile_sync_enabled {
        return Err(control_error_response(ControlError::Disabled));
    }
    let body = read_body(req, MAX_CONTROL_BODY).await?;
    match serde_json::from_slice::<serde_json::Value>(&body) {
        Ok(value) if value.is_object() => Ok((device, value)),
        _ => Err(control_error_response(ControlError::InvalidRequest)),
    }
}

/// `POST /v1/control/session/request`
pub(crate) async fn handle_control_session_request(
    req: Request<Incoming>,
    ctx: Arc<ServerCtx>,
    peer: SocketAddr,
) -> Response<Full<Bytes>> {
    let (device, value) = match authorize_control_request(req, &ctx, peer).await {
        Ok(pair) => pair,
        Err(response) => return response,
    };
    let body: SessionRequestBody = match serde_json::from_value(value) {
        Ok(body) => body,
        Err(_) => return control_error_response(ControlError::InvalidRequest),
    };
    // 3A 投屏或其它受控会话进行中时直接拒绝（同时只允许一个）。
    if ctx.cast.has_session() {
        return control_error_response(ControlError::Busy);
    }
    match ctx.control.request_session(&device.id, &device.name, body) {
        Ok(outcome) => {
            tracing::info!("手机被控：设备 {} 发起会话请求，等待手机本机认证", device.name);
            json_response(
                StatusCode::OK,
                json!({
                    "ok": true,
                    "session_id": outcome.session_id,
                    "nonce": outcome.nonce,
                    "expires_at": outcome.expires_at,
                    "scopes": outcome.scopes,
                }),
            )
        }
        Err(error) => control_error_response(error),
    }
}

/// `POST /v1/control/session/ticket`
pub(crate) async fn handle_control_session_ticket(
    req: Request<Incoming>,
    ctx: Arc<ServerCtx>,
    peer: SocketAddr,
) -> Response<Full<Bytes>> {
    let (device, value) = match authorize_control_request(req, &ctx, peer).await {
        Ok(pair) => pair,
        Err(response) => return response,
    };
    let body: TicketRequestBody = match serde_json::from_value(value) {
        Ok(body) => body,
        Err(_) => return control_error_response(ControlError::InvalidRequest),
    };
    let settings = Settings::load(&ctx.db).unwrap_or_default();
    let Some(port) = cast::cast_port_for(settings.mobile_sync_port) else {
        return control_error_response(ControlError::Disabled);
    };
    if ctx.cast.has_session() {
        return control_error_response(ControlError::Busy);
    }
    match ctx
        .control
        .authorize_grant(&device.id, &body.session_id, body.grant)
    {
        Ok(authorized) => {
            let (ticket, expires_in) = ctx.cast.issue_control_ticket(
                &device.id,
                &device.name,
                &authorized.session_id,
            );
            tracing::info!(
                "手机被控：设备 {} 本机认证授权已通过，签发绑定会话票据（60s 内单次有效）",
                device.name
            );
            json_response(
                StatusCode::OK,
                json!({
                    "port": port,
                    "ticket": ticket,
                    "expires_in": expires_in,
                    "fingerprint": ctx.tls.fingerprint(),
                    "max_fps": cast::DEFAULT_MAX_FPS,
                    "control": {
                        "session_id": authorized.session_id,
                        "scopes": authorized.scopes,
                    },
                }),
            )
        }
        Err(error) => control_error_response(error),
    }
}

/// `POST /v1/control/session/cancel`
pub(crate) async fn handle_control_session_cancel(
    req: Request<Incoming>,
    ctx: Arc<ServerCtx>,
    peer: SocketAddr,
) -> Response<Full<Bytes>> {
    let (device, value) = match authorize_control_request(req, &ctx, peer).await {
        Ok(pair) => pair,
        Err(response) => return response,
    };
    let body: CancelBody = match serde_json::from_value(value) {
        Ok(body) => body,
        Err(_) => return control_error_response(ControlError::InvalidRequest),
    };
    match ctx.control.cancel(&device.id, &body.session_id, &body.reason) {
        Ok(()) => {
            tracing::info!("手机被控：设备 {} 取消待认证会话", device.name);
            json_response(StatusCode::OK, json!({ "ok": true }))
        }
        Err(error) => control_error_response(error),
    }
}