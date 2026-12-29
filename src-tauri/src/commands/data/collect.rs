//! 数据导出：单只读事务全量收集、字段查询与原子写盘。

use super::*;
pub(super) fn collect(db: &Db) -> AppResult<serde_json::Value> {
    // 只占用读连接池：WAL 下读写互不阻塞，备份不会长时间持锁拖慢主路径。
    db.with_read(|conn| {
        let tx = conn.unchecked_transaction()?;
        let tasks: Vec<TaskRow> = query_rows(&tx,
            "SELECT id, title, description, priority, status, category, tags, due_at, remind_at, advance_minutes, recurrence_rule_id, created_at, updated_at, completed_at FROM tasks",
            |r| Ok(TaskRow {
                id: r.get(0)?, title: r.get(1)?, description: r.get(2)?, priority: r.get(3)?,
                status: r.get(4)?, category: r.get(5)?, tags: r.get(6)?, due_at: r.get(7)?,
                remind_at: r.get(8)?, advance_minutes: r.get(9)?, recurrence_rule_id: r.get(10)?,
                created_at: r.get(11)?, updated_at: r.get(12)?, completed_at: r.get(13)?,
            }))?;
        let rules: Vec<RuleRow> = query_rows(&tx,
            "SELECT id, freq, interval, by_weekday, by_monthday, by_setpos, until, anchor, created_at FROM recurrence_rules",
            |r| Ok(RuleRow {
                id: r.get(0)?, freq: r.get(1)?, interval: r.get(2)?, by_weekday: r.get(3)?,
                by_monthday: r.get(4)?, by_setpos: r.get(5)?, until: r.get(6)?, anchor: r.get(7)?, created_at: r.get(8)?,
            }))?;
        let reminders: Vec<ReminderRow> = query_rows(&tx,
            "SELECT id, task_id, remind_at, occurrence, kind, fired, fired_at FROM task_reminders",
            |r| Ok(ReminderRow {
                id: r.get(0)?, task_id: r.get(1)?, remind_at: r.get(2)?, occurrence: r.get(3)?,
                kind: r.get(4)?, fired: r.get::<_, i64>(5)? != 0, fired_at: r.get(6)?,
            }))?;
        let links: Vec<LinkRow> = query_rows(&tx,
            "SELECT id, task_id, source_id, session_external_id, run_external_id, created_at, origin FROM task_agent_links",
            |r| Ok(LinkRow {
                id: r.get(0)?, task_id: r.get(1)?, source_id: r.get(2)?, session_external_id: r.get(3)?,
                run_external_id: r.get(4)?, created_at: r.get(5)?, origin: r.get(6)?,
            }))?;
        let categories: Vec<CategoryRow> = query_rows(&tx,
            "SELECT id, name, color, sort_order, created_at FROM task_categories",
            |r| Ok(CategoryRow {
                id: r.get(0)?, name: r.get(1)?, color: r.get(2)?, sort_order: r.get(3)?, created_at: r.get(4)?,
            }))?;
        let sources: Vec<SourceRow> = query_rows(&tx,
            "SELECT id, display_name, kind, enabled, verified, transport_verified, homepage, note, config, adapter, icon, hidden, last_event_at, category, created_at, updated_at FROM agent_sources",
            |r| Ok(SourceRow {
                id: r.get(0)?, display_name: r.get(1)?, kind: r.get(2)?, enabled: r.get::<_, i64>(3)? != 0,
                verified: r.get::<_, i64>(4)? != 0, transport_verified: r.get::<_, i64>(5)? != 0,
                homepage: r.get(6)?, note: r.get(7)?, config: r.get(8)?, adapter: r.get(9)?,
                icon: r.get(10)?, hidden: r.get::<_, i64>(11)? != 0, last_event_at: r.get(12)?,
                category: r.get(13)?, created_at: r.get(14)?, updated_at: r.get(15)?,
            }))?;
        let instances: Vec<InstanceRow> = query_rows(&tx,
            "SELECT id, source_id, instance_key, display_name, exe_path, first_seen_at, last_seen_at, meta, origin FROM agent_instances",
            |r| Ok(InstanceRow {
                id: r.get(0)?, source_id: r.get(1)?, instance_key: r.get(2)?, display_name: r.get(3)?,
                exe_path: r.get(4)?, first_seen_at: r.get(5)?, last_seen_at: r.get(6)?, meta: r.get(7)?,
                origin: r.get(8)?,
            }))?;
        let sessions: Vec<SessionRow> = query_rows(&tx,
            "SELECT id, source_id, external_id, title, status, first_seen_at, last_seen_at, last_run_id, instance_id, origin FROM agent_sessions",
            |r| Ok(SessionRow {
                id: r.get(0)?, source_id: r.get(1)?, external_id: r.get(2)?, title: r.get(3)?,
                status: r.get(4)?, first_seen_at: r.get(5)?, last_seen_at: r.get(6)?,
                last_run_id: r.get(7)?, instance_id: r.get(8)?, origin: r.get(9)?,
            }))?;
        let runs: Vec<RunRow> = query_rows(&tx,
            "SELECT id, session_id, source_id, external_run_id, task_title, status, started_at, updated_at, ended_at, pending_items, meta, instance_id, parent_run_id, last_ingest_seq, last_event_at, origin FROM agent_runs",
            |r| Ok(RunRow {
                id: r.get(0)?, session_id: r.get(1)?, source_id: r.get(2)?, external_run_id: r.get(3)?,
                task_title: r.get(4)?, status: r.get(5)?, started_at: r.get(6)?, updated_at: r.get(7)?,
                ended_at: r.get(8)?, pending_items: r.get(9)?, meta: r.get(10)?,
                instance_id: r.get(11)?, parent_run_id: r.get(12)?,
                last_ingest_seq: r.get(13)?, last_event_at: r.get(14)?, origin: r.get(15)?,
            }))?;
        let events: Vec<EventRow> = query_rows_with(&tx,
            "SELECT id, source_id, session_external_id, run_external_id, event_type, state, message, received_at, schema_version, event_id, instance_id, parent_run_id, occurred_at, transport, evidence_type, confidence, dedupe_key, ingest_seq, origin
             FROM agent_events ORDER BY received_at DESC, id DESC LIMIT ?1",
            rusqlite::params![EVENT_EXPORT_LIMIT],
            |r| Ok(EventRow {
                id: r.get(0)?, source_id: r.get(1)?, session_external_id: r.get(2)?,
                run_external_id: r.get(3)?, event_type: r.get(4)?, state: r.get(5)?,
                message: r.get(6)?, received_at: r.get(7)?, schema_version: r.get::<_, i64>(8)? as u32,
                event_id: r.get(9)?, instance_id: r.get(10)?, parent_run_id: r.get(11)?,
                occurred_at: r.get(12)?, transport: r.get(13)?, evidence_type: r.get(14)?,
                confidence: r.get(15)?, dedupe_key: r.get(16)?, ingest_seq: r.get(17)?,
                origin: r.get(18)?,
            }))?;
        let notifications: Vec<NotificationRowData> = query_rows(&tx,
            "SELECT id, kind, title, body, ref_type, ref_id, occurrence, is_read, created_at, agent_origin FROM notification_history ORDER BY created_at DESC, id DESC LIMIT 500",
            |r| Ok(NotificationRowData {
                id: r.get(0)?, kind: r.get(1)?, title: r.get(2)?, body: r.get(3)?,
                ref_type: r.get(4)?, ref_id: r.get(5)?, occurrence: r.get(6)?,
                is_read: r.get::<_, i64>(7)? != 0, created_at: r.get(8)?,
                agent_origin: r.get(9)?,
            }))?;
        // v3：导航目标（用户确认过的可信启动配置）
        // v128：浏览器分区归属与排序位次必须随导出保留（None = 未分组）。
        let nav_targets: Vec<NavTargetRowData> = query_rows(&tx,
            "SELECT id, display_name, target_type, app_key, exe_path, launch_args, working_dir,
                    app_user_model_id, url, path, agent_source_id, agent_session_id,
                    window_title_hint, icon, category, favorite, hidden, last_used_at,
                    use_count, created_at, updated_at, browser_target_id, browser_group_id,
                    browser_sort_order
             FROM navigation_targets",
            |r| Ok(NavTargetRowData {
                id: r.get(0)?, display_name: r.get(1)?, target_type: r.get(2)?, app_key: r.get(3)?,
                exe_path: r.get(4)?, launch_args: r.get(5)?, working_dir: r.get(6)?,
                app_user_model_id: r.get(7)?, url: r.get(8)?, path: r.get(9)?,
                agent_source_id: r.get(10)?, agent_session_id: r.get(11)?,
                window_title_hint: r.get(12)?, icon: r.get(13)?, category: r.get(14)?,
                favorite: r.get::<_, i64>(15)? != 0, hidden: r.get::<_, i64>(16)? != 0,
                last_used_at: r.get(17)?, use_count: r.get(18)?,
                created_at: r.get(19)?, updated_at: r.get(20)?,
                browser_target_id: r.get(21)?,
                browser_group_id: r.get(22)?,
                browser_sort_order: r.get::<_, i64>(23)?,
            }))?;
        // v128：浏览器分区（非扩展表；导出时与网址一起，恢复顺序在其后）
        let browser_groups: Vec<BrowserGroupRowData> = query_rows(&tx,
            "SELECT id, name, sort_order, icon_key, color_token, created_at, updated_at
             FROM browser_groups ORDER BY sort_order, created_at",
            |r| Ok(BrowserGroupRowData {
                id: r.get(0)?, name: r.get(1)?, sort_order: r.get(2)?,
                icon_key: r.get(3)?, color_token: r.get(4)?,
                created_at: r.get(5)?, updated_at: r.get(6)?,
            }))?;
        // v3：任务 ↔ 导航目标关联（工作区配置本体）
        let task_nav_targets: Vec<TaskNavTargetRowData> = query_rows(&tx,
            "SELECT id, task_id, target_id, display_order, is_default, launch_behavior, created_at, window_identity, window_fallback
             FROM task_navigation_targets",
            |r| Ok(TaskNavTargetRowData {
                id: r.get(0)?, task_id: r.get(1)?, target_id: r.get(2)?,
                display_order: r.get(3)?, is_default: r.get::<_, i64>(4)? != 0,
                launch_behavior: r.get(5)?, created_at: r.get(6)?, window_identity: r.get(7)?, window_fallback: r.get(8)?,
            }))?;
        // v3：导航流水（诊断用，按时间截断，避免备份文件无限膨胀）
        let nav_logs: Vec<NavLogRowData> = query_rows_with(&tx,
            "SELECT id, target_id, target_name, requested_action, actual_action, success,
                    fallback_used, reason, verification_level, created_at
             FROM navigation_log ORDER BY created_at DESC, id DESC LIMIT ?1",
            rusqlite::params![NAV_LOG_EXPORT_LIMIT],
            |r| Ok(NavLogRowData {
                id: r.get(0)?, target_id: r.get(1)?, target_name: r.get(2)?,
                requested_action: r.get(3)?, actual_action: r.get(4)?,
                success: r.get::<_, i64>(5)? != 0, fallback_used: r.get::<_, i64>(6)? != 0,
                reason: r.get(7)?, verification_level: r.get(8)?, created_at: r.get(9)?,
            }))?;
        // http_token 属于本机安全项，不随导出文件流转
        let mut settings = serde_json::Map::new();
        {
            let mut stmt = tx.prepare(
                "SELECT key, value FROM application_settings
                 WHERE key NOT IN ('http_token', 'tts_voice_pack_enabled', 'tts_voice_pack_id', 'tts_voice_route')",
            )?;
            let rows = stmt.query_map([], |r| Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?)))?;
            for row in rows {
                let (k, v) = row?;
                if crate::commands::backup::EXCLUDED_SETTINGS.contains(&k.as_str()) {
                    continue;
                }
                settings.insert(k, serde_json::from_str(&v).unwrap_or(serde_json::Value::Null));
            }
        }
        tx.commit()?;
        Ok(serde_json::json!({
            "app": "task-dock",
            "version": EXPORT_VERSION,
            "exported_at": now_iso(),
            "tasks": tasks,
            "recurrence_rules": rules,
            "task_reminders": reminders,
            "task_agent_links": links,
            "task_categories": categories,
            "agent_sources": sources,
            "agent_instances": instances,
            "agent_sessions": sessions,
            "agent_runs": runs,
            "agent_events": events,
            "notification_history": notifications,
            "navigation_targets": nav_targets,
            "browser_groups": browser_groups,
            "task_navigation_targets": task_nav_targets,
            "navigation_log": nav_logs,
            "settings": serde_json::Value::Object(settings),
        }))
    })
}

pub(super) fn query_rows<T>(
    conn: &rusqlite::Connection,
    sql: &str,
    map: impl Fn(&rusqlite::Row<'_>) -> rusqlite::Result<T>,
) -> AppResult<Vec<T>> {
    query_rows_with(conn, sql, [], map)
}

/// 带绑定参数的查询（导航流水按 LIMIT 截断时使用）。
pub(super) fn query_rows_with<T, P: rusqlite::Params>(
    conn: &rusqlite::Connection,
    sql: &str,
    params: P,
    map: impl Fn(&rusqlite::Row<'_>) -> rusqlite::Result<T>,
) -> AppResult<Vec<T>> {
    let mut stmt = conn.prepare(sql)?;
    let rows = stmt.query_map(params, map)?;
    rows.collect::<Result<Vec<_>, _>>().map_err(AppError::from)
}

/// 原子写入：临时文件 + rename。
/// 既有目标先轮换、替换失败再恢复——写入中断绝不破坏上一份有效文件。
pub(super) fn write_json_atomic(path: &Path, content: &str) -> AppResult<()> {
    let tmp = path.with_extension("taskdock-tmp");
    std::fs::write(&tmp, content)?;
    crate::commands::backup::commit_file(&tmp, path)
}
