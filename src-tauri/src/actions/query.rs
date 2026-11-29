//! 轮次查询共用的状态判定、SQL 筛选与条目映射。
use std::collections::HashMap;

use rusqlite::{types::Value, Connection};

use crate::error::AppResult;

use super::{ActionFilter, ActionItem, Category, TaskMapping};

const AUTH_KEYWORDS: &[&str] = &[
    "授权",
    "权限",
    "批准",
    "同意",
    "确认访问",
    "permission",
    "approve",
    "authorization",
    "allow access",
];

fn sql_literal(value: &str) -> String {
    value.replace('\'', "''")
}

/// 最新消息（授权推断只用于当前轮次；无 run_id 的旧式上报回退到会话当前轮次）。
pub(super) const LATEST_MESSAGE_SQL: &str = "CASE WHEN r.external_run_id IS NOT NULL THEN \
    (SELECT e.message FROM agent_events e \
      WHERE e.source_id = r.source_id AND e.run_external_id = r.external_run_id \
      ORDER BY e.ingest_seq DESC, e.received_at DESC LIMIT 1) \
  ELSE \
    (SELECT e.message FROM agent_events e \
      JOIN agent_sessions ss2 ON ss2.id = r.session_id \
      WHERE e.source_id = r.source_id AND e.session_external_id = ss2.external_id \
        AND e.run_external_id IS NULL AND r.id = ss2.last_run_id \
      ORDER BY e.ingest_seq DESC, e.received_at DESC LIMIT 1) \
  END";

const LAST_RUN_EVENT_AT_SQL: &str = "(SELECT MAX(e.received_at) FROM agent_events e \
    WHERE e.source_id = r.source_id AND e.run_external_id = r.external_run_id)";

/// 确认是否仍然有效：确认时间必须不早于该轮次最后一次事件受理时间。
/// 新事件（例如再次进入等待/失败）会让旧确认失效，动作重新出现。
pub(super) fn ack_expr() -> String {
    format!(
        "EXISTS (SELECT 1 FROM action_acks a WHERE a.event_id = 'run:' || r.id \
         AND julianday(a.acked_at) >= julianday(COALESCE({LAST_RUN_EVENT_AT_SQL}, r.updated_at)))"
    )
}

pub(super) fn auth_expr(msg: &str) -> String {
    let parts: Vec<String> = AUTH_KEYWORDS
        .iter()
        .map(|k| {
            if k.is_ascii() {
                format!(
                    "lower({msg}) LIKE '%{}%'",
                    sql_literal(&k.to_ascii_lowercase())
                )
            } else {
                format!("{msg} LIKE '%{}%'", sql_literal(k))
            }
        })
        .collect();
    format!("({})", parts.join(" OR "))
}

pub(super) fn kind_expr() -> String {
    format!(
        "CASE WHEN status = 'failed' THEN 'failed' \
              WHEN status = 'waiting' THEN CASE WHEN {auth} THEN 'authorization' ELSE 'waiting_input' END \
              WHEN status = 'disconnected' THEN 'disconnected' \
              WHEN status = 'running' THEN 'running' \
              WHEN status = 'completed' THEN 'completed' \
              ELSE 'idle' END",
        auth = auth_expr("msg")
    )
}

fn priority_for_kind(kind: &str) -> u8 {
    match kind {
        "failed" => 0,
        "authorization" | "waiting_input" => 1,
        "disconnected" | "running" => 2,
        _ => 3,
    }
}

fn kind_title(kind: &str) -> &'static str {
    match kind {
        "failed" => "执行失败",
        "authorization" => "等待授权（推断）",
        "waiting_input" => "等待输入",
        "disconnected" => "连接中断",
        "running" => "正在执行",
        "completed" => "本轮完成",
        "reminder" => "任务提醒",
        _ => "状态更新",
    }
}

pub(super) fn item_title(kind: &str, subject: &str) -> String {
    let subject = subject.trim();
    if subject.is_empty() {
        kind_title(kind).to_string()
    } else {
        format!("{} · {}", kind_title(kind), subject)
    }
}

pub(super) fn load_task_map(
    conn: &Connection,
) -> AppResult<HashMap<(String, String), TaskMapping>> {
    let mut stmt = conn.prepare(
        "SELECT l.source_id, l.session_external_id, t.id, t.title, t.status, t.updated_at
         FROM task_agent_links l JOIN tasks t ON t.id = l.task_id
         UNION ALL
         SELECT n.agent_source_id, n.agent_session_id, t.id, t.title, t.status, t.updated_at
         FROM task_navigation_targets nl
         JOIN navigation_targets n ON n.id = nl.target_id
         JOIN tasks t ON t.id = nl.task_id
         WHERE n.target_type = 'agent_session'",
    )?;
    let rows = stmt.query_map([], |r| {
        Ok((
            (r.get::<_, String>(0)?, r.get::<_, String>(1)?),
            TaskMapping {
                id: r.get(2)?,
                title: r.get(3)?,
                status: r.get(4)?,
                updated_at: r.get(5)?,
            },
        ))
    })?;
    let mut out: HashMap<(String, String), TaskMapping> = HashMap::new();
    for row in rows {
        let (key, cand) = row?;
        match out.get(&key) {
            None => {
                out.insert(key, cand);
            }
            Some(cur) => {
                // 未完成优先，其次最近更新（一个会话可能被多个任务引用）
                let cur_pending = cur.status == "pending";
                let cand_pending = cand.status == "pending";
                if (cand_pending && !cur_pending)
                    || (cand_pending == cur_pending && cand.updated_at > cur.updated_at)
                {
                    out.insert(key, cand);
                }
            }
        }
    }
    Ok(out)
}

pub(super) fn add_run_filters(filter: &ActionFilter, sql: &mut String, args: &mut Vec<Value>) {
    if let Some(source) = filter.source_id.as_deref().filter(|v| !v.is_empty()) {
        sql.push_str(" AND r.source_id = ?");
        args.push(Value::Text(source.to_string()));
    }
    if let Some(task) = filter.task_id.as_deref().filter(|v| !v.is_empty()) {
        sql.push_str(
            " AND EXISTS (
                 SELECT 1 FROM task_agent_links l
                 WHERE l.task_id = ? AND l.source_id = r.source_id
                   AND l.session_external_id = s.external_id
                 UNION ALL
                 SELECT 1 FROM task_navigation_targets nl
                 JOIN navigation_targets n ON n.id = nl.target_id
                 WHERE nl.task_id = ? AND n.target_type = 'agent_session'
                   AND n.agent_source_id = r.source_id
                   AND n.agent_session_id = s.external_id
               )",
        );
        args.push(Value::Text(task.to_string()));
        args.push(Value::Text(task.to_string()));
    }
}

pub(super) fn add_kind_filter(
    category: Category,
    kind: Option<&str>,
    sql: &mut String,
    args: &mut Vec<Value>,
) {
    let Some(kind) = kind.filter(|k| !k.is_empty() && *k != "all") else {
        return;
    };
    match category {
        Category::Intervention => {
            if matches!(kind, "failed" | "authorization" | "waiting_input") {
                sql.push_str(" AND kind = ?");
                args.push(Value::Text(kind.to_string()));
            } else {
                sql.push_str(" AND 0");
            }
        }
        Category::History => {
            if matches!(
                kind,
                "failed"
                    | "authorization"
                    | "waiting_input"
                    | "running"
                    | "completed"
                    | "disconnected"
            ) {
                sql.push_str(" AND kind = ?");
                args.push(Value::Text(kind.to_string()));
            } else {
                sql.push_str(" AND 0");
            }
        }
        Category::Notification => match kind {
            "reminder" => sql.push_str(" AND nkind = 'reminder'"),
            "failed" => sql.push_str(" AND nkind = 'agent_failed'"),
            _ => sql.push_str(" AND 0"),
        },
    }
}

pub(super) fn add_priority_filter(category: Category, priority: Option<u8>, sql: &mut String) {
    let Some(priority) = priority else {
        return;
    };
    match category {
        Category::Intervention => match priority {
            0 => sql.push_str(" AND kind = 'failed'"),
            1 => sql.push_str(" AND kind IN ('authorization','waiting_input')"),
            _ => sql.push_str(" AND 0"),
        },
        Category::History => match priority {
            0 => sql.push_str(" AND kind = 'failed'"),
            1 => sql.push_str(" AND kind IN ('authorization','waiting_input')"),
            2 => sql.push_str(" AND kind IN ('disconnected','running')"),
            _ => sql.push_str(" AND kind = 'completed'"),
        },
        // 通知只有 P1（提醒/已恢复失败）
        Category::Notification => {
            if priority != 1 {
                sql.push_str(" AND 0");
            }
        }
    }
}

pub(super) fn task_of<'a>(
    task_map: &'a HashMap<(String, String), TaskMapping>,
    source_id: &str,
    session: &str,
) -> Option<&'a TaskMapping> {
    task_map.get(&(source_id.to_string(), session.to_string()))
}

pub(super) fn run_item(
    row: &rusqlite::Row<'_>,
    category: Category,
    task_map: &HashMap<(String, String), TaskMapping>,
) -> rusqlite::Result<ActionItem> {
    let id: String = row.get(0)?;
    let source_id: String = row.get(1)?;
    let source_name: String = row.get(2)?;
    let session: String = row.get(3)?;
    let run_ext: Option<String> = row.get(4)?;
    let msg: String = row.get(6)?;
    let updated_at: String = row.get(7)?;
    let run_title: String = row.get(8)?;
    let acked: i64 = row.get(9)?;
    let kind: String = row.get(10)?;

    let task = task_of(task_map, &source_id, &session);
    let task_title = task
        .map(|t| t.title.clone())
        .filter(|t| !t.trim().is_empty());
    let subject = task_title.clone().unwrap_or(run_title);
    Ok(ActionItem {
        id: format!("run:{}", id),
        category: category.as_str().to_string(),
        kind: kind.clone(),
        priority: priority_for_kind(&kind),
        source_id,
        source_name,
        session_external_id: session,
        run_row_id: Some(id),
        run_external_id: run_ext,
        task_id: task.map(|t| t.id.clone()),
        task_title,
        title: item_title(&kind, &subject),
        message: msg,
        occurred_at: updated_at,
        acked: acked != 0,
        authorization_inferred: kind == "authorization",
    })
}
