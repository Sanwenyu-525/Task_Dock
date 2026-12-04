//! Project authorization and frozen CLI responses for checked item deletion.
use super::*;
use crate::commands::project_workspace::{
    item_delete_in_conn, item_delete_preview_in_conn, ItemDeleteInput, ItemDeletePreview,
    ItemDeleteResult,
};

pub const DELETE: &str = "workspace.item.delete";

pub fn preview_deletion(
    db: &Db,
    principal: &Principal,
    project_ref: &str,
    id: &str,
) -> AppResult<ItemDeletePreview> {
    read_snapshot(db, |conn| {
        let project = resolve_workspace_project(conn, principal, project_ref, None, false)?;
        item_delete_preview_in_conn(conn, &project, id.trim()).map_err(hide_missing_resource)
    })
}

pub fn delete_with_request(
    db: &Db,
    principal: &Principal,
    project_ref: &str,
    input: &ItemDeleteInput,
    request_id: &str,
    guard: &dyn WriteGuard,
) -> AppResult<ItemDeleteResult> {
    let payload = json!({"projectId":project_ref,"input":input});
    idempotency::execute_authorized(
        db,
        principal,
        DELETE,
        ITEM_REVISION_KIND,
        project_ref,
        request_id,
        &payload,
        guard,
        |conn| resolve_workspace_project(conn, principal, project_ref, None, true).map(drop),
        |_, _, _| Err(AppError::Conflict("删除结果必须从完整响应缓存恢复".into())),
        |conn, stacked| {
            let project = resolve_workspace_project(conn, principal, project_ref, None, true)?;
            let outcome = item_delete_in_conn(conn, &project, input, principal)
                .map_err(hide_missing_resource)?;
            stacked.record_operation(conn, ITEM_REVISION_KIND, &outcome.id)?;
            stacked.record_response(conn, &serde_json::to_string(&outcome)?)?;
            Ok(outcome)
        },
    )
}
