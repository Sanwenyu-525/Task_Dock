//! HTTP 响应、认证与限流。

use super::*;

pub(crate) fn plain(status: StatusCode, body: Value, request_id: &str) -> Response<Full<Bytes>> {
    let data = serde_json::to_vec(&body).unwrap_or_default();
    Response::builder()
        .status(status)
        .header(CONTENT_TYPE, "application/json")
        .header("cache-control", "no-store")
        .header("x-request-id", request_id)
        .body(Full::new(Bytes::from(data)))
        .unwrap_or_else(|_| Response::new(Full::new(Bytes::from_static(b"{}"))))
}

pub(crate) fn meta_of(principal: &Principal, request_id: &str, page: Option<Page>) -> Meta {
    let meta = Meta::new(principal, request_id);
    match page {
        Some(page) => meta.with_page(page),
        None => meta,
    }
}

pub(crate) fn unauthorized(request_id: &str, detail: &str) -> Response<Full<Bytes>> {
    fail_with_code(
        StatusCode::UNAUTHORIZED,
        "UNAUTHORIZED",
        detail,
        &Principal::local(Source::Rest),
        request_id,
    )
}

/// 统一信封格式的错误响应：错误码显式给出。
///
/// `http_status()` 无法映射的码（UNAUTHORIZED / FORBIDDEN / RATE_LIMITED）走这里；
/// `meta.request_id` 与 `X-Request-Id` 头永远一致。
pub(crate) fn fail_with_code(
    status: StatusCode,
    code: &str,
    message: &str,
    principal: &Principal,
    request_id: &str,
) -> Response<Full<Bytes>> {
    let meta = meta_of(principal, request_id, None);
    plain(
        status,
        json!({
            "success": false,
            "data": null,
            "error": { "code": code, "message": message, "details": null, "retryable": false },
            "meta": serde_json::to_value(meta).unwrap_or(Value::Null),
        }),
        request_id,
    )
}

pub(crate) fn bearer(req: &Request<Incoming>) -> Option<String> {
    let raw = req.headers().get(AUTHORIZATION)?.to_str().ok()?.trim();
    raw.strip_prefix("Bearer ").map(|t| t.trim().to_string())
}

pub(crate) fn authenticate(
    state: &RestState,
    req: &Request<Incoming>,
    request_id: &str,
) -> Result<Principal, Response<Full<Bytes>>> {
    let Some(token) = bearer(req) else {
        return Err(unauthorized(
            request_id,
            "缺少 Authorization: Bearer <agent token>",
        ));
    };
    if token.len() < 8 || token.chars().any(|c| c.is_control()) {
        return Err(unauthorized(request_id, "token 格式非法"));
    }
    let row: Option<McpAgentRow> = state
        .db
        .with_read(|conn| auth::find_agent_by_token(conn, &token))
        .map_err(|_| unauthorized(request_id, "数据库不可用"))?;
    match row {
        Some(row) => Ok(Principal::agent(row.row_id, row.agent_id, Source::Rest)),
        None => Err(unauthorized(request_id, "token 无效或已撤销")),
    }
}

pub(crate) fn rate_check(state: &RestState) -> bool {
    let Ok(mut rate) = state.rate.lock() else {
        return false;
    };
    if rate.window.elapsed() >= Duration::from_secs(60) {
        rate.window = Instant::now();
        rate.count = 0;
    }
    rate.count += 1;
    rate.count <= RATE_LIMIT_PER_MIN
}

/// 幂等作用域：只有「POST + 合法 Idempotency-Key + 已注册 Agent」才走幂等。
///
/// 本机用户 / 系统身份没有 `agent_row_id`，**绝不**与 Agent 共用幂等记录
/// （唯一键含 `agent_row_id`，本机身份根本进不了这张表）。
/// 返回 `(key, agent_row_id)`；`None` 表示本次请求完全不走幂等逻辑。
pub(crate) fn idempotency_scope(
    principal: &Principal,
    method: &hyper::Method,
    raw_key: Option<&str>,
) -> Option<(String, String)> {
    // PUT 语义是「带 expectedRevision 的幂等更新」，网络重试可能已经提交成功，
    // 必须支持 Idempotency-Key 才能避免误报冲突；PATCH/GET 仍不支持。
    if method != &hyper::Method::POST && method != &hyper::Method::PUT {
        return None;
    }
    let key = raw_key
        .map(str::trim)
        .filter(|v| !v.is_empty() && v.len() <= 128)?;
    let row_id = principal.agent_row_id.as_deref()?;
    Some((key.to_string(), row_id.to_string()))
}
