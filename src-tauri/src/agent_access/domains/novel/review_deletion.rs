//! 审校删除预览覆盖持久字段及状态历史；不依赖当前正文的派生定位状态。
use super::super::{
    idempotency,
    policy::{read_snapshot, resolve_authorized_project},
    registry::DomainKind,
    revision::read_revision_snapshot,
};
use super::{DeleteInput, ReviewKind};
use crate::{
    agent_access::{store::WriteGuard, Principal},
    commands::novel_revisions as business,
    db::Db,
    error::{AppError, AppResult},
};
use rusqlite::Connection;
use serde_json::{json, Value};

fn persisted_issue(mut value: Value) -> Value {
    if let Some(object) = value.as_object_mut() {
        for key in ["chapterTitle", "sceneTitle", "revisionNo", "locationState"] {
            object.remove(key);
        }
    }
    value
}
fn preview(conn: &Connection, project: &str, kind: ReviewKind, id: &str) -> AppResult<Value> {
    let snapshot = kind.snapshot(conn, project, id, false)?;
    let target = match kind {
        ReviewKind::Round => kind.target(&snapshot),
        ReviewKind::Issue => persisted_issue(kind.target(&snapshot)),
    };
    let children = if kind == ReviewKind::Round {
        snapshot
            .issues
            .iter()
            .map(|issue| persisted_issue(json!(issue)))
            .collect::<Vec<_>>()
    } else {
        Vec::new()
    };
    let hash = idempotency::fingerprint(
        kind.operation("delete"),
        &json!({
            "projectId":project,"target":target,"children":children,"statusHistory":snapshot.history,
        }),
    );
    let issues_deleted = if kind == ReviewKind::Round {
        children.len()
    } else {
        1
    };
    Ok(json!({
        "projectId":project,"target":target,
        "children":children.iter().map(|row|json!({"id":row["id"],"title":row["title"],"revision":row["revision"]})).collect::<Vec<_>>(),
        "impact":{"roundsDeleted":usize::from(kind==ReviewKind::Round),"issuesDeleted":issues_deleted,
            "historyEntriesDeleted":snapshot.history.len(),"chaptersDeleted":0,"manuscriptsDeleted":0},
        "previewHash":hash,
    }))
}
pub fn preview_review_deletion(
    db: &Db,
    p: &Principal,
    project: &str,
    kind: ReviewKind,
    id: &str,
) -> AppResult<Value> {
    read_snapshot(db, |conn| {
        let project = resolve_authorized_project(conn, p, project, DomainKind::Novel, false)?;
        preview(conn, &project, kind, id)
    })
}
pub fn delete_review(
    db: &Db,
    p: &Principal,
    project: &str,
    kind: ReviewKind,
    input: DeleteInput,
    request: &str,
    guard: &dyn WriteGuard,
) -> AppResult<Value> {
    let payload = json!({"projectId":project,"input":input});
    idempotency::execute_atomic(
        db,
        p,
        kind.operation("delete"),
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
                    "审校对象、问题或历史已变化，请重新预览并确认".into(),
                ));
            }
            match kind {
                ReviewKind::Round => business::review_round_delete_in_conn(
                    conn,
                    &project,
                    &input.id,
                    Some(input.expected_revision),
                    p,
                )?,
                ReviewKind::Issue => business::review_issue_delete_in_conn(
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
                json!({"id":input.id,"projectId":project,"deleted":true,"revision":revision,
                "impact":current["impact"],"previewHash":input.preview_hash}),
            )
        },
    )
}
