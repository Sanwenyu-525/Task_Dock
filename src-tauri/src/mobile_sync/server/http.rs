//! 手机接入服务：http 领域。
//! 由 `server/mod.rs` 汇总；跨领域共享项见父模块。

use super::*;

pub(crate) fn resolve_session_trace(
    sessions: &Mutex<HashMap<String, String>>,
    device_id: &str,
    incoming: Option<&str>,
) -> String {
    let validated = incoming.and_then(|raw| crate::diagnostics::trace::validate_external_id(raw));
    let mut map = sessions.lock().unwrap_or_else(|e| e.into_inner());
    if let Some(trace) = validated {
        map.insert(device_id.to_string(), trace.clone());
        return trace;
    }
    if let Some(existing) = map.get(device_id) {
        return existing.clone();
    }
    let trace = crate::diagnostics::trace::new_trace_id();
    if map.len() >= MAX_TRACE_SESSIONS {
        if let Some(oldest) = map.keys().next().cloned() {
            map.remove(&oldest);
        }
    }
    map.insert(device_id.to_string(), trace.clone());
    trace
}

/// 绑定局域网全部 IPv4 接口。Windows 防火墙首次可能弹窗询问，属预期行为。
pub async fn bind(port: u16) -> std::io::Result<TcpListener> {
    TcpListener::bind(("0.0.0.0", port)).await
}

/// hyper 1.x 设置 header_read_timeout 时必须提供 timer，否则连接会 panic。
pub(crate) fn http1_builder() -> hyper::server::conn::http1::Builder {
    let mut builder = hyper::server::conn::http1::Builder::new();
    builder
        .keep_alive(true)
        .header_read_timeout(HEADER_TIMEOUT)
        .timer(TokioTimer::new());
    builder
}

pub(crate) fn json_response(status: StatusCode, body: serde_json::Value) -> Response<Full<Bytes>> {
    let data = serde_json::to_vec(&body).unwrap_or_default();
    Response::builder()
        .status(status)
        .header(CONTENT_TYPE, "application/json; charset=utf-8")
        .header(CACHE_CONTROL, "no-store")
        .body(Full::new(Bytes::from(data)))
        .unwrap_or_else(|_| Response::new(Full::new(Bytes::from_static(b"{}"))))
}

pub(crate) fn api_error(status: StatusCode, code: &str, message: &str) -> Response<Full<Bytes>> {
    json_response(status, json!({ "error": code, "message": message }))
}

pub(crate) async fn read_body(
    req: Request<Incoming>,
    max: usize,
) -> Result<Vec<u8>, Response<Full<Bytes>>> {
    if let Some(len) = req
        .headers()
        .get("content-length")
        .and_then(|v| v.to_str().ok())
        .and_then(|v| v.parse::<u64>().ok())
    {
        if len > max as u64 {
            return Err(api_error(
                StatusCode::PAYLOAD_TOO_LARGE,
                "payload_too_large",
                "请求体超过上限",
            ));
        }
    }
    let limited = Limited::new(req.into_body(), max);
    match tokio::time::timeout(BODY_TIMEOUT, limited.collect()).await {
        Ok(Ok(collected)) => Ok(collected.to_bytes().to_vec()),
        Ok(Err(_)) => Err(api_error(
            StatusCode::PAYLOAD_TOO_LARGE,
            "payload_too_large",
            "请求体超过上限或无法读取",
        )),
        Err(_) => Err(api_error(
            StatusCode::REQUEST_TIMEOUT,
            "body_timeout",
            "读取请求体超时",
        )),
    }
}

pub(crate) fn bearer_token(req: &Request<Incoming>) -> Option<String> {
    req.headers()
        .get(AUTHORIZATION)
        .and_then(|v| v.to_str().ok())
        .and_then(|v| v.strip_prefix("Bearer "))
        .map(|v| v.trim().to_string())
        .filter(|v| !v.is_empty())
}

pub(crate) async fn acquire_inflight(
    ctx: &ServerCtx,
) -> Result<OwnedSemaphorePermit, Response<Full<Bytes>>> {
    ctx.request_sem.clone().try_acquire_owned().map_err(|_| {
        let mut resp = api_error(
            StatusCode::TOO_MANY_REQUESTS,
            "too_many_requests",
            "请求过多，请稍后重试",
        );
        resp.headers_mut()
            .insert("Retry-After", hyper::header::HeaderValue::from_static("1"));
        resp
    })
}
