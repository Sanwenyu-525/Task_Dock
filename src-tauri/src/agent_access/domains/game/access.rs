//! 游戏质量四入口共用服务；只登记测试请求，不接收自动化结果或审批载荷。

use super::*;
use crate::commands::game_content::{
    game_content_acceptance_overview_in_conn, game_content_test_case_list_in_conn,
    game_content_test_case_save_in_conn, game_content_test_run_list_in_conn,
    game_test_execution_list_in_conn, game_test_execution_request_in_conn,
    game_test_fact_list_in_conn, GameContentTestCaseInput, GameTestExecutionInput,
};
use crate::commands::game_workspace::{
    game_release_scope_get_in_conn, game_release_scope_list_in_conn,
};
use serde_json::{json, Value};

pub(crate) fn text<'a>(input: &'a Value, key: &str) -> Option<&'a str> {
    input
        .get(key)
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|value| !value.is_empty())
}

pub(crate) fn required<'a>(input: &'a Value, key: &str) -> AppResult<&'a str> {
    text(input, key).ok_or_else(|| AppError::Validation(format!("缺少非空字段 {key}")))
}

use super::projection::for_agent as evidence_projection;

pub(crate) fn read(
    db: &Db,
    principal: &Principal,
    project_ref: &str,
    operation: &str,
    input: &Value,
    limit: Option<i64>,
    offset: Option<i64>,
) -> AppResult<(Value, Option<Page>)> {
    match operation {
        "game.content.object.list" => {
            let (items, page) = content::list(
                db,
                principal,
                project_ref,
                text(input, "objectType").map(str::to_owned),
                text(input, "keyword").map(str::to_owned),
                limit,
                offset,
            )?;
            return Ok((items, Some(page)));
        }
        "game.content.object.get" => {
            return Ok((
                content::get(db, principal, project_ref, required(input, "objectId")?)?,
                None,
            ))
        }
        "game.design.version.list" => {
            let (items, page) = content::list_design_versions(
                db,
                principal,
                project_ref,
                required(input, "objectId")?,
                limit,
                offset,
            )?;
            return Ok((items, Some(page)));
        }
        "game.lifecycle.get" => return Ok((lifecycle::get(db, principal, project_ref)?, None)),
        "game.lifecycle.history" => {
            return Ok((
                lifecycle::history(db, principal, project_ref, input["beforeRevision"].as_i64())?,
                None,
            ))
        }
        "game.requirement.get" => {
            return Ok((
                requirements::get(
                    db,
                    principal,
                    project_ref,
                    required(input, "requirementId")?,
                )?,
                None,
            ))
        }
        "game.requirement.list" | "game.requirement.targets" => {
            let kind = if operation.ends_with(".targets") {
                Some(
                    serde_json::from_value(json!(required(input, "kind")?))
                        .map_err(|_| AppError::Validation("未知的需求覆盖目标类型".into()))?,
                )
            } else {
                None
            };
            let (items, page) =
                requirements::list(db, principal, project_ref, kind, limit, offset)?;
            return Ok((items, Some(page)));
        }
        _ => {}
    }
    let (limit, offset) = page_window(limit, offset);
    read_snapshot(db, |conn| {
        let project =
            resolve_authorized_project(conn, principal, project_ref, DomainKind::Game, false)?;
        let result = match operation {
            "game.test_case.list" => {
                let page = resource_owner_scope(game_content_test_case_list_in_conn(
                    conn,
                    &project,
                    required(input, "objectId")?,
                    Some(limit.into()),
                    Some(offset.into()),
                ))?;
                (
                    serde_json::to_value(page.cases)?,
                    Some(Page::new(limit, offset, page.total as u32)),
                )
            }
            "game.test_run.list" => {
                let page = resource_owner_scope(game_content_test_run_list_in_conn(
                    conn,
                    &project,
                    required(input, "objectId")?,
                    Some(limit.into()),
                    Some(offset.into()),
                ))?;
                (
                    evidence_projection(serde_json::to_value(page.runs)?),
                    Some(Page::new(limit, offset, page.total as u32)),
                )
            }
            "game.test_fact.list" => {
                let page = game_test_fact_list_in_conn(
                    conn,
                    &project,
                    Some(limit.into()),
                    Some(offset.into()),
                )?;
                (
                    evidence_projection(serde_json::to_value(page.facts)?),
                    Some(Page::new(limit, offset, page.total as u32)),
                )
            }
            "game.test_execution.list" => {
                if let Some(object) = text(input, "objectId") {
                    resource_owner_scope(
                        crate::commands::game_content::game_content_object_and_parameters(
                            conn, &project, object,
                        ),
                    )?;
                }
                (
                    evidence_projection(serde_json::to_value(game_test_execution_list_in_conn(
                        conn,
                        &project,
                        text(input, "objectId"),
                    )?)?),
                    None,
                )
            }
            "game.acceptance.list" => (
                serde_json::to_value(resource_owner_scope(
                    game_content_acceptance_overview_in_conn(
                        conn,
                        &project,
                        required(input, "objectId")?,
                        text(input, "designVersionId").map(str::to_owned),
                        text(input, "buildId").map(str::to_owned),
                    ),
                )?)?,
                None,
            ),
            "game.release_scope.list" => (
                serde_json::to_value(game_release_scope_list_in_conn(conn, &project)?)?,
                None,
            ),
            "game.release_scope.get" => (
                serde_json::to_value(resource_owner_scope(game_release_scope_get_in_conn(
                    conn,
                    &project,
                    required(input, "scopeId")?,
                    input["revision"].as_i64(),
                ))?)?,
                None,
            ),
            _ => return Err(AppError::Validation("未知的游戏读取操作".into())),
        };
        Ok(result)
    })
}

fn scoped_input(mut input: Value, project: &str, allowed: &[&str]) -> AppResult<Value> {
    let fields = input
        .as_object_mut()
        .ok_or_else(|| AppError::Validation("input 必须是对象".into()))?;
    if fields.keys().any(|key| !allowed.contains(&key.as_str())) {
        return Err(AppError::Validation(
            "input 包含未允许字段；项目、身份、来源与执行结果由服务端决定".into(),
        ));
    }
    fields.insert("projectId".into(), json!(project));
    Ok(input)
}

pub(crate) fn write_in_conn(
    conn: &Connection,
    principal: &Principal,
    project_ref: &str,
    operation: &str,
    input: Value,
    request_id: &str,
    guard: &dyn WriteGuard,
) -> AppResult<Value> {
    let project = resolve_authorized_project(conn, principal, project_ref, DomainKind::Game, true)?;
    super::super::registry::validate_payload_size(operation, input.to_string().len())?;
    if operation == "game.content.object.save" {
        let operation =
            super::super::registry::find_operation(operation).ok_or_else(resource_access_error)?;
        return content::write_in_conn(conn, principal, &project, operation, input, guard);
    }
    let (value, kind, revision) = match operation {
        "game.test_case.save" => {
            let value = scoped_input(
                input,
                &project,
                &[
                    "objectId",
                    "caseId",
                    "expectedRevision",
                    "designVersionId",
                    "title",
                    "precondition",
                    "steps",
                    "expected",
                    "platform",
                    "mandatory",
                    "note",
                ],
            )?;
            let input: GameContentTestCaseInput = serde_json::from_value(value)?;
            match (input.case_id.as_deref(), input.expected_revision) {
                (None, None) => {}
                (Some(id), Some(revision)) if !id.trim().is_empty() && revision >= 1 => {}
                _ => {
                    return Err(AppError::Validation(
                        "创建用例省略 caseId/expectedRevision；修订必须同时提供两者".into(),
                    ))
                }
            }
            let saved = resource_owner_scope(game_content_test_case_save_in_conn(conn, input))?;
            let revision = saved.revision;
            (serde_json::to_value(saved)?, "game.test_case", revision)
        }
        "game.test_execution.request" => {
            let mut value = scoped_input(
                input,
                &project,
                &[
                    "objectId",
                    "caseId",
                    "expectedCaseRevision",
                    "buildId",
                    "expectedSha256",
                ],
            )?;
            value["requestId"] = json!(request_id);
            let input: GameTestExecutionInput = serde_json::from_value(value)?;
            let actor = if principal.identity == crate::agent_access::Identity::LocalHuman {
                "local".to_string()
            } else if let Some(id) = principal.agent_row_id.as_ref() {
                format!("agent:{id}")
            } else {
                return Err(AppError::Forbidden(
                    "测试请求需要可重新核验的注册 Agent 身份；文件目录必须绑定 Agent".into(),
                ));
            };
            let saved =
                resource_owner_scope(game_test_execution_request_in_conn(conn, input, &actor))?;
            (serde_json::to_value(saved)?, "game.test_execution", 1)
        }
        _ => return Err(AppError::Validation("未知的游戏写入操作".into())),
    };
    guard.record_operation_at_revision(conn, kind, required(&value, "id")?, revision)?;
    Ok(value)
}

pub(crate) fn write(
    db: &Db,
    principal: &Principal,
    project_ref: &str,
    operation: &'static DomainOperationDef,
    input: Value,
    request_id: &str,
    guard: &dyn WriteGuard,
) -> AppResult<Value> {
    let payload = json!({"projectId": project_ref, "input": input});
    local_replay::execute(
        db,
        principal,
        project_ref,
        operation,
        request_id,
        &payload,
        guard,
        |conn, stacked, project| {
            write_in_conn(
                conn,
                principal,
                project,
                operation.id,
                input,
                request_id,
                stacked,
            )
        },
    )
}

/// REST 提交后进程退出时只重建结果，不重新保存用例或建立第二个请求。
pub(crate) fn recover(db: &Db, principal: &Principal, kind: &str, id: &str) -> AppResult<Value> {
    read_snapshot(db, |conn| {
        let table = match kind {
            "game.content.object" => "game_content_objects",
            "game.test_case" => "game_test_cases",
            "game.test_execution" => "game_test_execution_requests",
            "game.delivery" => "game_delivery_reports",
            _ => return Err(resource_access_error()),
        };
        let project: Option<String> = conn
            .query_row(
                &format!("SELECT project_id FROM {table} WHERE id=?1"),
                [id],
                |row| row.get(0),
            )
            .optional()?;
        let project = project.ok_or_else(resource_access_error)?;
        resource_owner_scope(resolve_authorized_project(
            conn,
            principal,
            &project,
            DomainKind::Game,
            true,
        ))?;
        let value = match kind {
            "game.content.object" => serde_json::to_value(
                crate::commands::game_content::load_object(conn, &project, id)?
                    .ok_or_else(resource_access_error)?,
            )?,
            "game.test_case" => serde_json::to_value(
                crate::commands::game_content::game_content_test_case_get_in_conn(
                    conn, &project, id,
                )?,
            )?,
            "game.test_execution" => evidence_projection(serde_json::to_value(
                crate::commands::game_content::game_test_execution_get_in_conn(conn, &project, id)?,
            )?),
            _ => {
                crate::agent_access::permissions::require_in_conn(
                    conn,
                    principal,
                    crate::mcp::permissions::Capability::HandoffsWrite,
                    &project,
                )?;
                serde_json::to_value(get_delivery_report_in_conn(conn, &project, id)?)?
            }
        };
        Ok(value)
    })
}
