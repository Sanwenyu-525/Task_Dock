//! 当前需介入轮次与历史轮次列表。
use std::collections::HashMap;

use rusqlite::{params_from_iter, types::Value, Connection};

use crate::error::AppResult;

use super::pagination::{add_run_cursor, history_cursor, intervention_cursor};
use super::query::{
    ack_expr, add_kind_filter, add_priority_filter, add_run_filters, kind_expr, run_item,
    LATEST_MESSAGE_SQL,
};
use super::{ActionFilter, Category, Paged, TaskMapping};

pub(super) fn intervene_rows(
    conn: &Connection,
    filter: &ActionFilter,
    task_map: &HashMap<(String, String), TaskMapping>,
    limit: usize,
) -> AppResult<Paged> {
    let mut inner_where = String::from("r.origin = 'real' AND r.status IN ('waiting','failed')");
    let mut inner_args: Vec<Value> = Vec::new();
    add_run_filters(filter, &mut inner_where, &mut inner_args);

    let ack = ack_expr();
    let base = format!(
        "SELECT r.id AS id, r.source_id AS source_id, \
                COALESCE(src.display_name, r.source_id) AS source_name, \
                s.external_id AS session_ext, r.external_run_id AS run_ext, \
                r.status AS status, COALESCE({msg}, '') AS msg, \
                r.updated_at AS updated_at, r.task_title AS run_title, \
                ({ack}) AS acked \
         FROM agent_runs r \
         JOIN agent_sessions s ON s.id = r.session_id \
         LEFT JOIN agent_sources src ON src.id = r.source_id \
         WHERE {inner_where}",
        msg = LATEST_MESSAGE_SQL,
        ack = ack,
    );
    let mid = format!(
        "SELECT id, source_id, source_name, session_ext, run_ext, status, msg, \
                updated_at, run_title, acked, {kind} AS kind \
         FROM ({base}) b",
        kind = kind_expr(),
    );

    let mut filters = String::new();
    let mut args = inner_args.clone();
    if !filter.include_acked {
        filters.push_str(" AND acked = 0");
    }
    add_kind_filter(
        Category::Intervention,
        filter.kind.as_deref(),
        &mut filters,
        &mut args,
    );
    add_priority_filter(Category::Intervention, filter.priority, &mut filters);

    let count_sql = format!("SELECT COUNT(*) FROM ({mid}) x WHERE 1=1{filters}");
    let filtered_total: i64 =
        conn.query_row(&count_sql, params_from_iter(args.iter()), |r| r.get(0))?;
    let filtered_total = filtered_total.max(0) as usize;

    add_run_cursor(filter.cursor.as_deref(), true, &mut filters, &mut args);
    args.push(Value::Integer((limit as i64) + 1));
    let sql = format!(
        "SELECT id, source_id, source_name, session_ext, run_ext, status, msg, \
                updated_at, run_title, acked, kind \
         FROM ({mid}) x WHERE 1=1{filters} \
         ORDER BY CASE kind WHEN 'failed' THEN 0 ELSE 1 END ASC, updated_at DESC, id DESC \
         LIMIT ?"
    );
    let mut stmt = conn.prepare(&sql)?;
    let rows = stmt.query_map(params_from_iter(args.iter()), |r| {
        run_item(r, Category::Intervention, task_map)
    })?;
    let mut items = Vec::new();
    for row in rows {
        items.push(row?);
    }
    let has_more = items.len() > limit;
    if has_more {
        items.truncate(limit);
    }
    let next_cursor = if has_more {
        items.last().map(intervention_cursor)
    } else {
        None
    };
    Ok(Paged {
        items,
        filtered_total,
        has_more,
        next_cursor,
    })
}

pub(super) fn history_rows(
    conn: &Connection,
    filter: &ActionFilter,
    task_map: &HashMap<(String, String), TaskMapping>,
    limit: usize,
    cutoff: &str,
) -> AppResult<Paged> {
    let mut inner_where = String::from("r.origin = 'real' AND r.updated_at >= ?");
    let mut inner_args: Vec<Value> = vec![Value::Text(cutoff.to_string())];
    add_run_filters(filter, &mut inner_where, &mut inner_args);

    let ack = ack_expr();
    let base = format!(
        "SELECT r.id AS id, r.source_id AS source_id, \
                COALESCE(src.display_name, r.source_id) AS source_name, \
                s.external_id AS session_ext, r.external_run_id AS run_ext, \
                r.status AS status, COALESCE({msg}, '') AS msg, \
                r.updated_at AS updated_at, r.task_title AS run_title, \
                ({ack}) AS acked \
         FROM agent_runs r \
         JOIN agent_sessions s ON s.id = r.session_id \
         LEFT JOIN agent_sources src ON src.id = r.source_id \
         WHERE {inner_where}",
        msg = LATEST_MESSAGE_SQL,
        ack = ack,
    );
    let mid = format!(
        "SELECT id, source_id, source_name, session_ext, run_ext, status, msg, \
                updated_at, run_title, acked, {kind} AS kind \
         FROM ({base}) b",
        kind = kind_expr(),
    );

    let mut filters = String::new();
    let mut args = inner_args.clone();
    add_kind_filter(
        Category::History,
        filter.kind.as_deref(),
        &mut filters,
        &mut args,
    );
    add_priority_filter(Category::History, filter.priority, &mut filters);

    let count_sql = format!("SELECT COUNT(*) FROM ({mid}) x WHERE 1=1{filters}");
    let filtered_total: i64 =
        conn.query_row(&count_sql, params_from_iter(args.iter()), |r| r.get(0))?;
    let filtered_total = filtered_total.max(0) as usize;

    add_run_cursor(filter.cursor.as_deref(), false, &mut filters, &mut args);
    args.push(Value::Integer((limit as i64) + 1));
    let sql = format!(
        "SELECT id, source_id, source_name, session_ext, run_ext, status, msg, \
                updated_at, run_title, acked, kind \
         FROM ({mid}) x WHERE 1=1{filters} \
         ORDER BY updated_at DESC, id DESC LIMIT ?"
    );
    let mut stmt = conn.prepare(&sql)?;
    let rows = stmt.query_map(params_from_iter(args.iter()), |r| {
        run_item(r, Category::History, task_map)
    })?;
    let mut items = Vec::new();
    for row in rows {
        items.push(row?);
    }
    let has_more = items.len() > limit;
    if has_more {
        items.truncate(limit);
    }
    let next_cursor = if has_more {
        items.last().map(history_cursor)
    } else {
        None
    };
    Ok(Paged {
        items,
        filtered_total,
        has_more,
        next_cursor,
    })
}
