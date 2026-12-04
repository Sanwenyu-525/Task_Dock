//! 公共项目事项 CLI：仅解析参数，业务、授权和幂等复用共享服务。
use super::*;
use service::workspace_items;

pub(super) fn execute(
    db: &Db,
    principal: &Principal,
    cli: &Cli,
    args: &mut Vec<String>,
    request_id: &str,
    guard: &dyn store::WriteGuard,
) -> AppResult<Outcome> {
    let action = require_positional(args, "事项动作 list|get|save|delete-impact|delete")?;
    let project = take_flag(args, "--project-id")
        .filter(|p| !p.trim().is_empty())
        .ok_or_else(|| usage_err("project item 需要 --project-id"))?;
    let (data, page) = match action.as_str() {
        "list" => {
            let parent = take_flag(args, "--parent-id");
            let stage = take_flag(args, "--stage");
            let status = take_flag(args, "--status");
            ensure_empty(args)?;
            let (items, page) = workspace_items::list_items(
                db,
                principal,
                &project,
                None,
                parent,
                stage,
                status,
                Some(cli.limit as i64),
                Some(cli.offset as i64),
            )?;
            (serde_json::to_value(items)?, Some(page))
        }
        "get" | "delete-impact" => {
            let id = take_flag(args, "--item-id")
                .ok_or_else(|| usage_err("事项详情或删除预览需要 --item-id"))?;
            ensure_empty(args)?;
            let data = if action == "get" {
                serde_json::to_value(workspace_items::get_item(
                    db, principal, &project, None, &id,
                )?)?
            } else {
                serde_json::to_value(workspace_items::preview_deletion(
                    db, principal, &project, &id,
                )?)?
            };
            (data, None)
        }
        "save" => {
            let input = domain_cli::payload::parse_payload_with_limit(args, 96 * 1024)?;
            let saved = workspace_items::save_item_with_request(
                db, principal, &project, None, input, request_id, guard,
            )?;
            (workspace_items::item_response(&saved)?, None)
        }
        "delete" => {
            let input = domain_cli::payload::parse_payload_with_limit(args, 4096)?;
            let deleted = workspace_items::delete_with_request(
                db, principal, &project, &input, request_id, guard,
            )?;
            (serde_json::to_value(deleted)?, None)
        }
        _ => {
            return Err(usage_err(
                "project item 动作只允许 list|get|save|delete-impact|delete",
            ))
        }
    };
    Ok(Outcome {
        human: serde_json::to_string_pretty(&data)?,
        data,
        page,
    })
}

fn ensure_empty(args: &[String]) -> AppResult<()> {
    if !args.is_empty() {
        return Err(usage_err("project item 包含额外参数"));
    }
    Ok(())
}

#[cfg(test)]
#[path = "cli_workspace_items_tests.rs"]
mod tests;
