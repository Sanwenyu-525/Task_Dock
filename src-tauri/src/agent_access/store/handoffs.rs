//! 交接持久化（自 store.rs 拆分）。

use super::*;

// ── 交接 ─────────────────────────────────────────────────────────

#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct Handoff {
    pub id: String,
    pub project_id: String,
    pub project_kind: String,
    pub task_id: Option<String>,
    pub from_agent_id: String,
    pub to_agent_id: String,
    pub status: String,
    pub summary: String,
    pub completed_items: Vec<String>,
    pub pending_items: Vec<String>,
    pub decisions: Vec<Value>,
    pub files_changed: Vec<String>,
    pub risks: Vec<String>,
    pub next_steps: Vec<String>,
    pub revision: i64,
    pub accepted_at: Option<String>,
    pub rejected_at: Option<String>,
    pub rejection_reason: String,
    pub completed_at: Option<String>,
    pub created_at: String,
    pub updated_at: String,
}

#[derive(Clone, Debug, Deserialize)]
pub struct HandoffInput {
    pub to_agent_id: String,
    pub summary: String,
    #[serde(default)]
    pub task_id: Option<String>,
    #[serde(default)]
    pub project_id: Option<String>,
    #[serde(default)]
    pub project_kind: Option<String>,
    #[serde(default)]
    pub completed_items: Vec<String>,
    #[serde(default)]
    pub pending_items: Vec<String>,
    #[serde(default)]
    pub decisions: Vec<Value>,
    #[serde(default)]
    pub files_changed: Vec<String>,
    #[serde(default)]
    pub risks: Vec<String>,
    #[serde(default)]
    pub next_steps: Vec<String>,
}

pub(crate) const HANDOFF_COLS: &str =
    "id, project_id, project_kind, task_id, from_agent_id, to_agent_id, \
     status, summary, completed_items, pending_items, decisions, files_changed, risks, next_steps, \
     revision, accepted_at, rejected_at, rejection_reason, completed_at, created_at, updated_at";

pub(crate) fn handoff_from_row(row: &rusqlite::Row<'_>) -> rusqlite::Result<Handoff> {
    Ok(Handoff {
        id: row.get(0)?,
        project_id: row.get(1)?,
        project_kind: row.get(2)?,
        task_id: row.get(3)?,
        from_agent_id: row.get(4)?,
        to_agent_id: row.get(5)?,
        status: row.get(6)?,
        summary: row.get(7)?,
        completed_items: parse_string_array(&row.get::<_, String>(8)?),
        pending_items: parse_string_array(&row.get::<_, String>(9)?),
        decisions: parse_value_array(&row.get::<_, String>(10)?),
        files_changed: parse_string_array(&row.get::<_, String>(11)?),
        risks: parse_string_array(&row.get::<_, String>(12)?),
        next_steps: parse_string_array(&row.get::<_, String>(13)?),
        revision: row.get(14)?,
        accepted_at: row.get(15)?,
        rejected_at: row.get(16)?,
        rejection_reason: row.get(17)?,
        completed_at: row.get(18)?,
        created_at: row.get(19)?,
        updated_at: row.get(20)?,
    })
}

pub(crate) fn handoff_select(conn: &Connection, id: &str) -> AppResult<Handoff> {
    conn.query_row(
        &format!("SELECT {HANDOFF_COLS} FROM agent_handoffs WHERE id = ?1"),
        rusqlite::params![id],
        handoff_from_row,
    )
    .optional()
    .map_err(AppError::from)?
    .ok_or_else(|| AppError::NotFound(format!("交接不存在: {id}")))
}

pub fn list_handoffs(
    db: &Db,
    status: Option<&str>,
    project_id: Option<&str>,
    limit: u32,
    offset: u32,
) -> AppResult<(Vec<Handoff>, Page)> {
    list_handoffs_filtered(db, status, project_id, None, limit, offset)
}

/// 项目范围在 SQL 中过滤，列表与 total 使用相同条件。
pub fn list_handoffs_in_projects(
    db: &Db,
    status: Option<&str>,
    project_id: Option<&str>,
    projects: &[String],
    limit: u32,
    offset: u32,
) -> AppResult<(Vec<Handoff>, Page)> {
    list_handoffs_filtered(db, status, project_id, Some(projects), limit, offset)
}

// 仅传内部构造的 SQLite 参数占位符。与 resolve_project_ref 一致，同名项目根优先于计划。
pub(super) fn handoff_project_filter(placeholders: &str) -> String {
    format!(
        "(project_id IN ({placeholders}) OR
          (project_id NOT IN (SELECT id FROM workspace_projects) AND project_id IN
            (SELECT id FROM planning_projects WHERE workspace_project_id IN ({placeholders}))))"
    )
}

fn list_handoffs_filtered(
    db: &Db,
    status: Option<&str>,
    project_id: Option<&str>,
    projects: Option<&[String]>,
    limit: u32,
    offset: u32,
) -> AppResult<(Vec<Handoff>, Page)> {
    db.with_read(|conn| {
        // 项目过滤按项目根匹配；历史行可能仍以计划 ID 归属（v92 之前写入），
        // 用 plans 反查一并纳入，保证按根过滤能看到旧交接。
        let mut filter = format!(
            "(?1 IS NULL OR status = ?1) AND (?2 IS NULL OR {})",
            handoff_project_filter("?2")
        );
        let mut params: Vec<rusqlite::types::Value> = vec![
            status.map(str::to_string).into(),
            project_id.map(str::to_string).into(),
        ];
        if let Some(projects) = projects {
            if projects.is_empty() {
                filter.push_str(" AND 0");
            } else {
                let placeholders = (3..3 + projects.len())
                    .map(|i| format!("?{i}"))
                    .collect::<Vec<_>>()
                    .join(",");
                filter.push_str(&format!(" AND {}", handoff_project_filter(&placeholders)));
                params.extend(projects.iter().cloned().map(rusqlite::types::Value::Text));
            }
        }
        let total: i64 = conn
            .query_row(
                &format!("SELECT COUNT(*) FROM agent_handoffs WHERE {filter}"),
                rusqlite::params_from_iter(params.iter()),
                |r| r.get(0),
            )
            .map_err(AppError::from)?;
        let limit_at = params.len() + 1;
        let offset_at = params.len() + 2;
        params.push(rusqlite::types::Value::Integer(limit as i64));
        params.push(rusqlite::types::Value::Integer(offset as i64));
        let mut stmt = conn
            .prepare(&format!(
                "SELECT {HANDOFF_COLS} FROM agent_handoffs
                 WHERE {filter}
                 ORDER BY created_at DESC, id DESC LIMIT ?{limit_at} OFFSET ?{offset_at}"
            ))
            .map_err(AppError::from)?;
        let rows = stmt
            .query_map(rusqlite::params_from_iter(params.iter()), handoff_from_row)
            .map_err(AppError::from)?;
        let mut out = Vec::new();
        for row in rows {
            out.push(row.map_err(AppError::from)?);
        }
        Ok((out, Page::new(limit, offset, total.max(0) as u32)))
    })
}

pub fn get_handoff(db: &Db, id: &str) -> AppResult<Handoff> {
    db.with_read(|conn| handoff_select(conn, id))
}

/// 交接状态变更：只允许合法的下一步，并要求 `base_revision` 匹配。
pub fn set_handoff_status(
    db: &Db,
    principal: &Principal,
    id: &str,
    next: &str,
    base_revision: i64,
    reason: Option<&str>,
) -> AppResult<Handoff> {
    let allowed = matches!(next, "accepted" | "rejected" | "completed" | "cancelled");
    if !allowed {
        return Err(AppError::Validation(format!(
            "非法交接状态: {next}（允许 accepted|rejected|completed|cancelled）"
        )));
    }
    // 旧调用方也须沿用正式状态机、操作者校验、任务级互斥与事务审计。
    super::super::handoff::transition_guarded(db, principal, id, next, base_revision, reason, &NoGuard)
}

