//! 连续性转审校的 MCP 边界：只适配参数，事务和幂等响应归 run_tool_call。
use super::*;
use crate::agent_access::domains::policy::{
    hide_missing_resource, read_snapshot, resolve_authorized_project,
};
use crate::agent_access::domains::registry::DomainKind;
use crate::commands::{novel_continuity as business, novel_revisions as reviews};

pub(super) fn schema_for(op: &str) -> Option<Value> {
    let project = json!({"project_id":project_prop()});
    match op {
        "novel.continuity_review.preview" => Some(super::super::schema(
            json!({
                "project_id":project_prop(),"finding_id":str_prop("连续性发现 ID",128),
                "review_round_id":str_prop("目标审校轮次 ID",128),
            }),
            &["project_id", "finding_id", "review_round_id"],
        )),
        "novel.continuity_review.convert" => Some(super::super::schema(
            json!({
                "project_id":project_prop(),"finding_id":str_prop("连续性发现 ID",128),
                "review_round_id":str_prop("预览中的审校轮次 ID",128),
                "expected_finding_revision":int_prop("预览中的 finding.revision",0,None),
                "expected_round_revision":int_prop("预览中的 reviewRound.revision",0,None),
                "preview_hash":{"type":"string","pattern":"^[a-fA-F0-9]{64}$"},
                "confirm":{"type":"boolean","const":true,"description":"作者已检查来源和正文基线并明确确认"},
                "requestId":request_id_prop(),
            }),
            &[
                "project_id",
                "finding_id",
                "review_round_id",
                "expected_finding_revision",
                "expected_round_revision",
                "preview_hash",
                "confirm",
                "requestId",
            ],
        )),
        "novel.continuity_review.source" => {
            let mut props = project;
            props["issue_id"] = str_prop("审校问题 ID；与 finding_id 二选一", 128);
            props["finding_id"] = str_prop("原连续性发现 ID；与 issue_id 二选一", 128);
            let mut result = super::super::schema(props, &["project_id"]);
            result["oneOf"] = json!([{"required":["issue_id"]},{"required":["finding_id"]}]);
            Some(result)
        }
        _ => None,
    }
}

fn validate_fields(op: &str, args: &Value) -> AppResult<()> {
    let shape = schema_for(op).ok_or_else(|| AppError::Validation("未知连续性审校操作".into()))?;
    let object = args
        .as_object()
        .ok_or_else(|| AppError::Validation("参数必须为对象".into()))?;
    let fields = shape["properties"]
        .as_object()
        .expect("静态 MCP schema 必须有 properties");
    if object.keys().any(|key| !fields.contains_key(key)) {
        return Err(AppError::Validation("连续性审校参数含不支持的字段".into()));
    }
    Ok(())
}
fn authorized_project(
    conn: &rusqlite::Connection,
    principal: &Principal,
    project: &str,
    def: &registry::DomainOperationDef,
    write: bool,
) -> AppResult<String> {
    let project = resolve_authorized_project(conn, principal, project, DomainKind::Novel, write)?;
    crate::agent_access::permissions::require_in_conn(conn, principal, def.permission, &project)?;
    Ok(project)
}

pub(super) fn call(
    ctx: &ToolCtx,
    op: &str,
    args: &Value,
    write_conn: Option<&rusqlite::Connection>,
) -> Result<CallOutcome, ToolError> {
    (|| -> AppResult<CallOutcome> {
        validate_fields(op, args)?;
        let def = registry::find_operation(op)
            .ok_or_else(|| AppError::Validation("操作未注册".into()))?;
        let principal = principal_of(ctx);
        let project = need(args, "project_id")?;
        if op == "novel.continuity_review.convert" {
            let _request_id = need_request_id(args)?;
            let hash = need(args, "preview_hash")?;
            if hash.len() != 64 || !hash.bytes().all(|b| b.is_ascii_hexdigit()) {
                return Err(AppError::Validation(
                    "preview_hash 必须为预览中的 SHA-256".into(),
                ));
            }
            let input = business::ContinuityReviewConvertInput {
                finding_id: need(args, "finding_id")?,
                review_round_id: need(args, "review_round_id")?,
                expected_finding_revision: need_i64(args, "expected_finding_revision")?,
                expected_round_revision: need_i64(args, "expected_round_revision")?,
                preview_hash: hash,
                confirm: args.get("confirm").and_then(Value::as_bool) == Some(true),
            };
            let conn = write_conn.ok_or_else(|| {
                AppError::Unavailable("MCP 写操作缺少 run_tool_call 事务连接".into())
            })?;
            let project = authorized_project(conn, &principal, &project, def, true)?;
            let result = business::review_bridge_convert_in_conn(conn, &project, input, &principal)
                .map_err(hide_missing_resource)?;
            let changed = if result.created {
                let issue =
                    reviews::read_review_issue_in_conn(conn, &project, &result.issue_id, false)?;
                Some(PlanningChanged {
                    kind: "novel.review_issue",
                    project_id: Some(project),
                    plan_id: None,
                    feature_id: None,
                    revision: Some(issue.revision),
                })
            } else {
                None
            };
            return Ok(outcome(
                json!(&result),
                "novel.review_issue",
                result.issue_id,
                changed,
            ));
        }
        read_snapshot(ctx.db.as_ref(), |conn| {
            let project = authorized_project(conn, &principal, &project, def, false)?;
            if op == "novel.continuity_review.preview" {
                let finding = need(args, "finding_id")?;
                let round = need(args, "review_round_id")?;
                let value =
                    business::review_bridge_preview_in_conn(conn, &project, &finding, &round)
                        .map_err(hide_missing_resource)?;
                return Ok(outcome(
                    json!(value),
                    "novel.continuity_finding",
                    finding,
                    None,
                ));
            }
            match (args.get("issue_id"), args.get("finding_id")) {
                (Some(_), None) => {
                    let issue = need(args, "issue_id")?;
                    let source = business::review_bridge_source_in_conn(conn, &project, &issue)?;
                    Ok(outcome(json!(source), "novel.review_issue", issue, None))
                }
                (None, Some(_)) => {
                    let finding = need(args, "finding_id")?;
                    let source =
                        business::review_bridge_finding_source_in_conn(conn, &project, &finding)?;
                    Ok(outcome(
                        json!(source),
                        "novel.continuity_finding",
                        finding,
                        None,
                    ))
                }
                _ => Err(AppError::Validation(
                    "issue_id 与 finding_id 必须且只能提供一个".into(),
                )),
            }
        })
    })()
    .map_err(|error| match error {
        AppError::Agent(message) | AppError::Forbidden(message) => ToolError::Authz(message),
        other => ToolError::Failed(other),
    })
}
