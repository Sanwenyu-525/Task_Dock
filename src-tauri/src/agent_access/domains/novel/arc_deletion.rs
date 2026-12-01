//! 弧光、节点和阶段删除：预览指纹、显式确认、版本及完整响应同事务。
use super::super::{
    idempotency,
    policy::{read_snapshot, resolve_authorized_project},
    registry::DomainKind,
    revision::read_revision_snapshot,
};
use super::{arc_resources::ArcResourceKind, DeleteInput};
use crate::{
    agent_access::{store::WriteGuard, Principal},
    commands::novel_arcs_threads as business,
    db::Db,
    error::{AppError, AppResult},
};
use rusqlite::Connection;
use serde_json::{json, Value};

fn preview(conn: &Connection, project: &str, kind: ArcResourceKind, id: &str) -> AppResult<Value> {
    let target = kind.read(conn, project, id)?;
    let children = if kind == ArcResourceKind::Arc {
        business::read_arc_nodes(conn, project)?
            .into_iter()
            .filter(|row| row.arc_id == id)
            .map(|row| json!(row))
            .collect::<Vec<_>>()
    } else {
        Vec::new()
    };
    let hash = idempotency::fingerprint(
        kind.operation("delete"),
        &json!({"projectId":project,"target":target,"children":children}),
    );
    let summaries=children.iter().map(|row| json!({"id":row["id"],"title":row["title"],"revision":row["revision"],"updatedAt":row["updatedAt"]})).collect::<Vec<_>>();
    Ok(
        json!({"projectId":project,"target":target,"children":summaries,
        "impact":{"arcNodes":children.len(),"charactersDeleted":0,"relationsDeleted":0},"previewHash":hash}),
    )
}
pub fn preview_arc_resource_deletion(
    db: &Db,
    p: &Principal,
    project: &str,
    kind: ArcResourceKind,
    id: &str,
) -> AppResult<Value> {
    read_snapshot(db, |conn| {
        let project = resolve_authorized_project(conn, p, project, DomainKind::Novel, false)?;
        preview(conn, &project, kind, id)
    })
}
pub fn delete_arc_resource(
    db: &Db,
    p: &Principal,
    project: &str,
    kind: ArcResourceKind,
    input: DeleteInput,
    request: &str,
    guard: &dyn WriteGuard,
) -> AppResult<Value> {
    let payload = json!({"projectId":project,"input":input});
    idempotency::execute_atomic(
        db,
        p,
        &kind.operation("delete"),
        project,
        request,
        &payload,
        guard,
        |_, _, _| Err(AppError::Conflict("删除结果必须从原子响应缓存恢复".into())),
        |conn, stacked| {
            let project = resolve_authorized_project(conn, p, project, DomainKind::Novel, true)?;
            if !input.confirm {
                return Err(AppError::Validation("删除必须明确 confirm=true".into()));
            }
            let current = preview(conn, &project, kind, &input.id)?;
            if current["target"]["revision"].as_i64() != Some(input.expected_revision)
                || current["previewHash"].as_str() != Some(input.preview_hash.as_str())
            {
                return Err(AppError::Conflict(
                    "对象或子节点已变化，请重新预览并确认".into(),
                ));
            }
            match kind {
                ArcResourceKind::Arc => business::character_arc_delete_in_conn(
                    conn,
                    &project,
                    &input.id,
                    Some(input.expected_revision),
                    p,
                )?,
                ArcResourceKind::Node => business::character_arc_node_delete_in_conn(
                    conn,
                    &project,
                    &input.id,
                    Some(input.expected_revision),
                    p,
                )?,
                ArcResourceKind::Stage => business::relation_stage_delete_in_conn(
                    conn,
                    &project,
                    &input.id,
                    Some(input.expected_revision),
                    p,
                )?,
            }
            let revision =
                read_revision_snapshot(conn, kind.resource_kind(), &input.id, "")?.revision;
            stacked.record_operation(conn, kind.resource_kind(), &input.id)?;
            Ok(
                json!({"id":input.id,"projectId":project,"deleted":true,"revision":revision,"impact":current["impact"],"previewHash":input.preview_hash}),
            )
        },
    )
}
