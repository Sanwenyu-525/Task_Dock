//! 小说 MCP 参数适配；写事务、幂等审计与 Operation 仍由公共管线持有。
use super::*;
use crate::agent_access::domains::novel;

#[path = "domain_mcp_novel/review_bridge.rs"]
mod review_bridge;
#[path = "domain_mcp_novel/schema.rs"]
mod schema;
pub(super) fn schema_for(op: &str) -> Option<Value> {
    schema::schema_for(op)
}

pub(super) const TOOLS: &[(&str, &str)] = &[
    ("novel.chapter.list", "taskdock_novel_list_chapters"),
    ("novel.chapter.get", "taskdock_novel_get_chapter"),
    (
        "novel.chapter.content.read",
        "taskdock_novel_get_chapter_content",
    ),
    (
        "novel.chapter.content.update",
        "taskdock_novel_update_chapter_content",
    ),
    ("novel.character.list", "taskdock_novel_list_characters"),
    ("novel.worldview.list", "taskdock_novel_list_worldview"),
    ("novel.ref.list", "taskdock_novel_list_entity_refs"),
    (
        "novel.review_workflow.get",
        "taskdock_novel_get_review_workflow",
    ),
    (
        "novel.continuity_review.preview",
        "taskdock_novel_preview_continuity_review",
    ),
    (
        "novel.continuity_review.convert",
        "taskdock_novel_convert_continuity_review",
    ),
    (
        "novel.continuity_review.source",
        "taskdock_novel_get_continuity_review_source",
    ),
    (
        "novel.continuity_observation.list",
        "taskdock_novel_list_continuity_observations",
    ),
    (
        "novel.continuity_observation.get",
        "taskdock_novel_get_continuity_observation",
    ),
];
pub(super) fn tool_name(id: &str) -> Option<&'static str> {
    TOOLS
        .iter()
        .find(|(op, _)| *op == id)
        .map(|(_, name)| *name)
}
pub(super) fn op_id(name: &str) -> Option<&'static str> {
    TOOLS
        .iter()
        .find(|(_, tool)| *tool == name)
        .map(|(id, _)| *id)
}
pub(super) fn call(
    ctx: &ToolCtx,
    name: &str,
    args: &Value,
    write_conn: Option<&rusqlite::Connection>,
) -> Option<Result<CallOutcome, ToolError>> {
    let op = op_id(name)?;
    let def = registry::find_operation(op)?;
    if !def.interfaces.contains(&registry::Interface::Mcp) {
        return None;
    }
    if op.starts_with("novel.continuity_review.") {
        return Some(review_bridge::call(ctx, op, args, write_conn));
    }
    let db = ctx.db.as_ref();
    let principal = principal_of(ctx);
    Some(
        (|| -> AppResult<CallOutcome> {
            let raw_project = need(args, "project_id")?;
            let conn = if def.access == registry::OperationAccess::Write {
                Some(write_conn.ok_or_else(|| {
                    AppError::Unavailable("MCP 写操作缺少 run_tool_call 事务连接".into())
                })?)
            } else {
                None
            };
            let mut changed = None;
            let (value, id) = match op {
                "novel.continuity_observation.get" => {
                    let id = need(args, "observation_id")?;
                    (
                        json!(novel::get_continuity_observation(
                            db,
                            &principal,
                            &raw_project,
                            &id
                        )?),
                        id,
                    )
                }
                "novel.continuity_observation.list" => {
                    let id = need(args, "finding_id")?;
                    let page_arg = |key| -> AppResult<Option<u32>> {
                        args.get(key)
                            .map(|_| {
                                u32::try_from(need_i64(args, key)?).map_err(|_| {
                                    AppError::Validation(format!("{key} 超出有效分页范围"))
                                })
                            })
                            .transpose()
                    };
                    let page = novel::list_continuity_observations(
                        db,
                        &principal,
                        &raw_project,
                        &id,
                        page_arg("limit")?,
                        page_arg("offset")?,
                    )?;
                    (json!(page), id)
                }
                "novel.review_workflow.get" => {
                    let id = need(args, "issue_id")?;
                    (
                        novel::get_review_workflow(db, &principal, &raw_project, &id)?,
                        id,
                    )
                }
                "novel.chapter.list" => {
                    let (items, page) = novel::list_chapters(
                        db,
                        &principal,
                        &raw_project,
                        opt_i64(args, "limit"),
                        opt_i64(args, "offset"),
                    )?;
                    (page_list(items, page)?, raw_project.clone())
                }
                "novel.chapter.get" => {
                    let id = need(args, "chapter_id")?;
                    (
                        serde_json::to_value(novel::get_chapter(
                            db,
                            &principal,
                            &raw_project,
                            &id,
                        )?)?,
                        id,
                    )
                }
                "novel.chapter.content.read" => {
                    let id = need(args, "chapter_id")?;
                    (
                        serde_json::to_value(novel::read_chapter_content(
                            db,
                            &principal,
                            &raw_project,
                            &id,
                        )?)?,
                        id,
                    )
                }
                "novel.chapter.content.update" => {
                    let conn =
                        conn.ok_or_else(|| AppError::Unavailable("领域写操作缺少事务连接".into()))?;
                    let id = need(args, "chapter_id")?;
                    let content = raw_text(args, "content")?;
                    let revision = need_i64(args, "expected_revision")?;
                    let _request_id = need_request_id(args)?;
                    let (summary, new_revision) = novel::update_chapter_content_in_conn(
                        conn,
                        &principal,
                        &raw_project,
                        &id,
                        content,
                        revision,
                        &crate::agent_access::store::NoGuard,
                    )?;
                    changed = Some(PlanningChanged {
                        kind: "novel.chapter",
                        project_id: Some(summary.chapter.project_id.clone()),
                        plan_id: None,
                        feature_id: None,
                        revision: Some(new_revision),
                    });
                    (json!({ "summary": summary, "revision": new_revision }), id)
                }
                "novel.character.list" => {
                    let (items, page) = novel::list_characters_filtered(
                        db,
                        &principal,
                        &raw_project,
                        arg_str(args, "query"),
                        arg_str(args, "faction_entry_id"),
                        opt_i64(args, "limit"),
                        opt_i64(args, "offset"),
                    )?;
                    (page_list(items, page)?, raw_project.clone())
                }
                "novel.worldview.list" => {
                    let (items, page) = novel::list_worldview(
                        db,
                        &principal,
                        &raw_project,
                        arg_str(args, "kind"),
                        arg_str(args, "query"),
                        opt_i64(args, "limit"),
                        opt_i64(args, "offset"),
                    )?;
                    (page_list(items, page)?, raw_project.clone())
                }
                "novel.ref.list" => {
                    let (items, page) = novel::list_refs(
                        db,
                        &principal,
                        &raw_project,
                        arg_str(args, "entity_type"),
                        arg_str(args, "entity_id"),
                        opt_i64(args, "limit"),
                        opt_i64(args, "offset"),
                    )?;
                    (page_list(items, page)?, raw_project.clone())
                }
                _ => return Err(AppError::Validation("未知小说 MCP 操作".into())),
            };
            Ok(outcome(value, def.resource_kind, id, changed))
        })()
        .map_err(ToolError::Failed),
    )
}

#[cfg(test)]
#[path = "domain_mcp_novel/tests.rs"]
mod tests;
