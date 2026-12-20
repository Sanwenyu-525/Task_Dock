//! 通用工具、资源版本与活动日志（自 store.rs 拆分）。

use super::*;

// ── 通用工具 ─────────────────────────────────────────────────────

pub fn clamp_limit(limit: Option<u32>) -> u32 {
    limit.unwrap_or(20).clamp(1, 200)
}

pub fn clamp_offset(offset: Option<u32>) -> u32 {
    offset.unwrap_or(0).min(10_000)
}

pub fn json_array<T: Serialize>(items: &[T]) -> String {
    serde_json::to_string(items).unwrap_or_else(|_| "[]".into())
}

pub fn parse_string_array(raw: &str) -> Vec<String> {
    serde_json::from_str::<Vec<String>>(raw).unwrap_or_default()
}

pub fn parse_value_array(raw: &str) -> Vec<Value> {
    serde_json::from_str::<Vec<Value>>(raw).unwrap_or_default()
}

/// 文本字段长度校验（字符数，不是字节数）。
pub fn check_text(field: &str, value: &str, max: usize) -> AppResult<()> {
    if value.chars().count() > max {
        return Err(AppError::Validation(format!(
            "{field} 超过 {max} 字符（当前 {}）",
            value.chars().count()
        )));
    }
    Ok(())
}

pub fn check_items(field: &str, items: &[String]) -> AppResult<()> {
    if items.len() > 50 {
        return Err(AppError::Validation(format!(
            "{field} 最多 50 项（当前 {}）",
            items.len()
        )));
    }
    for item in items {
        check_text(field, item, 500)?;
    }
    Ok(())
}

// ── 资源版本 ─────────────────────────────────────────────────────

/// 读取版本计数器（不存在返回 0/空）。
pub fn read_revision(conn: &Connection, kind: &str, id: &str) -> AppResult<(i64, String, String)> {
    let row = conn
        .query_row(
            "SELECT revision, updated_at, content_hash FROM agent_resource_revisions
             WHERE resource_kind = ?1 AND resource_id = ?2",
            rusqlite::params![kind, id],
            |r| {
                Ok((
                    r.get::<_, i64>(0)?,
                    r.get::<_, String>(1)?,
                    r.get::<_, String>(2)?,
                ))
            },
        )
        .optional()
        .map_err(AppError::from)?;
    Ok(row.unwrap_or((0, String::new(), String::new())))
}

/// 版本推进：计数器 +1，记录谁在什么入口写的（必须在业务写事务内调用）。
pub fn bump_revision(
    conn: &Connection,
    kind: &str,
    id: &str,
    principal: &Principal,
    updated_at: &str,
    content_hash: &str,
) -> AppResult<i64> {
    let prior = read_revision(conn, kind, id)?;
    let next = prior.0.saturating_add(1);
    conn.execute(
        "INSERT INTO agent_resource_revisions
           (id, resource_kind, resource_id, revision, updated_at, updated_by, actor_kind, source, content_hash)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9)
         ON CONFLICT(resource_kind, resource_id) DO UPDATE SET
           revision = excluded.revision,
           updated_at = excluded.updated_at,
           updated_by = excluded.updated_by,
           actor_kind = excluded.actor_kind,
           source = excluded.source,
           content_hash = excluded.content_hash",
        rusqlite::params![
            uuid::Uuid::new_v4().to_string(),
            kind,
            id,
            next,
            updated_at,
            principal.label(),
            principal.actor_kind.as_str(),
            principal.source.as_str(),
            content_hash
        ],
    )
    .map_err(AppError::from)?;
    Ok(next)
}

/// 业务行被服务层之外的路径（UI）改过时，有效 revision = 计数器 + 1。
/// `counter_at` 是计数器认为的业务更新时间；与当前业务 `updated_at` 不一致即视为外部修改。
pub fn effective_revision(counter: i64, counter_at: &str, business_at: &str) -> i64 {
    if counter_at.is_empty() || counter_at == business_at {
        counter
    } else {
        counter.saturating_add(1)
    }
}

// ── 活动日志 ─────────────────────────────────────────────────────

/// 审计条目：只放可复核元数据，绝不放正文/Token/绝对用户路径。
pub struct ActivityEntry<'a> {
    pub principal: &'a Principal,
    pub action: &'a str,
    pub resource_kind: &'a str,
    pub resource_id: &'a str,
    pub project_id: &'a str,
    pub request_id: &'a str,
    pub success: bool,
    pub error_code: &'a str,
    pub detail: &'a str,
    pub revision: Option<i64>,
    pub duration_ms: i64,
}

/// 写活动日志（best-effort：失败只告警，绝不让审计拖垮业务请求）。
pub fn log_activity(db: &Db, entry: &ActivityEntry<'_>) {
    if let Err(err) = db.with_conn(|conn| write_activity(conn, entry)) {
        tracing::warn!("Agent 活动日志写入失败: {err}");
    }
}

pub fn write_activity(conn: &Connection, entry: &ActivityEntry<'_>) -> AppResult<()> {
    conn.execute(
        "INSERT INTO agent_activity_logs
           (id, agent_row_id, agent_id, actor_kind, interface, session_key, action,
            resource_kind, resource_id, project_id, request_id, success, error_code, detail,
            revision, duration_ms, created_at)
         VALUES (?1,?2,?3,?4,?5,?6,?7,?8,?9,?10,?11,?12,?13,?14,?15,?16,?17)",
        rusqlite::params![
            uuid::Uuid::new_v4().to_string(),
            entry.principal.agent_row_id,
            entry.principal.agent_id,
            // 表内 actor_kind 的取值域是 agent|local|system（v76 已发布 CHECK）：
            // 本机人类必须落为 `local`，否则整条审计会被 CHECK 拒绝并静默丢失。
            match entry.principal.actor_kind {
                ActorKind::Human => "local",
                ActorKind::Agent => "agent",
                ActorKind::System => "system",
            },
            entry.principal.source.as_str(),
            entry.principal.session_key,
            entry.action,
            entry.resource_kind,
            entry.resource_id,
            entry.project_id,
            entry.request_id,
            if entry.success { 1 } else { 0 },
            entry.error_code,
            truncate(entry.detail, 500),
            entry.revision,
            entry.duration_ms,
            crate::agents::now_iso(),
        ],
    )
    .map_err(AppError::from)?;
    Ok(())
}

pub(super) fn truncate(raw: &str, max: usize) -> String {
    if raw.chars().count() <= max {
        return raw.to_string();
    }
    raw.chars().take(max).collect::<String>() + "…"
}

#[derive(Clone, Debug, Serialize)]
pub struct ActivityRecord {
    pub id: String,
    pub agent_id: String,
    pub actor_kind: String,
    pub interface: String,
    pub action: String,
    pub resource_kind: String,
    pub resource_id: String,
    pub project_id: String,
    pub request_id: String,
    pub success: bool,
    pub error_code: String,
    pub detail: String,
    pub revision: Option<i64>,
    pub duration_ms: i64,
    pub created_at: String,
}

pub struct ActivityQuery {
    pub agent_id: Option<String>,
    pub interface: Option<String>,
    pub since: Option<String>,
    pub limit: u32,
    pub offset: u32,
}

pub fn list_activity(db: &Db, query: &ActivityQuery) -> AppResult<(Vec<ActivityRecord>, Page)> {
    db.with_read(|conn| {
        let total: i64 = conn
            .query_row(
                "SELECT COUNT(*) FROM agent_activity_logs
                 WHERE (?1 IS NULL OR agent_id = ?1)
                   AND (?2 IS NULL OR interface = ?2)
                   AND (?3 IS NULL OR created_at >= ?3)",
                rusqlite::params![query.agent_id, query.interface, query.since],
                |r| r.get(0),
            )
            .map_err(AppError::from)?;
        let mut stmt = conn
            .prepare(
                "SELECT id, agent_id, actor_kind, interface, action, resource_kind, resource_id,
                        project_id, request_id, success, error_code, detail, revision, duration_ms, created_at
                 FROM agent_activity_logs
                 WHERE (?1 IS NULL OR agent_id = ?1)
                   AND (?2 IS NULL OR interface = ?2)
                   AND (?3 IS NULL OR created_at >= ?3)
                 ORDER BY created_at DESC, id DESC
                 LIMIT ?4 OFFSET ?5",
            )
            .map_err(AppError::from)?;
        let rows = stmt
            .query_map(
                rusqlite::params![
                    query.agent_id,
                    query.interface,
                    query.since,
                    query.limit as i64,
                    query.offset as i64
                ],
                |r| {
                    Ok(ActivityRecord {
                        id: r.get(0)?,
                        agent_id: r.get(1)?,
                        actor_kind: r.get(2)?,
                        interface: r.get(3)?,
                        action: r.get(4)?,
                        resource_kind: r.get(5)?,
                        resource_id: r.get(6)?,
                        project_id: r.get(7)?,
                        request_id: r.get(8)?,
                        success: r.get::<_, i64>(9)? == 1,
                        error_code: r.get(10)?,
                        detail: r.get(11)?,
                        revision: r.get(12)?,
                        duration_ms: r.get(13)?,
                        created_at: r.get(14)?,
                    })
                },
            )
            .map_err(AppError::from)?;
        let mut out = Vec::new();
        for row in rows {
            out.push(row.map_err(AppError::from)?);
        }
        let page = Page::new(query.limit, query.offset, total.max(0) as u32);
        Ok((out, page))
    })
}

