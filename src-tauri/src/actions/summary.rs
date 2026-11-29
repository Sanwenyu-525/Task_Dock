//! 与列表筛选、分页无关的全局计数及来源覆盖度。
use chrono::{DateTime, Duration, Utc};
use rusqlite::{params, Connection};

use crate::error::AppResult;

use super::query::{ack_expr, auth_expr, LATEST_MESSAGE_SQL};
use super::{ActionCounts, CoverageRow};

const SOURCE_STALE_HOURS: i64 = 24;

fn parse_ts(s: &str) -> Option<DateTime<Utc>> {
    DateTime::parse_from_rfc3339(s)
        .ok()
        .map(|d| d.with_timezone(&Utc))
}

pub(super) fn load_counts(conn: &Connection, cutoff: &str) -> AppResult<ActionCounts> {
    let mut counts = ActionCounts::default();

    let intervention_sql = format!(
        "SELECT kind, COUNT(*) FROM (\
           SELECT CASE WHEN status = 'failed' THEN 'failed' \
                       WHEN status = 'waiting' THEN CASE WHEN {auth} THEN 'authorization' ELSE 'waiting_input' END \
                       ELSE status END AS kind \
           FROM (SELECT r.status AS status, COALESCE({msg}, '') AS msg \
                 FROM agent_runs r \
                 WHERE r.origin = 'real' AND r.status IN ('waiting','failed') \
                   AND NOT ({ack})) b\
         ) k GROUP BY kind",
        auth = auth_expr("msg"),
        msg = LATEST_MESSAGE_SQL,
        ack = ack_expr(),
    );
    let mut stmt = conn.prepare(&intervention_sql)?;
    let mut rows = stmt.query([])?;
    while let Some(row) = rows.next()? {
        let kind: String = row.get(0)?;
        let n: i64 = row.get(1)?;
        let n = n.max(0) as usize;
        match kind.as_str() {
            "failed" => counts.failed += n,
            "authorization" => counts.authorization += n,
            "waiting_input" => counts.waiting_input += n,
            _ => {}
        }
    }
    counts.intervention = counts.failed + counts.authorization + counts.waiting_input;

    let notification_sql = "SELECT \
        COALESCE(SUM(CASE WHEN n.kind = 'reminder' THEN 1 ELSE 0 END), 0), \
        COUNT(*) \
        FROM notification_history n \
        LEFT JOIN agent_runs r ON n.ref_type = 'agent_run' AND r.id = n.ref_id \
        WHERE n.agent_origin = 'real' AND n.is_read = 0 AND (\
          n.kind = 'reminder' OR \
          (n.kind = 'agent_failed' AND r.origin = 'real' AND r.status <> 'failed')\
        )";
    let (reminders, notifications): (i64, i64) =
        conn.query_row(notification_sql, [], |r| Ok((r.get(0)?, r.get(1)?)))?;
    counts.reminder = reminders.max(0) as usize;
    counts.notification = notifications.max(0) as usize;

    let mut stmt = conn.prepare(
        "SELECT status, COUNT(*) FROM agent_runs \
         WHERE origin = 'real' AND updated_at >= ?1 GROUP BY status",
    )?;
    let mut rows = stmt.query(params![cutoff])?;
    while let Some(row) = rows.next()? {
        let status: String = row.get(0)?;
        let n: i64 = row.get(1)?;
        let n = n.max(0) as usize;
        counts.history += n;
        match status.as_str() {
            "running" => counts.running += n,
            "completed" => counts.completed += n,
            "disconnected" => counts.disconnected += n,
            _ => {}
        }
    }

    counts.total = counts.intervention + counts.notification;
    Ok(counts)
}

pub(super) fn coverage(conn: &Connection) -> AppResult<Vec<CoverageRow>> {
    let mut stmt = conn.prepare(
        "SELECT id, display_name, enabled, verified, transport_verified, last_event_at,
                COALESCE(adapter, ''), COALESCE(note, ''),
                (SELECT MAX(e.occurred_at) FROM agent_events e
                 WHERE e.source_id = agent_sources.id AND e.origin = 'real')
         FROM agent_sources WHERE hidden = 0 AND id <> 'mock'
         ORDER BY enabled DESC, id",
    )?;
    let now = Utc::now();
    let rows = stmt.query_map([], |r| {
        let enabled = r.get::<_, i64>(2)? != 0;
        let verified = r.get::<_, i64>(3)? != 0;
        let transport_verified = r.get::<_, i64>(4)? != 0;
        // last_event_at 会被自测/手动 POST 污染；覆盖度只认宿主真实事件。
        let last_real_event_at: Option<String> = r.get(8)?;
        let adapter: String = r.get(6)?;
        let note: String = r.get(7)?;
        // 「已监控」= 启用且已有真实接入证据；transport_verified 只代表通道自测通过，
        // 不能单独把来源算成在线（否则 selftest-only 会显示「N 个来源在线」）。
        let monitored = enabled && verified;
        let level = if !enabled {
            "disabled".to_string()
        } else if last_real_event_at.is_none() {
            "no-events".to_string()
        } else {
            let fresh = last_real_event_at
                .as_deref()
                .and_then(parse_ts)
                .map(|t| now - t <= Duration::hours(SOURCE_STALE_HOURS))
                .unwrap_or(false);
            if monitored && fresh {
                "live".to_string()
            } else if monitored {
                "stale".to_string()
            } else {
                "not-configured".to_string()
            }
        };
        let explanation = match level.as_str() {
            "disabled" => "已停用：不接收事件".to_string(),
            "no-events" => "未接入：仅发现/安装，尚无真实事件".to_string(),
            "stale" => format!("{} 小时无新真实事件，状态可能已过期", SOURCE_STALE_HOURS),
            "not-configured" => {
                if transport_verified {
                    "通道自测通过，但尚无真实会话事件（不计为在线）".to_string()
                } else {
                    "通道未验证：不显示运行状态".to_string()
                }
            }
            _ => {
                if verified {
                    "运行中：已收到真实会话事件".to_string()
                } else {
                    "通道已打通，尚未收到真实会话事件".to_string()
                }
            }
        };
        Ok(CoverageRow {
            source_id: r.get(0)?,
            display_name: r.get(1)?,
            enabled,
            verified,
            transport_verified,
            monitored,
            last_event_at: last_real_event_at,
            level,
            explanation,
            note: if note.is_empty() {
                adapter
            } else {
                format!("{} · {}", adapter, note)
            },
        })
    })?;
    let mut out = Vec::new();
    for r in rows {
        out.push(r?);
    }
    Ok(out)
}
