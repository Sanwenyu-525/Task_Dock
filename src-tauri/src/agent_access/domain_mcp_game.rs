//! 游戏质量与策划读取的 MCP 参数映射，业务服务与其他入口共用。

use crate::agent_access::domains::{game, registry};
use crate::agent_access::store::NoGuard;
use crate::agent_access::{Principal, Source};
use crate::error::{AppError, AppResult};
use crate::mcp::tools::{outcome, schema, CallOutcome, ToolCtx, ToolError};
use serde_json::{json, Value};

pub(super) const TOOLS: &[(&str, &str)] = &[
    (
        "game.content.object.save",
        "taskdock_game_save_content_object",
    ),
    (
        "game.content.object.list",
        "taskdock_game_list_content_objects",
    ),
    (
        "game.content.object.get",
        "taskdock_game_get_content_object",
    ),
    (
        "game.design.version.list",
        "taskdock_game_list_design_versions",
    ),
    ("game.requirement.list", "taskdock_game_list_requirements"),
    ("game.requirement.get", "taskdock_game_get_requirement"),
    (
        "game.requirement.targets",
        "taskdock_game_list_requirement_targets",
    ),
    ("game.lifecycle.get", "taskdock_game_get_lifecycle"),
    (
        "game.lifecycle.history",
        "taskdock_game_get_lifecycle_history",
    ),
    ("game.test_case.list", "taskdock_game_list_test_cases"),
    ("game.test_case.save", "taskdock_game_save_test_case"),
    ("game.test_run.list", "taskdock_game_list_test_runs"),
    ("game.test_fact.list", "taskdock_game_list_test_facts"),
    (
        "game.test_execution.request",
        "taskdock_game_request_test_execution",
    ),
    (
        "game.test_execution.list",
        "taskdock_game_list_test_executions",
    ),
    ("game.acceptance.list", "taskdock_game_list_acceptance"),
    (
        "game.release_scope.list",
        "taskdock_game_list_release_scopes",
    ),
    ("game.release_scope.get", "taskdock_game_get_release_scope"),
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

fn string(max: i64) -> Value {
    json!({"type":"string", "maxLength":max})
}

fn content_schema() -> Value {
    let mut fields = json!({});
    for key in [
        "goal",
        "experience",
        "rules",
        "dependencies",
        "purpose",
        "triggers",
        "preconditions",
        "stateRules",
        "parameters",
        "failureCases",
        "objective",
        "flow",
        "entryExit",
        "gates",
        "rewards",
    ] {
        fields[key] = string(4000);
    }
    let parameter = schema(
        json!({"key":string(64),"displayName":string(160),
        "valueType":{"type":"string","enum":["number","integer","seconds","frames","percent","boolean","text"]},
        "unit":string(16),"defaultValue":string(4000),"minValue":string(4000),"maxValue":string(4000),
        "formula":string(4000),"designReason":string(4000),"verificationCriteria":string(4000),
        "sortOrder":{"type":"integer"}}),
        &["key", "displayName", "valueType", "defaultValue"],
    );
    let input = schema(
        json!({"id":string(128),"objectType":{"type":"string","enum":["system","mechanic","level"]},
        "name":string(240),"slug":string(120),"summary":string(1000),"parentObjectId":string(128),
        "sortOrder":{"type":"integer"},"expectedRevision":{"type":"integer","minimum":1},
        "fields":schema(fields,&[]),"parameterRows":{"type":"array","maxItems":200,"items":parameter}}),
        &["objectType", "name"],
    );
    schema(
        json!({"project_id":string(128),"requestId":string(128),"input":input}),
        &["project_id", "requestId", "input"],
    )
}

pub(super) fn schema_for(id: &str) -> Option<Value> {
    tool_name(id)?;
    let mut props = json!({"project_id":string(128), "limit":{"type":"integer","minimum":1,"maximum":200},
        "offset":{"type":"integer","minimum":0}});
    let required = match id {
        "game.content.object.save" => return Some(content_schema()),
        "game.test_case.save" => {
            let input = schema(
                json!({"objectId":string(128), "caseId":string(128),
                "expectedRevision":{"type":"integer","minimum":1}, "designVersionId":string(128),
                "title":string(240), "precondition":string(8000), "steps":string(8000),
                "expected":string(8000), "platform":string(500), "mandatory":{"type":"boolean"}, "note":string(4000)}),
                &["objectId", "title"],
            );
            return Some(schema(
                json!({"project_id":string(128), "requestId":string(128), "input":input}),
                &["project_id", "requestId", "input"],
            ));
        }
        "game.test_execution.request" => {
            let input = schema(
                json!({"objectId":string(128), "caseId":string(128),
                "expectedCaseRevision":{"type":"integer","minimum":1}, "buildId":string(128),
                "expectedSha256":{"type":"string","pattern":"^[a-fA-F0-9]{64}$"}}),
                &[
                    "objectId",
                    "caseId",
                    "expectedCaseRevision",
                    "buildId",
                    "expectedSha256",
                ],
            );
            return Some(schema(
                json!({"project_id":string(128),"requestId":string(128),"input":input}),
                &["project_id", "requestId", "input"],
            ));
        }
        "game.content.object.get"
        | "game.design.version.list"
        | "game.test_case.list"
        | "game.test_run.list"
        | "game.acceptance.list" => {
            props["object_id"] = string(128);
            &["project_id", "object_id"][..]
        }
        "game.requirement.get" => {
            props["requirement_id"] = string(128);
            &["project_id", "requirement_id"][..]
        }
        "game.requirement.targets" => {
            props["kind"] = json!({"type":"string","enum":["design_version","workspace_item","test","release_receipt"]});
            &["project_id", "kind"][..]
        }
        "game.release_scope.get" => {
            props["scope_id"] = string(128);
            props["revision"] = json!({"type":"integer","minimum":1});
            &["project_id", "scope_id"][..]
        }
        "game.content.object.list" => {
            props["object_type"] = string(80);
            props["keyword"] = string(240);
            &["project_id"][..]
        }
        "game.lifecycle.history" => {
            props["before_revision"] = json!({"type":"integer","minimum":0});
            &["project_id"][..]
        }
        "game.test_execution.list" => {
            props["object_id"] = string(128);
            &["project_id"][..]
        }
        _ => &["project_id"][..],
    };
    if id == "game.acceptance.list" {
        props["design_version_id"] = string(128);
        props["build_id"] = string(128);
    }
    Some(schema(props, required))
}

pub(super) fn call(
    ctx: &ToolCtx,
    name: &str,
    args: &Value,
    conn: Option<&rusqlite::Connection>,
) -> Option<Result<CallOutcome, ToolError>> {
    let operation = registry::find_operation(op_id(name)?)?;
    let principal = Principal::agent(
        ctx.agent.row_id.clone(),
        ctx.agent.agent_id.clone(),
        Source::Mcp,
    );
    Some(
        (|| -> AppResult<CallOutcome> {
            let project = game::access::required(args, "project_id")?;
            let value = if operation.access == registry::OperationAccess::Write {
                let conn =
                    conn.ok_or_else(|| AppError::Unavailable("MCP 写操作缺少事务连接".into()))?;
                game::access::write_in_conn(
                    conn,
                    &principal,
                    project,
                    operation.id,
                    args.get("input")
                        .cloned()
                        .ok_or_else(|| AppError::Validation("缺少 input".into()))?,
                    game::access::required(args, "requestId")?,
                    &NoGuard,
                )?
            } else {
                let mut input = json!({});
                for (from, to) in [
                    ("object_id", "objectId"),
                    ("object_type", "objectType"),
                    ("keyword", "keyword"),
                    ("requirement_id", "requirementId"),
                    ("kind", "kind"),
                    ("before_revision", "beforeRevision"),
                    ("scope_id", "scopeId"),
                    ("revision", "revision"),
                    ("design_version_id", "designVersionId"),
                    ("build_id", "buildId"),
                ] {
                    if let Some(value) = args.get(from) {
                        input[to] = value.clone();
                    }
                }
                let (items, page) = game::access::read(
                    ctx.db.as_ref(),
                    &principal,
                    project,
                    operation.id,
                    &input,
                    args["limit"].as_i64(),
                    args["offset"].as_i64(),
                )?;
                match page {
                    Some(page) => json!({"items":items,"page":page}),
                    None => items,
                }
            };
            let id = value
                .get("id")
                .and_then(Value::as_str)
                .unwrap_or(project)
                .to_owned();
            let changed = (operation.access == registry::OperationAccess::Write).then(|| {
                crate::mcp::PlanningChanged {
                    kind: operation.resource_kind,
                    project_id: value["projectId"].as_str().map(str::to_owned),
                    plan_id: None,
                    feature_id: None,
                    revision: value["revision"].as_i64(),
                }
            });
            Ok(outcome(value, operation.resource_kind, id, changed))
        })()
        .map_err(ToolError::Failed),
    )
}

pub(super) fn registration_read(
    db: &crate::db::Db,
    principal: &Principal,
    project: &str,
    op: &str,
    args: &Value,
    limit: Option<i64>,
    offset: Option<i64>,
) -> AppResult<(Value, String)> {
    let (items, page) = match op {
        "game.facts.get" => {
            return Ok((
                serde_json::to_value(game::get_facts(db, principal, project)?)?,
                project.into(),
            ))
        }
        "game.handoff.get" => {
            let id = game::access::required(args, "handoff_id")?;
            return Ok((game::get_handoff(db, principal, project, id)?, id.into()));
        }
        "game.asset.list" => {
            let (items, page) = game::list_assets(db, principal, project, limit, offset)?;
            (serde_json::to_value(items)?, page)
        }
        "game.build.list" => {
            let (items, page) = game::list_builds(db, principal, project, limit, offset)?;
            (serde_json::to_value(items)?, page)
        }
        _ => {
            let (items, page) = game::list_tests(db, principal, project, limit, offset)?;
            (serde_json::to_value(items)?, page)
        }
    };
    Ok((json!({"items":items,"page":page}), project.into()))
}
