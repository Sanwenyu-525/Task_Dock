//! 游戏工作空间 CLI 命令和领域操作的参数映射。

use crate::agent_access::domains::game;

use super::*;
use game::operations::project_operation;

#[allow(clippy::too_many_arguments)]
pub(super) fn execute_game(
    db: &Db,
    principal: &Principal,
    resource: &str,
    args: &mut Vec<String>,
    request_id: &str,
    limit: Option<i64>,
    offset: Option<i64>,
    guard: &dyn WriteGuard,
) -> AppResult<(Value, Option<Page>)> {
    let action = take_action(args);
    let project = required_project(args)?;
    let Some(operation) = project_operation(resource, &action) else {
        return execute_registration(
            db, principal, &project, resource, &action, args, request_id, limit, offset, guard,
        );
    };
    if game::access_operations::find(resource, &action).is_some() {
        if operation.access == registry::OperationAccess::Write {
            let input = parse_payload(args, operation.id)?;
            return Ok((
                game::access::write(db, principal, &project, operation, input, request_id, guard)?,
                None,
            ));
        }
        let mut input = json!({});
        for (flag, field) in [
            ("--object-id", "objectId"),
            ("--scope-id", "scopeId"),
            ("--design-version-id", "designVersionId"),
            ("--build-id", "buildId"),
        ] {
            if let Some(value) = take_flag(args, flag) {
                input[field] = json!(value);
            }
        }
        if let Some(revision) = optional_i64_flag(args, "--revision")? {
            input["revision"] = json!(revision);
        }
        if !args.is_empty() {
            return Err(usage("读取命令包含额外参数"));
        }
        return game::access::read(db, principal, &project, operation.id, &input, limit, offset);
    }
    if operation.access == registry::OperationAccess::Write {
        let input = parse_payload(args, operation.id)?;
        let value = match resource {
            "lifecycle" => game::lifecycle::apply(
                db, principal, &project, operation, input, request_id, guard,
            )?,
            "requirement" => game::requirements::write(
                db, principal, &project, operation, input, request_id, guard,
            )?,
            _ => {
                game::content::write(db, principal, &project, operation, input, request_id, guard)?
            }
        };
        return Ok((value, None));
    }
    if resource == "requirement" {
        let id = if action == "get" {
            Some(required(args, "--requirement-id")?)
        } else {
            None
        };
        let kind = if action == "targets" {
            Some(
                serde_json::from_value(json!(required(args, "--kind")?))
                    .map_err(|_| usage("未知的需求关联类型"))?,
            )
        } else {
            None
        };
        if !args.is_empty() {
            return Err(usage("读取命令包含额外参数"));
        }
        if let Some(id) = id {
            return Ok((game::requirements::get(db, principal, &project, &id)?, None));
        }
        let (rows, page) = game::requirements::list(db, principal, &project, kind, limit, offset)?;
        return Ok((rows, Some(page)));
    }
    let object = if matches!(
        (resource, action.as_str()),
        ("content", "get") | ("design", "list")
    ) {
        required(args, "--object-id")?
    } else {
        String::new()
    };
    let (object_type, keyword) = if (resource, action.as_str()) == ("content", "list") {
        (
            take_flag(args, "--object-type"),
            take_flag(args, "--keyword"),
        )
    } else {
        (None, None)
    };
    let before = if (resource, action.as_str()) == ("lifecycle", "history") {
        optional_i64_flag(args, "--before-revision")?
    } else {
        None
    };
    if !args.is_empty() {
        return Err(usage("读取命令包含额外参数"));
    }
    match (resource, action.as_str()) {
        ("lifecycle", "get") => Ok((game::lifecycle::get(db, principal, &project)?, None)),
        ("lifecycle", "history") => Ok((
            game::lifecycle::history(db, principal, &project, before)?,
            None,
        )),
        ("content", "get") => Ok((
            game::content::get(db, principal, &project, object.trim())?,
            None,
        )),
        ("content", "list") => {
            let (items, page) =
                game::content::list(db, principal, &project, object_type, keyword, limit, offset)?;
            Ok((items, Some(page)))
        }
        ("design", "list") => {
            let (items, page) = game::content::list_design_versions(
                db,
                principal,
                &project,
                object.trim(),
                limit,
                offset,
            )?;
            Ok((items, Some(page)))
        }
        _ => Err(usage("未知的游戏读取命令")),
    }
}

#[allow(clippy::too_many_arguments)]
fn execute_registration(
    db: &Db,
    principal: &Principal,
    project: &str,
    resource: &str,
    action: &str,
    args: &mut Vec<String>,
    request_id: &str,
    limit: Option<i64>,
    offset: Option<i64>,
    guard: &dyn WriteGuard,
) -> AppResult<(Value, Option<Page>)> {
    let page = |items, page| Ok((items, Some(page)));
    let unpaged = |data| Ok((data, None));
    match (resource, action) {
        ("facts", "get") => unpaged(to_value(game::get_facts(db, principal, project)?)?),
        ("facts", "confirm") => {
            let input = parse_payload(args, "game.facts.confirm")?;
            unpaged(to_value(game::confirm_facts_with_request(
                db, principal, project, input, request_id, guard,
            )?)?)
        }
        ("asset", "list") => {
            let (items, info) = game::list_assets(db, principal, project, limit, offset)?;
            page(to_value(items)?, info)
        }
        ("asset", "save") => {
            let input = parse_payload(args, "game.asset.save")?;
            unpaged(to_value(game::save_asset_with_request(
                db, principal, project, input, request_id, guard,
            )?)?)
        }
        ("build", "list") => {
            let (items, info) = game::list_builds(db, principal, project, limit, offset)?;
            page(to_value(items)?, info)
        }
        ("test", "list") => {
            let (items, info) = game::list_tests(db, principal, project, limit, offset)?;
            page(to_value(items)?, info)
        }
        ("handoff", "get") => {
            let handoff_id = required(args, "--handoff-id")?;
            unpaged(game::get_handoff(db, principal, project, &handoff_id)?)
        }
        ("build", "create") => {
            let input = parse_payload(args, "game.build.create")?;
            unpaged(to_value(game::create_build_with_request(
                db, principal, project, input, request_id, guard,
            )?)?)
        }
        ("test", "create") => {
            let input = parse_payload(args, "game.test.create")?;
            unpaged(to_value(game::create_test_with_request(
                db, principal, project, input, request_id, guard,
            )?)?)
        }
        ("delivery", "create") => {
            let input = parse_payload(args, "game.delivery.create")?;
            unpaged(game::submit_delivery_with_request(
                db, principal, project, input, request_id, guard,
            )?)
        }
        _ => Err(usage("未知的游戏命令，请用 taskdock help 查看")),
    }
}
