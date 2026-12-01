//! 删除指纹覆盖条目、关联和完整状态历史，保留关联目标。
use super::super::{
    idempotency,
    policy::{read_snapshot, resolve_authorized_project},
    registry::DomainKind,
    revision::read_revision_snapshot,
};
use super::{
    threads::{detail, RESOURCE},
    DeleteInput,
};
use crate::{
    agent_access::{store::WriteGuard, Principal},
    commands::novel_arcs_threads as business,
    db::Db,
    error::{AppError, AppResult},
};
use rusqlite::Connection;
use serde_json::{json, Value};

fn preview(conn: &Connection, project: &str, id: &str) -> AppResult<Value> {
    let target = detail(conn, project, id)?;
    let hash = idempotency::fingerprint(
        "novel.story_thread.delete",
        &json!({
            "projectId": project, "target": target,
        }),
    );
    Ok(
        json!({"projectId":project,"target":target,"previewHash":hash,
        "impact":{"links":target["links"].as_array().map_or(0, Vec::len),
        "statusHistory":target["statusHistory"].as_array().map_or(0, Vec::len),
        "referencedTargetsDeleted":0}}),
    )
}

pub fn preview_thread_deletion(
    db: &Db,
    p: &Principal,
    project: &str,
    id: &str,
) -> AppResult<Value> {
    read_snapshot(db, |conn| {
        let project = resolve_authorized_project(conn, p, project, DomainKind::Novel, false)?;
        preview(conn, &project, id)
    })
}

pub fn delete_thread(
    db: &Db,
    p: &Principal,
    project: &str,
    input: DeleteInput,
    request: &str,
    guard: &dyn WriteGuard,
) -> AppResult<Value> {
    let payload = json!({"projectId":project,"input":input});
    idempotency::execute_atomic(
        db,
        p,
        "novel.story_thread.delete",
        project,
        request,
        &payload,
        guard,
        |_, _, _| Err(AppError::Conflict("删除条目须从原子响应缓存恢复".into())),
        |conn, stacked| {
            let project = resolve_authorized_project(conn, p, project, DomainKind::Novel, true)?;
            if !input.confirm {
                return Err(AppError::Validation("删除必须明确 confirm=true".into()));
            }
            let current = preview(conn, &project, &input.id)?;
            if current["target"]["revision"].as_i64() != Some(input.expected_revision)
                || current["previewHash"].as_str() != Some(input.preview_hash.as_str())
            {
                return Err(AppError::Conflict(
                    "条目、关联或状态历史已变化，请重新预览并确认".into(),
                ));
            }
            business::story_thread_delete_in_conn(
                conn,
                &project,
                &input.id,
                Some(input.expected_revision),
                p,
            )?;
            let revision = read_revision_snapshot(conn, RESOURCE, &input.id, "")?.revision;
            stacked.record_operation(conn, RESOURCE, &input.id)?;
            Ok(json!({"id":input.id,"projectId":project,"deleted":true,
                "revision":revision,"impact":current["impact"],"previewHash":input.preview_hash}))
        },
    )
}
