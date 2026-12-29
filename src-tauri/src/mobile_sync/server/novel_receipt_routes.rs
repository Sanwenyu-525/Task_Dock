//! 手机接入服务：小说提交回执。
//!
//! `POST /v1/novel/receipts`：手机按自己已知的提交 id 查询桌面端的处理结果。
//! 请求与响应都是设备密钥加密的信封（AAD 绑定本端点）。归属只认本机所有权映射
//! `novel_mobile_submission_owners`：不是本设备提交的、或所有权已随恢复丢失的
//! 提交一律回 `unavailable`，不透露他人批注的存在与处理状态。

use super::*;
use crate::error::AppResult;
use crate::mobile_sync::sync::{
    draft_receipt_in_conn, load_intake_in_conn, load_submission_owner_in_conn, INTAKE_KIND_EXCERPT,
};

/// 回执请求体上限：仅提交身份与冻结摘要，客户端按小批次查询，不发送正文。
const RECEIPTS_MAX_BODY: usize = 32 * 1024;
/// AAD 绑定方法与路径，防止回执信封被拿到其他端点重放。
pub(crate) const AAD_NOVEL_RECEIPTS: &str = "taskdock-sync-v1|POST|/v1/novel/receipts";
const MAX_RECEIPT_ITEMS: usize = 100;
const RECEIPT_ID_MAX_CHARS: usize = 120;
const RECEIPT_KIND_MAX_CHARS: usize = 32;

#[derive(serde::Deserialize)]
struct ReceiptRequest {
    version: u32,
    #[serde(default)]
    items: Vec<ReceiptItem>,
}

#[derive(serde::Deserialize)]
#[serde(rename_all = "camelCase")]
struct ReceiptItem {
    kind: String,
    id: String,
    project_id: Option<String>,
    chapter_id: Option<String>,
    payload_hash: Option<String>,
}

/// 单条提交的回执；归属不符或记录缺失时退化为 `unavailable`。
fn receipt_for(
    conn: &rusqlite::Connection,
    device_id: &str,
    item: &ReceiptItem,
) -> AppResult<Value> {
    let kind = item.kind.as_str();
    let id = item.id.as_str();
    let unavailable = || json!({ "kind": kind, "id": id, "status": "unavailable" });
    if kind == "draft" {
        let (Some(project), Some(chapter), Some(hash)) = (
            item.project_id.as_deref(),
            item.chapter_id.as_deref(),
            item.payload_hash.as_deref(),
        ) else {
            return Ok(unavailable());
        };
        let valid_scope = |value: &str| {
            !value.is_empty()
                && value == value.trim()
                && value.chars().count() <= 200
                && !value.chars().any(char::is_control)
        };
        if !valid_scope(project)
            || !valid_scope(chapter)
            || hash.len() != 64
            || !hash
                .bytes()
                .all(|b| b.is_ascii_digit() || (b'a'..=b'f').contains(&b))
        {
            return Ok(unavailable());
        }
        return Ok(
            draft_receipt_in_conn(conn, device_id, id, project, chapter, hash)?
                .unwrap_or_else(unavailable),
        );
    }
    if kind != INTAKE_KIND_EXCERPT {
        return Ok(unavailable());
    }
    let Some(row) = load_intake_in_conn(conn, id)? else {
        return Ok(unavailable());
    };
    if load_submission_owner_in_conn(conn, kind, id)?.as_deref() != Some(device_id) {
        return Ok(unavailable());
    }
    Ok(json!({
        "kind": row.kind,
        "id": row.id,
        "status": row.status,
        "revision": row.revision,
        "projectId": row.project_id,
        "chapterId": row.chapter_id,
        "paragraphIndex": row.paragraph_index,
        "receivedAt": row.received_at,
        "resolvedAt": row.resolved_at,
        "resolutionReason": row.resolution_reason,
        "resolutionNote": row.resolution_note,
        "target": {
            "kind": row.target_kind,
            "id": row.target_id,
            "projectId": row.target_project_id,
        },
    }))
}

/// Only generate a private notification baseline for the actual paired device.
/// No manuscript content, project/other-device information, or global sequence
/// enters the returned token. The HMAC is keyed to this authorization; the
/// values/IDs below remain server-local. Bound work explicitly: more than 4096
/// owned rows disables this optional hint, never silently drops old rows.
pub(super) fn draft_receipt_version_in_conn(
    conn: &rusqlite::Connection,
    permit: &crate::mobile_sync::sync::RemoteSyncPermit,
) -> AppResult<Option<String>> {
    use hmac::{Hmac, Mac};
    use sha2::Sha256;
    const MAX_OWNED_ROWS: usize = 4096;
    let mut mac = <Hmac<Sha256> as Mac>::new_from_slice(permit.token_hash().as_bytes())
        .map_err(|_| crate::error::AppError::Unavailable("草稿通知暂不可用".into()))?;
    mac.update(b"taskdock:private-draft-receipt-watch:v1\0");
    let mut stmt = conn.prepare(
        "SELECT o.submission_id, o.payload_hash, d.status, d.resolved_at, d.merged
           FROM novel_mobile_submission_owners o
           LEFT JOIN novel_draft_inbox d ON d.id=o.submission_id
           WHERE o.submission_kind='draft' AND o.device_id=?1
           ORDER BY o.submission_id LIMIT ?2",
    )?;
    let rows = stmt.query_map(
        rusqlite::params![permit.device_id(), MAX_OWNED_ROWS as i64 + 1],
        |r| {
            Ok((
                r.get::<_, String>(0)?,
                r.get::<_, String>(1)?,
                r.get::<_, Option<String>>(2)?,
                r.get::<_, Option<i64>>(3)?,
                r.get::<_, Option<i64>>(4)?,
            ))
        },
    )?;
    for (i, row) in rows.enumerate() {
        if i >= MAX_OWNED_ROWS {
            return Ok(None);
        }
        let row = row?;
        // Corrupt oversized identity/digest cannot be silently treated as an
        // unchanged baseline. The actual receipt queries still remain usable.
        if row.0.is_empty()
            || row.0.chars().count() > RECEIPT_ID_MAX_CHARS
            || row.1.len() != 64
            || !row
                .1
                .bytes()
                .all(|b| b.is_ascii_digit() || (b'a'..=b'f').contains(&b))
        {
            return Ok(None);
        }
        let encoded = serde_json::json!(row).to_string();
        mac.update(&(encoded.len() as u64).to_le_bytes());
        mac.update(encoded.as_bytes());
    }
    Ok(Some(format!("{:x}", mac.finalize().into_bytes())))
}

fn bad_request(code: &str, message: &str) -> Response<Full<Bytes>> {
    api_error(StatusCode::BAD_REQUEST, code, message)
}

fn query_rejects(request: &ReceiptRequest) -> bool {
    if request.items.is_empty() || request.items.len() > MAX_RECEIPT_ITEMS {
        return true;
    }
    request.items.iter().any(|item| {
        item.kind.is_empty()
            || item.kind.chars().count() > RECEIPT_KIND_MAX_CHARS
            || item.id.is_empty()
            || item.id.trim() != item.id
            || item.id.chars().count() > RECEIPT_ID_MAX_CHARS
            || item.id.chars().any(char::is_control)
    })
}

/// `POST /v1/novel/receipts`：回执按请求顺序返回；归属以已鉴权设备为准，
/// 客户端不能在请求里指定归属设备。
pub(crate) async fn handle_novel_receipts(
    req: Request<Incoming>,
    ctx: Arc<ServerCtx>,
    peer: SocketAddr,
) -> Response<Full<Bytes>> {
    let _permit = match acquire_inflight(&ctx).await {
        Ok(permit) => permit,
        Err(response) => return response,
    };
    let permit = match authenticate_sync_request(&req, &ctx, peer).await {
        Ok(permit) => permit,
        Err(response) => return response,
    };
    let body = match read_body(req, RECEIPTS_MAX_BODY).await {
        Ok(body) => body,
        Err(response) => return response,
    };
    let key = derive_key(permit.token_hash());
    let envelope: Value = match serde_json::from_slice(&body) {
        Ok(value) => value,
        Err(_) => return bad_request("invalid_request", "请求必须是加密信封 JSON"),
    };
    let data = match decrypt_envelope(&key, AAD_NOVEL_RECEIPTS, &envelope) {
        Ok(value) => value,
        Err(reason) => {
            // 不把解密失败细节回给客户端，只保留诊断日志（不含密文/密钥）。
            tracing::warn!("小说回执载荷解密失败: {reason}");
            return bad_request("invalid_request", "回执载荷无效");
        }
    };
    let request: ReceiptRequest = match serde_json::from_value(data) {
        Ok(value) => value,
        Err(_) => return bad_request("invalid_request", "回执载荷字段不完整"),
    };
    if request.version != 1 {
        return bad_request("unsupported_version", "回执协议版本不受支持");
    }
    if query_rejects(&request) {
        return bad_request("invalid_request", "回执查询的提交列表无效");
    }
    let trace = resolve_session_trace(&ctx.trace_sessions, permit.device_id(), None);
    let db = ctx.db.clone();
    let items = request.items;
    let draft_watch = items.iter().any(|item| item.kind == "draft");
    let result = tokio::task::spawn_blocking(move || {
        db.with_read(|conn| {
            let tx = conn.unchecked_transaction()?;
            // This also rejects a revoked authorization or database restore
            // between initial authentication and the receipt's read snapshot.
            permit.require(&tx)?;
            let receipts = items
                .iter()
                .map(|item| receipt_for(&tx, permit.device_id(), item))
                .collect::<AppResult<Vec<_>>>()?;
            let version = if draft_watch {
                draft_receipt_version_in_conn(&tx, &permit)?
            } else {
                None
            };
            tx.commit()?;
            Ok((receipts, version))
        })
    })
    .await;
    let response = match result {
        Ok(Ok((receipts, draft_version))) => {
            let delivered = receipts
                .iter()
                .filter(|receipt| receipt["status"] != "unavailable")
                .count();
            crate::diagnostics::event(
                crate::diagnostics::DiagLevel::Info,
                "mobile_sync",
                "novel_receipts",
                "success",
            )
            .trace(&trace)
            .metadata("items", serde_json::json!(receipts.len()))
            .metadata("delivered", serde_json::json!(delivered))
            .emit();
            let mut payload = json!({ "version": 1, "receipts": receipts });
            if draft_watch {
                // Explicit null means private notifications are unavailable,
                // not a verified baseline. Excerpt-only callers keep old shape.
                payload["draftReceiptVersion"] = json!(draft_version);
            }
            payload
        }
        Ok(Err(error)) => {
            if let Some(response) = super::sync::guard_response(&error) {
                return response;
            }
            crate::diagnostics::event(
                crate::diagnostics::DiagLevel::Warn,
                "mobile_sync",
                "novel_receipts",
                "failed",
            )
            .trace(&trace)
            .from_error(&error)
            .emit();
            tracing::warn!("小说回执查询失败: {error}");
            return api_error(
                StatusCode::INTERNAL_SERVER_ERROR,
                "internal_error",
                "回执查询失败，请重试",
            );
        }
        Err(join_error) => {
            tracing::warn!("小说回执查询任务异常: {join_error}");
            return api_error(
                StatusCode::INTERNAL_SERVER_ERROR,
                "internal_error",
                "回执查询失败，请重试",
            );
        }
    };
    match encrypt_envelope(&key, AAD_NOVEL_RECEIPTS, &response) {
        Ok(envelope) => json_response(StatusCode::OK, envelope),
        Err(error) => {
            tracing::warn!("小说回执响应加密失败: {error}");
            api_error(
                StatusCode::INTERNAL_SERVER_ERROR,
                "internal_error",
                "回执查询失败，请重试",
            )
        }
    }
}
