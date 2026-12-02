//! Finding 删除必须已处理，并确认完整证据/历史的持久化指纹。
use super::super::{
    idempotency,
    policy::{hide_missing_resource, read_snapshot, resolve_authorized_project},
    registry::DomainKind,
    revision::read_revision_snapshot,
};
use super::DeleteInput;
use crate::{
    agent_access::{store::WriteGuard, Principal},
    commands::novel_continuity as business,
    db::Db,
    error::{AppError, AppResult},
};
use rusqlite::Connection;
use serde_json::{json, Value};
fn preview(conn: &Connection, project: &str, id: &str) -> AppResult<Value> {
    let finding =
        business::read_versioned_finding(conn, project, id).map_err(hide_missing_resource)?;
    let can_delete = matches!(
        finding.finding.status.as_str(),
        "dismissed" | "fixed" | "stale"
    );
    let mut target = json!(finding);
    if let Some(object) = target.as_object_mut() {
        object.remove("scopeChapterTitle");
        object.remove("scopeSceneTitle");
    }
    let hash = idempotency::fingerprint(
        "novel.continuity_finding.delete",
        &json!({"projectId":project,"target":target}),
    );
    Ok(
        json!({"projectId":project,"target":target,"canDelete":can_delete,"previewHash":hash,
        "impact":{"findingsDeleted":1,"evidenceDeleted":finding.finding.evidence.len(),"historyEntriesDeleted":finding.finding.history.len(),"formalObjectsDeleted":0}}),
    )
}
pub fn preview_continuity_finding_deletion(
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
pub fn delete_continuity_finding(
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
        "novel.continuity_finding.delete",
        project,
        request,
        &payload,
        guard,
        |_, _, _| Err(AppError::Conflict("删除结果必须从完整响应缓存恢复".into())),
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
                    "Finding、证据或历史已变化，请重新预览并确认".into(),
                ));
            }
            business::finding_delete_in_conn(
                conn,
                &project,
                &input.id,
                Some(input.expected_revision),
                p,
            )
            .map_err(hide_missing_resource)?;
            let revision =
                read_revision_snapshot(conn, "novel.continuity_finding", &input.id, "")?.revision;
            stacked.record_operation(conn, "novel.continuity_finding", &input.id)?;
            Ok(
                json!({"id":input.id,"projectId":project,"deleted":true,"revision":revision,
                "stateRevision":business::continuity_revision_in_conn(conn,&project)?,"impact":current["impact"],"previewHash":input.preview_hash}),
            )
        },
    )
}
