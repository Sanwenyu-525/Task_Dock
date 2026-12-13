//! 手机接入服务：file_handlers 领域。
//! 由 `server/mod.rs` 汇总；跨领域共享项见父模块。

use super::*;

/// GET /v1/files：可下载的 `to_phone` 文件 + 本机上传记录。
pub(crate) async fn handle_files_list(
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
    let db = ctx.db.clone();
    let device_id = device.id.clone();
    let result = tokio::task::spawn_blocking(move || files::list_for_device(&db, &device_id)).await;
    let key = derive_key(&token_hash);
    match result {
        Ok(Ok(list)) => encrypted_response(&key, files::AAD_FILES_LIST, json!({ "files": list })),
        Ok(Err(error)) => file_error(error),
        Err(join_error) => {
            tracing::warn!("手机文件列表任务异常: {join_error}");
            api_error(
                StatusCode::INTERNAL_SERVER_ERROR,
                "internal_error",
                "文件处理失败，请重试",
            )
        }
    }
}

/// POST /v1/files：手机创建上传记录，返回分块参数。
pub(crate) async fn handle_file_create(
    req: Request<Incoming>,
    ctx: Arc<ServerCtx>,
    peer: SocketAddr,
    idempotent: bool,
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
    let envelope = match parse_envelope(&body) {
        Ok(value) => value,
        Err(response) => return response,
    };
    let aad = if idempotent {
        files::AAD_FILE_CREATE_IDEMPOTENT
    } else {
        files::AAD_FILE_CREATE
    };
    let data = match decrypt_envelope(&key, aad, &envelope) {
        Ok(value) => value,
        Err(reason) => {
            tracing::warn!("手机文件创建载荷解密失败: {reason}");
            return api_error(StatusCode::BAD_REQUEST, "invalid_request", "文件载荷无效");
        }
    };
    let request: CreateFileRequest = match serde_json::from_value(data) {
        Ok(value) => value,
        Err(_) => {
            return api_error(
                StatusCode::BAD_REQUEST,
                "invalid_request",
                "文件载荷字段不完整",
            )
        }
    };
    if idempotent && request.client_transfer_id.is_none() {
        return api_error(
            StatusCode::BAD_REQUEST,
            "invalid_request",
            "缺少 clientTransferId",
        );
    }

    let db = ctx.db.clone();
    let root = ctx.state.files_root().to_path_buf();
    let device_id = device.id.clone();
    let result = tokio::task::spawn_blocking(move || {
        if idempotent {
            files::create_upload_idempotent(
                &db,
                &root,
                &device_id,
                &request.name,
                request.size,
                request.client_transfer_id.as_deref().unwrap_or(""),
            )
        } else {
            files::create_upload(&db, &root, &device_id, &request.name, request.size)
        }
    })
    .await;
    match result {
        Ok(Ok(file)) => encrypted_response(&key, aad, json!({ "file": file })),
        Ok(Err(error)) => file_error(error),
        Err(join_error) => {
            tracing::warn!("手机文件创建任务异常: {join_error}");
            api_error(
                StatusCode::INTERNAL_SERVER_ERROR,
                "internal_error",
                "文件处理失败，请重试",
            )
        }
    }
}

/// GET /v1/files/{id}/chunk/{index}：下载一个分块（base64 放进加密信封）。
pub(crate) async fn handle_file_chunk_download(
    req: Request<Incoming>,
    ctx: Arc<ServerCtx>,
    peer: SocketAddr,
    id: String,
    index: u64,
) -> Response<Full<Bytes>> {
    let _permit = match acquire_inflight(&ctx).await {
        Ok(permit) => permit,
        Err(response) => return response,
    };
    let (device, token_hash) = match authenticate_request(&req, &ctx, peer).await {
        Ok(value) => value,
        Err(response) => return response,
    };
    let aad = files::aad_file_chunk("GET", &id, index);
    let db = ctx.db.clone();
    let root = ctx.state.files_root().to_path_buf();
    let device_id = device.id.clone();
    let result = tokio::task::spawn_blocking(move || {
        files::read_chunk(&db, &root, Some(&device_id), &id, index)
    })
    .await;
    let key = derive_key(&token_hash);
    match result {
        Ok(Ok(bytes)) => encrypted_response(
            &key,
            &aad,
            json!({ "index": index, "data": STANDARD.encode(bytes) }),
        ),
        Ok(Err(error)) => file_error(error),
        Err(join_error) => {
            tracing::warn!("手机文件分块读取任务异常: {join_error}");
            api_error(
                StatusCode::INTERNAL_SERVER_ERROR,
                "internal_error",
                "文件处理失败，请重试",
            )
        }
    }
}

/// POST /v1/files/{id}/chunk/{index}：上传一个分块。
pub(crate) async fn handle_file_chunk_upload(
    req: Request<Incoming>,
    ctx: Arc<ServerCtx>,
    peer: SocketAddr,
    id: String,
    index: u64,
) -> Response<Full<Bytes>> {
    let _permit = match acquire_inflight(&ctx).await {
        Ok(permit) => permit,
        Err(response) => return response,
    };
    let (device, token_hash) = match authenticate_request(&req, &ctx, peer).await {
        Ok(value) => value,
        Err(response) => return response,
    };
    let body = match read_body(req, FILE_CHUNK_BODY_MAX).await {
        Ok(body) => body,
        Err(response) => return response,
    };
    let key = derive_key(&token_hash);
    let aad = files::aad_file_chunk("POST", &id, index);
    let envelope = match parse_envelope(&body) {
        Ok(value) => value,
        Err(response) => return response,
    };
    let data = match decrypt_envelope(&key, &aad, &envelope) {
        Ok(value) => value,
        Err(reason) => {
            tracing::warn!("手机文件分块载荷解密失败: {reason}");
            return api_error(StatusCode::BAD_REQUEST, "invalid_request", "文件载荷无效");
        }
    };
    let payload: ChunkPayload = match serde_json::from_value(data) {
        Ok(value) => value,
        Err(_) => {
            return api_error(
                StatusCode::BAD_REQUEST,
                "invalid_request",
                "文件分块字段不完整",
            )
        }
    };
    let bytes = match STANDARD.decode(payload.data) {
        Ok(bytes) => bytes,
        Err(_) => {
            return api_error(
                StatusCode::BAD_REQUEST,
                "invalid_request",
                "文件分块不是合法 base64",
            )
        }
    };
    if bytes.is_empty() || bytes.len() as u64 > files::CHUNK_BYTES {
        return api_error(
            StatusCode::BAD_REQUEST,
            "invalid_request",
            "文件分块长度非法",
        );
    }

    let db = ctx.db.clone();
    let device_id = device.id.clone();
    let result = tokio::task::spawn_blocking(move || {
        files::write_chunk(&db, &device_id, &id, index, &bytes)
    })
    .await;
    match result {
        Ok(Ok(file)) => encrypted_response(&key, &aad, json!({ "file": file })),
        Ok(Err(error)) => file_error(error),
        Err(join_error) => {
            tracing::warn!("手机文件分块写入任务异常: {join_error}");
            api_error(
                StatusCode::INTERNAL_SERVER_ERROR,
                "internal_error",
                "文件处理失败，请重试",
            )
        }
    }
}

/// POST /v1/files/{id}/complete：校验并落盘到 inbox。
pub(crate) async fn handle_file_complete(
    req: Request<Incoming>,
    ctx: Arc<ServerCtx>,
    peer: SocketAddr,
    id: String,
) -> Response<Full<Bytes>> {
    let _permit = match acquire_inflight(&ctx).await {
        Ok(permit) => permit,
        Err(response) => return response,
    };
    let (device, token_hash) = match authenticate_request(&req, &ctx, peer).await {
        Ok(value) => value,
        Err(response) => return response,
    };
    let body = match read_body(req, MAX_BODY).await {
        Ok(body) => body,
        Err(response) => return response,
    };
    let key = derive_key(&token_hash);
    let aad = files::aad_file_complete(&id);
    let envelope = match parse_envelope(&body) {
        Ok(value) => value,
        Err(response) => return response,
    };
    if let Err(reason) = decrypt_envelope(&key, &aad, &envelope) {
        tracing::warn!("手机文件完成载荷解密失败: {reason}");
        return api_error(StatusCode::BAD_REQUEST, "invalid_request", "文件载荷无效");
    }

    let db = ctx.db.clone();
    let root = ctx.state.files_root().to_path_buf();
    let device_id = device.id.clone();
    let result =
        tokio::task::spawn_blocking(move || files::complete_upload(&db, &root, &device_id, &id))
            .await;
    match result {
        Ok(Ok(file)) => encrypted_response(&key, &aad, json!({ "file": file })),
        Ok(Err(error)) => file_error(error),
        Err(join_error) => {
            tracing::warn!("手机文件完成落盘任务异常: {join_error}");
            api_error(
                StatusCode::INTERNAL_SERVER_ERROR,
                "internal_error",
                "文件处理失败，请重试",
            )
        }
    }
}

/// POST /v1/files/{id}/delete：删除记录与磁盘副本（手机可删自己的上传/已下载文件）。
pub(crate) async fn handle_file_delete(
    req: Request<Incoming>,
    ctx: Arc<ServerCtx>,
    peer: SocketAddr,
    id: String,
) -> Response<Full<Bytes>> {
    let _permit = match acquire_inflight(&ctx).await {
        Ok(permit) => permit,
        Err(response) => return response,
    };
    let (device, token_hash) = match authenticate_request(&req, &ctx, peer).await {
        Ok(value) => value,
        Err(response) => return response,
    };
    let body = match read_body(req, MAX_BODY).await {
        Ok(body) => body,
        Err(response) => return response,
    };
    let key = derive_key(&token_hash);
    let aad = files::aad_file_delete(&id);
    let envelope = match parse_envelope(&body) {
        Ok(value) => value,
        Err(response) => return response,
    };
    if let Err(reason) = decrypt_envelope(&key, &aad, &envelope) {
        tracing::warn!("手机文件删除载荷解密失败: {reason}");
        return api_error(StatusCode::BAD_REQUEST, "invalid_request", "文件载荷无效");
    }

    let db = ctx.db.clone();
    let root = ctx.state.files_root().to_path_buf();
    let device_id = device.id.clone();
    let result =
        tokio::task::spawn_blocking(move || files::delete_file(&db, &root, Some(&device_id), &id))
            .await;
    match result {
        Ok(Ok(deleted)) => encrypted_response(&key, &aad, json!({ "deleted": deleted })),
        Ok(Err(error)) => file_error(error),
        Err(join_error) => {
            tracing::warn!("手机文件删除任务异常: {join_error}");
            api_error(
                StatusCode::INTERNAL_SERVER_ERROR,
                "internal_error",
                "文件处理失败，请重试",
            )
        }
    }
}

/// POST /v1/files/{id}/shelf：把本设备已上传完成的文件以托管副本导入桌面暂存架。
///
/// 与删除接口同一套鉴权：记录方向/归属/状态由 `files::import_to_shelf` 再校验，
/// 手机端只能引用传输记录 ID，不能指定任何桌面路径。`group_id` 缺省表示默认分组；
/// 传入不存在的分组会在复制前失败，不留下条目。
pub(crate) async fn handle_file_shelf(
    req: Request<Incoming>,
    ctx: Arc<ServerCtx>,
    peer: SocketAddr,
    id: String,
) -> Response<Full<Bytes>> {
    let _permit = match acquire_inflight(&ctx).await {
        Ok(permit) => permit,
        Err(response) => return response,
    };
    let (device, token_hash) = match authenticate_request(&req, &ctx, peer).await {
        Ok(value) => value,
        Err(response) => return response,
    };
    let body = match read_body(req, MAX_BODY).await {
        Ok(body) => body,
        Err(response) => return response,
    };
    let key = derive_key(&token_hash);
    let aad = files::aad_file_shelf(&id);
    let envelope = match parse_envelope(&body) {
        Ok(value) => value,
        Err(response) => return response,
    };
    let payload = match decrypt_envelope(&key, &aad, &envelope) {
        Ok(value) => value,
        Err(reason) => {
            tracing::warn!("手机暂存架导入载荷解密失败: {reason}");
            return api_error(StatusCode::BAD_REQUEST, "invalid_request", "文件载荷无效");
        }
    };
    let group_id = match payload.get("group_id") {
        None | Some(Value::Null) => None,
        Some(Value::String(value)) => {
            let trimmed = value.trim();
            if trimmed.is_empty() {
                None
            } else if trimmed.chars().count() > 128 {
                return api_error(StatusCode::BAD_REQUEST, "invalid_request", "暂存分组不合法");
            } else {
                Some(trimmed.to_string())
            }
        }
        Some(_) => {
            return api_error(StatusCode::BAD_REQUEST, "invalid_request", "暂存分组不合法");
        }
    };

    let db = ctx.db.clone();
    let files_root = ctx.state.files_root().to_path_buf();
    let shelf_root = ctx.state.data_dir().join("shelf");
    let device_id = device.id.clone();
    let result = tokio::task::spawn_blocking(move || {
        files::import_to_shelf(
            &db,
            &files_root,
            &shelf_root,
            &device_id,
            &id,
            group_id.as_deref(),
        )
    })
    .await;
    match result {
        Ok(Ok(file)) => encrypted_response(&key, &aad, json!({ "file": file })),
        Ok(Err(error)) => file_error(error),
        Err(join_error) => {
            tracing::warn!("手机暂存架导入任务异常: {join_error}");
            api_error(
                StatusCode::INTERNAL_SERVER_ERROR,
                "internal_error",
                "文件处理失败，请重试",
            )
        }
    }
}

/// GET /v1/shelf/groups：已配对设备读取有效暂存分组（只读，用于手机选择导入位置）。
///
/// 只回分组元数据（id/name/builtin），不回条目数/排序/路径；与同步/文件接口
/// 共用 Bearer 鉴权与加密信封。
pub(crate) async fn handle_shelf_groups(
    req: Request<Incoming>,
    ctx: Arc<ServerCtx>,
    peer: SocketAddr,
) -> Response<Full<Bytes>> {
    let _permit = match acquire_inflight(&ctx).await {
        Ok(permit) => permit,
        Err(response) => return response,
    };
    let (_device, token_hash) = match authenticate_request(&req, &ctx, peer).await {
        Ok(value) => value,
        Err(response) => return response,
    };
    let key = derive_key(&token_hash);
    let db = ctx.db.clone();
    let result = tokio::task::spawn_blocking(move || shelf::list_groups(&db)).await;
    match result {
        Ok(Ok(groups)) => {
            // 契约 2.2：只回 id/name/builtin；不下发 item_count（暂存架条目总数）与 sort_order。
            let payload = json!({
                "groups": groups
                    .iter()
                    .map(|g| json!({ "id": g.id, "name": g.name, "builtin": g.builtin }))
                    .collect::<Vec<_>>()
            });
            encrypted_response(&key, files::AAD_SHELF_GROUPS, payload)
        }
        Ok(Err(error)) => file_error(error),
        Err(join_error) => {
            tracing::warn!("手机暂存分组读取任务异常: {join_error}");
            api_error(
                StatusCode::INTERNAL_SERVER_ERROR,
                "internal_error",
                "读取暂存分组失败，请重试",
            )
        }
    }
}
