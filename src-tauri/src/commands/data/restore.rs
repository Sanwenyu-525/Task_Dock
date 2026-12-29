//! 导入写库：单事务整体替换、恢复点与分块备份恢复入口。

use super::*;
#[path = "insert_rows.rs"]
mod insert_rows;
use insert_rows::insert_extended_rows;

/// 导入核心：整体替换用户数据（校验 → 单事务）。任一步失败整体回滚，原库保持不变。
pub fn import_value(db: &Db, data: &serde_json::Value) -> AppResult<()> {
    import_value_with(db, data, &ImportOptions::default())
}

pub fn import_value_with(
    db: &Db,
    data: &serde_json::Value,
    options: &ImportOptions,
) -> AppResult<()> {
    let parsed = parse_and_validate(db, data)?;
    import_parsed_with(db, parsed, options)
}

/// 用预校验结果执行单事务导入（恢复状态机在预检后复用，避免二次解析）。
pub(crate) fn import_parsed_with(
    db: &Db,
    parsed: ParsedImport,
    options: &ImportOptions,
) -> AppResult<()> {
    import_parsed_with_local_index(db, parsed, options, false, |_| Ok(()))
}

/// The local rollback restores its private sidecar in this same import transaction.
/// Portable imports invoke the no-op wrapper above and cannot supply a sidecar.
pub(crate) fn import_parsed_with_local_index(
    db: &Db,
    parsed: ParsedImport,
    options: &ImportOptions,
    authoritative_annotation_rollback: bool,
    restore_local_index: impl FnOnce(&rusqlite::Connection) -> AppResult<()>,
) -> AppResult<()> {
    if parsed.extended.active && !options.allow_extended {
        return Err(AppError::Validation(
            "该文件包含剪贴板/工作现场扩展模块与图片资产，必须通过分块备份恢复流程导入".into(),
        ));
    }
    db.with_conn(|conn| {
        conn.execute_batch("BEGIN IMMEDIATE")?;
        let t_imp = std::time::Instant::now();
        let result = (|| -> AppResult<()> {
            // Private suggestions are local-only. Preserve their history but detach live
            // project ownership before replacing any project; never rebind imported IDs.
            // A same-device rollback may restore the original links from its private sidecar.
            conn.execute("UPDATE novel_annotation_revision_responses SET owner_project_id=NULL WHERE owner_project_id IS NOT NULL", [])?;
            // 旧备份（无扩展模块）恢复时，删除任务会级联删除剪贴板任务关联、
            // 并把工作现场 task_id 置空；先保存映射，待任务写回后恢复。
            // 只恢复「备份里仍然存在」的任务关联：任务已被旧备份删除时，
            // 关联按原语义消失，不能重新指向不存在的任务（外键失败）。
            let restored_task_ids: HashSet<&str> =
                parsed.tasks.iter().map(|t| t.id.as_str()).collect();
            let preserved_clip_links: Vec<(String, String, String, String, String)> = if parsed
                .extended
                .active
            {
                Vec::new()
            } else {
                let mut stmt = conn.prepare(
                    "SELECT id, task_id, target_type, target_id, created_at FROM clipboard_task_links",
                )?;
                let rows = stmt.query_map([], |r| {
                    Ok((
                        r.get(0)?,
                        r.get(1)?,
                        r.get(2)?,
                        r.get(3)?,
                        r.get(4)?,
                    ))
                })?;
                let all = rows.collect::<Result<Vec<_>, _>>().map_err(AppError::from)?;
                all.into_iter()
                    .filter(|(_, task_id, _, _, _): &(String, String, String, String, String)| {
                        restored_task_ids.contains(task_id.as_str())
                    })
                    .collect()
            };
            let preserved_ws_links: Vec<(String, String)> = if parsed.extended.active {
                Vec::new()
            } else {
                let mut stmt = conn.prepare(
                    "SELECT id, task_id FROM workspace_snapshots WHERE task_id IS NOT NULL",
                )?;
                let rows = stmt.query_map([], |r| Ok((r.get(0)?, r.get(1)?)))?;
                let all = rows.collect::<Result<Vec<_>, _>>().map_err(AppError::from)?;
                all.into_iter()
                    .filter(|(_, task_id): &(String, String)| {
                        restored_task_ids.contains(task_id.as_str())
                    })
                    .collect()
            };

            let preserve_bindings = !parsed.extended.tables.contains_key("capability_context_task_bindings");
            if preserve_bindings {
                crate::commands::backup::device_tables::preserve_target_bindings(conn)?;
            }
            let preserve_material_imports = parsed.extended.active && !parsed.extended.tables.contains_key("novel_material_proposal_imports");
            let preserve_material_proposal_reviews = parsed.extended.active && !parsed.extended.tables.contains_key("novel_material_proposal_reviews");
            if parsed.extended.active {
                crate::commands::novel_material_proposals::prepare_proposal_restore(conn,preserve_material_imports,preserve_material_proposal_reviews)?;
            }
            // Legacy backups without the v177 section must not silently erase review history
            // belonging to projects that survive the replacement. Explicit sections are authoritative.
            let preserve_material_reviews = parsed.extended.active
                && !parsed.extended.tables.contains_key("novel_material_evidence_reviews");
            if preserve_material_reviews {
                conn.execute_batch("CREATE TEMP TABLE td_restore_previous_material_reviews AS SELECT * FROM novel_material_evidence_reviews;")?;
            }
            // A missing v178 section in a legacy backup retains surviving novel-project
            // history. It is only a pointer, not a grant; the restore epoch below
            // invalidates evidence identity even when the source bytes/revision match.
            let preserve_revision_requests = parsed.extended.active
                && !parsed.extended.tables.contains_key("novel_annotation_revision_requests");
            if preserve_revision_requests {
                conn.execute_batch("CREATE TEMP TABLE td_restore_previous_annotation_requests AS SELECT * FROM novel_annotation_revision_requests;")?;
            }
            // Legacy backups without v181 retain only application receipts whose exact
            // original project/chapter/snapshot and verified source bytes survive.
            // Explicit sections (including empty) remain authoritative.
            let preserve_revision_applies = parsed.extended.active
                && !parsed.extended.tables.contains_key("novel_annotation_revision_applies");
            if preserve_revision_applies {
                conn.execute_batch("CREATE TEMP TABLE td_restore_previous_annotation_applies AS SELECT * FROM novel_annotation_revision_applies;")?;
            }
            // Keep only this machine’s pre-restore journal, never incoming backup rows.
            if parsed.extended.active {
                conn.execute_batch("CREATE TEMP TABLE td_pending_before_restore AS SELECT q.*,p.created_at AS project_created_at FROM novel_pending_operations q JOIN workspace_projects p ON p.id=q.project_id AND p.kind='novel';")?;
            }
            // 扩展模块先按依赖逆序清除（任务级联之前），再走旧表清除顺序。
            if parsed.extended.active {
                let has_components = parsed.extended.tables.contains_key("component_sources");
                for table in crate::commands::backup::EXTENDED_TABLES.iter().rev() {
                    if *table == "novel_annotations" || *table == "novel_pending_origin" { continue; }
                    if crate::commands::backup::device_tables::keep_target_table(table, has_components) {
                        continue;
                    }
                    // 较旧 registry 没有语音表时保留本机语音包；显式空 section 会在
                    // parsed.tables 中存在，因此仍清空。registry 声明缺 section 已在预检拒绝。
                    if crate::audio::voice_packs::is_voice_table(table)
                        && !parsed.extended.tables.contains_key(table)
                    {
                        continue;
                    }
                    conn.execute(&format!("DELETE FROM {}", table), [])?;
                }
            }
            // 依赖序清除旧数据（agent_sources 例外：来源注册表 upsert 合并，不删）
            // 顺序约束：先清关联表，再清被引用表（task_navigation_targets 同时引用
            // tasks 与 navigation_targets，必须在两者之前删除）。
            for table in [
                "task_navigation_targets",
                "task_agent_links",
                "task_reminders",
                "agent_events",
                "agent_runs",
                "agent_sessions",
                "agent_instances",
                "navigation_targets",
                // v128：网址行删除后再清分区（外键 SET NULL 不会误伤其他项目数据）
                "browser_groups",
                "navigation_log",
                "notification_history",
                "recurrence_rules",
                "tasks",
                "task_categories",
            ] {
                conn.execute(&format!("DELETE FROM {}", table), [])?;
            }
            // 收集箱核心表不在扩展 registry，但属于完整业务数据；先清附件再清条目。
            if parsed.extended.active {
                for table in [
                    "quick_capture_attachments",
                    "quick_capture_draft",
                    "quick_capture_items",
                ] {
                    conn.execute(&format!("DELETE FROM {}", table), [])?;
                }
            }

            // 来源：upsert（保留库内已有、文件内未覆盖的注册项）
            for s in &parsed.sources {
                conn.execute(
                    "INSERT INTO agent_sources
                       (id, display_name, kind, enabled, verified, transport_verified, homepage, note, config,
                        adapter, icon, hidden, last_event_at, category, created_at, updated_at)
                     VALUES (?1,?2,?3,?4,?5,?6,?7,?8,?9,?10,?11,?12,?13,?14,?15,?16)
                     ON CONFLICT(id) DO UPDATE SET
                       display_name = excluded.display_name, kind = excluded.kind,
                       enabled = excluded.enabled, verified = excluded.verified,
                       transport_verified = excluded.transport_verified, homepage = excluded.homepage,
                       note = excluded.note, config = excluded.config, adapter = excluded.adapter,
                       icon = excluded.icon, hidden = excluded.hidden,
                       last_event_at = excluded.last_event_at, category = excluded.category,
                       updated_at = excluded.updated_at,
                       created_at = excluded.created_at",
                    rusqlite::params![
                        s.id, s.display_name, s.kind, s.enabled as i64, s.verified as i64,
                        s.transport_verified as i64, s.homepage, s.note, s.config,
                        s.adapter, s.icon, s.hidden as i64, s.last_event_at, s.category,
                        s.created_at, s.updated_at,
                    ],
                )?;
            }
            for i in &parsed.instances {
                conn.execute(
                    "INSERT INTO agent_instances (id, source_id, instance_key, display_name, exe_path, first_seen_at, last_seen_at, meta, origin)
                     VALUES (?1,?2,?3,?4,?5,?6,?7,?8,?9)",
                    rusqlite::params![i.id, i.source_id, i.instance_key, i.display_name, i.exe_path, i.first_seen_at, i.last_seen_at, i.meta, i.origin],
                )?;
            }
            for s in &parsed.sessions {
                conn.execute(
                    "INSERT INTO agent_sessions (id, source_id, external_id, title, status, first_seen_at, last_seen_at, last_run_id, instance_id, origin)
                     VALUES (?1,?2,?3,?4,?5,?6,?7,?8,?9,?10)",
                    rusqlite::params![s.id, s.source_id, s.external_id, s.title, s.status, s.first_seen_at, s.last_seen_at, s.last_run_id, s.instance_id, s.origin],
                )?;
            }
            for r in &parsed.runs {
                conn.execute(
                    "INSERT INTO agent_runs (id, session_id, source_id, external_run_id, task_title, status, started_at, updated_at, ended_at, pending_items, meta, instance_id, parent_run_id, last_ingest_seq, last_event_at, origin)
                     VALUES (?1,?2,?3,?4,?5,?6,?7,?8,?9,?10,?11,?12,?13,?14,?15,?16)",
                    rusqlite::params![r.id, r.session_id, r.source_id, r.external_run_id, r.task_title, r.status, r.started_at, r.updated_at, r.ended_at, r.pending_items, r.meta, r.instance_id, r.parent_run_id, r.last_ingest_seq, r.last_event_at, r.origin],
                )?;
            }
            {
                let mut stmt = conn.prepare(
                    "INSERT INTO agent_events (id, source_id, session_external_id, run_external_id, event_type, state, message, received_at, schema_version, event_id, instance_id, parent_run_id, occurred_at, transport, evidence_type, confidence, dedupe_key, ingest_seq, origin)
                     VALUES (?1,?2,?3,?4,?5,?6,?7,?8,?9,?10,?11,?12,?13,?14,?15,?16,?17,?18,?19)",
                )?;
                parsed.events.for_each_ref(|_, e| {
                    stmt.execute(rusqlite::params![e.id, e.source_id, e.session_external_id, e.run_external_id, e.event_type, e.state, e.message, e.received_at, e.schema_version as i64, e.event_id, e.instance_id, e.parent_run_id, e.occurred_at, e.transport, e.evidence_type, e.confidence, e.dedupe_key, e.ingest_seq, e.origin])
                        .map_err(|err| map_event_constraint_error(conn, err, &e.id))?;
                    Ok(())
                })?;
            }
            tracing::info!(
                phase = "insert_events",
                ms = t_imp.elapsed().as_millis(),
                "导入阶段完成"
            );
            for c in &parsed.categories {
                conn.execute(
                    "INSERT INTO task_categories (id, name, color, sort_order, created_at) VALUES (?1,?2,?3,?4,?5)",
                    rusqlite::params![c.id, c.name, c.color, c.sort_order, c.created_at],
                )?;
            }
            for r in &parsed.rules {
                conn.execute(
                    "INSERT INTO recurrence_rules (id, freq, interval, by_weekday, by_monthday, by_setpos, until, anchor, created_at) VALUES (?1,?2,?3,?4,?5,?6,?7,?8,?9)",
                    rusqlite::params![r.id, r.freq, r.interval, r.by_weekday, r.by_monthday, r.by_setpos, r.until, r.anchor, r.created_at],
                )?;
            }
            for t in &parsed.tasks {
                conn.execute(
                    "INSERT INTO tasks (id, title, description, priority, status, category, tags, due_at, remind_at, advance_minutes, recurrence_rule_id, created_at, updated_at, completed_at)
                     VALUES (?1,?2,?3,?4,?5,?6,?7,?8,?9,?10,?11,?12,?13,?14)",
                    rusqlite::params![t.id, t.title, t.description, t.priority, t.status, t.category, t.tags, t.due_at, t.remind_at, t.advance_minutes, t.recurrence_rule_id, t.created_at, t.updated_at, t.completed_at],
                )?;
            }
            for r in &parsed.reminders {
                conn.execute(
                    "INSERT INTO task_reminders (id, task_id, remind_at, occurrence, kind, fired, fired_at) VALUES (?1,?2,?3,?4,?5,?6,?7)",
                    rusqlite::params![r.id, r.task_id, r.remind_at, r.occurrence, r.kind, r.fired as i64, r.fired_at],
                )?;
            }
            for l in &parsed.links {
                conn.execute(
                    "INSERT INTO task_agent_links (id, task_id, source_id, session_external_id, run_external_id, created_at, origin) VALUES (?1,?2,?3,?4,?5,?6,?7)",
                    rusqlite::params![l.id, l.task_id, l.source_id, l.session_external_id, l.run_external_id, l.created_at, l.origin],
                )?;
            }
            {
                let mut stmt = conn.prepare(
                    "INSERT INTO notification_history (id, kind, title, body, ref_type, ref_id, occurrence, is_read, created_at, agent_origin) VALUES (?1,?2,?3,?4,?5,?6,?7,?8,?9,?10)",
                )?;
                for n in &parsed.notifications {
                    stmt.execute(rusqlite::params![n.id, n.kind, n.title, n.body, n.ref_type, n.ref_id, n.occurrence, n.is_read as i64, n.created_at, n.agent_origin])?;
                }
            }
            // v128：浏览器分区先于网址写入（navigation_targets 有真实外键）
            for g in &parsed.browser_groups {
                conn.execute(
                    "INSERT INTO browser_groups
                       (id, name, sort_order, icon_key, color_token, created_at, updated_at)
                     VALUES (?1,?2,?3,?4,?5,?6,?7)",
                    rusqlite::params![
                        g.id, g.name, g.sort_order, g.icon_key, g.color_token,
                        g.created_at, g.updated_at,
                    ],
                )?;
            }
            // v3：导航目标（用户确认过的可信启动配置）→ 必须在任务关联之前写入
            for t in &parsed.nav_targets {
                conn.execute(
                    "INSERT INTO navigation_targets
                       (id, display_name, target_type, app_key, exe_path, launch_args, working_dir,
                        app_user_model_id, url, path, agent_source_id, agent_session_id,
                        window_title_hint, icon, category, favorite, hidden, last_used_at,
                        use_count, created_at, updated_at, browser_target_id, browser_group_id,
                        browser_sort_order)
                     VALUES (?1,?2,?3,?4,?5,?6,?7,?8,?9,?10,?11,?12,?13,?14,?15,?16,?17,?18,?19,?20,?21,?22,?23,?24)",
                    rusqlite::params![
                        t.id, t.display_name, t.target_type, t.app_key, t.exe_path, t.launch_args,
                        t.working_dir, t.app_user_model_id, t.url, t.path, t.agent_source_id,
                        t.agent_session_id, t.window_title_hint, t.icon, t.category,
                        t.favorite as i64, t.hidden as i64, t.last_used_at, t.use_count,
                        t.created_at, t.updated_at, t.browser_target_id, t.browser_group_id,
                        t.browser_sort_order,
                    ],
                )?;
            }
            // v3：任务 ↔ 目标关联（工作区配置本体，导入后必须与导出前一致）
            for l in &parsed.task_nav_targets {
                conn.execute(
                    "INSERT INTO task_navigation_targets
                       (id, task_id, target_id, display_order, is_default, launch_behavior, created_at, window_identity, window_fallback)
                     VALUES (?1,?2,?3,?4,?5,?6,?7,?8,?9)",
                    rusqlite::params![
                        l.id, l.task_id, l.target_id, l.display_order, l.is_default as i64,
                        l.launch_behavior, l.created_at, l.window_identity, l.window_fallback,
                    ],
                )?;
            }
            // v3：导航流水（诊断数据，整体替换，不参与引用完整性）
            for l in &parsed.nav_logs {
                conn.execute(
                    "INSERT INTO navigation_log
                       (id, target_id, target_name, requested_action, actual_action, success,
                        fallback_used, reason, verification_level, created_at)
                     VALUES (?1,?2,?3,?4,?5,?6,?7,?8,?9,?10)",
                    rusqlite::params![
                        l.id, l.target_id, l.target_name, l.requested_action, l.actual_action,
                        l.success as i64, l.fallback_used as i64, l.reason,
                        l.verification_level, l.created_at,
                    ],
                )?;
            }
            // 设置：已知键校验后写入（同一事务）；http_token 属本机安全项，不导入
            let now = now_iso();
            for (k, v) in &parsed.settings {
                if k == "http_token"
                    || crate::commands::backup::EXCLUDED_SETTINGS.contains(&k.as_str())
                {
                    continue;
                }
                if crate::commands::backup::LOCAL_PRIVACY_SETTINGS.contains(&k.as_str()) {
                    // 剪贴板记录开关是本机隐私偏好，不随数据导入/恢复变更。
                    // 备份里存的是「备份那一刻」的值：用户后来关闭或暂停了记录，
                    // 恢复一份旧备份若把它写回去，等于在用户不知情时重新打开
                    // 剪贴板采集。缺省即开启的语义在这里尤其危险，必须保留本机当前值。
                    continue;
                }
                if crate::commands::settings::validate_setting(k, v).is_err() {
                    continue; // 未知键（跨版本）跳过
                }
                conn.execute(
                    "INSERT INTO application_settings (key, value, updated_at) VALUES (?1, ?2, ?3)
                     ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at",
                    rusqlite::params![k, serde_json::to_string(v)?, now],
                )?;
            }
            // 收集箱核心表：必须在扩展表（尤其 capture_shelf_deliveries）之前恢复。
            if parsed.extended.active {
                for table in [
                    "quick_capture_items",
                    "quick_capture_draft",
                    "quick_capture_attachments",
                ] {
                    if let Some(rows) = parsed.quick_capture_tables.get(table) {
                        insert_extended_rows(conn, table, rows)?;
                    }
                }
            }
            // v6：扩展模块（依赖顺序由 backup::EXTENDED_TABLES 保证）
            if parsed.extended.active {
                for table in crate::commands::backup::EXTENDED_TABLES {
                    if *table == "novel_annotations" { continue; }
                    if crate::commands::backup::is_local_transient_table(table) {
                        continue;
                    }
                    if let Some(rows) = parsed.extended.tables.get(table) {
                        insert_extended_rows(conn, table, rows)?;
                    }
                }
            } else {
                for (id, task_id, target_type, target_id, created_at) in &preserved_clip_links {
                    conn.execute(
                        "INSERT OR IGNORE INTO clipboard_task_links
                           (id, task_id, target_type, target_id, created_at)
                         VALUES (?1,?2,?3,?4,?5)",
                        rusqlite::params![id, task_id, target_type, target_id, created_at],
                    )?;
                }
                for (snapshot_id, task_id) in &preserved_ws_links {
                    conn.execute(
                        "UPDATE workspace_snapshots SET task_id = ?1 WHERE id = ?2 AND task_id IS NULL",
                        rusqlite::params![task_id, snapshot_id],
                    )?;
                }
            }
            if preserve_bindings {
                crate::commands::backup::device_tables::restore_target_bindings(conn)?;
            }
            if parsed.extended.active {
                let annotation_snapshot = parsed.extended.tables.get("novel_annotations").map(Vec::as_slice);
                if authoritative_annotation_rollback {
                    crate::mobile_sync::sync::restore_annotations_rollback(conn, annotation_snapshot)?;
                } else {
                    crate::mobile_sync::sync::restore_annotations(conn, annotation_snapshot)?;
                }
            }
            if preserve_material_reviews {
                conn.execute_batch("INSERT INTO novel_material_evidence_reviews SELECT r.* FROM temp.td_restore_previous_material_reviews r
                    JOIN workspace_projects p ON p.id=r.project_id AND p.kind='novel';
                    DROP TABLE temp.td_restore_previous_material_reviews;")?;
            }
            if preserve_revision_requests {
                conn.execute_batch("INSERT INTO novel_annotation_revision_requests SELECT r.* FROM temp.td_restore_previous_annotation_requests r
                    JOIN workspace_projects p ON p.id=r.project_id AND p.kind='novel';
                    DROP TABLE temp.td_restore_previous_annotation_requests;")?;
            }
            if preserve_revision_applies {
                // A matching ID/hash column alone is not proof: verify the actual
                // restored snapshot bytes, streaming one snapshot at a time.
                let mut stmt = conn.prepare("SELECT a.operation_id,a.chapter_sha256_before,r.content
                    FROM temp.td_restore_previous_annotation_applies a
                    JOIN workspace_projects p ON p.id=a.project_id AND p.kind='novel'
                    JOIN novel_chapters c ON c.id=a.chapter_id AND c.project_id=a.project_id
                    JOIN novel_manuscript_revisions r ON r.id=a.pre_snapshot_id AND r.project_id=a.project_id
                      AND r.chapter_id=a.chapter_id AND r.content_sha256=a.chapter_sha256_before")?;
                let mut rows = stmt.query([])?;
                while let Some(row) = rows.next()? {
                    let operation: String = row.get(0)?;
                    let expected: String = row.get(1)?;
                    let content: String = row.get(2)?;
                    if crate::commands::novel_revisions::content_hash(&content) == expected {
                        conn.execute("INSERT INTO novel_annotation_revision_applies SELECT *
                            FROM temp.td_restore_previous_annotation_applies WHERE operation_id=?1", [operation])?;
                    }
                }
                drop(rows);
                drop(stmt);
                conn.execute_batch("DROP TABLE temp.td_restore_previous_annotation_applies;")?;
            }
            if parsed.extended.active {
                crate::commands::novel_material_proposals::finish_proposal_restore(conn,preserve_material_imports,preserve_material_proposal_reviews)?;
            }
            if parsed.extended.active {
                conn.execute_batch("INSERT INTO novel_pending_operations(project_id,target_kind,target_id,parent_id,action,request_id,generation,digest,input,state,created_at,confirmed_at,retained_at)
                    SELECT q.project_id,q.target_kind,q.target_id,q.parent_id,q.action,q.request_id,q.generation,q.digest,q.input,q.state,q.created_at,q.confirmed_at,q.retained_at
                    FROM temp.td_pending_before_restore q JOIN workspace_projects p ON p.id=q.project_id AND p.kind='novel' AND p.created_at=q.project_created_at;
                    DROP TABLE temp.td_pending_before_restore;")?;
            }
            // Invalidate all outstanding novel review previews in the same transaction
            // as the replacement, even if the restored original is byte-identical.
            // Rollback imports rotate it too; a failed transaction leaves the prior epoch.
            conn.execute(
                "INSERT INTO application_settings (key, value, updated_at) VALUES (?1, ?2, ?3)
                 ON CONFLICT(key) DO UPDATE SET value=excluded.value, updated_at=excluded.updated_at",
                rusqlite::params![
                    crate::commands::backup::NOVEL_PREVIEW_EPOCH_KEY,
                    serde_json::to_string(&uuid::Uuid::new_v4().to_string())?,
                    now,
                ],
            )?;
            // 旧式 JSON 也不能让已发放的一次性授权跨过恢复边界。
            conn.execute_batch("DELETE FROM external_mcp_confirmations; DELETE FROM capability_skill_scan_runs;")?;
            if let Some(marker) = &options.commit_marker {
                conn.execute(
                    "INSERT INTO application_settings (key, value, updated_at) VALUES (?1, ?2, ?3)
                     ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at",
                    rusqlite::params![
                        crate::commands::backup::RESTORE_COMMIT_KEY,
                        serde_json::to_string(marker)?,
                        now
                    ],
                )?;
            }
            // v12：旧备份没有 origin/category 列时全部按 real 读入，
            // 这里用与迁移相同的保守规则补齐（只标记可证明的测试数据）。
            crate::db::backfill_origin_labels(conn)?;
            // A local rollback must restore its private drafts/index before this
            // business replacement becomes durable. A sidecar failure rolls back
            // the replacement, the preview epoch and all local rows together.
            restore_local_index(conn)?;
            tracing::info!(
                phase = "other_inserts_backfill",
                ms = t_imp.elapsed().as_millis(),
                "导入阶段完成"
            );
            // 最后一道闸门：SQLite 自己再查一遍外键（不信任上面的手写校验，
            // 也覆盖「手写校验没预料到的新引用」）。有任何残留 → 整体回滚。
            let violations: i64 = conn.query_row(
                "SELECT COUNT(*) FROM pragma_foreign_key_check",
                [],
                |r| r.get(0),
            )?;
            tracing::info!(
                phase = "fk_check",
                ms = t_imp.elapsed().as_millis(),
                "导入阶段完成"
            );
            if violations > 0 {
                return Err(AppError::Validation(format!(
                    "导入后存在 {} 处外键引用不一致，已整体回滚（原数据未改动）",
                    violations
                )));
            }
            // v123：quick_capture_items.ingest_seq 随备份行一起恢复，但本机单调计数器
            // capture_ingest_counter 不进入 bundle。导入后必须把计数器抬到恢复数据最大
            // 序号之上，否则下一次插入会撞 ingest_seq 唯一索引，收集箱将不可写。
            // 旧 bundle 没有 ingest_seq 列时触发器已逐行分配，此语句是幂等兜底。
            let has_counter: i64 = conn.query_row(
                "SELECT COUNT(*) FROM sqlite_master \
                 WHERE type = 'table' AND name = 'capture_ingest_counter'",
                [],
                |r| r.get(0),
            )?;
            if has_counter > 0 {
                conn.execute(
                    "INSERT INTO capture_ingest_counter (id, next_seq)
                     VALUES (1, (SELECT COALESCE(MAX(ingest_seq), 0) + 1 FROM quick_capture_items))
                     ON CONFLICT(id) DO UPDATE SET next_seq = MAX(next_seq, excluded.next_seq)",
                    [],
                )?;
            }
            Ok(())
        })();
        match result {
            Ok(()) => {
                let t_commit = std::time::Instant::now();
                conn.execute_batch("COMMIT")?;
                tracing::info!(
                    phase = "commit",
                    ms = t_commit.elapsed().as_millis(),
                    "导入阶段完成"
                );
                Ok::<_, AppError>(())
            }
            Err(e) => {
                let _ = conn.execute_batch("ROLLBACK");
                Err(e)
            }
        }
    })?;
    // 恢复后立即抬高受理序号：备份里的水位可能高于本进程已分配值，
    // 否则恢复后收到的首个新事件会被错误判定为迟到（只能入流水、不改状态）。
    crate::agents::bump_ingest_seq(db.max_ingest_seq()?);
    Ok(())
}

pub(super) fn import_data_inner(
    app: &tauri::AppHandle,
    db: &Db,
    path: &str,
    allow_partial: bool,
    passphrase: Option<&str>,
    recovery: Option<&str>,
) -> AppResult<crate::commands::restore::RestoreOutcome> {
    let data_dir = app_data(app)?;
    let source = Path::new(path);
    if crate::commands::backup::is_bundle(source)? {
        let outcome = crate::commands::restore::restore_bundle(
            &data_dir,
            db,
            source,
            &crate::commands::restore::RestoreOptions {
                allow_partial,
                clipboard_secret: passphrase.map(|s| s.to_string()),
                clipboard_recovery: recovery.map(|s| s.to_string()),
                ..Default::default()
            },
        )?;
        tracing::info!(
            "分块备份恢复完成: session={} kind={} partial={} assets={} archives={}",
            outcome.session_id,
            outcome.backup_kind,
            outcome.partial,
            outcome.assets,
            outcome.archives
        );
        // 用户表已被整体替换：丢弃专注模块的进程内缓存（偏好/轮次/活跃会话），
        // 否则旧值会写回新库，界面也可能显示新库中已不存在的会话。
        crate::focus::reset_runtime();
        // 恢复包含用户配置时通知各窗口立即重读（pending 标记保证重启后仍生效）。
        if outcome.config.is_some() {
            let _ = app.emit(crate::user_preferences::EVENT_RESTORED, ());
            // 快捷键注册状态可能已变化，设置页据此重新拉取快照。
            let _ = app.emit(crate::hotkeys::EVENT_CHANGED, ());
        }
        return Ok(outcome);
    }
    let raw = std::fs::read_to_string(source)?;
    let data: serde_json::Value = serde_json::from_str(&raw)
        .map_err(|e| AppError::Validation(format!("导出文件不是合法 JSON: {}", e)))?;
    let outcome = crate::commands::restore::restore_legacy_json(&data_dir, db, source, &data)?;
    crate::focus::reset_runtime();
    tracing::info!("数据导入完成: {}（{}）", path, outcome.message);
    Ok(outcome)
}

/// 分块备份恢复：校验 → 完整恢复点 → 单事务替换 → 资产/归档提交；
/// 任一步失败自动回滚到恢复前状态（见 `restore` 模块的状态机）。
#[cfg(test)]
pub(super) fn import_bundle_from(data_dir: &Path, db: &Db, source: &Path) -> AppResult<()> {
    crate::commands::restore::restore_bundle(
        data_dir,
        db,
        source,
        &crate::commands::restore::RestoreOptions::default(),
    )?;
    Ok(())
}
