//! REST 路由请求帧预算与有界读取。

use super::*;

/// 读取请求体：Content-Length 与流式累计字节双重限长，且每一帧都受同一 deadline 约束。
pub(crate) async fn read_body_limited(
    req: Request<Incoming>,
    principal: &Principal,
    deadline: Instant,
    request_id: &str,
) -> Result<Vec<u8>, Response<Full<Bytes>>> {
    // 与 dispatch 的 trim_matches('/') 保持一致，兼容既有末尾斜杠写法。
    let path = req.uri().path().trim_matches('/');
    let knowledge_write = (req.method() == hyper::Method::POST && path == "api/v1/knowledge")
        || (req.method() == hyper::Method::PATCH
            && path
                .strip_prefix("api/v1/knowledge/")
                .is_some_and(|id| !id.is_empty() && !id.contains('/')));
    // 最坏的 JSON \uXXXX 转义是原 UTF-8 字节数的六倍，正文仍由业务层限为 2MiB。
    let max_body = if knowledge_write {
        crate::capability::MAX_DOCUMENT_BYTES * 6 + MAX_BODY
    } else {
        MAX_BODY
    };
    let limit_message = || {
        if knowledge_write {
            format!(
                "请求帧超过 {max_body} 字节上限；知识正文上限为 {} UTF-8 字节（JSON 转义前）",
                crate::capability::MAX_DOCUMENT_BYTES
            )
        } else {
            format!("body 超过 {max_body} 字节上限")
        }
    };
    if let Some(len) = req
        .headers()
        .get("content-length")
        .and_then(|v| v.to_str().ok())
        .and_then(|v| v.parse::<u64>().ok())
    {
        if len > max_body as u64 {
            return Err(fail_response(
                StatusCode::PAYLOAD_TOO_LARGE,
                &AppError::Validation(limit_message()),
                principal,
                request_id,
            ));
        }
    }
    let mut body = req.into_body();
    let mut out: Vec<u8> = Vec::new();
    loop {
        let frame = match tokio::time::timeout_at(deadline.into(), body.frame()).await {
            Ok(Some(Ok(frame))) => frame,
            Ok(Some(Err(_))) => {
                return Err(fail_response(
                    StatusCode::BAD_REQUEST,
                    &AppError::Validation("请求体不可读".into()),
                    principal,
                    request_id,
                ));
            }
            Ok(None) => break,
            Err(_) => return Err(timeout_response(principal, request_id)),
        };
        if let Some(data) = frame.data_ref() {
            // 缺 Content-Length（chunked）时同样受限。
            if out.len() + data.len() > max_body {
                return Err(fail_response(
                    StatusCode::PAYLOAD_TOO_LARGE,
                    &AppError::Validation(limit_message()),
                    principal,
                    request_id,
                ));
            }
            out.extend_from_slice(data);
        }
    }
    Ok(out)
}
