//! 大纲删除需要子树/关联/弧光弱引用预览与显式级联确认。
use super::super::{
    idempotency,
    policy::{hide_missing_resource, read_snapshot, resolve_authorized_project},
    registry::DomainKind,
};
use crate::{
    agent_access::{store::WriteGuard, Principal},
    commands::novel_story_planning as business,
    db::Db,
    error::{AppError, AppResult},
};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
#[derive(Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct DeleteOutlineInput {
    pub id: String,
    pub expected_revision: i64,
    pub preview_hash: String,
    pub confirm: bool,
    #[serde(default)]
    pub cascade_children: bool,
}
pub fn preview_outline_deletion(
    db: &Db,
    p: &Principal,
    project: &str,
    id: &str,
) -> AppResult<Value> {
    read_snapshot(db, |conn| {
        let project = resolve_authorized_project(conn, p, project, DomainKind::Novel, false)?;
        business::outline_delete_impact_in_conn(conn, &project, id).map_err(hide_missing_resource)
    })
}
pub fn delete_outline_node(
    db: &Db,
    p: &Principal,
    project: &str,
    input: DeleteOutlineInput,
    request: &str,
    guard: &dyn WriteGuard,
) -> AppResult<Value> {
    let payload = json!({"projectId":project,"input":input});
    idempotency::execute_atomic(
        db,
        p,
        "novel.outline_node.delete",
        project,
        request,
        &payload,
        guard,
        |_, _, _| {
            Err(AppError::Conflict(
                "大纲删除结果必须从完整响应缓存恢复".into(),
            ))
        },
        |conn, stacked| {
            let project = resolve_authorized_project(conn, p, project, DomainKind::Novel, true)?;
            if !input.confirm {
                return Err(AppError::Validation("删除必须明确confirm=true".into()));
            }
            let preview = business::outline_delete_impact_in_conn(conn, &project, &input.id)
                .map_err(hide_missing_resource)?;
            business::outline_delete_checked_in_conn(
                conn,
                &project,
                &input.id,
                input.cascade_children,
                Some(input.expected_revision),
                Some(&input.preview_hash),
                p,
            )
            .map_err(hide_missing_resource)?;
            stacked.record_operation(conn, "novel.outline", &project)?;
            Ok(
                json!({"id":input.id,"projectId":project,"deleted":true,"revision":business::outline_revision_in_conn(conn,&project)?,"plotlineRevision":business::plotline_revision_in_conn(conn,&project)?,"previewHash":input.preview_hash,"impact":preview["impact"]}),
            )
        },
    )
}
