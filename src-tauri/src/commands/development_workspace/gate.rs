//! 项目门禁、路径归一与关联读取辅助。

use super::*;

// ── 门禁与公共读取 ────────────────────────────────────────────────────

/// 开发项目统一门禁：`kind = development`；`require_active=true`（写入）时还要求
/// `status = active`。读取允许归档项目。返回 (kind, status)。
pub fn ensure_development_project(
    conn: &Connection,
    project_id: &str,
    require_active: bool,
) -> AppResult<(String, String)> {
    let row: Option<(String, String)> = conn
        .query_row(
            "SELECT kind, status FROM workspace_projects WHERE id = ?1",
            params![project_id],
            |r| Ok((r.get(0)?, r.get(1)?)),
        )
        .optional()?;
    let (kind, status) =
        row.ok_or_else(|| AppError::NotFound(format!("工作空间项目不存在: {project_id}")))?;
    if kind != "development" {
        return Err(AppError::Validation("该操作仅对开发项目开放".into()));
    }
    if require_active && status != "active" {
        return Err(AppError::Validation(
            "项目已归档，关联与探测只读；恢复为进行中后才能修改".into(),
        ));
    }
    Ok((kind, status))
}

pub fn trim_optional(v: Option<String>) -> Option<String> {
    v.map(|s| s.trim().to_string()).filter(|s| !s.is_empty())
}

pub fn normalize_path_key(p: &str) -> String {
    p.replace('\\', "/").to_lowercase()
}

/// 关联行原始列（先整行取出，再单独解析标题，避免在语句行回调里开第二条查询）。
pub struct RawLink {
    pub id: String,
    pub project_id: String,
    pub dev_project_id: Option<String>,
    pub task_id: String,
    pub handoff_pack_id: String,
    pub build_id: String,
    pub acceptance_record_id: String,
    pub note: String,
    pub created_at: String,
    pub updated_at: String,
}

pub fn lookup_title(conn: &Connection, table: &str, id: &str, column: &str) -> Option<String> {
    if id.is_empty() {
        return None;
    }
    let sql = format!("SELECT {column} FROM {table} WHERE id = ?1");
    conn.query_row(&sql, params![id], |r| r.get::<_, String>(0))
        .optional()
        .ok()
        .flatten()
}

pub fn raw_to_link(conn: &Connection, raw: RawLink) -> AppResult<DwsTaskLink> {
    let dev_project_name = raw
        .dev_project_id
        .as_deref()
        .and_then(|id| lookup_title(conn, "dev_projects", id, "name"));
    let task_title = lookup_title(conn, "tasks", &raw.task_id, "title");
    let handoff_title = lookup_title(conn, "dev_handoff_packs", &raw.handoff_pack_id, "title");
    let acceptance_verdict = lookup_title(
        conn,
        "dev_acceptance_records",
        &raw.acceptance_record_id,
        "verdict",
    );
    Ok(DwsTaskLink {
        id: raw.id,
        project_id: raw.project_id,
        dev_project_id: raw.dev_project_id,
        dev_project_name,
        task_id: raw.task_id,
        task_title,
        handoff_pack_id: raw.handoff_pack_id,
        handoff_title,
        build_id: raw.build_id,
        acceptance_record_id: raw.acceptance_record_id,
        acceptance_verdict,
        note: raw.note,
        created_at: raw.created_at,
        updated_at: raw.updated_at,
    })
}

pub fn list_links_impl(
    conn: &Connection,
    project_id: &str,
    task_id: Option<&str>,
) -> AppResult<Vec<DwsTaskLink>> {
    let mut sql = "SELECT id, project_id, dev_project_id, task_id, handoff_pack_id,
            build_id, acceptance_record_id, note, created_at, updated_at
     FROM dws_task_links WHERE project_id = ?1"
        .to_string();
    if task_id.is_some() {
        sql.push_str(" AND task_id = ?2");
    }
    sql.push_str(" ORDER BY updated_at DESC");
    let mut stmt = conn.prepare(&sql)?;
    let raw_rows: Vec<RawLink> = match task_id {
        Some(tid) => stmt
            .query_map(params![project_id, tid], |r| {
                Ok(RawLink {
                    id: r.get(0)?,
                    project_id: r.get(1)?,
                    dev_project_id: r.get(2)?,
                    task_id: r.get(3)?,
                    handoff_pack_id: r.get(4)?,
                    build_id: r.get(5)?,
                    acceptance_record_id: r.get(6)?,
                    note: r.get(7)?,
                    created_at: r.get(8)?,
                    updated_at: r.get(9)?,
                })
            })?
            .collect::<rusqlite::Result<Vec<_>>>()
            .map_err(AppError::from)?,
        None => stmt
            .query_map(params![project_id], |r| {
                Ok(RawLink {
                    id: r.get(0)?,
                    project_id: r.get(1)?,
                    dev_project_id: r.get(2)?,
                    task_id: r.get(3)?,
                    handoff_pack_id: r.get(4)?,
                    build_id: r.get(5)?,
                    acceptance_record_id: r.get(6)?,
                    note: r.get(7)?,
                    created_at: r.get(8)?,
                    updated_at: r.get(9)?,
                })
            })?
            .collect::<rusqlite::Result<Vec<_>>>()
            .map_err(AppError::from)?,
    };
    let mut out = Vec::with_capacity(raw_rows.len());
    for raw in raw_rows {
        out.push(raw_to_link(conn, raw)?);
    }
    Ok(out)
}
