//! 外部 MCP 一次性授权令牌存取（v118，P0 安全）。
//!
//! 直接调用与 Recipe 步骤共用同一套令牌：
//! - [`issue`] 在需要确认时由策略入口签发，令牌绑定 `subjectKind / server / tool /
//!   参数指纹 / riskLevel / 过期时间`；
//! - [`consume`] 在事务内校验并消费：重复消费、过期、指纹/主体/工具不匹配一律失败；
//! - 令牌只存指纹与元数据，不记录参数正文、环境变量或返回内容。
//!
//! 表结构见迁移 118：`external_mcp_confirmations(id, subject_kind, server_id,
//! tool_name, fingerprint, risk_level, expires_at, consumed_at, created_at)`。

use chrono::{DateTime, Utc};
use rusqlite::OptionalExtension;
use serde_json::Value;
use sha2::{Digest, Sha256};
use std::fmt::Write as _;

use crate::db::Db;
use crate::error::{AppError, AppResult};

use super::now_iso;

/// 令牌有效期（秒）：确认令牌只覆盖本次调用，不做长期信任。
const TOKEN_TTL_SECONDS: i64 = 300;

const VALID_SUBJECT_KINDS: &[&str] = &["direct_call", "recipe_run"];
const VALID_RISK_LEVELS: &[&str] = &["low", "medium", "high", "unknown"];

fn validate_kind(value: &str, allowed: &[&str], label: &str) -> AppResult<()> {
    if allowed.contains(&value) {
        Ok(())
    } else {
        Err(AppError::Validation(format!("{label}非法: {value}")))
    }
}

/// 参数 JSON 规范化：对象键递归排序，消除键序差异带来的指纹抖动。
fn canonical_value(value: &Value) -> Value {
    match value {
        Value::Object(map) => {
            let mut entries: Vec<(String, Value)> = map
                .iter()
                .map(|(key, inner)| (key.clone(), canonical_value(inner)))
                .collect();
            entries.sort_by(|a, b| a.0.cmp(&b.0));
            let mut ordered = serde_json::Map::new();
            for (key, inner) in entries {
                ordered.insert(key, inner);
            }
            Value::Object(ordered)
        }
        Value::Array(items) => Value::Array(items.iter().map(canonical_value).collect()),
        other => other.clone(),
    }
}

/// 调用指纹：Server + Tool + 规范化参数的稳定 SHA-256 摘要。
///
/// 令牌签发与消费使用同一函数；参数被篡改、工具或 Server 不一致都会导致指纹不匹配。
pub(crate) fn fingerprint(server_id: &str, tool_name: &str, args_json: &str) -> String {
    let parsed: Value = serde_json::from_str(args_json).unwrap_or(Value::Null);
    let canonical = canonical_value(&parsed);
    let mut hasher = Sha256::new();
    hasher.update(server_id.as_bytes());
    hasher.update(b"\0");
    hasher.update(tool_name.as_bytes());
    hasher.update(b"\0");
    hasher.update(canonical.to_string().as_bytes());
    let digest = hasher.finalize();
    let mut out = String::with_capacity(64);
    for byte in digest {
        let _ = write!(out, "{byte:02x}");
    }
    out
}

fn expires_at_iso() -> String {
    let expiry = Utc::now() + chrono::Duration::seconds(TOKEN_TTL_SECONDS);
    expiry.to_rfc3339()
}

/// 签发一次性授权令牌，返回令牌 ID（即 `authorizationId`）。
pub fn issue(
    db: &Db,
    subject_kind: &str,
    server_id: &str,
    tool_name: &str,
    args_json: &str,
    risk_level: &str,
) -> AppResult<String> {
    validate_kind(subject_kind, VALID_SUBJECT_KINDS, "调用主体")?;
    validate_kind(risk_level, VALID_RISK_LEVELS, "风险等级")?;
    if server_id.trim().is_empty() || tool_name.trim().is_empty() {
        return Err(AppError::Validation("Server 与工具名称不能为空".into()));
    }
    let id = uuid::Uuid::new_v4().to_string();
    let fingerprint = fingerprint(server_id, tool_name, args_json);
    let now = now_iso();
    db.with_conn(|conn| {
        conn.execute(
            "INSERT INTO external_mcp_confirmations \
                (id, subject_kind, server_id, tool_name, fingerprint, risk_level, \
                 expires_at, consumed_at, created_at) \
             VALUES (?1,?2,?3,?4,?5,?6,?7,NULL,?8)",
            rusqlite::params![
                id,
                subject_kind,
                server_id,
                tool_name,
                fingerprint,
                risk_level,
                expires_at_iso(),
                now
            ],
        )?;
        Ok::<_, AppError>(())
    })?;
    Ok(id)
}

/// 事务内校验并消费令牌。
///
/// 返回 `Ok(true)` 表示令牌有效且本次消费成功；`Ok(false)` 表示令牌不存在、已被消费、
/// 已过期，或主体 / Server / 工具 / 参数指纹任一不匹配。消费失败不会留下半提交状态。
pub fn consume(
    db: &Db,
    authorization_id: &str,
    subject_kind: &str,
    server_id: &str,
    tool_name: &str,
    args_json: &str,
) -> AppResult<bool> {
    if authorization_id.trim().is_empty() {
        return Ok(false);
    }
    db.with_transaction(|conn| {
        let row = conn
            .query_row(
                "SELECT subject_kind, server_id, tool_name, fingerprint, expires_at, consumed_at \
                 FROM external_mcp_confirmations WHERE id=?1",
                [authorization_id],
                |r| {
                    Ok((
                        r.get::<_, String>(0)?,
                        r.get::<_, String>(1)?,
                        r.get::<_, String>(2)?,
                        r.get::<_, String>(3)?,
                        r.get::<_, String>(4)?,
                        r.get::<_, Option<String>>(5)?,
                    ))
                },
            )
            .optional()?;
        let Some((row_kind, row_server, row_tool, row_fingerprint, row_expires, row_consumed)) =
            row
        else {
            return Ok(false);
        };

        // 一次性令牌：已消费不得再次使用。
        if row_consumed.is_some() {
            return Ok(false);
        }
        // 过期判定：解析失败按过期处理（fail-closed）。
        let expired = match DateTime::parse_from_rfc3339(&row_expires) {
            Ok(expires) => expires <= Utc::now(),
            Err(_) => true,
        };
        if expired {
            return Ok(false);
        }
        if row_kind != subject_kind || row_server != server_id || row_tool != tool_name {
            return Ok(false);
        }
        let expected = fingerprint(server_id, tool_name, args_json);
        if row_fingerprint != expected {
            return Ok(false);
        }

        conn.execute(
            "UPDATE external_mcp_confirmations SET consumed_at=?2 WHERE id=?1",
            rusqlite::params![authorization_id, now_iso()],
        )?;
        Ok(true)
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    fn open_db() -> Db {
        Db::open_in_memory().unwrap()
    }

    fn seed_server(db: &Db, id: &str) {
        db.with_conn(|conn| {
            conn.execute(
                "INSERT INTO external_mcp_servers \
                    (id, name, transport, command, args_json, env_json, enabled, allow_high_risk, \
                     status, last_error, server_info_json, tools_json, resources_json, \
                     prompts_json, last_connected_at, created_at, updated_at) \
                 VALUES (?1,'fixture','stdio','cmd','[]','[]',1,0,'unknown','','{}','[]','[]','[]',NULL,?2,?2)",
                rusqlite::params![id, now_iso()],
            )?;
            Ok::<_, AppError>(())
        })
        .unwrap();
    }

    #[test]
    fn issue_then_consume_valid_token_succeeds_once() {
        let db = open_db();
        seed_server(&db, "srv-1");
        let token = issue(
            &db,
            "direct_call",
            "srv-1",
            "search",
            "{ \"q\": \"x\" }",
            "unknown",
        )
        .unwrap();
        let first = consume(
            &db,
            &token,
            "direct_call",
            "srv-1",
            "search",
            "{ \"q\": \"x\" }",
        )
        .unwrap();
        assert!(first, "有效令牌首次消费应成功");
        // 一次性：重复消费必须失败。
        let second = consume(
            &db,
            &token,
            "direct_call",
            "srv-1",
            "search",
            "{ \"q\": \"x\" }",
        )
        .unwrap();
        assert!(!second, "重复消费必须失败");
    }

    #[test]
    fn consume_rejects_unknown_token() {
        let db = open_db();
        let ok = consume(&db, "no-such-token", "direct_call", "srv-1", "search", "{}").unwrap();
        assert!(!ok);
    }

    #[test]
    fn consume_rejects_expired_token() {
        let db = open_db();
        seed_server(&db, "srv-1");
        let token = uuid::Uuid::new_v4().to_string();
        let past = (Utc::now() - chrono::Duration::hours(1)).to_rfc3339();
        db.with_conn(|conn| {
            conn.execute(
                "INSERT INTO external_mcp_confirmations \
                    (id, subject_kind, server_id, tool_name, fingerprint, risk_level, \
                     expires_at, consumed_at, created_at) \
                 VALUES (?1,'recipe_run','srv-1','search',?2,'unknown',?3,NULL,?4)",
                rusqlite::params![token, fingerprint("srv-1", "search", "{}"), past, now_iso()],
            )?;
            Ok::<_, AppError>(())
        })
        .unwrap();
        let ok = consume(&db, &token, "recipe_run", "srv-1", "search", "{}").unwrap();
        assert!(!ok, "过期令牌必须拒绝");
    }

    #[test]
    fn consume_rejects_fingerprint_mismatch() {
        let db = open_db();
        seed_server(&db, "srv-1");
        let token = issue(
            &db,
            "direct_call",
            "srv-1",
            "search",
            "{ \"q\": \"x\" }",
            "unknown",
        )
        .unwrap();
        // 参数不同 → 指纹不匹配。
        let ok = consume(
            &db,
            &token,
            "direct_call",
            "srv-1",
            "search",
            "{ \"q\": \"y\" }",
        )
        .unwrap();
        assert!(!ok, "参数指纹不匹配必须拒绝");
        // 工具名不同 → 指纹不匹配。
        let ok = consume(
            &db,
            &token,
            "direct_call",
            "srv-1",
            "other",
            "{ \"q\": \"x\" }",
        )
        .unwrap();
        assert!(!ok);
    }

    #[test]
    fn consume_rejects_subject_kind_mismatch() {
        let db = open_db();
        seed_server(&db, "srv-1");
        let token = issue(&db, "direct_call", "srv-1", "search", "{}", "unknown").unwrap();
        let ok = consume(&db, &token, "recipe_run", "srv-1", "search", "{}").unwrap();
        assert!(!ok, "主体类型不匹配必须拒绝");
    }

    #[test]
    fn fingerprint_is_key_order_insensitive() {
        let a = fingerprint("srv-1", "search", "{ \"q\": \"x\", \"n\": 1 }");
        let b = fingerprint("srv-1", "search", "{ \"n\": 1, \"q\": \"x\" }");
        assert_eq!(a, b, "规范化后键序差异不应改变指纹");
    }
}
