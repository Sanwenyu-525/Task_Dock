//! 能力缺口只读提示（FLOW-03 方案 D）。
//!
//! 这里只回答一个问题：这个开发项目还有哪些「必需」能力处于未就绪状态。
//! 刻意不写：不生成 Issue、不改 `project_capability_requirements.status`、不参与分诊与验收判定。
//! 理由：能力需求有自己的状态机（open/resolved/waived），把它并进 Collab 会制造两套状态同步。

use crate::collab::actor::{conceal_object_existence, Actor};
use crate::commands::development_workspace::ensure_development_project;
use crate::db::Db;
use crate::error::AppResult;
use rusqlite::{params, Connection};
use serde::{Deserialize, Serialize};
use std::sync::Arc;
use tauri::State;

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct CapabilityGapsRequest {
    pub workspace_project_id: String,
    pub limit: Option<usize>,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CapabilityGap {
    pub requirement_id: String,
    pub capability_name: String,
    pub category: String,
    pub target_level: String,
    pub impact: String,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CapabilityGapsPage {
    pub gaps: Vec<CapabilityGap>,
    /// 必需且未就绪的总数（不受 `limit` 截断影响，前端据此显示「共 N 项」）。
    pub total: i64,
    pub truncated: bool,
}

pub(super) fn gaps_in_conn(
    conn: &Connection,
    request: &CapabilityGapsRequest,
) -> AppResult<CapabilityGapsPage> {
    let root = &request.workspace_project_id;
    // 归档项目仍可读取（只读提示），因此 require_active = false。
    ensure_development_project(conn, root, false)?;
    let total: i64 = conn.query_row(
        "SELECT COUNT(*) FROM project_capability_requirements
         WHERE project_id=?1 AND status='open' AND necessity='required'",
        [root],
        |row| row.get(0),
    )?;
    let limit = request.limit.unwrap_or(5).clamp(1, 50);
    let mut stmt = conn.prepare_cached(
        "SELECT r.id,c.name,c.category,r.target_level,r.impact
         FROM project_capability_requirements r
         JOIN project_capabilities c ON c.id=r.capability_id
         WHERE r.project_id=?1 AND r.status='open' AND r.necessity='required'
         ORDER BY r.sort_order,c.name LIMIT ?2",
    )?;
    let gaps = stmt
        .query_map(params![root, (limit + 1) as i64], |row| {
            Ok(CapabilityGap {
                requirement_id: row.get(0)?,
                capability_name: row.get(1)?,
                category: row.get(2)?,
                target_level: row.get(3)?,
                impact: row.get(4)?,
            })
        })?
        .collect::<Result<Vec<_>, _>>()?;
    let truncated = gaps.len() > limit;
    let mut gaps = gaps;
    gaps.truncate(limit);
    Ok(CapabilityGapsPage {
        gaps,
        total,
        truncated,
    })
}

pub fn capability_gaps(
    db: &Db,
    actor: &Actor,
    request: &CapabilityGapsRequest,
) -> AppResult<CapabilityGapsPage> {
    conceal_object_existence(
        actor,
        db.with_read(|conn| {
            let tx = conn.unchecked_transaction()?;
            let page = gaps_in_conn(&tx, request)?;
            tx.commit()?;
            Ok(page)
        }),
    )
}

#[tauri::command]
pub fn development_lifecycle_capability_gaps(
    db: State<'_, Arc<Db>>,
    request: CapabilityGapsRequest,
) -> AppResult<CapabilityGapsPage> {
    capability_gaps(&db, &Actor::ui(), &request)
}