//! 删除指纹覆盖条目、关联和完整状态历史，保留关联目标。
use super::super::{
    idempotency,
    policy::{hide_missing_resource, read_snapshot, resolve_authorized_project},
    registry::DomainKind,
    revision::read_revision_snapshot,
};
use super::{threads::RESOURCE, DeleteInput};
use crate::{
    agent_access::{store::WriteGuard, Principal},
    commands::novel_arcs_threads as business,
    db::Db,
    error::{AppError, AppResult},
};
use serde_json::{json, Value};

pub fn preview_thread_deletion(
    db: &Db,
    p: &Principal,
    project: &str,
    id: &str,
) -> AppResult<Value> {
    read_snapshot(db, |conn| {
        let project = resolve_authorized_project(conn, p, project, DomainKind::Novel, false)?;
        business::story_thread_delete_impact_in_conn(conn, &project, id).map_err(hide_missing_resource)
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
            let current = business::require_story_thread_delete_preview(
                conn, &project, &input.id, input.expected_revision, &input.preview_hash,
            ).map_err(hide_missing_resource)?;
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
