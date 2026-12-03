//! 人物/设定删除：预览、版本校验、引用清理与冻结响应同事务。
use super::super::{
    idempotency,
    policy::{hide_missing_resource, read_snapshot, resolve_authorized_project},
    registry::DomainKind,
};
use crate::{
    agent_access::{store::WriteGuard, Principal},
    commands::novel_workspace::{self as business, NovelEntityKind},
    db::Db,
    error::{AppError, AppResult},
};
use serde_json::{json, Value};

pub fn preview_entity_deletion(
    db: &Db,
    p: &Principal,
    project: &str,
    kind: NovelEntityKind,
    id: &str,
) -> AppResult<Value> {
    read_snapshot(db, |conn| {
        let project = resolve_authorized_project(conn, p, project, DomainKind::Novel, false)?;
        business::entity_delete_impact_in_conn(conn, &project, kind, id)
            .map_err(hide_missing_resource)
    })
}
pub fn delete_entity(
    db: &Db,
    p: &Principal,
    project: &str,
    kind: NovelEntityKind,
    input: super::DeleteInput,
    request: &str,
    guard: &dyn WriteGuard,
) -> AppResult<Value> {
    let payload = json!({"projectId":project,"input":input});
    idempotency::execute_atomic(
        db,
        p,
        kind.delete_operation(),
        project,
        request,
        &payload,
        guard,
        |_, _, _| Err(AppError::Conflict("删除结果必须从完整响应缓存恢复".into())),
        |conn, stacked| {
            let project = resolve_authorized_project(conn, p, project, DomainKind::Novel, true)?;
            if !input.confirm {
                return Err(AppError::Validation("删除必须明确confirm=true".into()));
            }
            let preview = business::entity_delete_impact_in_conn(conn, &project, kind, &input.id)
                .map_err(hide_missing_resource)?;
            let revision = business::entity_delete_in_conn(
                conn,
                &project,
                kind,
                &input.id,
                Some(input.expected_revision),
                Some(&input.preview_hash),
                p,
            )
            .map_err(hide_missing_resource)?;
            stacked.record_operation(conn, kind.resource_kind(), &input.id)?;
            Ok(
                json!({"projectId":project,"id":input.id,"deleted":true,"revision":revision,
                "previewHash":input.preview_hash,"impact":preview["impact"]}),
            )
        },
    )
}
