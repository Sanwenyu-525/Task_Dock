//! 工作报告持久化（自 store.rs 拆分）。

use super::*;

// ── 工作报告 ─────────────────────────────────────────────────────

#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct WorkReport {
    pub id: String,
    pub handoff_id: Option<String>,
    pub project_id: String,
    pub task_id: Option<String>,
    pub agent_id: String,
    pub summary: String,
    pub result: String,
    pub completed_items: Vec<String>,
    pub pending_items: Vec<String>,
    pub files_changed: Vec<String>,
    pub evidence: Vec<Value>,
    pub risks: Vec<String>,
    pub source: String,
    pub created_at: String,
}

#[derive(Clone, Debug, Deserialize)]
pub struct ReportInput {
    pub summary: String,
    #[serde(default)]
    pub result: Option<String>,
    #[serde(default)]
    pub handoff_id: Option<String>,
    #[serde(default)]
    pub project_id: Option<String>,
    #[serde(default)]
    pub task_id: Option<String>,
    #[serde(default)]
    pub completed_items: Vec<String>,
    #[serde(default)]
    pub pending_items: Vec<String>,
    #[serde(default)]
    pub files_changed: Vec<String>,
    #[serde(default)]
    pub evidence: Vec<Value>,
    #[serde(default)]
    pub risks: Vec<String>,
}

pub(crate) const REPORT_COLS: &str =
    "id, handoff_id, project_id, task_id, agent_id, summary, result, \
     completed_items, pending_items, files_changed, evidence, risks, source, created_at";

pub(crate) fn report_from_row(row: &rusqlite::Row<'_>) -> rusqlite::Result<WorkReport> {
    Ok(WorkReport {
        id: row.get(0)?,
        handoff_id: row.get(1)?,
        project_id: row.get(2)?,
        task_id: row.get(3)?,
        agent_id: row.get(4)?,
        summary: row.get(5)?,
        result: row.get(6)?,
        completed_items: parse_string_array(&row.get::<_, String>(7)?),
        pending_items: parse_string_array(&row.get::<_, String>(8)?),
        files_changed: parse_string_array(&row.get::<_, String>(9)?),
        evidence: parse_value_array(&row.get::<_, String>(10)?),
        risks: parse_string_array(&row.get::<_, String>(11)?),
        source: row.get(12)?,
        created_at: row.get(13)?,
    })
}

pub fn list_reports(
    db: &Db,
    agent_id: Option<&str>,
    handoff_id: Option<&str>,
    limit: u32,
    offset: u32,
) -> AppResult<(Vec<WorkReport>, Page)> {
    let agent = agent_id.unwrap_or("");
    let handoff = handoff_id.unwrap_or("");
    db.with_read(|conn| {
        let total: i64 = conn
            .query_row(
                "SELECT COUNT(*) FROM agent_work_reports
                 WHERE (?1 = '' OR agent_id = ?1) AND (?2 = '' OR handoff_id = ?2)",
                rusqlite::params![agent, handoff],
                |r| r.get(0),
            )
            .map_err(AppError::from)?;
        let mut stmt = conn
            .prepare(&format!(
                "SELECT {REPORT_COLS} FROM agent_work_reports
                 WHERE (?1 = '' OR agent_id = ?1) AND (?2 = '' OR handoff_id = ?2)
                 ORDER BY created_at DESC, id DESC LIMIT ?3 OFFSET ?4"
            ))
            .map_err(AppError::from)?;
        let rows = stmt
            .query_map(
                rusqlite::params![agent, handoff, limit as i64, offset as i64],
                report_from_row,
            )
            .map_err(AppError::from)?;
        let mut out = Vec::new();
        for row in rows {
            out.push(row.map_err(AppError::from)?);
        }
        Ok((out, Page::new(limit, offset, total.max(0) as u32)))
    })
}

pub fn get_report(db: &Db, id: &str) -> AppResult<WorkReport> {
    db.with_read(|conn| {
        conn.query_row(
            &format!("SELECT {REPORT_COLS} FROM agent_work_reports WHERE id = ?1"),
            rusqlite::params![id],
            report_from_row,
        )
        .optional()
        .map_err(AppError::from)?
        .ok_or_else(|| AppError::NotFound(format!("工作报告不存在: {id}")))
    })
}

/// 按项目集合列报告（**先过滤再分页**，项目级授权不返回其它项目）。
pub fn list_reports_in_projects(
    db: &Db,
    projects: &[String],
    agent_id: Option<&str>,
    handoff_id: Option<&str>,
    limit: u32,
    offset: u32,
) -> AppResult<(Vec<WorkReport>, Page)> {
    let agent = agent_id.unwrap_or("");
    let handoff = handoff_id.unwrap_or("");
    db.with_read(|conn| {
        let mut where_sql =
            String::from("(?1 = '' OR agent_id = ?1) AND (?2 = '' OR handoff_id = ?2)");
        let mut params: Vec<rusqlite::types::Value> = vec![
            rusqlite::types::Value::Text(agent.to_string()),
            rusqlite::types::Value::Text(handoff.to_string()),
        ];
        if projects.is_empty() {
            where_sql.push_str(" AND 0");
        } else {
            let start = params.len() + 1;
            let placeholders = (0..projects.len())
                .map(|i| format!("?{}", start + i))
                .collect::<Vec<_>>()
                .join(",");
            params.extend(
                projects
                    .iter()
                    .map(|p| rusqlite::types::Value::Text(p.clone())),
            );
            // 授权范围按项目根表达；报告归属由历史交接行推导，可能仍是计划 ID
            // （v92 之前写入），用 plans 反查一并纳入。
            where_sql.push_str(&format!(" AND {}", handoff_project_filter(&placeholders)));
        }
        let total: i64 = conn
            .query_row(
                &format!("SELECT COUNT(*) FROM agent_work_reports WHERE {where_sql}"),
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
                "SELECT {REPORT_COLS} FROM agent_work_reports
                 WHERE {where_sql}
                 ORDER BY created_at DESC, id DESC LIMIT ?{limit_at} OFFSET ?{offset_at}"
            ))
            .map_err(AppError::from)?;
        let rows = stmt
            .query_map(rusqlite::params_from_iter(params.iter()), report_from_row)
            .map_err(AppError::from)?;
        let mut out = Vec::new();
        for row in rows {
            out.push(row.map_err(AppError::from)?);
        }
        Ok((out, Page::new(limit, offset, total.max(0) as u32)))
    })
}

