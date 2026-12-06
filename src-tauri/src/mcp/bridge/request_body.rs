//! MCP 请求帧预算、知识写入专路径与有界读取。

use super::*;
use http_body_util::{BodyExt, Limited};

const MAX_BODY: usize = 256 * 1024;
// JSON \uXXXX 最坏是原 UTF-8 字节数的六倍，另留普通帧大小给封套。
const MAX_KNOWLEDGE_BODY: usize = crate::capability::MAX_DOCUMENT_BYTES * 6 + MAX_BODY;
pub(super) const KNOWLEDGE_PATH: &str = "/mcp/knowledge";
const BODY_TIMEOUT: Duration = Duration::from_secs(5);

pub(super) fn path(body: &str) -> &'static str {
    if body.len() > MAX_BODY && is_knowledge_write(body) {
        KNOWLEDGE_PATH
    } else {
        "/mcp"
    }
}

pub(super) fn limit(knowledge_frame: bool) -> usize {
    if knowledge_frame {
        MAX_KNOWLEDGE_BODY
    } else {
        MAX_BODY
    }
}

// 大帧必须先验证两层凭据；bridge token 已由公共 handler 校验。
// 解析后仍重新确认身份，使用原有工具权限分发。
pub(super) fn authenticate_large_frame(
    state: &BridgeState,
    token: Option<&str>,
) -> Result<(), Response<Full<Bytes>>> {
    let agent = token.map(|token| {
        state
            .db
            .with_conn(|conn| auth::find_agent_by_token(conn, token))
    });
    match agent {
        Some(Ok(Some(_))) => Ok(()),
        Some(Err(error)) => {
            tracing::warn!("MCP 知识大帧身份查询失败: {error}");
            Err(json_response(
                StatusCode::INTERNAL_SERVER_ERROR,
                json!({"error":"internal error", "retryable":true}),
            ))
        }
        _ => {
            state.rejected_auth.fetch_add(1, Ordering::Relaxed);
            audit_unknown_token(state, "知识大帧 agent token 缺失或无效");
            Err(json_response(
                StatusCode::UNAUTHORIZED,
                json!({"error":"unauthorized"}),
            ))
        }
    }
}

/// 大帧通道只接纳明确的知识写入；客户端选路与服务端复核共用同一判定。
pub(super) fn is_knowledge_write_value(value: &Value) -> bool {
    value.get("jsonrpc").and_then(Value::as_str) == Some("2.0")
        && value.get("method").and_then(Value::as_str) == Some("tools/call")
        && matches!(
            value.pointer("/params/name").and_then(Value::as_str),
            Some("taskdock_create_knowledge" | "taskdock_update_knowledge")
        )
        && value
            .pointer("/params/arguments")
            .is_some_and(Value::is_object)
}

pub(super) fn is_knowledge_write(body: &str) -> bool {
    serde_json::from_str::<Value>(body).is_ok_and(|value| is_knowledge_write_value(&value))
}

pub(super) fn limit_message(max_body: usize) -> String {
    if max_body == MAX_BODY {
        return format!("请求帧超过 {max_body} 字节上限");
    }
    format!(
        "请求帧超过 {max_body} 字节上限；知识正文上限为 {} UTF-8 字节（JSON 转义前）",
        crate::capability::MAX_DOCUMENT_BYTES
    )
}

pub(super) async fn read_body(
    req: Request<Incoming>,
    knowledge_frame: bool,
) -> Result<Vec<u8>, Response<Full<Bytes>>> {
    let max_body = limit(knowledge_frame);
    if let Some(len) = req
        .headers()
        .get("content-length")
        .and_then(|v| v.to_str().ok())
        .and_then(|v| v.parse::<u64>().ok())
    {
        if len > max_body as u64 {
            return Err(json_response(
                StatusCode::PAYLOAD_TOO_LARGE,
                json!({ "error": limit_message(max_body) }),
            ));
        }
    }
    let limited = Limited::new(req.into_body(), max_body);
    match tokio::time::timeout(BODY_TIMEOUT, limited.collect()).await {
        Ok(Ok(collected)) => Ok(collected.to_bytes().to_vec()),
        Ok(Err(_)) => Err(json_response(
            StatusCode::PAYLOAD_TOO_LARGE,
            json!({ "error": limit_message(max_body) }),
        )),
        Err(_) => Err(json_response(
            StatusCode::REQUEST_TIMEOUT,
            json!({ "error": "body read timeout", "retryable": true }),
        )),
    }
}
