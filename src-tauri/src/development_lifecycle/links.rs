//! Typed Collab relationships. All endpoint checks, idempotency and audit share a write transaction.
mod create_feature;
pub mod guard;
mod item_links;
mod operations;
mod read;
mod types;
use crate::collab::actor::{conceal_object_existence, write_audit, Actor};
use crate::db::Db;
use crate::error::{AppError, AppResult};
pub use create_feature::create_feature;
pub use item_links::{item_links, ItemIssueLink, ItemIssuesRequest};
pub use operations::{operation_replay, record_operation, request_digest};
pub use read::list_in_conn;
use rusqlite::{params, Connection};
use std::sync::Arc;
use tauri::State;
pub use types::*;

pub(super) fn insert_link(
    conn: &Connection,
    actor: &Actor,
    request: &LinkRequest,
) -> AppResult<(LifecycleLink, bool)> {
    let root = &request.workspace_project_id;
    let issue = guard::issue(
        conn,
        root,
        &request.issue_id,
        Some(request.expected_issue_revision),
        true,
    )?;
    guard::relation(&issue, &request.target_kind, &request.relation)?;
    guard::target(
        conn,
        root,
        &request.target_kind,
        &request.target_id,
        Some(&request.expected_target_revision),
        true,
    )?;
    let (table, column) = match request.target_kind.as_str() {
        "feature" => ("collab_issue_feature_links", "feature_id"),
        "task" => ("collab_issue_task_links", "task_id"),
        "item" => ("collab_issue_item_links", "item_id"),
        "capability" => (
            "collab_issue_capability_links",
            "capability_requirement_id",
        ),
        _ => {
            return Err(AppError::Validation(
                "关联目标仅支持功能、任务、开发事项或能力需求".into(),
            ))
        }
    };
    let id = uuid::Uuid::new_v4().to_string();
    let changed=conn.execute(&format!("INSERT OR IGNORE INTO {table}(id,workspace_project_id,issue_id,{column},relation,created_by,created_at) VALUES (?1,?2,?3,?4,?5,?6,?7)"),
        params![id,root,issue.id,request.target_id,request.relation,actor.id,crate::agents::now_iso()])?>0;
    let actual:String=conn.query_row(&format!("SELECT id FROM {table} WHERE workspace_project_id=?1 AND issue_id=?2 AND {column}=?3 AND relation=?4"),
        params![root,issue.id,request.target_id,request.relation],|r|r.get(0))?;
    if changed {
        write_audit(
            conn,
            &issue.project_id,
            "issue",
            &issue.id,
            "lifecycle_link",
            actor,
            Some(issue.revision),
            Some(issue.revision),
            serde_json::json!({"linkId":actual,"targetKind":request.target_kind,"targetId":request.target_id,"relation":request.relation}),
        )?;
    }
    Ok((read::load(conn, root, &actual)?, changed))
}
pub fn link(db: &Db, actor: &Actor, request: &LinkRequest) -> AppResult<LinkResult> {
    conceal_object_existence(actor, db.with_transaction(|conn| link_in_conn(conn, actor, request)))
}

/// Shared with the MCP dispatcher, which owns its write transaction.
pub(crate) fn link_in_conn(conn: &Connection, actor: &Actor, request: &LinkRequest) -> AppResult<LinkResult> {
    guard::root(conn, actor, &request.workspace_project_id, true)?;
    let digest = request_digest(request)?;
    if let Some(mut old) = operation_replay::<LinkResult>(
        conn, actor, &request.workspace_project_id, &request.operation_id, "link", &digest,
    )? {
        old.replayed = true;
        old.changed = false;
        return Ok(old);
    }
    let (link, changed) = insert_link(conn, actor, request)?;
    let result = LinkResult { link, replayed: false, changed };
    record_operation(
        conn, actor, &request.workspace_project_id, &request.operation_id, "link", &digest, &result,
    )?;
    Ok(result)
}
pub fn unlink(db: &Db, actor: &Actor, request: &UnlinkRequest) -> AppResult<LinkResult> {
    conceal_object_existence(actor, db.with_transaction(|conn|{
        let root=&request.workspace_project_id;
        guard::root(conn,actor,root,true)?;
        let digest=request_digest(request)?;
        if let Some(mut old)=operation_replay::<LinkResult>(conn,actor,root,&request.operation_id,"unlink",&digest)? {old.replayed=true;old.changed=false;return Ok(old);}
        let link=read::load(conn,root,&request.link_id)?;
        let issue=guard::issue(conn,root,&link.issue.id,Some(request.expected_issue_revision),true)?;
        guard::target(conn,root,&link.target.kind,&link.target.id,None,true)?;
        let table = match link.target.kind.as_str() {
            "feature" => "collab_issue_feature_links",
            "task" => "collab_issue_task_links",
            "item" => "collab_issue_item_links",
            "capability" => "collab_issue_capability_links",
            _ => {
                return Err(AppError::Validation(
                    "关联目标仅支持功能、任务、开发事项或能力需求".into(),
                ))
            }
        };
        conn.execute(&format!("DELETE FROM {table} WHERE id=?1 AND workspace_project_id=?2"),params![link.id,root])?;
        write_audit(conn,&issue.project_id,"issue",&issue.id,"lifecycle_unlink",actor,Some(issue.revision),Some(issue.revision),
            serde_json::json!({"linkId":link.id,"targetKind":link.target.kind,"targetId":link.target.id,"relation":link.relation}))?;
        let result=LinkResult{link,replayed:false,changed:true};
        record_operation(conn,actor,root,&request.operation_id,"unlink",&digest,&result)?;
        Ok(result)
    }))
}
pub fn list_links(db: &Db, actor: &Actor, request: &LinksRequest) -> AppResult<LinksPage> {
    conceal_object_existence(
        actor,
        db.with_read(|conn| {
            let tx = conn.unchecked_transaction()?;
            let result = list_in_conn(&tx, actor, request)?;
            tx.commit()?;
            Ok(result)
        }),
    )
}
/// Called before removing the last strong root/task source. DB triggers also cover raw SQL paths.
pub fn ensure_task_unlink_allowed(conn: &Connection, root: &str, task: &str) -> AppResult<()> {
    let linked:bool=conn.query_row("SELECT EXISTS(SELECT 1 FROM collab_issue_task_links WHERE workspace_project_id=?1 AND task_id=?2)",params![root,task],|r|r.get(0))?;
    if linked {
        Err(AppError::TaskLinkBlockedByIssue(
            "任务仍关联需求或 Bug；请先解除关系，保留项目归属".into(),
        ))
    } else {
        Ok(())
    }
}
#[tauri::command]
pub fn development_lifecycle_link(
    db: State<'_, Arc<Db>>,
    request: LinkRequest,
) -> AppResult<LinkResult> {
    link(&db, &Actor::ui(), &request)
}
#[tauri::command]
pub fn development_lifecycle_unlink(
    db: State<'_, Arc<Db>>,
    request: UnlinkRequest,
) -> AppResult<LinkResult> {
    unlink(&db, &Actor::ui(), &request)
}
#[tauri::command]
pub fn development_lifecycle_links(
    db: State<'_, Arc<Db>>,
    request: LinksRequest,
) -> AppResult<LinksPage> {
    list_links(&db, &Actor::ui(), &request)
}

#[tauri::command]
pub fn development_lifecycle_item_links(
    db: State<'_, Arc<Db>>,
    request: ItemIssuesRequest,
) -> AppResult<item_links::ItemIssueLinksPage> {
    item_links(&db, &Actor::ui(), &request)
}
#[tauri::command]
pub fn development_lifecycle_create_feature(
    db: State<'_, Arc<Db>>,
    request: CreateFeatureRequest,
) -> AppResult<CreateFeatureResult> {
    create_feature(&db, &Actor::ui(), &request)
}
