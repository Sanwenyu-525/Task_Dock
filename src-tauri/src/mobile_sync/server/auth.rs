//! 手机接入服务：auth 领域。
//! 由 `server/mod.rs` 汇总；跨领域共享项见父模块。

use super::*;
use crate::mobile_sync::{authenticate_sync_device,sync::RemoteSyncPermit};

/// Only the two TLS sync endpoints use the restore-aware permit.
pub(crate) async fn authenticate_sync_request(
    req:&Request<Incoming>,ctx:&Arc<ServerCtx>,peer:SocketAddr,
)->Result<RemoteSyncPermit,Response<Full<Bytes>>> {
    let Some(token)=bearer_token(req) else {
        return Err(api_error(StatusCode::UNAUTHORIZED,"unauthorized","缺少设备令牌"));
    };
    let db=ctx.db.clone(); let ip=peer.ip().to_string();
    match tokio::task::spawn_blocking(move || authenticate_sync_device(&db,&token,Some(&ip))).await {
        Ok(Ok(Some(permit)))=>Ok(permit),
        Ok(Ok(None))=>Err(api_error(StatusCode::UNAUTHORIZED,"unauthorized","设备令牌无效或已被撤销")),
        _=>Err(api_error(StatusCode::INTERNAL_SERVER_ERROR,"internal_error","服务器处理失败，请重试")),
    }
}

/// Bearer 鉴权：成功时同时返回设备与令牌哈希（后者用于派生同步密钥）。
///
/// 令牌哈希只在本进程内用于 KDF，不回写响应、不写日志。
pub(crate) async fn authenticate_request(
    req: &Request<Incoming>,
    ctx: &Arc<ServerCtx>,
    peer: SocketAddr,
) -> Result<(MobileDevice, String), Response<Full<Bytes>>> {
    let Some(token) = bearer_token(req) else {
        return Err(api_error(
            StatusCode::UNAUTHORIZED,
            "unauthorized",
            "缺少设备令牌",
        ));
    };
    let token_hash = hash_token(&token);
    let db = ctx.db.clone();
    let ip = Some(peer.ip().to_string());
    let result =
        tokio::task::spawn_blocking(move || authenticate_device(&db, &token, ip.as_deref())).await;
    match result {
        Ok(Ok(Some(device))) => Ok((device, token_hash)),
        Ok(Ok(None)) => Err(api_error(
            StatusCode::UNAUTHORIZED,
            "unauthorized",
            "设备令牌无效或已被撤销",
        )),
        Ok(Err(error)) => {
            tracing::warn!("手机同步鉴权失败: {error}");
            Err(api_error(
                StatusCode::INTERNAL_SERVER_ERROR,
                "internal_error",
                "服务器处理失败，请重试",
            ))
        }
        Err(join_error) => {
            tracing::warn!("手机同步鉴权任务异常: {join_error}");
            Err(api_error(
                StatusCode::INTERNAL_SERVER_ERROR,
                "internal_error",
                "服务器处理失败，请重试",
            ))
        }
    }
}
