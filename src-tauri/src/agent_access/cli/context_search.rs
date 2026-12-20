//! CLI context / search 命令组（自 execute_inner 拆分）。

use super::*;

pub(super) fn execute_context(
    db: &Db,
    principal: &Principal,
    cli: &Cli,
    args: &mut Vec<String>,
    sub: &str,
) -> AppResult<Outcome> {
    match sub {
        "get" | "export" => {
            let format = take_flag(args, "--format").unwrap_or_else(|| "markdown".into());
            // --json 的历史响应同时包含条目和 Markdown，compact_json 为显式精简模式。
            let budget_format = if cli.json && format == "markdown" {
                "json"
            } else {
                &format
            };
            let req = context::ContextRequest {
                task: take_flag(args, "--task"),
                task_id: take_flag(args, "--task-id"),
                project_id: take_flag(args, "--project"),
                budget_tokens: take_flag(args, "--budget").and_then(|v| v.parse::<u32>().ok()),
                format: Some(budget_format.to_string()),
                ..Default::default()
            };
            let ctx = context::build(db, principal, req)?;
            let human = match format.as_str() {
                "compact_json" => serde_json::to_string(&ctx)?,
                "json" => serde_json::to_string_pretty(&ctx)?,
                _ => ctx.markdown.clone(),
            };
            Ok(Outcome {
                data: context::to_json(&ctx)?,
                page: None,
                human,
            })
        }
        "search" => {
            let query = require_positional(args, "关键词")?;
            let keywords = query
                .split_whitespace()
                .map(str::to_string)
                .collect::<Vec<_>>();
            let items = context::recent(db, principal, 20)?;
            let filtered: Vec<_> = items
                .into_iter()
                .filter(|i| {
                    let hay = format!("{} {}", i.title, i.summary).to_lowercase();
                    keywords.iter().any(|k| hay.contains(&k.to_lowercase()))
                })
                .collect();
            let human = filtered
                .iter()
                .map(|i| format!("{}\t{}", i.kind, i.title))
                .collect::<Vec<_>>()
                .join("\n");
            Ok(Outcome {
                data: serde_json::to_value(&filtered)?,
                page: None,
                human,
            })
        }
        other => Err(usage_err(&format!("未知子命令 context {other}"))),
    }
}

pub(super) fn execute_search(
    db: &Db,
    principal: &Principal,
    cli: &Cli,
    args: &mut Vec<String>,
) -> AppResult<Outcome> {
    let query = require_positional(args, "关键词")?;
    let kinds = take_all(args, "--kind");
    let items = service::search_all(db, principal, &query, &kinds, cli.limit)?;
    let human = items
        .iter()
        .map(|h| format!("{}\t{}\t{}", h.kind, h.id, h.title))
        .collect::<Vec<_>>()
        .join("\n");
    Ok(Outcome {
        data: serde_json::to_value(&items)?,
        page: None,
        human,
    })
}
