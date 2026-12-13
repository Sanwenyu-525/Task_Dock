//! 手机接入服务：file_routes 领域。
//! 由 `server/mod.rs` 汇总；跨领域共享项见父模块。

use super::*;

/// 文件互传子路由：与同步接口共用 Bearer 鉴权与加密信封。
pub(crate) enum FileRoute {
    List,
    Create,
    CreateIdempotent,
    DownloadChunk {
        id: String,
        index: u64,
    },
    UploadChunk {
        id: String,
        index: u64,
    },
    Complete {
        id: String,
    },
    Delete {
        id: String,
    },
    /// 把本设备已上传完成的文件以托管副本导入桌面暂存架。
    Shelf {
        id: String,
    },
}

pub(crate) enum FileRouteMatch {
    Route(FileRoute),
    NotFound,
    MethodNotAllowed,
}

pub(crate) fn is_file_id(value: &str) -> bool {
    value.len() == 32 && value.bytes().all(|byte| byte.is_ascii_hexdigit())
}

/// 解析文件路由；`None` 表示不是文件路径，交回通用路由。
pub(crate) fn parse_file_route(method: &str, path: &str) -> Option<FileRouteMatch> {
    // 旧服务会把 uploads 当作非法文件 ID 返回 404，绝不会走旧的非幂等创建。
    if path == "/v1/files/uploads" {
        return Some(match method {
            "POST" => FileRouteMatch::Route(FileRoute::CreateIdempotent),
            _ => FileRouteMatch::MethodNotAllowed,
        });
    }
    if path == "/v1/files" {
        return Some(match method {
            "GET" => FileRouteMatch::Route(FileRoute::List),
            "POST" => FileRouteMatch::Route(FileRoute::Create),
            _ => FileRouteMatch::MethodNotAllowed,
        });
    }
    let rest = path.strip_prefix("/v1/files/")?;
    let segments: Vec<&str> = rest.split('/').collect();
    let id = segments.first().copied().unwrap_or("");
    if !is_file_id(id) {
        return Some(FileRouteMatch::NotFound);
    }
    let route = match (method, segments.as_slice()) {
        ("GET", [_, "chunk", index]) => {
            index
                .parse::<u64>()
                .ok()
                .map(|index| FileRoute::DownloadChunk {
                    id: id.to_string(),
                    index,
                })
        }
        ("POST", [_, "chunk", index]) => {
            index
                .parse::<u64>()
                .ok()
                .map(|index| FileRoute::UploadChunk {
                    id: id.to_string(),
                    index,
                })
        }
        ("POST", [_, "complete"]) => Some(FileRoute::Complete { id: id.to_string() }),
        ("POST", [_, "delete"]) => Some(FileRoute::Delete { id: id.to_string() }),
        ("POST", [_, "shelf"]) => Some(FileRoute::Shelf { id: id.to_string() }),
        _ => None,
    };
    Some(match route {
        Some(route) => FileRouteMatch::Route(route),
        None => FileRouteMatch::MethodNotAllowed,
    })
}

pub(crate) async fn dispatch_file_route(
    route: FileRoute,
    req: Request<Incoming>,
    ctx: Arc<ServerCtx>,
    peer: SocketAddr,
) -> Response<Full<Bytes>> {
    match route {
        FileRoute::List => handle_files_list(req, ctx, peer).await,
        FileRoute::Create => handle_file_create(req, ctx, peer, false).await,
        FileRoute::CreateIdempotent => handle_file_create(req, ctx, peer, true).await,
        FileRoute::DownloadChunk { id, index } => {
            handle_file_chunk_download(req, ctx, peer, id, index).await
        }
        FileRoute::UploadChunk { id, index } => {
            handle_file_chunk_upload(req, ctx, peer, id, index).await
        }
        FileRoute::Complete { id } => handle_file_complete(req, ctx, peer, id).await,
        FileRoute::Delete { id } => handle_file_delete(req, ctx, peer, id).await,
        FileRoute::Shelf { id } => handle_file_shelf(req, ctx, peer, id).await,
    }
}

/// 加密 JSON 响应：文件接口与同步接口一样，业务字段不进明文。
pub(crate) fn encrypted_response(key: &[u8; 32], aad: &str, value: Value) -> Response<Full<Bytes>> {
    match encrypt_envelope(key, aad, &value) {
        Ok(envelope) => json_response(StatusCode::OK, envelope),
        Err(error) => {
            tracing::warn!("手机文件互传响应加密失败: {error}");
            api_error(
                StatusCode::INTERNAL_SERVER_ERROR,
                "internal_error",
                "文件处理失败，请重试",
            )
        }
    }
}

pub(crate) fn file_error(error: AppError) -> Response<Full<Bytes>> {
    match error {
        AppError::NotFound(message) => api_error(StatusCode::NOT_FOUND, "not_found", &message),
        AppError::Conflict(message) => api_error(StatusCode::CONFLICT, "conflict", &message),
        AppError::Validation(message) => {
            api_error(StatusCode::BAD_REQUEST, "invalid_request", &message)
        }
        other => {
            tracing::warn!("手机文件互传失败: {other}");
            api_error(
                StatusCode::INTERNAL_SERVER_ERROR,
                "internal_error",
                "文件处理失败，请重试",
            )
        }
    }
}

pub(crate) fn parse_envelope(body: &[u8]) -> Result<Value, Response<Full<Bytes>>> {
    serde_json::from_slice(body).map_err(|_| {
        api_error(
            StatusCode::BAD_REQUEST,
            "invalid_request",
            "请求必须是加密信封 JSON",
        )
    })
}

#[derive(serde::Deserialize)]
pub(crate) struct CreateFileRequest {
    pub(crate) name: String,
    pub(crate) size: u64,
    #[serde(rename = "clientTransferId")]
    pub(crate) client_transfer_id: Option<String>,
}

#[derive(serde::Deserialize)]
pub(crate) struct ChunkPayload {
    pub(crate) data: String,
}

#[cfg(test)]
#[path = "tests/upload_protocol.rs"]
mod upload_protocol;
