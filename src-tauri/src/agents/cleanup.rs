//! 心跳失联清理核心。

use super::*;

/// 心跳失联判定（事务内核心）：超过阈值的活跃轮次 → disconnected + 断连通知（每轮次一次）。
pub fn cleanup_stale_core(
    conn: &Connection,
    stale_minutes: i64,
) -> AppResult<Vec<(String, String)>> {
    let now = Utc::now();
    let cutoff = (now - Duration::minutes(stale_minutes.max(1))).to_rfc3339();
    let tx = conn.unchecked_transaction()?;
    let stale: Vec<(String, String)> = {
        let mut stmt = tx.prepare(
            "SELECT id, source_id FROM agent_runs
             WHERE origin = 'real' AND status IN ('running','waiting') AND updated_at < ?1",
        )?;
        let rows = stmt.query_map(rusqlite::params![cutoff], |r| {
            Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?))
        })?;
        rows.collect::<Result<Vec<_>, _>>()?
    };
    if !stale.is_empty() {
        tx.execute(
            "UPDATE agent_runs SET status = 'disconnected', updated_at = ?1
             WHERE origin = 'real' AND status IN ('running','waiting') AND updated_at < ?2",
            rusqlite::params![now.to_rfc3339(), cutoff],
        )?;
        for (run_id, source_id) in &stale {
            let name: String = tx
                .query_row(
                    "SELECT display_name FROM agent_sources WHERE id = ?1",
                    rusqlite::params![source_id],
                    |r| r.get(0),
                )
                .unwrap_or_else(|_| source_id.clone());
            let occurrence = format!("{}:disconnect", run_id);
            tx.execute(
                "INSERT OR IGNORE INTO notification_history
                   (id, kind, title, body, ref_type, ref_id, occurrence, is_read, created_at)
                 VALUES (?1, 'agent_disconnected', 'Agent 连接中断', ?2, 'agent_run', ?3, ?4, 0, ?5)",
                rusqlite::params![
                    uuid::Uuid::new_v4().to_string(),
                    format!("{} · 超过 {} 分钟无心跳，标记为断开（不推断任务成败）", name, stale_minutes),
                    run_id,
                    occurrence,
                    now.to_rfc3339(),
                ],
            )?;
        }
    }
    // 同步会话状态：没有活跃轮次的真实会话回到 idle（测试来源不参与真实状态）
    tx.execute(
        "UPDATE agent_sessions SET status = 'idle' WHERE origin = 'real' AND status IN ('running','waiting')
         AND id NOT IN (SELECT session_id FROM agent_runs WHERE origin = 'real' AND status IN ('running','waiting'))",
        [],
    )?;
    tx.commit()?;
    Ok(stale)
}

/// 统一构造 stale 清理的 `agent-changed` 事件载荷。
/// 与正常批量事件（`AgentHub::after_batch`）保持同一契约：前端订阅者
/// （App / HistoryPanel / useAgentHistory 的共享历史探测）可依赖
/// `sources`、`changed`、`states` 等字段做精准分发，不会因缺少 `sources`
/// 而抛出 TypeError。`session_id` 由调用方传入：单轮次时为该轮次会话，
/// 多来源汇总时为空字符串（不绑定单一会话，避免误导定位）。
pub(crate) fn stale_cleanup_payload(
    notified: &[(String, String)],
    session_id: &str,
) -> serde_json::Value {
    let mut sources: Vec<String> = Vec::new();
    for (_, source_id) in notified {
        if !sources.contains(source_id) {
            sources.push(source_id.clone());
        }
    }
    let last = notified.last();
    serde_json::json!({
        "source_id": last.map(|(_, s)| s.as_str()).unwrap_or(""),
        "sources": sources,
        "session_id": session_id,
        "run_id": last.map(|(r, _)| r.clone()),
        "state": "disconnected",
        "states": { "disconnected": notified.len() },
        "batch": notified.len(),
        "changed": true,
        "deduplicated": false,
        "late": false,
        "stale_cleanup": notified.len(),
    })
}
