//! 手机接入服务：router 领域。
//! 由 `server/mod.rs` 汇总；跨领域共享项见父模块。

use super::*;

/// 从 `/v1/actions/{id}` 里取动作 ID。
///
/// 只接受单段、非空、32 位十六进制（动作 ID 由服务端生成，形状固定）；
/// 形状不对就当接口不存在，避免把任意路径当资源探测。
fn action_id_from_path(path: &str) -> Option<String> {
    let rest = path.strip_prefix("/v1/actions/")?;
    if rest.is_empty() || rest.contains('/') {
        return None;
    }
    let bytes = rest.as_bytes();
    if bytes.len() != 32 || !bytes.iter().all(|b| b.is_ascii_hexdigit()) {
        return None;
    }
    Some(rest.to_ascii_lowercase())
}

pub(crate) async fn handle_health() -> Response<Full<Bytes>> {
    json_response(
        StatusCode::OK,
        json!({ "ok": true, "service": "taskdock-mobile-sync", "api_version": API_VERSION }),
    )
}

pub(crate) async fn route(
    req: Request<Incoming>,
    ctx: Arc<ServerCtx>,
    peer: SocketAddr,
) -> Result<Response<Full<Bytes>>, Infallible> {
    let method = req.method().clone();
    let path = req.uri().path().to_string();

    // 文件互传子路由先于通用路由解析：路径带 id/分块序号，不能走精确匹配。
    if let Some(parsed) = parse_file_route(method.as_str(), &path) {
        let response = match parsed {
            FileRouteMatch::Route(route) => dispatch_file_route(route, req, ctx, peer).await,
            FileRouteMatch::NotFound => api_error(StatusCode::NOT_FOUND, "not_found", "文件不存在"),
            FileRouteMatch::MethodNotAllowed => {
                let mut resp = api_error(
                    StatusCode::METHOD_NOT_ALLOWED,
                    "method_not_allowed",
                    "方法不允许",
                );
                resp.headers_mut()
                    .insert(ALLOW, hyper::header::HeaderValue::from_static("GET, POST"));
                resp
            }
        };
        tracing::debug!("手机接入 {} {} -> {}", method, path, response.status());
        return Ok(response);
    }

    let response = match (method.as_str(), path.as_str()) {
        ("GET", "/v1/health") => handle_health().await,
        ("POST", "/v1/pair") => handle_pair(req, ctx, peer).await,
        ("GET", "/v1/ping") => handle_ping(req, ctx, peer).await,
        ("GET", "/v1/changes") => handle_changes(req, ctx, peer).await,
        ("GET", "/v1/changes/wait") => super::notification_routes::handle_change_wait(req, ctx, peer).await,
        (_, "/v1/changes/wait") => {
            let mut resp = api_error(StatusCode::METHOD_NOT_ALLOWED, "method_not_allowed", "方法不允许");
            resp.headers_mut().insert(ALLOW, hyper::header::HeaderValue::from_static("GET"));
            resp
        }
        ("POST", "/v1/ops") => handle_ops(req, ctx, peer).await,
        // 手机小说批注的处理回执：按本设备提交 id 查询，归属由服务端判定。
        ("POST", "/v1/novel/receipts") => handle_novel_receipts(req, ctx, peer).await,
        ("GET", "/v1/shelf/groups") => handle_shelf_groups(req, ctx, peer).await,
        ("POST", "/v1/cast/ticket") => handle_cast_ticket(req, ctx, peer).await,
        ("POST", "/v1/control/session/request") => {
            handle_control_session_request(req, ctx, peer).await
        }
        ("POST", "/v1/control/session/ticket") => handle_control_session_ticket(req, ctx, peer).await,
        ("POST", "/v1/control/session/cancel") => handle_control_session_cancel(req, ctx, peer).await,
        ("GET", "/v1/catalog") => handle_catalog(req, ctx, peer).await,
        ("POST", "/v1/actions") => handle_action_submit(req, ctx, peer).await,
        ("GET", "/v1/health" | "/v1/pair" | "/v1/ping" | "/v1/changes" | "/v1/ops" | "/v1/cast/ticket" | "/v1/actions" | "/v1/catalog" | "/v1/control/session/request" | "/v1/control/session/ticket" | "/v1/control/session/cancel" | "/v1/novel/receipts") => {
            let mut resp = api_error(
                StatusCode::METHOD_NOT_ALLOWED,
                "method_not_allowed",
                "方法不允许",
            );
            resp.headers_mut()
                .insert(ALLOW, hyper::header::HeaderValue::from_static("GET, POST"));
            resp
        }
        _ => {
            // 动作状态查询带路径参数，不能走上面的精确匹配。
            match action_id_from_path(&path) {
                Some(action_id) if method == hyper::Method::GET => {
                    handle_action_status(req, ctx, peer, &action_id).await
                }
                Some(_) => {
                    let mut resp = api_error(
                        StatusCode::METHOD_NOT_ALLOWED,
                        "method_not_allowed",
                        "方法不允许",
                    );
                    resp.headers_mut()
                        .insert(ALLOW, hyper::header::HeaderValue::from_static("GET"));
                    resp
                }
                None => api_error(StatusCode::NOT_FOUND, "not_found", "接口不存在"),
            }
        }
    };
    // 端口与路由信息可用于诊断，但不记录 Authorization / 请求体 / 设备名。
    tracing::debug!("手机接入 {} {} -> {}", method, path, response.status());
    Ok(response)
}

pub(crate) async fn handle_conn(stream: TcpStream, peer: SocketAddr, ctx: Arc<ServerCtx>) {
    // v2 起 TLS-only：握手失败（明文 HTTP、端口扫描、协议不匹配）直接断开，
    // 不发送任何 HTTP 响应，也不回退明文。
    // 握手必须有自己的超时：`accept()` 在客户端不发数据时会一直等待，
    // 而连接信号量是在这里持有时才释放——没有超时等于把额度交给对端控制。
    let tls_stream =
        match tokio::time::timeout(HANDSHAKE_TIMEOUT, ctx.tls.acceptor().accept(stream)).await {
            Ok(Ok(stream)) => stream,
            Ok(Err(error)) => {
                // 只记错误分类，不记对端提供的任何证书/主机名细节。
                tracing::debug!("手机接入 TLS 握手失败（可能为明文客户端或扫描）: {error}");
                return;
            }
            Err(_) => {
                tracing::debug!(
                    "手机接入 TLS 握手超时（客户端未在限期内发送握手数据），已释放连接"
                );
                return;
            }
        };
    let service = service_fn(move |req: Request<Incoming>| {
        let ctx = ctx.clone();
        async move { route(req, ctx, peer).await }
    });
    let conn = http1_builder().serve_connection(TokioIo::new(tls_stream), service);
    if tokio::time::timeout(REQUEST_TIMEOUT, conn).await.is_err() {
        tracing::debug!("手机接入连接处理超时（peer 已连接）");
    }
}

/// TLS 端口上不能写明文 HTTP 响应：连接满时直接断开 TCP，
/// 客户端表现为握手失败/连接重置，与本端口「无明文」的硬约束一致。
pub(crate) async fn reject_busy(mut stream: TcpStream) {
    let _ = stream.shutdown().await;
}
