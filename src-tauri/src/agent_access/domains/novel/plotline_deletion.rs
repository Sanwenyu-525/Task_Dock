//! 剧情线删除指纹包含所有待移除节点关联与保留的弱引用。
use super::super::{
    idempotency,
    policy::{hide_missing_resource, read_snapshot, resolve_authorized_project},
    registry::DomainKind,
};
use super::DeleteInput;
use crate::{
    agent_access::{store::WriteGuard, Principal},
    commands::novel_story_planning as business,
    db::Db,
    error::{AppError, AppResult},
};
use serde_json::{json, Value};

pub fn preview_plotline_deletion(
    db: &Db,
    p: &Principal,
    project: &str,
    id: &str,
) -> AppResult<Value> {
    read_snapshot(db, |conn| {
        let project = resolve_authorized_project(conn, p, project, DomainKind::Novel, false)?;
        business::plotline_delete_impact_in_conn(conn, &project, id).map_err(hide_missing_resource)
    })
}
pub fn delete_plotline(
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
        "novel.plotline.delete",
        project,
        request,
        &payload,
        guard,
        |_, _, _| {
            Err(AppError::Conflict(
                "剧情线删除结果必须从完整响应缓存恢复".into(),
            ))
        },
        |conn, stacked| {
            let project = resolve_authorized_project(conn, p, project, DomainKind::Novel, true)?;
            if !input.confirm {
                return Err(AppError::Validation("删除必须明确 confirm=true".into()));
            }
            let preview = business::plotline_delete_impact_in_conn(conn, &project, &input.id)
                .map_err(hide_missing_resource)?;
            if preview["target"]["revision"].as_i64() != Some(input.expected_revision)
                || preview["previewHash"].as_str() != Some(input.preview_hash.as_str())
            {
                return Err(AppError::Conflict(
                    "剧情线或关联已变化，请重新预览并确认".into(),
                ));
            }
            business::plotline_delete_in_conn(
                conn,
                &project,
                &input.id,
                Some(input.expected_revision),
                Some(&input.preview_hash),
                p,
            )?;
            stacked.record_operation(conn, "novel.plotlines", &project)?;
            Ok(
                json!({"id":input.id,"projectId":project,"deleted":true,"revision":business::plotline_revision_in_conn(conn,&project)?,"impact":preview["impact"],"previewHash":input.preview_hash}),
            )
        },
    )
}
