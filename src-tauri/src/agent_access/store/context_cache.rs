//! 上下文访问与 REST 幂等缓存（自 store.rs 拆分）。

use super::*;

// ── 上下文访问 ───────────────────────────────────────────────────

pub struct ContextAccess<'a> {
    pub principal: &'a Principal,
    pub purpose: &'a str,
    pub project_id: &'a str,
    pub task_id: &'a str,
    pub format: &'a str,
    pub budget_tokens: u32,
    pub item_count: u32,
    pub estimated_tokens: u32,
    pub request_id: &'a str,
}

pub fn record_context_access(conn: &Connection, entry: &ContextAccess<'_>) -> AppResult<()> {
    conn.execute(
        "INSERT INTO agent_context_access_logs
           (id, agent_row_id, agent_id, interface, purpose, project_id, task_id, format,
            budget_tokens, item_count, estimated_tokens, request_id, created_at)
         VALUES (?1,?2,?3,?4,?5,?6,?7,?8,?9,?10,?11,?12,?13)",
        rusqlite::params![
            uuid::Uuid::new_v4().to_string(),
            entry.principal.agent_row_id,
            entry.principal.agent_id,
            entry.principal.source.as_str(),
            entry.purpose,
            entry.project_id,
            entry.task_id,
            entry.format,
            entry.budget_tokens as i64,
            entry.item_count as i64,
            entry.estimated_tokens as i64,
            entry.request_id,
            crate::agents::now_iso(),
        ],
    )
    .map_err(AppError::from)?;
    Ok(())
}

// ── REST 幂等缓存 ────────────────────────────────────────────────

pub fn cache_lookup(
    db: &Db,
    agent_row_id: &str,
    interface: &str,
    key: &str,
) -> AppResult<Option<(String, u16)>> {
    db.with_read(|conn| {
        let row = conn
            .query_row(
                "SELECT response_json, status_code FROM agent_request_cache
                 WHERE agent_row_id = ?1 AND interface = ?2 AND idempotency_key = ?3
                   AND expires_at > strftime('%Y-%m-%dT%H:%M:%S','now')",
                rusqlite::params![agent_row_id, interface, key],
                |r| Ok((r.get::<_, String>(0)?, r.get::<_, i64>(1)? as u16)),
            )
            .optional()
            .map_err(AppError::from)?;
        Ok(row)
    })
}

pub fn cache_store(
    db: &Db,
    agent_row_id: &str,
    interface: &str,
    key: &str,
    request_hash: &str,
    response_json: &str,
    status_code: u16,
) -> AppResult<()> {
    db.with_conn(|conn| {
        conn.execute(
            "INSERT OR REPLACE INTO agent_request_cache
               (id, agent_row_id, interface, idempotency_key, request_hash, response_json,
                status_code, created_at, expires_at)
             VALUES (?1,?2,?3,?4,?5,?6,?7,?8, strftime('%Y-%m-%dT%H:%M:%S','now','+24 hours'))",
            rusqlite::params![
                uuid::Uuid::new_v4().to_string(),
                agent_row_id,
                interface,
                key,
                request_hash,
                response_json,
                status_code as i64,
                crate::agents::now_iso(),
            ],
        )
        .map_err(AppError::from)?;
        Ok(())
    })
}

