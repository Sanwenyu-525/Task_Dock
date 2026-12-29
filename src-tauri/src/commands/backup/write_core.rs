//! 通用表/事件/通知/导航日志的分块写出与 SQL 选择。

use super::*;

pub fn count(conn: &Connection, table: &str) -> AppResult<i64> {
    conn.query_row(&format!("SELECT COUNT(*) FROM {}", table), [], |r| r.get(0))
        .map_err(AppError::from)
}

pub fn table_counts(conn: &Connection) -> AppResult<BTreeMap<String, i64>> {
    let mut out = BTreeMap::new();
    for rule in BACKUP_TABLES {
        out.insert(rule.table.to_string(), count(conn, rule.table)?);
    }
    Ok(out)
}

/// SQLite 值 → JSON。BLOB 使用带标记的 Base64 对象，读取时无损还原。
pub fn value_to_json(value: ValueRef<'_>) -> serde_json::Value {
    match value {
        ValueRef::Null => serde_json::Value::Null,
        ValueRef::Integer(i) => serde_json::Value::from(i),
        ValueRef::Real(f) => serde_json::Value::from(f),
        ValueRef::Text(t) => serde_json::Value::String(String::from_utf8_lossy(t).into_owned()),
        ValueRef::Blob(b) => serde_json::json!({
            "$blob_b64": base64::engine::general_purpose::STANDARD.encode(b)
        }),
    }
}

pub fn quick_item_sql() -> String {
    format!(
        "SELECT id FROM clipboard_items WHERE favorite = 1 OR pinned = 1 OR id IN (SELECT id FROM clipboard_items ORDER BY last_seen_at DESC, id DESC LIMIT {})",
        QUICK_CLIPBOARD_ITEM_LIMIT
    )
}

pub fn generic_sql(table: &str, kind: BackupKind) -> AppResult<String> {
    if table == "capability_context_task_bindings" {
        return Ok(device_tables::binding_export_sql());
    }
    if kind.is_full() {
        return Ok(format!("SELECT * FROM {} ORDER BY rowid", table));
    }
    let items = quick_item_sql();
    let sql = match table {
        "clipboard_items" => format!(
            "SELECT * FROM clipboard_items WHERE favorite = 1 OR pinned = 1 OR id IN (SELECT id FROM clipboard_items ORDER BY last_seen_at DESC, id DESC LIMIT {}) ORDER BY rowid",
            QUICK_CLIPBOARD_ITEM_LIMIT
        ),
        "clipboard_assets" => format!(
            "SELECT * FROM clipboard_assets WHERE item_id IN ({}) ORDER BY rowid",
            items
        ),
        "clipboard_group_items" => format!(
            "SELECT * FROM clipboard_group_items WHERE item_id IN ({}) ORDER BY rowid",
            items
        ),
        "clipboard_task_links" => format!(
            "SELECT * FROM clipboard_task_links WHERE (target_type = 'group' AND target_id IN (SELECT id FROM clipboard_groups)) OR (target_type = 'item' AND target_id IN ({})) ORDER BY rowid",
            items
        ),
        "clipboard_item_project_links" => format!(
            "SELECT * FROM clipboard_item_project_links WHERE item_id IN ({}) ORDER BY rowid",
            items
        ),
        "clipboard_group_project_links" => {
            "SELECT * FROM clipboard_group_project_links WHERE group_id IN (SELECT id FROM clipboard_groups) ORDER BY rowid".to_string()
        }
        "clipboard_paste_jobs" => format!(
            "SELECT * FROM clipboard_paste_jobs WHERE id IN (SELECT id FROM clipboard_paste_jobs ORDER BY started_at DESC, id DESC LIMIT {}) ORDER BY rowid",
            QUICK_CLIPBOARD_PASTE_LIMIT
        ),
        "clipboard_paste_items" => format!(
            "SELECT * FROM clipboard_paste_items WHERE job_id IN (SELECT id FROM clipboard_paste_jobs ORDER BY started_at DESC, id DESC LIMIT {}) ORDER BY rowid",
            QUICK_CLIPBOARD_PASTE_LIMIT
        ),
        // 运行历史：快速备份保留最近 20 次运行（回执按运行子集过滤，保证引用完整）
        "workflow_runs" => format!(
            "SELECT * FROM workflow_runs WHERE id IN (SELECT id FROM workflow_runs ORDER BY started_at DESC, rowid DESC LIMIT {}) ORDER BY rowid",
            QUICK_WORKFLOW_RUN_LIMIT
        ),
        "workflow_run_steps" => format!(
            "SELECT * FROM workflow_run_steps WHERE run_id IN (SELECT id FROM workflow_runs ORDER BY started_at DESC, rowid DESC LIMIT {}) ORDER BY rowid",
            QUICK_WORKFLOW_RUN_LIMIT
        ),
        "clipboard_snapshot_links" => format!(
            "SELECT * FROM clipboard_snapshot_links WHERE (target_type = 'group' AND target_id IN (SELECT id FROM clipboard_groups)) OR (target_type = 'item' AND target_id IN ({})) ORDER BY rowid",
            items
        ),
        "external_mcp_calls"
        | "agent_activity_logs"
        | "agent_sync_events"
        | "agent_context_access_logs"
        | "agent_request_cache"
        | "collab_audit"
        | "collab_ai_jobs" => format!(
            "SELECT * FROM {table} ORDER BY created_at DESC, rowid DESC LIMIT {QUICK_EXTENDED_LOG_LIMIT}"
        ),
        "capability_recipe_runs" => format!(
            "SELECT * FROM {table} ORDER BY started_at DESC, rowid DESC LIMIT {QUICK_EXTENDED_LOG_LIMIT}"
        ),
        other if table_rule(other).is_some_and(|rule| rule.quick_policy == "all") => {
            format!("SELECT * FROM {other} ORDER BY rowid")
        }
        // 声明了 recent 策略的扩展表：快速备份只保留最近若干行，避免整表进包。
        other if table_rule(other).is_some_and(|rule| rule.quick_policy == "recent") => {
            format!(
                "SELECT * FROM {other} ORDER BY rowid DESC LIMIT {QUICK_EXTENDED_LOG_LIMIT}"
            )
        }
        other => {
            return Err(AppError::Validation(format!(
                "扩展表缺少备份策略: {}",
                other
            )))
        }
    };
    Ok(sql)
}

/// 流式写通用表；返回导出行数。
pub fn write_generic_table(
    writer: &mut BundleWriter,
    conn: &Connection,
    table: &str,
    kind: BackupKind,
) -> AppResult<usize> {
    let sql = generic_sql(table, kind)?;
    let mut stmt = conn.prepare(&sql)?;
    let names: Vec<String> = stmt.column_names().iter().map(|s| s.to_string()).collect();
    let rows = stmt.query_map([], |row| {
        let mut fields = serde_json::Map::with_capacity(names.len());
        for (index, name) in names.iter().enumerate() {
            fields.insert(name.clone(), value_to_json(row.get_ref(index)?));
        }
        device_tables::detach_device_fields(table, &mut fields);
        Ok(serde_json::Value::Object(fields))
    })?;
    let total = write_rows(writer, table, rows.map(|row| row.map_err(AppError::from)), CHUNK_ROWS)?;
    if total == 0 {
        writer.line(&Section {
            record: "section",
            table,
            rows: &[] as &[serde_json::Value],
        })?;
    }
    Ok(total)
}

// Count bytes emitted by the same compact JSON serializer as BundleWriter::line.
// Stop counting at the single-row limit without allocating an oversized string.
struct SectionRowBytes {
    len: usize,
    limit: usize,
    exceeded: bool,
}

impl Write for SectionRowBytes {
    fn write(&mut self, bytes: &[u8]) -> std::io::Result<usize> {
        let next = self.len.saturating_add(bytes.len());
        if next > self.limit {
            self.exceeded = true;
            return Err(std::io::Error::other("backup section row exceeds byte budget"));
        }
        self.len = next;
        Ok(bytes.len())
    }

    fn flush(&mut self) -> std::io::Result<()> {
        Ok(())
    }
}

fn section_row_bytes<T: Serialize>(table: &str, row: &T, limit: usize) -> AppResult<usize> {
    let mut counter = SectionRowBytes { len: 0, limit, exceeded: false };
    let result = serde_json::to_writer(&mut counter, row);
    if counter.exceeded {
        return Err(AppError::Validation(format!(
            "备份表 {} 的单条记录超过 {} 字节行上限（含 JSON 转义及记录头），不能备份；原有备份未被替换",
            table, MAX_LINE_BYTES
        )));
    }
    result?;
    Ok(counter.len)
}

pub fn write_rows<T, I>(
    writer: &mut BundleWriter,
    table: &str,
    rows: I,
    chunk: usize,
) -> AppResult<usize>
where
    T: Serialize,
    I: Iterator<Item = AppResult<T>>,
{
    // Serialized empty array includes [] and section metadata. Each row adds
    // exactly its compact serialized length plus one comma except the first;
    // include the terminating newline checked by the reader's hard limit.
    let overhead = serde_json::to_vec(&Section {
        record: "section",
        table,
        rows: &[] as &[T],
    })?.len() + 1;
    let limit = MAX_LINE_BYTES.checked_sub(overhead).ok_or_else(|| {
        AppError::Validation(format!("备份表 {} 的记录头超过行上限", table))
    })?;
    let chunk = chunk.max(1);
    let mut buf: Vec<T> = Vec::with_capacity(chunk);
    let mut used = 0usize;
    let mut total = 0usize;
    for row in rows {
        let row = row?;
        let bytes = section_row_bytes(table, &row, limit)?;
        let combined = used.saturating_add(usize::from(!buf.is_empty())).saturating_add(bytes);
        if !buf.is_empty() && (buf.len() >= chunk || combined > limit) {
            writer.line(&Section {
                record: "section",
                table,
                rows: &buf,
            })?;
            total += buf.len();
            buf.clear();
            used = 0;
        }
        used += usize::from(!buf.is_empty()) + bytes;
        buf.push(row);
    }
    if !buf.is_empty() {
        writer.line(&Section {
            record: "section",
            table,
            rows: &buf,
        })?;
        total += buf.len();
    }
    Ok(total)
}

#[derive(Serialize)]
pub struct Section<'a, T> {
    pub record: &'static str,
    pub table: &'a str,
    pub rows: &'a [T],
}

/// 加密剪贴板段的载荷：按表聚合的行（表名与行内容一并封在同一条密文里）。
#[derive(Serialize, Deserialize)]
pub struct SealedClipboardPayload {
    pub tables: Vec<SealedClipboardTable>,
}

#[derive(Serialize, Deserialize)]
pub struct SealedClipboardTable {
    pub table: String,
    pub rows: Vec<serde_json::Value>,
}

#[derive(Serialize)]
pub struct ClipboardSealedRecord<'a> {
    pub record: &'static str,
    pub envelope: &'a backup_crypto::BackupKeyEnvelope,
    pub payload: &'a backup_crypto::SealedSection,
}

#[derive(Deserialize)]
pub struct ClipboardSealedIn {
    pub envelope: backup_crypto::BackupKeyEnvelope,
    pub payload: backup_crypto::SealedSection,
}

/// 读出一张扩展表的全部行（与 `write_generic_table` 同一条 SQL 与取值规则）。
pub fn collect_table_rows(
    conn: &Connection,
    table: &str,
    kind: BackupKind,
) -> AppResult<Vec<serde_json::Value>> {
    let sql = generic_sql(table, kind)?;
    let mut stmt = conn.prepare(&sql)?;
    let names: Vec<String> = stmt.column_names().iter().map(|s| s.to_string()).collect();
    let mut rows = stmt.query([])?;
    let mut out = Vec::new();
    while let Some(row) = rows.next()? {
        let mut map = serde_json::Map::with_capacity(names.len());
        for (i, name) in names.iter().enumerate() {
            map.insert(name.clone(), value_to_json(row.get_ref(i)?));
        }
        out.push(serde_json::Value::Object(map));
    }
    Ok(out)
}

pub fn write_small_sections(writer: &mut BundleWriter, tx: &Connection) -> AppResult<()> {
    {
        let mut stmt = tx.prepare("SELECT id, title, description, priority, status, category, tags, due_at, remind_at, advance_minutes, recurrence_rule_id, created_at, updated_at, completed_at FROM tasks ORDER BY id")?;
        let rows = stmt.query_map([], |r| {
            Ok(TaskRow {
                id: r.get(0)?,
                title: r.get(1)?,
                description: r.get(2)?,
                priority: r.get(3)?,
                status: r.get(4)?,
                category: r.get(5)?,
                tags: r.get(6)?,
                due_at: r.get(7)?,
                remind_at: r.get(8)?,
                advance_minutes: r.get(9)?,
                recurrence_rule_id: r.get(10)?,
                created_at: r.get(11)?,
                updated_at: r.get(12)?,
                completed_at: r.get(13)?,
            })
        })?;
        write_rows(
            writer,
            "tasks",
            rows.map(|r| r.map_err(AppError::from)),
            CHUNK_ROWS,
        )?;
    }
    {
        let mut stmt = tx.prepare("SELECT id, freq, interval, by_weekday, by_monthday, by_setpos, until, anchor, created_at FROM recurrence_rules ORDER BY id")?;
        let rows = stmt.query_map([], |r| {
            Ok(data::RuleRow {
                id: r.get(0)?,
                freq: r.get(1)?,
                interval: r.get(2)?,
                by_weekday: r.get(3)?,
                by_monthday: r.get(4)?,
                by_setpos: r.get(5)?,
                until: r.get(6)?,
                anchor: r.get(7)?,
                created_at: r.get(8)?,
            })
        })?;
        write_rows(
            writer,
            "recurrence_rules",
            rows.map(|r| r.map_err(AppError::from)),
            CHUNK_ROWS,
        )?;
    }
    {
        let mut stmt = tx.prepare("SELECT id, task_id, remind_at, occurrence, kind, fired, fired_at FROM task_reminders ORDER BY id")?;
        let rows = stmt.query_map([], |r| {
            Ok(data::ReminderRow {
                id: r.get(0)?,
                task_id: r.get(1)?,
                remind_at: r.get(2)?,
                occurrence: r.get(3)?,
                kind: r.get(4)?,
                fired: r.get::<_, i64>(5)? != 0,
                fired_at: r.get(6)?,
            })
        })?;
        write_rows(
            writer,
            "task_reminders",
            rows.map(|r| r.map_err(AppError::from)),
            CHUNK_ROWS,
        )?;
    }
    {
        let mut stmt = tx.prepare("SELECT id, task_id, source_id, session_external_id, run_external_id, created_at, origin FROM task_agent_links ORDER BY id")?;
        let rows = stmt.query_map([], |r| {
            Ok(data::LinkRow {
                id: r.get(0)?,
                task_id: r.get(1)?,
                source_id: r.get(2)?,
                session_external_id: r.get(3)?,
                run_external_id: r.get(4)?,
                created_at: r.get(5)?,
                origin: r.get(6)?,
            })
        })?;
        write_rows(
            writer,
            "task_agent_links",
            rows.map(|r| r.map_err(AppError::from)),
            CHUNK_ROWS,
        )?;
    }
    {
        let mut stmt = tx.prepare(
            "SELECT id, name, color, sort_order, created_at FROM task_categories ORDER BY id",
        )?;
        let rows = stmt.query_map([], |r| {
            Ok(data::CategoryRow {
                id: r.get(0)?,
                name: r.get(1)?,
                color: r.get(2)?,
                sort_order: r.get(3)?,
                created_at: r.get(4)?,
            })
        })?;
        write_rows(
            writer,
            "task_categories",
            rows.map(|r| r.map_err(AppError::from)),
            CHUNK_ROWS,
        )?;
    }
    {
        let mut stmt = tx.prepare("SELECT id, display_name, kind, enabled, verified, transport_verified, homepage, note, config, adapter, icon, hidden, last_event_at, category, created_at, updated_at FROM agent_sources ORDER BY id")?;
        let rows = stmt.query_map([], |r| {
            Ok(data::SourceRow {
                id: r.get(0)?,
                display_name: r.get(1)?,
                kind: r.get(2)?,
                enabled: r.get::<_, i64>(3)? != 0,
                verified: r.get::<_, i64>(4)? != 0,
                transport_verified: r.get::<_, i64>(5)? != 0,
                homepage: r.get(6)?,
                note: r.get(7)?,
                config: r.get(8)?,
                adapter: r.get(9)?,
                icon: r.get(10)?,
                hidden: r.get::<_, i64>(11)? != 0,
                last_event_at: r.get(12)?,
                category: r.get(13)?,
                created_at: r.get(14)?,
                updated_at: r.get(15)?,
            })
        })?;
        write_rows(
            writer,
            "agent_sources",
            rows.map(|r| r.map_err(AppError::from)),
            CHUNK_ROWS,
        )?;
    }
    {
        let mut stmt = tx.prepare("SELECT id, source_id, instance_key, display_name, exe_path, first_seen_at, last_seen_at, meta, origin FROM agent_instances ORDER BY id")?;
        let rows = stmt.query_map([], |r| {
            Ok(data::InstanceRow {
                id: r.get(0)?,
                source_id: r.get(1)?,
                instance_key: r.get(2)?,
                display_name: r.get(3)?,
                exe_path: r.get(4)?,
                first_seen_at: r.get(5)?,
                last_seen_at: r.get(6)?,
                meta: r.get(7)?,
                origin: r.get(8)?,
            })
        })?;
        write_rows(
            writer,
            "agent_instances",
            rows.map(|r| r.map_err(AppError::from)),
            CHUNK_ROWS,
        )?;
    }
    {
        let mut stmt = tx.prepare("SELECT id, source_id, external_id, title, status, first_seen_at, last_seen_at, last_run_id, instance_id, origin FROM agent_sessions ORDER BY id")?;
        let rows = stmt.query_map([], |r| {
            Ok(data::SessionRow {
                id: r.get(0)?,
                source_id: r.get(1)?,
                external_id: r.get(2)?,
                title: r.get(3)?,
                status: r.get(4)?,
                first_seen_at: r.get(5)?,
                last_seen_at: r.get(6)?,
                last_run_id: r.get(7)?,
                instance_id: r.get(8)?,
                origin: r.get(9)?,
            })
        })?;
        write_rows(
            writer,
            "agent_sessions",
            rows.map(|r| r.map_err(AppError::from)),
            CHUNK_ROWS,
        )?;
    }
    {
        let mut stmt = tx.prepare("SELECT id, session_id, source_id, external_run_id, task_title, status, started_at, updated_at, ended_at, pending_items, meta, instance_id, parent_run_id, last_ingest_seq, last_event_at, origin FROM agent_runs ORDER BY id")?;
        let rows = stmt.query_map([], |r| {
            Ok(RunRow {
                id: r.get(0)?,
                session_id: r.get(1)?,
                source_id: r.get(2)?,
                external_run_id: r.get(3)?,
                task_title: r.get(4)?,
                status: r.get(5)?,
                started_at: r.get(6)?,
                updated_at: r.get(7)?,
                ended_at: r.get(8)?,
                pending_items: r.get(9)?,
                meta: r.get(10)?,
                instance_id: r.get(11)?,
                parent_run_id: r.get(12)?,
                last_ingest_seq: r.get(13)?,
                last_event_at: r.get(14)?,
                origin: r.get(15)?,
            })
        })?;
        write_rows(
            writer,
            "agent_runs",
            rows.map(|r| r.map_err(AppError::from)),
            CHUNK_ROWS,
        )?;
    }
    {
        // v128：浏览器分区（非扩展表；恢复顺序早于 navigation_targets）
        let mut stmt = tx.prepare("SELECT id, name, sort_order, icon_key, color_token, created_at, updated_at FROM browser_groups ORDER BY sort_order, created_at")?;
        let rows = stmt.query_map([], |r| {
            Ok(data::BrowserGroupRowData {
                id: r.get(0)?,
                name: r.get(1)?,
                sort_order: r.get(2)?,
                icon_key: r.get(3)?,
                color_token: r.get(4)?,
                created_at: r.get(5)?,
                updated_at: r.get(6)?,
            })
        })?;
        write_rows(
            writer,
            "browser_groups",
            rows.map(|r| r.map_err(AppError::from)),
            CHUNK_ROWS,
        )?;
    }
    {
        let mut stmt = tx.prepare("SELECT id, display_name, target_type, app_key, exe_path, launch_args, working_dir, app_user_model_id, url, path, agent_source_id, agent_session_id, window_title_hint, icon, category, favorite, hidden, last_used_at, use_count, created_at, updated_at, browser_target_id, browser_group_id, browser_sort_order FROM navigation_targets ORDER BY id")?;
        let rows = stmt.query_map([], |r| {
            Ok(data::NavTargetRowData {
                id: r.get(0)?,
                display_name: r.get(1)?,
                target_type: r.get(2)?,
                app_key: r.get(3)?,
                exe_path: r.get(4)?,
                launch_args: r.get(5)?,
                working_dir: r.get(6)?,
                app_user_model_id: r.get(7)?,
                url: r.get(8)?,
                path: r.get(9)?,
                agent_source_id: r.get(10)?,
                agent_session_id: r.get(11)?,
                window_title_hint: r.get(12)?,
                icon: r.get(13)?,
                category: r.get(14)?,
                favorite: r.get::<_, i64>(15)? != 0,
                hidden: r.get::<_, i64>(16)? != 0,
                last_used_at: r.get(17)?,
                use_count: r.get(18)?,
                created_at: r.get(19)?,
                updated_at: r.get(20)?,
                browser_target_id: r.get(21)?,
                browser_group_id: r.get(22)?,
                browser_sort_order: r.get(23)?,
            })
        })?;
        write_rows(
            writer,
            "navigation_targets",
            rows.map(|r| r.map_err(AppError::from)),
            CHUNK_ROWS,
        )?;
    }
    {
        let mut stmt = tx.prepare("SELECT id, task_id, target_id, display_order, is_default, launch_behavior, created_at, window_identity, window_fallback FROM task_navigation_targets ORDER BY id")?;
        let rows = stmt.query_map([], |r| {
            Ok(data::TaskNavTargetRowData {
                id: r.get(0)?,
                task_id: r.get(1)?,
                target_id: r.get(2)?,
                display_order: r.get(3)?,
                is_default: r.get::<_, i64>(4)? != 0,
                launch_behavior: r.get(5)?,
                created_at: r.get(6)?,
                window_identity: r.get(7)?,
                window_fallback: r.get(8)?,
            })
        })?;
        write_rows(
            writer,
            "task_navigation_targets",
            rows.map(|r| r.map_err(AppError::from)),
            CHUNK_ROWS,
        )?;
    }
    // 收集箱核心表不在上面的手写小表分支里，但已登记进 BACKUP_TABLES；
    // 缺 section 会让「有捕获行」的备份在读取时被完整性计数直接拒绝。
    for table in [
        "quick_capture_items",
        "quick_capture_draft",
        "quick_capture_attachments",
    ] {
        write_generic_table(writer, tx, table, BackupKind::Full)?;
    }
    Ok(())
}

pub fn write_settings(writer: &mut BundleWriter, tx: &Connection) -> AppResult<usize> {
    let mut map = serde_json::Map::new();
    let sql = format!(
        "SELECT key, value FROM application_settings WHERE key NOT IN ({}) ORDER BY key",
        EXCLUDED_SETTINGS
            .iter()
            .map(|k| format!("'{}'", k))
            .collect::<Vec<_>>()
            .join(",")
    );
    let mut stmt = tx.prepare(&sql)?;
    let rows = stmt.query_map([], |r| Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?)))?;
    for row in rows {
        let (k, v) = row?;
        map.insert(
            k,
            serde_json::from_str(&v).unwrap_or(serde_json::Value::Null),
        );
    }
    let keys = map.len();
    writer.line(&serde_json::json!({
        "record": "section",
        "table": "settings",
        "value": map,
    }))?;
    Ok(keys)
}

pub fn write_events(writer: &mut BundleWriter, tx: &Connection, limit: i64) -> AppResult<usize> {
    // 快速备份：最近 N 条 + 全部受保护的未结束事件（running/waiting），
    // 避免「轮次还在进行，但它的早期事件已被时间窗口截掉」。
    let sql = if limit > 0 {
        "SELECT id, source_id, session_external_id, run_external_id, event_type, state, message, received_at, schema_version, event_id, instance_id, parent_run_id, occurred_at, transport, evidence_type, confidence, dedupe_key, ingest_seq, origin FROM agent_events
         WHERE id IN (
             SELECT id FROM (
                 SELECT id FROM agent_events ORDER BY received_at DESC, id DESC LIMIT ?1
             )
             UNION
             SELECT id FROM agent_events WHERE state IN ('running','waiting')
         )
         ORDER BY received_at ASC, id ASC"
    } else {
        "SELECT id, source_id, session_external_id, run_external_id, event_type, state, message, received_at, schema_version, event_id, instance_id, parent_run_id, occurred_at, transport, evidence_type, confidence, dedupe_key, ingest_seq, origin FROM agent_events ORDER BY id"
    };
    let mut stmt = tx.prepare(sql)?;
    let map = |r: &rusqlite::Row<'_>| {
        Ok(EventRow {
            id: r.get(0)?,
            source_id: r.get(1)?,
            session_external_id: r.get(2)?,
            run_external_id: r.get(3)?,
            event_type: r.get(4)?,
            state: r.get(5)?,
            message: r.get(6)?,
            received_at: r.get(7)?,
            schema_version: r.get::<_, i64>(8)? as u32,
            event_id: r.get(9)?,
            instance_id: r.get(10)?,
            parent_run_id: r.get(11)?,
            occurred_at: r.get(12)?,
            transport: r.get(13)?,
            evidence_type: r.get(14)?,
            confidence: r.get(15)?,
            dedupe_key: r.get(16)?,
            ingest_seq: r.get(17)?,
            origin: r.get(18)?,
        })
    };
    if limit > 0 {
        let rows = stmt.query_map(rusqlite::params![limit], map)?;
        write_rows(
            writer,
            "agent_events",
            rows.map(|r| r.map_err(AppError::from)),
            CHUNK_ROWS,
        )
    } else {
        let rows = stmt.query_map([], map)?;
        write_rows(
            writer,
            "agent_events",
            rows.map(|r| r.map_err(AppError::from)),
            CHUNK_ROWS,
        )
    }
}

pub fn write_notifications(
    writer: &mut BundleWriter,
    tx: &Connection,
    limit: i64,
) -> AppResult<usize> {
    let sql = if limit > 0 {
        "SELECT id, kind, title, body, ref_type, ref_id, occurrence, is_read, created_at, agent_origin FROM notification_history ORDER BY created_at DESC, id DESC LIMIT ?1"
    } else {
        "SELECT id, kind, title, body, ref_type, ref_id, occurrence, is_read, created_at, agent_origin FROM notification_history ORDER BY id"
    };
    let mut stmt = tx.prepare(sql)?;
    let map = |r: &rusqlite::Row<'_>| {
        Ok(data::NotificationRowData {
            id: r.get(0)?,
            kind: r.get(1)?,
            title: r.get(2)?,
            body: r.get(3)?,
            ref_type: r.get(4)?,
            ref_id: r.get(5)?,
            occurrence: r.get(6)?,
            is_read: r.get::<_, i64>(7)? != 0,
            created_at: r.get(8)?,
            agent_origin: r.get(9)?,
        })
    };
    if limit > 0 {
        let rows = stmt.query_map(rusqlite::params![limit], map)?;
        write_rows(
            writer,
            "notification_history",
            rows.map(|r| r.map_err(AppError::from)),
            CHUNK_ROWS,
        )
    } else {
        let rows = stmt.query_map([], map)?;
        write_rows(
            writer,
            "notification_history",
            rows.map(|r| r.map_err(AppError::from)),
            CHUNK_ROWS,
        )
    }
}

pub fn write_nav_logs(writer: &mut BundleWriter, tx: &Connection, limit: i64) -> AppResult<usize> {
    let sql = if limit > 0 {
        "SELECT id, target_id, target_name, requested_action, actual_action, success, fallback_used, reason, verification_level, created_at FROM navigation_log ORDER BY created_at DESC, id DESC LIMIT ?1"
    } else {
        "SELECT id, target_id, target_name, requested_action, actual_action, success, fallback_used, reason, verification_level, created_at FROM navigation_log ORDER BY id"
    };
    let mut stmt = tx.prepare(sql)?;
    let map = |r: &rusqlite::Row<'_>| {
        Ok(data::NavLogRowData {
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
    };
    if limit > 0 {
        let rows = stmt.query_map(rusqlite::params![limit], map)?;
        write_rows(
            writer,
            "navigation_log",
            rows.map(|r| r.map_err(AppError::from)),
            CHUNK_ROWS,
        )
    } else {
        let rows = stmt.query_map([], map)?;
        write_rows(
            writer,
            "navigation_log",
            rows.map(|r| r.map_err(AppError::from)),
            CHUNK_ROWS,
        )
    }
}


#[cfg(test)]
mod byte_bounded_section_tests {
    use super::*;

    struct Scratch(PathBuf);
    impl Scratch {
        fn new() -> Self {
            let root = std::env::temp_dir().join(format!("td-backup-section-{}", uuid::Uuid::new_v4()));
            std::fs::create_dir(&root).unwrap();
            Self(root)
        }
    }
    impl Drop for Scratch {
        fn drop(&mut self) { let _ = std::fs::remove_dir_all(&self.0); }
    }

    #[test]
    fn byte_bounded_sections_split_large_escaped_utf8_rows_without_loss() {
        let scratch = Scratch::new();
        let path = scratch.0.join("sections.jsonl");
        let mut writer = BundleWriter::create(&path).unwrap();
        let text = "汉\r\n\"\\".repeat(720_000);
        let expected_hash = sha_hex({
            let mut h = Sha256::new();
            h.update(text.as_bytes());
            h
        });
        let rows = (0..3).map(|id| Ok(serde_json::json!({"id": id, "content": &text})));
        assert_eq!(write_rows(&mut writer, "novel_draft_inbox", rows, CHUNK_ROWS).unwrap(), 3);
        writer.file.flush().unwrap();
        drop(writer);
        let mut reader = BufReader::new(File::open(&path).unwrap());
        let mut line = Vec::new();
        let mut ids = Vec::new();
        let mut count = 0;
        while read_line_limited(&mut reader, MAX_LINE_BYTES, count + 1, &mut line).unwrap() {
            count += 1;
            assert!(line.len() <= MAX_LINE_BYTES);
            let section: serde_json::Value = serde_json::from_slice(&line).unwrap();
            assert_eq!(section["table"], "novel_draft_inbox");
            for row in section["rows"].as_array().unwrap() {
                ids.push(row["id"].as_i64().unwrap());
                let content = row["content"].as_str().unwrap();
                let mut h = Sha256::new();
                h.update(content.as_bytes());
                assert_eq!(sha_hex(h), expected_hash);
            }
        }
        assert!(count >= 2, "the legal rows must be split by bytes, not rejected as a 500-row section");
        assert_eq!(ids, vec![0,1,2]);
    }

    #[test]
    fn single_oversized_escaped_row_is_explicitly_rejected_before_emission() {
        let scratch = Scratch::new();
        let path = scratch.0.join("sections.jsonl");
        let mut writer = BundleWriter::create(&path).unwrap();
        // The source BODY is exactly 8 MiB, legal; JSON escaping alone is
        // 16 MiB, so even a single-row section cannot fit the v1 hard limit.
        let text = "\"".repeat(8 * 1024 * 1024);
        let result = write_rows(&mut writer, "novel_draft_inbox",
            std::iter::once(Ok(serde_json::json!({"content": text}))), CHUNK_ROWS);
        let error = result.unwrap_err().to_string();
        assert!(error.contains("novel_draft_inbox") && error.contains("单条记录"));
        assert_eq!(writer.bytes, 0);
        writer.abort();
        assert!(!path.exists());
    }
}
