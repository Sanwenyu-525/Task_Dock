//! keyset 游标编码与 SQL 续页条件。
use rusqlite::types::Value;

use super::ActionItem;

const CURSOR_SEP: char = '\u{1f}';

fn raw_id(item: &ActionItem) -> &str {
    item.id
        .split_once(':')
        .map(|(_, rest)| rest)
        .unwrap_or(&item.id)
}

fn split_cursor(cursor: &str) -> Option<Vec<String>> {
    let parts: Vec<String> = cursor.split(CURSOR_SEP).map(str::to_string).collect();
    if parts.iter().any(|p| p.is_empty()) {
        return None;
    }
    Some(parts)
}

pub(super) fn add_run_cursor(
    cursor: Option<&str>,
    with_rank: bool,
    sql: &mut String,
    args: &mut Vec<Value>,
) {
    let Some(parts) = cursor.and_then(split_cursor) else {
        return;
    };
    if with_rank {
        if parts.len() != 3 {
            return;
        }
        let Ok(rank) = parts[0].parse::<i64>() else {
            return;
        };
        let rank_expr = "CASE kind WHEN 'failed' THEN 0 ELSE 1 END";
        sql.push_str(&format!(
            " AND ({rank_expr} > ? OR ({rank_expr} = ? AND (updated_at < ? OR (updated_at = ? AND id < ?))))",
            rank_expr = rank_expr
        ));
        args.push(Value::Integer(rank));
        args.push(Value::Integer(rank));
        args.push(Value::Text(parts[1].clone()));
        args.push(Value::Text(parts[1].clone()));
        args.push(Value::Text(parts[2].clone()));
    } else {
        if parts.len() != 2 {
            return;
        }
        sql.push_str(" AND (updated_at < ? OR (updated_at = ? AND id < ?))");
        args.push(Value::Text(parts[0].clone()));
        args.push(Value::Text(parts[0].clone()));
        args.push(Value::Text(parts[1].clone()));
    }
}

pub(super) fn add_notification_cursor(
    cursor: Option<&str>,
    sql: &mut String,
    args: &mut Vec<Value>,
) {
    let Some(parts) = cursor.and_then(split_cursor) else {
        return;
    };
    if parts.len() != 2 {
        return;
    }
    sql.push_str(" AND (created_at < ? OR (created_at = ? AND id < ?))");
    args.push(Value::Text(parts[0].clone()));
    args.push(Value::Text(parts[0].clone()));
    args.push(Value::Text(parts[1].clone()));
}

pub(super) fn intervention_cursor(item: &ActionItem) -> String {
    let rank = if item.kind == "failed" { 0 } else { 1 };
    format!(
        "{}{}{}{}{}",
        rank,
        CURSOR_SEP,
        item.occurred_at,
        CURSOR_SEP,
        raw_id(item)
    )
}

pub(super) fn history_cursor(item: &ActionItem) -> String {
    format!("{}{}{}", item.occurred_at, CURSOR_SEP, raw_id(item))
}

pub(super) fn notification_cursor(item: &ActionItem) -> String {
    format!("{}{}{}", item.occurred_at, CURSOR_SEP, raw_id(item))
}
