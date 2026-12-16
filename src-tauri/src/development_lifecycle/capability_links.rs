//! 能力需求 → 研发需求反查（FLOW-03 方案 D 扩展）。
//!
//! 能力需求侧要显示「这条能力需求转化/关联了哪些研发需求」，需要标题、类型、状态和
//! 当前 revision，而通用关系图只有 id 与 relation；单开一条窄只读查询，避免前端拿两套
//! 数据自行拼接。语义边界：关系只表达来源，不自动改写能力需求状态（open/resolved/waived
//! 仍由人工维护），也不参与功能验收。

use super::links::guard;
use crate::collab::actor::{conceal_object_existence, Actor};
use crate::db::Db;
use crate::error::{AppError, AppResult};
use rusqlite::{params, Connection};
use serde::{Deserialize, Serialize};
use std::sync::Arc;
use tauri::State;

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct CapabilityLinksRequest {
    pub workspace_project_id: String,
    pub capability_requirement_id: String,
    pub limit: Option<usize>,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CapabilityIssueLink {
    pub link_id: String,
    pub requirement_id: String,
    pub capability_name: String,
    pub requirement_status: String,
    pub requirement_revision: i64,
    pub issue_id: String,
    pub issue_kind: String,
    pub planning_project_id: String,
    pub title: String,
    pub status: String,
    pub issue_revision: i64,
    pub relation: String,
    pub created_at: String,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CapabilityLinksPage {
    pub links: Vec<CapabilityIssueLink>,
    pub truncated: bool,
}

pub(super) fn capability_links_in_conn(
    conn: &Connection,
    actor: &Actor,
    request: &CapabilityLinksRequest,
) -> AppResult<CapabilityLinksPage> {
    let root = &request.workspace_project_id;
    guard::root(conn, actor, root, false)?;
    let owned: bool = conn.query_row(
        "SELECT EXISTS(SELECT 1 FROM project_capability_requirements WHERE id=?1 AND project_id=?2)",
        params![request.capability_requirement_id, root],
        |r| r.get(0),
    )?;
    if !owned {
        return Err(AppError::Forbidden("能力需求不属于该项目".into()));
    }
    let limit = request.limit.unwrap_or(50).clamp(1, 200);
    let mut stmt = conn.prepare_cached(
        "SELECT l.id,r.id,c.name,r.status,r.revision,i.id,i.kind,i.project_id,i.title,i.status,i.revision,l.relation,l.created_at
         FROM collab_issue_capability_links l
         JOIN collab_issues i ON i.id=l.issue_id
         JOIN planning_projects p ON p.id=i.project_id AND p.workspace_project_id=?1
         JOIN project_capability_requirements r ON r.id=l.capability_requirement_id AND r.project_id=?1
         JOIN project_capabilities c ON c.id=r.capability_id
         WHERE l.workspace_project_id=?1 AND l.capability_requirement_id=?2
           AND (i.workspace_project_id='' OR i.workspace_project_id=?1)
         ORDER BY l.created_at DESC,l.rowid DESC LIMIT ?3",
    )?;
    let mut links = stmt
        .query_map(
            params![
                root,
                request.capability_requirement_id,
                (limit + 1) as i64
            ],
            |row| {
                Ok(CapabilityIssueLink {
                    link_id: row.get(0)?,
                    requirement_id: row.get(1)?,
                    capability_name: row.get(2)?,
                    requirement_status: row.get(3)?,
                    requirement_revision: row.get(4)?,
                    issue_id: row.get(5)?,
                    issue_kind: row.get(6)?,
                    planning_project_id: row.get(7)?,
                    title: row.get(8)?,
                    status: row.get(9)?,
                    issue_revision: row.get(10)?,
                    relation: row.get(11)?,
                    created_at: row.get(12)?,
                })
            },
        )?
        .collect::<Result<Vec<_>, _>>()?;
    let truncated = links.len() > limit;
    links.truncate(limit);
    Ok(CapabilityLinksPage { links, truncated })
}

pub fn capability_links(
    db: &Db,
    actor: &Actor,
    request: &CapabilityLinksRequest,
) -> AppResult<CapabilityLinksPage> {
    conceal_object_existence(
        actor,
        db.with_read(|conn| {
            let tx = conn.unchecked_transaction()?;
            let result = capability_links_in_conn(&tx, actor, request)?;
            tx.commit()?;
            Ok(result)
        }),
    )
}

#[tauri::command]
pub fn development_lifecycle_capability_links(
    db: State<'_, Arc<Db>>,
    request: CapabilityLinksRequest,
) -> AppResult<CapabilityLinksPage> {
    capability_links(&db, &Actor::ui(), &request)
}