//! 未读提醒与已恢复轮次的失败通知列表。
use std::collections::HashMap;

use rusqlite::{params_from_iter, types::Value, Connection};

use crate::error::AppResult;

use super::pagination::{add_notification_cursor, notification_cursor};
use super::query::{add_kind_filter, add_priority_filter, item_title, task_of};
use super::{ActionFilter, ActionItem, Category, Paged, TaskMapping};

pub(super) fn notification_rows(
    conn: &Connection,
    filter: &ActionFilter,
    task_map: &HashMap<(String, String), TaskMapping>,
    limit: usize,
) -> AppResult<Paged> {
    let mut inner_where = String::from(
        "n.agent_origin = 'real' AND n.is_read = 0 AND (\
           n.kind = 'reminder' OR \
           (n.kind = 'agent_failed' AND r.origin = 'real' AND r.status <> 'failed')\
         )",
    );
    let mut inner_args: Vec<Value> = Vec::new();
    if let Some(source) = filter.source_id.as_deref().filter(|v| !v.is_empty()) {
        inner_where.push_str(" AND r.source_id = ?");
        inner_args.push(Value::Text(source.to_string()));
    }
    if let Some(task) = filter.task_id.as_deref().filter(|v| !v.is_empty()) {
        inner_where.push_str(
            " AND ((n.ref_type = 'task' AND n.ref_id = ?) OR (r.id IS NOT NULL AND EXISTS (
                 SELECT 1 FROM task_agent_links l
                 WHERE l.task_id = ? AND l.source_id = r.source_id
                   AND l.session_external_id = s.external_id
                 UNION ALL
                 SELECT 1 FROM task_navigation_targets nl
                 JOIN navigation_targets n2 ON n2.id = nl.target_id
                 WHERE nl.task_id = ? AND n2.target_type = 'agent_session'
                   AND n2.agent_source_id = r.source_id
                   AND n2.agent_session_id = s.external_id
               )))",
        );
        inner_args.push(Value::Text(task.to_string()));
        inner_args.push(Value::Text(task.to_string()));
        inner_args.push(Value::Text(task.to_string()));
    }

    let base = format!(
        "SELECT n.id AS id, n.kind AS nkind, n.title AS ntitle, n.body AS nbody, \
                n.created_at AS created_at, n.ref_type AS ref_type, n.ref_id AS ref_id, \
                r.id AS run_row_id, r.external_run_id AS run_ext, r.source_id AS source_id, \
                COALESCE(src.display_name, r.source_id) AS source_name, \
                s.external_id AS session_ext, r.task_title AS run_title, \
                COALESCE((SELECT title FROM tasks WHERE id = n.ref_id), '') AS reminder_task_title \
         FROM notification_history n \
         LEFT JOIN agent_runs r ON n.ref_type = 'agent_run' AND r.id = n.ref_id \
         LEFT JOIN agent_sessions s ON s.id = r.session_id \
         LEFT JOIN agent_sources src ON src.id = r.source_id \
         WHERE {inner_where}"
    );

    let mut filters = String::new();
    let mut args = inner_args.clone();
    add_kind_filter(
        Category::Notification,
        filter.kind.as_deref(),
        &mut filters,
        &mut args,
    );
    add_priority_filter(Category::Notification, filter.priority, &mut filters);

    let count_sql = format!("SELECT COUNT(*) FROM ({base}) x WHERE 1=1{filters}");
    let filtered_total: i64 =
        conn.query_row(&count_sql, params_from_iter(args.iter()), |r| r.get(0))?;
    let filtered_total = filtered_total.max(0) as usize;

    add_notification_cursor(filter.cursor.as_deref(), &mut filters, &mut args);
    args.push(Value::Integer((limit as i64) + 1));
    let sql = format!(
        "SELECT id, nkind, ntitle, nbody, created_at, ref_type, ref_id, run_row_id, run_ext, \
                source_id, source_name, session_ext, run_title, reminder_task_title \
         FROM ({base}) x WHERE 1=1{filters} \
         ORDER BY created_at DESC, id DESC LIMIT ?"
    );
    let mut stmt = conn.prepare(&sql)?;
    let rows = stmt.query_map(params_from_iter(args.iter()), |r| {
        let nid: String = r.get(0)?;
        let nkind: String = r.get(1)?;
        let ntitle: String = r.get(2)?;
        let nbody: String = r.get(3)?;
        let created_at: String = r.get(4)?;
        let ref_type: Option<String> = r.get(5)?;
        let ref_id: Option<String> = r.get(6)?;
        let run_row_id: Option<String> = r.get(7)?;
        let run_ext: Option<String> = r.get(8)?;
        let source_id: Option<String> = r.get(9)?;
        let source_name: Option<String> = r.get(10)?;
        let session: Option<String> = r.get(11)?;
        let run_title: Option<String> = r.get(12)?;
        let reminder_task_title: String = r.get(13)?;

        if nkind == "reminder" {
            let task_id = ref_id
                .clone()
                .filter(|_| ref_type.as_deref() == Some("task"));
            let task_title = if reminder_task_title.trim().is_empty() {
                None
            } else {
                Some(reminder_task_title)
            };
            return Ok(ActionItem {
                id: format!("notification:{}", nid),
                category: Category::Notification.as_str().to_string(),
                kind: "reminder".into(),
                priority: 1,
                source_id: String::new(),
                source_name: "任务提醒".into(),
                session_external_id: String::new(),
                run_row_id: None,
                run_external_id: None,
                task_id,
                task_title,
                title: ntitle,
                message: nbody,
                occurred_at: created_at,
                acked: false,
                authorization_inferred: false,
            });
        }

        let source_id = source_id.unwrap_or_default();
        let session = session.unwrap_or_default();
        let task = task_of(task_map, &source_id, &session);
        let task_title = task
            .map(|t| t.title.clone())
            .filter(|t| !t.trim().is_empty());
        let subject = task_title
            .clone()
            .unwrap_or_else(|| run_title.unwrap_or_default());
        Ok(ActionItem {
            id: format!("notification:{}", nid),
            category: Category::Notification.as_str().to_string(),
            kind: "failed".into(),
            priority: 1,
            source_name: source_name.unwrap_or_else(|| source_id.clone()),
            source_id,
            session_external_id: session,
            run_row_id,
            run_external_id: run_ext,
            task_id: task.map(|t| t.id.clone()),
            task_title,
            title: item_title("failed", &subject),
            message: nbody,
            occurred_at: created_at,
            acked: false,
            authorization_inferred: false,
        })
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
        items.last().map(notification_cursor)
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
