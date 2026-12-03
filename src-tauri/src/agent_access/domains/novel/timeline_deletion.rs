//! 删除三类时间线资源必须绑定预览并明确确认；注册Agent冻结完整结果。
use super::super::{
    idempotency,
    policy::{hide_missing_resource, read_snapshot, resolve_authorized_project},
    registry::DomainKind,
};
use super::timeline::TimelineResourceKind;
use crate::{
    agent_access::{store::WriteGuard, Principal},
    commands::novel_timeline_scene as business,
    db::Db,
    error::{AppError, AppResult},
};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
#[derive(Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct DeleteTimelineInput {
    pub id: String,
    pub expected_revision: i64,
    pub preview_hash: String,
    pub confirm: bool,
}
pub fn preview_timeline_deletion(
    db: &Db,
    p: &Principal,
    project: &str,
    kind: TimelineResourceKind,
    id: &str,
) -> AppResult<Value> {
    read_snapshot(db, |conn| {
        let project = resolve_authorized_project(conn, p, project, DomainKind::Novel, false)?;
        business::timeline_delete_impact_in_conn(conn, &project, kind, id)
            .map_err(hide_missing_resource)
    })
}
pub fn delete_timeline_resource(
    db: &Db,
    p: &Principal,
    project: &str,
    kind: TimelineResourceKind,
    input: DeleteTimelineInput,
    request: &str,
    guard: &dyn WriteGuard,
) -> AppResult<Value> {
    let operation = match kind {
        TimelineResourceKind::Event => "novel.timeline_event.delete",
        TimelineResourceKind::Relation => "novel.timeline_relation.delete",
        TimelineResourceKind::Presentation => "novel.event_presentation.delete",
    };
    let payload = json!({"projectId":project,"input":input});
    idempotency::execute_atomic(
        db,
        p,
        operation,
        project,
        request,
        &payload,
        guard,
        |_, _, _| {
            Err(AppError::Conflict(
                "时间线删除必须从完整响应缓存恢复".into(),
            ))
        },
        |conn, stacked| {
            let project = resolve_authorized_project(conn, p, project, DomainKind::Novel, true)?;
            if !input.confirm {
                return Err(AppError::Validation("删除必须明确confirm=true".into()));
            }
            let preview = business::timeline_delete_impact_in_conn(conn, &project, kind, &input.id)
                .map_err(hide_missing_resource)?;
            business::timeline_delete_in_conn(
                conn,
                &project,
                kind,
                &input.id,
                Some(input.expected_revision),
                Some(&input.preview_hash),
                p,
            )
            .map_err(hide_missing_resource)?;
            stacked.record_operation(conn, "novel.timeline", &project)?;
            Ok(
                json!({"id":input.id,"projectId":project,"deleted":true,"revision":business::timeline_revision_in_conn(conn,&project)?,"previewHash":input.preview_hash,"impact":preview["impact"]}),
            )
        },
    )
}
