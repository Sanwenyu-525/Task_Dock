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
        "capture_ingest_counter" | "capability_skill_custom_roots"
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
pub(crate) fn detach_component_row(table: &str, row: &mut Map<String, Value>) {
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
        _ => {}
    }
}

const ROLLBACK_FILE: &str = "device-index.sqlite";

fn rollback_tables() -> impl DoubleEndedIterator<Item = &'static str> {
    COMPONENT_TABLES.iter().copied().chain([
        "capability_context_task_bindings",
        "capability_skill_scan_runs",
    ])
}

// 从已迁移的业务库取列名。只接受固定表；每次只在内存中保存一行。
fn copy_table(
    source: &Connection,
    target: &Connection,
    business: &Connection,
    table: &str,
    create: bool,
) -> AppResult<()> {
    let schema = business.prepare(&format!("SELECT * FROM {table} LIMIT 0"))?;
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
        copy_table(conn, &tx, conn, table, true)?;
    }
    Ok(tx.commit()?)
}

pub(crate) fn restore_rollback_tables(conn: &Connection, session: &Path) -> AppResult<()> {
    let file = session.join(ROLLBACK_FILE);
    if !file.try_exists()? {
        return Ok(());
    } // 较早版本留下的恢复日志。
    let snapshot = Connection::open_with_flags(file, rusqlite::OpenFlags::SQLITE_OPEN_READ_ONLY)?;
    for table in rollback_tables().rev() {
        conn.execute(&format!("DELETE FROM {table}"), [])?;
    }
    for table in rollback_tables() {
        copy_table(&snapshot, conn, conn, table, false)?;
    }
    Ok(())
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
