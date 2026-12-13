//! Lifecycle tools, routed through the same services as the desktop.
use super::{actor_of, map_err};
use crate::development_lifecycle::{agent_projection as projections, links, EntityRef};
use crate::error::AppError;
use crate::mcp::tools::{
    outcome, request_id_of, require_revision, require_str, schema, CallOutcome, ToolCtx, ToolDef,
    ToolError,
};
use rusqlite::Connection;
use serde_json::{json, Value};

pub const READ_TRACE: &str = "taskdock_collab_read_requirement_trace";
pub const ADD_LINK: &str = "taskdock_collab_link_lifecycle";
pub const QUALITY: &str = "taskdock_collab_read_feature_acceptance";
pub const EVIDENCE: &str = "taskdock_collab_list_feature_evidence";
pub const RELEASES: &str = "taskdock_collab_list_release_facts";

pub fn definitions() -> Vec<ToolDef> {
    let id = json!({"type":"string","minLength":1,"maxLength":200});
    let mut defs = vec![
        ToolDef { name: READ_TRACE, description: "读取已授权开发项目中具体计划需求的功能与修复任务直接追溯关系。", write: false,
            input_schema: schema(json!({"workspace_project_id":id,"planning_project_id":id,"issue_id":id,"limit":{"type":"integer","minimum":1,"maximum":200}}),
                &["workspace_project_id","planning_project_id","issue_id"]) },
        ToolDef { name: ADD_LINK, description: "在授权开发项目内建立需求→实现功能或 Bug→修复任务；双端版本、明确的计划归属及 requestId 必填。不批准或发布。", write: true,
            input_schema: schema(json!({
                "workspace_project_id":id,"planning_project_id":id,"issue_id":id,"target_id":id,
                "target_kind":{"type":"string","enum":["feature","task"]},
                "expected_revision":{"type":"integer"},"expected_target_revision":{"type":["string","integer"]},
                "requestId":{"type":"string","minLength":1,"maxLength":128}
            }), &["workspace_project_id","planning_project_id","issue_id","target_id","target_kind","expected_revision","expected_target_revision","requestId"]) },
        ToolDef { name: RELEASES, description: "读取已授权开发项目最近 20 条版本与人工发布/撤回事实。不返回内部附件或路径。", write: false,
            input_schema: schema(json!({"workspace_project_id":id}), &["workspace_project_id"]) },
    ];
    for (name, description) in [
        (QUALITY, "读取最新人工验收以及其是否仍适用于当前功能范围。"),
        (EVIDENCE, "读取功能可用证据的有界索引，不下载本机文件。"),
    ] {
        defs.push(ToolDef {
            name,
            description,
            write: false,
            input_schema: schema(
                json!({"workspace_project_id":id,"planning_project_id":id,"feature_id":id}),
                &["workspace_project_id", "planning_project_id", "feature_id"],
            ),
        });
    }
    defs
}

pub fn is_owned(name: &str) -> bool {
    matches!(name, READ_TRACE | ADD_LINK | QUALITY | EVIDENCE | RELEASES)
}

pub fn authorize_replay(ctx: &ToolCtx, conn: &Connection, args: &Value) -> Result<(), ToolError> {
    projections::authorize_link(
        conn,
        &actor_of(ctx),
        &require_str(args, "workspace_project_id")?,
        &require_str(args, "planning_project_id")?,
        &require_str(args, "issue_id")?,
        &require_str(args, "target_kind")?,
        &require_str(args, "target_id")?,
    )
    .map_err(map_err)
}

pub fn call(
    ctx: &ToolCtx,
    name: &str,
    args: &Value,
    conn: Option<&Connection>,
) -> Result<CallOutcome, ToolError> {
    let root = require_str(args, "workspace_project_id")?;
    let actor = actor_of(ctx);
    if name == RELEASES {
        let value = projections::releases(&ctx.db, &actor, &root).map_err(map_err)?;
        return Ok(outcome(value, "project", root, None));
    }
    let plan = require_str(args, "planning_project_id")?;
    match name {
        READ_TRACE => {
            let id = require_str(args, "issue_id")?;
            let result = links::list_links(
                &ctx.db,
                &actor,
                &links::LinksRequest {
                    r#ref: EntityRef {
                        workspace_project_id: root.clone(),
                        planning_project_id: Some(plan),
                        kind: "issue".into(),
                        id: id.clone(),
                    },
                    limit: args["limit"].as_u64().and_then(|n| usize::try_from(n).ok()),
                },
            )
            .map_err(map_err)?;
            Ok(outcome(
                serde_json::to_value(result).map_err(AppError::from)?,
                "issue",
                id,
                None,
            ))
        }
        ADD_LINK => {
            let conn = conn.ok_or_else(|| AppError::Validation("缺少生命周期写事务".into()))?;
            let operation_id = request_id_of(args);
            if operation_id.is_empty() {
                return Err(AppError::Validation("缺少有效的 requestId".into()).into());
            }
            let target_kind = require_str(args, "target_kind")?;
            let relation = match target_kind.as_str() {
                "feature" => "implemented_by",
                "task" => "fixed_by",
                _ => return Err(AppError::Validation("目标只支持 feature 或 task".into()).into()),
            };
            let expected_target_revision = args["expected_target_revision"].clone();
            if (target_kind == "feature" && expected_target_revision.as_i64().is_none())
                || (target_kind == "task"
                    && expected_target_revision.as_str().is_none_or(str::is_empty))
            {
                return Err(AppError::Validation(
                    "目标 revision 类型不匹配：功能使用整数，任务使用 updated_at 字符串".into(),
                )
                .into());
            }
            let result = projections::link(
                conn,
                &actor,
                &plan,
                &links::LinkRequest {
                    workspace_project_id: root.clone(),
                    operation_id,
                    relation: relation.into(),
                    target_kind,
                    issue_id: require_str(args, "issue_id")?,
                    target_id: require_str(args, "target_id")?,
                    expected_issue_revision: require_revision(args)?,
                    expected_target_revision,
                },
            )
            .map_err(map_err)?;
            let id = result.link.id.clone();
            Ok(outcome(
                serde_json::to_value(result).map_err(AppError::from)?,
                "lifecycle_link",
                id,
                None,
            ))
        }
        QUALITY | EVIDENCE => {
            let id = require_str(args, "feature_id")?;
            let value = projections::feature(&ctx.db, &actor, &root, &plan, &id, name == EVIDENCE)
                .map_err(map_err)?;
            Ok(outcome(value, "feature", id, None))
        }
        _ => Err(AppError::Validation("未知生命周期工具".into()).into()),
    }
}
