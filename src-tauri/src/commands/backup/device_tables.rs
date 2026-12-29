//! 跨设备归档只携带业务身份。本机回滚另存恢复前的目录和索引。
use super::*;
use serde_json::{Map, Value};

const COMPONENT_TABLES: &[&str] = &[
    "component_sources",
    "component_entries",
    "component_usage_edges",
    "component_dependency_edges",
    "component_tokens",
    "component_scan_runs",
];

pub(crate) fn keep_target_table(table: &str, has_components: bool) -> bool {
    matches!(
        table,
        "capture_ingest_counter" | "capability_skill_custom_roots" | "novel_annotation_revision_responses"
    ) || (!has_components && COMPONENT_TABLES.contains(&table))
}

// 与 task_binding_set_impl 的归属校验一致，覆盖项目任务与全局任务两种情况。
const VALID_BINDING: &str = "EXISTS (
    SELECT 1 FROM tasks t JOIN capability_contexts p ON p.id = b.profile_id
    WHERE t.id = b.task_id AND p.project_id IS b.project_id AND
    ((p.project_id IS NULL AND p.scope_kind='global' AND p.orphan_project_id IS NULL AND NOT EXISTS
        (SELECT 1 FROM workspace_task_links l WHERE l.task_id=t.id))
     OR (p.project_id IS NOT NULL AND EXISTS
        (SELECT 1 FROM workspace_task_links l JOIN workspace_projects w ON w.id=l.project_id
         WHERE l.task_id=t.id AND l.project_id=p.project_id))))";

pub(super) fn binding_export_sql() -> String {
    format!(
        "SELECT b.* FROM capability_context_task_bindings b WHERE {VALID_BINDING} ORDER BY b.rowid"
    )
}

// 旧注册表没有任务绑定。替换 Profile 会触发级联删除，须在同一事务中先留存目标绑定。
pub(crate) fn preserve_target_bindings(conn: &Connection) -> AppResult<()> {
    conn.execute_batch(&format!(
        "CREATE TEMP TABLE td_restore_previous_bindings AS {}",
        binding_export_sql()
    ))?;
    Ok(())
}

pub(crate) fn restore_target_bindings(conn: &Connection) -> AppResult<()> {
    conn.execute_batch(&format!(
        "DELETE FROM capability_context_task_bindings;
         INSERT INTO capability_context_task_bindings (task_id,profile_id,project_id,updated_at)
         SELECT b.task_id,b.profile_id,b.project_id,b.updated_at
         FROM temp.td_restore_previous_bindings b WHERE {VALID_BINDING};
         DROP TABLE temp.td_restore_previous_bindings"
    ))?;
    Ok(())
}

pub(crate) fn binding_is_valid(conn: &Connection, row: &Map<String, Value>) -> AppResult<bool> {
    let sql = format!(
        "SELECT {VALID_BINDING} FROM (SELECT ?1 AS task_id, ?2 AS profile_id, ?3 AS project_id) b"
    );
    let field = |key: &str| row.get(key).and_then(Value::as_str);
    Ok(conn.prepare_cached(&sql)?.query_row(
        rusqlite::params![field("task_id"), field("profile_id"), field("project_id")],
        |r| r.get(0),
    )?)
}

/// 同时用于写包与导入预检。旧包或第三方导出的目录也须由目标设备重新授权。
pub(crate) fn detach_device_fields(table: &str, row: &mut Map<String, Value>) {
    match table {
        "component_sources" => {
            for name in [
                "root_path",
                "last_scan_id",
                "last_scan_at",
                "last_error",
                "published_scan_id",
                "published_scan_at",
                "published_status",
            ] {
                if let Some(field) = row.get_mut(name) {
                    *field = Value::Null;
                }
            }
            row.insert("scan_status".into(), Value::from("idle"));
        }
        "component_entries" => {
            // 扫描器的诊断、使用位置和预览仅对原目录有效。身份、分类、说明和相对位置仍可离线查看。
            if let Some(value) = row.get_mut("asset_metadata_json") {
                *value = Value::from("{}");
            }
            row.insert("preview_mode".into(), Value::from("metadata_only"));
        }
        "novel_chapter_source_provenance" => {
            // 旧数据将本机授权目录存入来源标签。相对路径和节标识足以保留溯源。
            if let Some(label) = row.get_mut("source_label") {
                *label = Value::from("");
            }
        }
        _ => {}
    }
}

#[cfg(test)]
mod novel_source_tests {
    use super::*;

    #[test]
    fn novel_source_backup_detaches_only_local_root_label() {
        let mut row = Map::from_iter([
            ("source_label".into(), Value::from(r"C:\private\source")),
            ("relative_path".into(), Value::from("draft/01.md")),
            ("section_key".into(), Value::from("original-section")),
        ]);
        detach_device_fields("novel_chapter_source_provenance", &mut row);
        assert_eq!(row["source_label"], "");
        assert_eq!(row["relative_path"], "draft/01.md");
        assert_eq!(row["section_key"], "original-section");
        row.remove("source_label");
        detach_device_fields("novel_chapter_source_provenance", &mut row);
        assert!(!row.contains_key("source_label"));
    }
}

const ROLLBACK_FILE: &str = "device-index.sqlite";
const KNOWLEDGE_DELETE_JOBS: &str = "knowledge_managed_delete_jobs";

// Private rollback-only state. Keep order parent -> child.
// Older sidecars lack these tables; absence is not an empty snapshot.
// Portable Full/Quick backup filtering is deliberately unchanged.
const NOVEL_ROLLBACK_TABLES: &[&str] = &[
    "novel_source_root_settings",
    "novel_source_scan_runs",
    "novel_source_files",
    "novel_source_file_sections",
    "novel_source_cli_requests",
    "novel_manuscript_recovery_drafts",
    // 恢复成功不迁移提交所有权；恢复失败则还原本机原映射，回执不中断。
    "novel_mobile_submission_owners",
    "novel_annotation_receipts",
    "novel_annotation_revision_responses",
];
// Pairing credentials are only their high-entropy token hashes, retained in
// the same private local recovery directory as the live database, never a
// portable bundle. Generic idempotency records must follow their owner on rollback.
const MOBILE_ROLLBACK_TABLES: &[&str] = &["mobile_devices", "sync_ops"];

fn mobile_rollback_tables_present(conn: &Connection) -> AppResult<bool> {
    let devices = has_table(conn, MOBILE_ROLLBACK_TABLES[0])?;
    let ops = has_table(conn, MOBILE_ROLLBACK_TABLES[1])?;
    if devices != ops {
        return Err(AppError::Validation("本机手机同步回滚副本不完整，恢复副本仍保留".into()));
    }
    Ok(devices)
}

const NOVEL_PROVENANCE: &str = "novel_chapter_source_provenance";

fn save_novel_rollback_tables(conn: &Connection, snapshot: &Connection) -> AppResult<()> {
    for &table in NOVEL_ROLLBACK_TABLES
        .iter()
        .chain(std::iter::once(&NOVEL_PROVENANCE))
    {
        if has_table(conn, table)? {
            copy_table(conn, snapshot, table, true)?;
        }
    }
    Ok(())
}

fn restore_novel_rollback_tables(conn: &Connection, snapshot: &Connection) -> AppResult<()> {
    let mut present = Vec::new();
    for &table in NOVEL_ROLLBACK_TABLES {
        if has_table(conn, table)? && has_table(snapshot, table)? {
            present.push(table);
        }
    }
    for &table in present.iter().rev() {
        conn.execute(&format!("DELETE FROM {table}"), [])?;
    }
    for &table in &present {
        copy_table(snapshot, conn, table, false)?;
    }
    // A rollback does not resurrect the live scan worker of the previous data epoch.
    // Terminal history is retained; restored running/queued rows cannot publish stale results.
    if present.contains(&"novel_source_scan_runs") {
        conn.execute(
            "UPDATE novel_source_scan_runs SET status='failed', finished_at=?1,
                 error_code='scan_abandoned', error_message='恢复回滚后需重新扫描'
             WHERE status IN ('queued','running')",
            [crate::agents::now_iso()],
        )?;
    }
    // Provenance labels were recovered before the portable rows were inserted.
    // Once a merge has frozen a provenance row, even a no-op UPDATE of its label
    // must be rejected. Do not bypass that guard during local rollback.
    Ok(())
}

/// Open the original local snapshot once. Both label rehydration and local-table
/// restore use the same read transaction; absence permits older local journals.
pub(crate) fn open_rollback_snapshot(session: &Path) -> AppResult<Option<Connection>> {
    let file = session.join(ROLLBACK_FILE);
    if !file.try_exists()? {
        return Ok(None);
    }
    Ok(Some(Connection::open_with_flags(
        file,
        rusqlite::OpenFlags::SQLITE_OPEN_READ_ONLY,
    )?))
}

/// For the local rollback only. Restore the label into the validated pre-backup
/// rows before INSERT, rather than mutating immutable merged provenance afterwards.
/// The sidecar and pre-backup come from the same original SQLite read snapshot.
/// Require an exact one-to-one original (id, project, chapter) match; an older
/// sidecar without the table remains compatible. Ordinary portable import never
/// calls this function and continues to discard device-specific labels.
pub(crate) fn rehydrate_novel_rollback_labels(
    snapshot: Option<&Connection>,
    rows: &mut [Map<String, Value>],
) -> AppResult<()> {
    let Some(snapshot) = snapshot else {
        return Ok(());
    };
    if !has_table(snapshot, NOVEL_PROVENANCE)? {
        return Ok(());
    }
    let mismatch =
        || AppError::Validation("本机恢复点的小说来源身份不一致，原始恢复副本仍保留".into());
    let mut labels = std::collections::BTreeMap::new();
    let mut read = snapshot.prepare(
        "SELECT id, project_id, chapter_id, source_label FROM novel_chapter_source_provenance",
    )?;
    let mut source = read.query([])?;
    while let Some(row) = source.next()? {
        let key = (
            row.get::<_, String>(0)?,
            row.get::<_, String>(1)?,
            row.get::<_, String>(2)?,
        );
        if labels.insert(key, row.get::<_, String>(3)?).is_some() {
            return Err(mismatch());
        }
    }
    // Do not update any parsed row until the complete identity set has matched.
    let mut original_labels = Vec::with_capacity(rows.len());
    for row in rows.iter() {
        let key = (
            row.get("id")
                .and_then(Value::as_str)
                .ok_or_else(mismatch)?
                .to_owned(),
            row.get("project_id")
                .and_then(Value::as_str)
                .ok_or_else(mismatch)?
                .to_owned(),
            row.get("chapter_id")
                .and_then(Value::as_str)
                .ok_or_else(mismatch)?
                .to_owned(),
        );
        original_labels.push(labels.remove(&key).ok_or_else(mismatch)?);
    }
    if !labels.is_empty() {
        return Err(mismatch());
    }
    for (row, label) in rows.iter_mut().zip(original_labels) {
        row.insert("source_label".into(), Value::from(label));
    }
    Ok(())
}

fn has_table(conn: &Connection, table: &str) -> AppResult<bool> {
    Ok(conn.query_row(
        "SELECT EXISTS(SELECT 1 FROM sqlite_master WHERE type='table' AND name=?1)",
        [table],
        |row| row.get(0),
    )?)
}

fn rollback_tables() -> impl DoubleEndedIterator<Item = &'static str> {
    COMPONENT_TABLES.iter().copied().chain([
        "capability_context_task_bindings",
        "capability_skill_scan_runs",
    ])
}

// 列名取自实际来源。读旧快照时，目标库后来新增的列使用目标默认值。
fn copy_table(
    source: &Connection,
    target: &Connection,
    table: &str,
    create: bool,
) -> AppResult<()> {
    let schema = source.prepare(&format!("SELECT * FROM {table} LIMIT 0"))?;
    let columns = schema
        .column_names()
        .into_iter()
        .map(|name| format!("\"{}\"", name.replace('"', "\"\"")))
        .collect::<Vec<_>>();
    let names = columns.join(",");
    if create {
        target.execute(&format!("CREATE TABLE {table} ({names})"), [])?;
    }
    let placeholders = vec!["?"; columns.len()].join(",");
    let mut read = source.prepare(&format!("SELECT {names} FROM {table}"))?;
    let mut write = target.prepare(&format!(
        "INSERT INTO {table} ({names}) VALUES ({placeholders})"
    ))?;
    let mut rows = read.query([])?;
    while let Some(row) = rows.next()? {
        let values = (0..columns.len())
            .map(|i| row.get::<_, rusqlite::types::Value>(i))
            .collect::<rusqlite::Result<Vec<_>>>()?;
        write.execute(rusqlite::params_from_iter(values))?;
    }
    Ok(())
}

pub(super) fn save_rollback_tables(conn: &Connection, session: &Path) -> AppResult<()> {
    save_skill_index(conn, session)?;
    let file = session.join(ROLLBACK_FILE);
    File::create_new(&file)?;
    let mut snapshot =
        Connection::open_with_flags(file, rusqlite::OpenFlags::SQLITE_OPEN_READ_WRITE)?;
    let tx = snapshot.transaction()?;
    for table in rollback_tables() {
        copy_table(conn, &tx, table, true)?;
    }
    save_novel_rollback_tables(conn, &tx)?;
    if mobile_rollback_tables_present(conn)? {
        for &table in MOBILE_ROLLBACK_TABLES {
            copy_table(conn, &tx, table, true)?;
        }
    }
    // 测试及旧恢复点可能早于 v140；删除队列只在本机恢复点中留底。
    if has_table(conn, KNOWLEDGE_DELETE_JOBS)? {
        copy_table(conn, &tx, KNOWLEDGE_DELETE_JOBS, true)?;
    }
    Ok(tx.commit()?)
}

#[cfg(test)]
fn restore_rollback_tables(conn: &Connection, session: &Path) -> AppResult<()> {
    let snapshot = open_rollback_snapshot(session)?;
    let Some(snapshot) = snapshot.as_ref() else {
        return Ok(());
    };
    restore_rollback_tables_from_snapshot(conn, snapshot)
}

/// Caller owns the single destination import transaction and the original
/// sidecar read snapshot. This function must never begin or commit a write transaction.
pub(crate) fn restore_rollback_tables_from_snapshot(
    conn: &Connection,
    snapshot: &Connection,
) -> AppResult<()> {
    let legacy_components = upgrade_legacy_component_snapshot(snapshot)?;
    for table in rollback_tables().rev() {
        conn.execute(&format!("DELETE FROM {table}"), [])?;
    }
    for table in rollback_tables() {
        let source = if COMPONENT_TABLES.contains(&table) {
            legacy_components.as_ref().unwrap_or(snapshot)
        } else {
            snapshot
        };
        copy_table(source, conn, table, false)?;
    }
    restore_novel_rollback_tables(conn, snapshot)?;
    if mobile_rollback_tables_present(snapshot)? {
        if !mobile_rollback_tables_present(conn)? {
            return Err(AppError::Validation("目标库缺少手机同步回滚表，恢复副本仍保留".into()));
        }
        for &table in MOBILE_ROLLBACK_TABLES.iter().rev() {
            conn.execute(&format!("DELETE FROM {table}"), [])?;
        }
        for &table in MOBILE_ROLLBACK_TABLES {
            copy_table(snapshot, conn, table, false)?;
        }
    } else {
        // Older local recovery points never captured pairing hashes/idempotency.
        // Do not fabricate grants from portable data or receipt IDs.
        tracing::warn!("旧版恢复点未保存原手机配对和同步操作回执；若原配对已失效，需重新配对");
    }
    if has_table(conn, KNOWLEDGE_DELETE_JOBS)? {
        conn.execute("DELETE FROM knowledge_managed_delete_jobs", [])?;
        if has_table(snapshot, KNOWLEDGE_DELETE_JOBS)? {
            copy_table(snapshot, conn, KNOWLEDGE_DELETE_JOBS, false)?;
        }
    }
    Ok(())
}

// 回滚日志可能跨越 v131。用原迁移升级临时 SQLite 库中的组件表，
// 使绑定、发布状态和 Token 定义与直接升级业务库一致，原恢复点仍可重试。
fn upgrade_legacy_component_snapshot(snapshot: &Connection) -> AppResult<Option<Connection>> {
    if snapshot
        .prepare("SELECT * FROM component_sources LIMIT 0")?
        .column_index("published_status")
        .is_ok()
    {
        return Ok(None);
    }
    let mut staging = Connection::open("")?; // SQLite 自动管理并回收临时数据库文件。
    let tx = staging.transaction()?;
    for &(version, sql) in crate::db::MIGRATIONS.iter() {
        match version {
            117 => {
                tx.execute_batch(sql)?;
                for &table in COMPONENT_TABLES {
                    copy_table(snapshot, &tx, table, false)?;
                }
            }
            131 => {
                tx.execute_batch(sql)?;
                break;
            }
            _ => {}
        }
    }
    tx.commit()?;
    Ok(Some(staging))
}

fn save_skill_index(tx: &Connection, session: &Path) -> AppResult<()> {
    // 与恢复点的业务表取同一 SQLite 快照，仅本机回滚使用。
    let mut out = BufWriter::new(File::create_new(
        session.join("capability_skill_files.jsonl"),
    )?);
    let mut query = tx.prepare("SELECT json_array(installation_id, relative_path, is_dir, size_bytes, modified_at, category, file_hash) FROM capability_skill_files")?;
    for row in query.query_map([], |r| r.get::<_, String>(0))? {
        out.write_all(row?.as_bytes())?;
        out.write_all(b"\n")?;
    }
    out.flush()?;
    out.get_ref().sync_all()?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn local_rollback_restores_delete_jobs_and_accepts_snapshots_before_v140() {
        let db = Db::open_in_memory().unwrap();
        let session = std::env::temp_dir().join(uuid::Uuid::new_v4().to_string());
        std::fs::create_dir(&session).unwrap();
        db.with_conn(|conn| {
            conn.execute_batch(
                "INSERT INTO knowledge_managed_delete_jobs
                 (kb_id,doc_id,managed_rel_path,status,attempts,last_error,created_at,updated_at)
                 VALUES ('removed-kb','removed-doc','removed-kb/copy.txt','failed',2,'locked','1','2');",
            )?;
            save_rollback_tables(conn, &session)?;
            conn.execute_batch(
                "DELETE FROM knowledge_managed_delete_jobs;
                 INSERT INTO knowledge_managed_delete_jobs(kb_id,doc_id,managed_rel_path)
                 VALUES ('new-kb','new-doc','new-kb/copy.txt');",
            )?;
            let tx = conn.unchecked_transaction()?;
            restore_rollback_tables(&tx, &session)?;
            tx.commit()?;
            let restored: (String, i64, String, String, String) = conn.query_row(
                "SELECT managed_rel_path,attempts,last_error,created_at,updated_at
                 FROM knowledge_managed_delete_jobs WHERE status='failed'",
                [],
                |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?, r.get(4)?)),
            )?;
            assert_eq!(
                restored,
                ("removed-kb/copy.txt".into(), 2, "locked".into(), "1".into(), "2".into())
            );
            // 较早恢复点没有删除队列：兼容该恢复点，并使新产生的删除意图失效。
            let snapshot = Connection::open(session.join(ROLLBACK_FILE))?;
            snapshot.execute("DROP TABLE knowledge_managed_delete_jobs", [])?;
            drop(snapshot);
            let tx = conn.unchecked_transaction()?;
            restore_rollback_tables(&tx, &session)?;
            tx.commit()?;
            assert_eq!(
                conn.query_row("SELECT COUNT(*) FROM knowledge_managed_delete_jobs", [], |r| r.get::<_, i64>(0))?,
                0
            );
            Ok(())
        })
        .unwrap();
        std::fs::remove_dir_all(session).unwrap();
    }

    #[test]
    fn optional_novel_rollback_tables_legacy_snapshot_is_not_treated_as_empty() {
        let db = Db::open_in_memory().unwrap();
        let snapshot = Connection::open_in_memory().unwrap();
        let project = crate::commands::project_workspace::workspace_project_save_impl(
            &db,
            None,
            "兼容快照".into(),
            "novel".into(),
            None,
            None,
            None,
        )
        .unwrap()
        .id;
        db.with_transaction(|conn| {
            conn.execute(
                "INSERT INTO novel_source_root_settings
                 (id,project_id,folder_path,created_at,updated_at)
                 VALUES ('root-legacy-test',?1,'C:/TEMP_SYNTHETIC_NOVEL','1','1')",
                [&project],
            )?;
            restore_novel_rollback_tables(conn, &snapshot)?;
            let retained: i64 = conn.query_row(
                "SELECT COUNT(*) FROM novel_source_root_settings WHERE id='root-legacy-test'",
                [],
                |row| row.get(0),
            )?;
            assert_eq!(retained, 1);
            Ok(())
        })
        .unwrap();
    }

    #[test]
    fn old_device_snapshot_restores_the_same_component_state_as_a_direct_upgrade() {
        let mut conn = Connection::open_in_memory().unwrap();
        let migrations = crate::db::MIGRATIONS.as_slice();
        let cut = migrations
            .iter()
            .position(|(version, _)| *version == 131)
            .unwrap();
        crate::db::apply_migrations(&conn, 0, &migrations[..cut]).unwrap();
        conn.execute_batch(
            "INSERT INTO component_sources
            (id,name,source_kind,scope,root_path,last_scan_id,created_at,updated_at) VALUES
            ('a','old','local_project','global','C:/Kit','scan','1','1'),
            ('b','new','local_project','global','C:/kit',NULL,'1','2');
            INSERT INTO component_tokens
            (id,source_id,token_name,relative_file_path,updated_at) VALUES
            ('token','a','--ink','base.css','1');",
        )
        .unwrap();
        let session = std::env::temp_dir().join(uuid::Uuid::new_v4().to_string());
        std::fs::create_dir(&session).unwrap();
        save_rollback_tables(&conn, &session).unwrap();
        crate::db::apply_migrations(&conn, 130, &migrations[cut..=cut]).unwrap();
        let state = |db: &Connection| {
            db.query_row(
                "SELECT a.root_path IS NULL, a.last_error, b.root_path, a.published_scan_id,
                    a.published_status, t.definition_key FROM component_sources a
             JOIN component_sources b ON b.id='b' JOIN component_tokens t ON t.source_id=a.id
             WHERE a.id='a'",
                [],
                |r| {
                    Ok((
                        r.get::<_, bool>(0)?,
                        r.get::<_, String>(1)?,
                        r.get::<_, String>(2)?,
                        r.get::<_, String>(3)?,
                        r.get::<_, String>(4)?,
                        r.get::<_, String>(5)?,
                    ))
                },
            )
            .unwrap()
        };
        let expected = state(&conn);
        assert!(expected.0 && expected.1.contains("C:/Kit"));
        assert_eq!(expected.4, "partial");
        assert!(expected.5.contains("base.css"));
        for _ in 0..2 {
            let tx = conn.transaction().unwrap();
            tx.execute("DELETE FROM component_tokens", []).unwrap();
            tx.execute("DELETE FROM component_sources", []).unwrap();
            restore_rollback_tables(&tx, &session).unwrap();
            tx.commit().unwrap();
            assert_eq!(state(&conn), expected);
        }
        std::fs::remove_dir_all(session).unwrap();
    }
}
