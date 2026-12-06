use super::*;

pub(super) fn insert_extended_rows(
    conn: &rusqlite::Connection,
    table: &str,
    rows: &[serde_json::Map<String, serde_json::Value>],
) -> AppResult<()> {
    for row in rows {
        if table == "capability_context_task_bindings"
            && !crate::commands::backup::device_tables::binding_is_valid(conn, row)?
        {
            continue;
        }
        let mut cols = Vec::with_capacity(row.len());
        let mut values = Vec::with_capacity(row.len());
        for (key, value) in row {
            cols.push(key.as_str());
            values.push(json_to_sql_value(value)?);
        }
        if cols.is_empty() {
            return Err(AppError::Validation(format!("{} 存在空行", table)));
        }
        let placeholders = (1..=cols.len())
            .map(|i| format!("?{}", i))
            .collect::<Vec<_>>()
            .join(",");
        let sql = format!(
            "INSERT INTO {} ({}) VALUES ({})",
            table,
            cols.join(","),
            placeholders
        );
        // 复用预编译语句：逐行重新编译 SQL 是十万级行导入的主要开销。
        conn.prepare_cached(&sql)?
            .execute(rusqlite::params_from_iter(values))?;
    }
    Ok(())
}
