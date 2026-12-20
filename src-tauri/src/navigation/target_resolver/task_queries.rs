//! 任务目标列表与导航日志（自 target_resolver.rs 1184–1348 行拆分）。

use super::*;

fn link_rows(
    db: &Db,
    where_clause: &str,
    params: &[&dyn rusqlite::ToSql],
) -> AppResult<Vec<TaskNavLinkRow>> {
    let targets = list_targets(db, true)?;
    let by_id: std::collections::HashMap<String, NavTargetRow> =
        targets.into_iter().map(|t| (t.id.clone(), t)).collect();
    let keys: Vec<String> = by_id.values().map(|t| t.app_key.clone()).collect();
    let running = super::super::app_discovery::running_states(&keys);
    // Agent 会话目标的"存活"判定：宿主清理掉会话后，关联就变成失效链接，
    // 前端需要如实显示"已失效"而不是继续显示"Agent"。
    let known_sessions: std::collections::HashSet<(String, String)> = db
        .with_conn(|conn| -> AppResult<Vec<(String, String)>> {
            let mut stmt = conn.prepare("SELECT source_id, external_id FROM agent_sessions")?;
            let rows =
                stmt.query_map([], |r| Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?)))?;
            rows.collect::<Result<Vec<_>, _>>().map_err(AppError::from)
        })?
        .into_iter()
        .collect();

    db.with_conn(|conn| {
        let sql = format!(
            "SELECT id, task_id, target_id, display_order, is_default, launch_behavior, created_at, window_identity, window_fallback
             FROM task_navigation_targets {} ORDER BY display_order, created_at",
            where_clause
        );
        let mut stmt = conn.prepare(&sql)?;
        #[allow(clippy::type_complexity)]
        let raw: Vec<(String, String, String, i64, i64, String, String, Option<String>, String)> = stmt
            .query_map(params, |r| {
                Ok((
                    r.get(0)?,
                    r.get(1)?,
                    r.get(2)?,
                    r.get(3)?,
                    r.get(4)?,
                    r.get(5)?,
                    r.get(6)?,
                    r.get(7)?,
                    r.get(8)?,
                ))
            })?
            .collect::<Result<Vec<_>, _>>()?;
        Ok(raw
            .into_iter()
            .filter_map(|(id, task_id, target_id, order, def, behavior, created, identity, fallback)| {
                let target = by_id.get(&target_id)?.clone();
                // 运行状态 + 配置有效性
                let state = if target.target_type == "application" {
                    effective_running_state(&target, &running).to_string()
                } else {
                    // url/file/directory/agent_session 无进程态
                    match target.target_type.as_str() {
                        "url" => "always".to_string(),
                        "file" | "directory" => {
                            if std::path::Path::new(&target.path).exists() {
                                "always".to_string()
                            } else {
                                "unavailable".to_string()
                            }
                        }
                        "agent_session" => {
                            if known_sessions.contains(&(
                                target.agent_source_id.clone(),
                                target.agent_session_id.clone(),
                            )) {
                                "agent".to_string()
                            } else {
                                "unavailable".to_string()
                            }
                        }
                        _ => "unknown".to_string(),
                    }
                };
                Some(TaskNavLinkRow {
                    id,
                    task_id,
                    target_id,
                    display_order: order,
                    is_default: def != 0,
                    launch_behavior: behavior,
                    created_at: created,
                    window_identity: identity.and_then(|s| serde_json::from_str(&s).ok()),
                    window_fallback: fallback,
                    target,
                    running_state: state,
                })
            })
            .collect())
    })
}

/// 单个任务的关联目标（带运行状态）。
pub fn task_targets(db: &Db, task_id: &str) -> AppResult<Vec<TaskNavLinkRow>> {
    link_rows(db, "WHERE task_id = ?1", &[&task_id])
}

/// 全部任务关联（任务卡片批量渲染用；任务卡只展示前几个图标）。
pub fn all_task_links(db: &Db) -> AppResult<Vec<TaskNavLinkRow>> {
    link_rows(db, "", &[])
}

// ── 导航日志 ────────────────────────────────────────────────

pub fn write_log(db: &Db, r: &super::super::NavigationResult, target_name: &str) {
    let _ = db.with_conn(|conn| {
        conn.execute(
            "INSERT INTO navigation_log (id, target_id, target_name, requested_action, actual_action, success, fallback_used, reason, verification_level, created_at)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10)",
            rusqlite::params![
                uuid::Uuid::new_v4().to_string(),
                r.target_id,
                target_name,
                r.requested_action,
                r.actual_action,
                r.success as i64,
                r.fallback_used as i64,
                r.reason.clone().unwrap_or_default(),
                r.verification_level,
                now_iso(),
            ],
        )?;
        Ok::<_, AppError>(())
    });
}

pub fn recent_logs(db: &Db, limit: i64) -> AppResult<Vec<NavLogRow>> {
    let limit = limit.clamp(1, 200);
    db.with_conn(|conn| {
        let mut stmt = conn.prepare(
            "SELECT id, target_id, target_name, requested_action, actual_action, success, fallback_used, reason, verification_level, created_at
             FROM navigation_log ORDER BY created_at DESC LIMIT ?1",
        )?;
        let rows = stmt.query_map(rusqlite::params![limit], |r| {
            Ok(NavLogRow {
                id: r.get(0)?,
                target_id: r.get(1)?,
                target_name: r.get(2)?,
                requested_action: r.get(3)?,
                actual_action: r.get(4)?,
                success: r.get::<_, i64>(5)? != 0,
                fallback_used: r.get::<_, i64>(6)? != 0,
                reason: r.get(7)?,
                verification_level: r.get(8)?,
                created_at: r.get(9)?,
            })
        })?;
        rows.collect::<Result<Vec<_>, _>>().map_err(AppError::from)
    })
}

/// 清理日志（保留最近 N 条）。
pub fn prune_logs(db: &Db, keep: i64) -> AppResult<usize> {
    db.with_conn(|conn| {
        let n = conn.execute(
            "DELETE FROM navigation_log WHERE id NOT IN
               (SELECT id FROM navigation_log ORDER BY created_at DESC LIMIT ?1)",
            rusqlite::params![keep.max(0)],
        )?;
        Ok(n)
    })
}

