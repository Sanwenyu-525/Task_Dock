//! 快速捕获：query 领域。
//! 由 `store/mod.rs` 汇总；跨领域共享项见父模块。

use super::*;

// ── 行映射与查询 ────────────────────────────────────────────

pub(crate) fn row_to_item(r: &rusqlite::Row<'_>) -> rusqlite::Result<CaptureItem> {
    Ok(CaptureItem {
        id: r.get(0)?,
        client_id: r.get(1)?,
        kind: r.get(2)?,
        content: r.get(3)?,
        url: r.get(4)?,
        note: r.get(5)?,
        status: r.get(6)?,
        task_id: r.get(7)?,
        source: r.get(8)?,
        created_at: r.get(9)?,
        updated_at: r.get(10)?,
        attachments: Vec::new(),
    })
}

pub(crate) fn find_by_id(conn: &rusqlite::Connection, id: &str) -> AppResult<Option<CaptureItem>> {
    let mut item = conn
        .query_row(
            &format!("SELECT {ITEM_COLUMNS} FROM quick_capture_items WHERE id = ?1"),
            rusqlite::params![id],
            row_to_item,
        )
        .optional()
        .map_err(AppError::from)?;
    if let Some(found) = item.as_mut() {
        found.attachments = attachments::list_for_item(conn, id)?;
    }
    Ok(item)
}

pub(crate) fn find_by_client(
    conn: &rusqlite::Connection,
    client_id: &str,
) -> AppResult<Option<CaptureItem>> {
    let mut item = conn
        .query_row(
            &format!("SELECT {ITEM_COLUMNS} FROM quick_capture_items WHERE client_id = ?1"),
            rusqlite::params![client_id],
            row_to_item,
        )
        .optional()
        .map_err(AppError::from)?;
    if let Some(found) = item.as_mut() {
        found.attachments = attachments::list_for_item(conn, &found.id)?;
    }
    Ok(item)
}

/// 唯一索引冲突判定（SQLITE_CONSTRAINT_UNIQUE = 2067）。
pub(crate) fn is_unique_violation(err: &rusqlite::Error) -> bool {
    match err {
        rusqlite::Error::SqliteFailure(e, _) => {
            e.code == rusqlite::ErrorCode::ConstraintViolation && e.extended_code == 2067
        }
        _ => false,
    }
}

/// 读取上次选择的捕获类型：缺失/非法一律回退默认 task。
pub fn last_type(db: &Db) -> String {
    db.get_setting(SETTING_LAST_TYPE)
        .ok()
        .flatten()
        .and_then(|v| v.as_str().map(str::to_string))
        .filter(|s| is_kind(s))
        .unwrap_or_else(|| DEFAULT_KIND.to_string())
}
