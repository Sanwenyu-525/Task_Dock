//! 手机接入服务：cast 领域（投屏票据签发）。
//!
//! 只做一件事：已鉴权设备换取一张**一次性投屏票据**。真正的帧流走独立端口
//! （`mobile_sync::cast`），这里不碰帧，也不把票据写库/写日志。

use super::*;

use crate::mobile_sync::cast;

/// `POST /v1/cast/ticket`：Bearer 设备令牌 → 一次性票据 + 端口 + 指纹。
///
/// 票据 60 秒有效、单次使用；已有投屏会话时返回 `cast_busy`（同时只允许一个）。
pub(crate) async fn handle_cast_ticket(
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
            "cast_disabled",
            "手机接入未开启，无法投屏",
        );
    }
    let Some(port) = cast::cast_port_for(settings.mobile_sync_port) else {
        return api_error(
            StatusCode::SERVICE_UNAVAILABLE,
            "cast_unavailable",
            "投屏端口不可用（端口号越界）",
        );
    };
    if ctx.cast.has_session() || ctx.control.is_busy() {
        return api_error(
            StatusCode::CONFLICT,
            "cast_busy",
            "已有投屏或受控会话在进行，请先停止",
        );
    }
    let (ticket, expires_in) = ctx.cast.issue_ticket(&device.id, &device.name);
    tracing::info!("手机投屏：为设备 {} 签发票据（60s 内单次有效）", device.name);
    json_response(
        StatusCode::OK,
        json!({
            "port": port,
            "ticket": ticket,
            "expires_in": expires_in,
            "fingerprint": ctx.tls.fingerprint(),
            "max_fps": cast::DEFAULT_MAX_FPS,
        }),
    )
}