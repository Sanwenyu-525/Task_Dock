//! MCP resource catalog reads are scoped before touching resource content.
use rusqlite::Connection;
use serde_json::{json, Value};

use crate::collab::actor::{assert_workspace_scope, Actor, Capability};
use crate::error::{AppError, AppResult};

pub(crate) fn read_for_agent(
    conn: &Connection,
    actor: &Actor,
    root: &str,
    tool: &str,
    args: &Value,
) -> AppResult<Value> {
    actor.require(Capability::VisualRead)?;
    assert_workspace_scope(conn, actor, root).map_err(|err| match err {
        AppError::NotFound(_) | AppError::Forbidden(_) => {
            AppError::Forbidden("无权访问该工作空间".into())
        }
        other => other,
    })?;

    fn optional<'a>(args: &'a Value, key: &str) -> AppResult<Option<&'a str>> {
        match args.get(key) {
            None => Ok(None),
            Some(Value::String(value)) if !value.trim().is_empty() => Ok(Some(value.trim())),
            _ => Err(AppError::Validation(format!("{key} 必须是非空字符串"))),
        }
    }

    if tool == "taskdock_collab_get_visual_resource" {
        let id = optional(args, "resource_id")?
            .ok_or_else(|| AppError::Validation("缺少 resource_id".into()))?;
        return Ok(serde_json::to_value(super::get(
            id,
            optional(args, "version")?,
        )?)?);
    }
    let scope = optional(args, "scope")?.filter(|value| *value != "all");
    let search = optional(args, "search")?;
    if search.is_some_and(|value| value.chars().count() > 200) {
        return Err(AppError::Validation("search 不得超过 200 字符".into()));
    }
    let items = super::list(
        optional(args, "kind")?,
        optional(args, "compatible_kind")?,
        search,
        scope,
    )?;
    fn positive(args: &Value, key: &str, fallback: u64) -> AppResult<u64> {
        match args.get(key) {
            None => Ok(fallback),
            Some(value) => value
                .as_u64()
                .filter(|n| *n > 0)
                .ok_or_else(|| AppError::Validation(format!("{key} 必须是正整数"))),
        }
    }
    let page = positive(args, "page", 1)?;
    let page_size = positive(args, "page_size", 50)?;
    if page_size > 50 {
        return Err(AppError::Validation("page_size 不得超过 50".into()));
    }
    let offset = page.saturating_sub(1).saturating_mul(page_size);
    let total = items.len();
    let offset = offset.min(total as u64) as usize;
    let items: Vec<_> = items
        .into_iter()
        .skip(offset)
        .take(page_size as usize)
        .collect();
    Ok(json!({ "items": items, "total": total, "page": page, "pageSize": page_size }))
}
