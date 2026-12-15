//! 事项 → 工作项反查（FLOW-02 方案 A）。
//!
//! 事项侧要显示「这条事项在跟进哪个需求/Bug」，需要标题、状态和当前 revision，
//! 而关系图里只有 id 与 relation；单开一条窄只读查询，避免前端拿两套数据自行拼接。
//! 语义边界：这里只读关系，不参与功能验收，验收仍以 planning_features / tasks 为准。

use super::guard;
use crate::collab::actor::{conceal_object_existence, Actor};
use crate::db::Db;
use crate::error::{AppError, AppResult};
use rusqlite::{params, Connection};
use serde::{Deserialize, Serialize};

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct ItemIssuesRequest {
    pub workspace_project_id: String,
    pub item_id: String,
    pub limit: Option<usize>,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ItemIssueLink {
    pub link_id: String,
    pub issue_id: String,
    pub issue_kind: String,
    pub title: String,
    pub status: String,
    pub issue_revision: i64,
    pub relation: String,
    pub created_at: String,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ItemIssueLinksPage {
    pub links: Vec<ItemIssueLink>,
    pub truncated: bool,
}

pub(super) fn item_links_in_conn(
    conn: &Connection,
    actor: &Actor,
    request: &ItemIssuesRequest,
) -> AppResult<ItemIssueLinksPage> {
    let root = &request.workspace_project_id;
    guard::root(conn, actor, root, false)?;
    let owned: bool = conn.query_row(
        "SELECT EXISTS(SELECT 1 FROM workspace_items WHERE id=?1 AND project_id=?2)",
        params![request.item_id, root],
        |r| r.get(0),
    )?;
    if !owned {
        return Err(AppError::Forbidden("开发事项不属于该项目".into()));
    }
    let limit = request.limit.unwrap_or(50).clamp(1, 200);
    let mut stmt = conn.prepare_cached(
        "SELECT l.id,i.id,i.kind,i.title,i.status,i.revision,l.relation,l.created_at
         FROM collab_issue_item_links l
         JOIN collab_issues i ON i.id=l.issue_id
         JOIN planning_projects p ON p.id=i.project_id AND p.workspace_project_id=?1
         WHERE l.workspace_project_id=?1 AND l.item_id=?2
           AND (i.workspace_project_id='' OR i.workspace_project_id=?1)
         ORDER BY l.created_at DESC,l.rowid DESC LIMIT ?3",
    )?;
    let mut links = stmt
        .query_map(
            params![root, request.item_id, (limit + 1) as i64],
            |row| {
                Ok(ItemIssueLink {
                    link_id: row.get(0)?,
                    issue_id: row.get(1)?,
                    issue_kind: row.get(2)?,
                    title: row.get(3)?,
                    status: row.get(4)?,
                    issue_revision: row.get(5)?,
                    relation: row.get(6)?,
                    created_at: row.get(7)?,
                })
            },
        )?
        .collect::<Result<Vec<_>, _>>()?;
    let truncated = links.len() > limit;
    links.truncate(limit);
    Ok(ItemIssueLinksPage { links, truncated })
}

pub fn item_links(
    db: &Db,
    actor: &Actor,
    request: &ItemIssuesRequest,
) -> AppResult<ItemIssueLinksPage> {
    conceal_object_existence(
        actor,
        db.with_read(|conn| {
            let tx = conn.unchecked_transaction()?;
            let result = item_links_in_conn(&tx, actor, request)?;
            tx.commit()?;
            Ok(result)
        }),
    )
}