//! 快速笔记数据层：util 领域。
//! 由 `store/mod.rs` 汇总；跨领域共享项见父模块。

use super::*;

// ── 校验与工具 ──────────────────────────────────────────────

pub(crate) fn validate(title: &str, content: &str) -> AppResult<()> {
    if title.chars().count() > MAX_TITLE {
        return Err(AppError::Validation(format!("标题超过 {} 字符", MAX_TITLE)));
    }
    if content.chars().count() > MAX_CONTENT {
        return Err(AppError::Validation(format!(
            "正文超过 {} 字符",
            MAX_CONTENT
        )));
    }
    Ok(())
}

pub(crate) fn excerpt_of(preview: &str) -> String {
    let flat = preview.split_whitespace().collect::<Vec<_>>().join(" ");
    if flat.chars().count() > 120 {
        let head: String = flat.chars().take(120).collect();
        format!("{}…", head)
    } else {
        flat
    }
}

pub(crate) fn like_pattern(query: &str) -> String {
    let escaped = query
        .replace('\\', "\\\\")
        .replace('%', "\\%")
        .replace('_', "\\_");
    format!("%{}%", escaped)
}

pub(crate) fn clamp_limit(limit: Option<u32>) -> i64 {
    limit.unwrap_or(DEFAULT_LIST_LIMIT).clamp(1, MAX_LIST_LIMIT) as i64
}

pub(crate) fn offset_of(offset: Option<u32>) -> i64 {
    offset.unwrap_or(0) as i64
}

/// 空白字符串归一化为 `None`，用于关联 ID。
pub(crate) fn normalize_link(raw: Option<String>) -> Option<String> {
    raw.map(|s| s.trim().to_string()).filter(|s| !s.is_empty())
}

pub(crate) fn ensure_task_exists(conn: &Connection, task_id: &str) -> AppResult<()> {
    let exists: Option<i64> = conn
        .query_row("SELECT 1 FROM tasks WHERE id = ?1", [task_id], |r| r.get(0))
        .optional()?;
    if exists.is_none() {
        return Err(AppError::NotFound("关联任务不存在或已删除".into()));
    }
    Ok(())
}

pub(crate) fn ensure_workspace_exists(conn: &Connection, workspace_id: &str) -> AppResult<()> {
    let exists: Option<i64> = conn
        .query_row(
            "SELECT 1 FROM workspace_snapshots WHERE id = ?1",
            [workspace_id],
            |r| r.get(0),
        )
        .optional()?;
    if exists.is_none() {
        return Err(AppError::NotFound("关联工作现场不存在或已删除".into()));
    }
    Ok(())
}

pub(crate) fn split_tags(raw: Option<String>) -> Vec<String> {
    raw.map(|s| {
        s.split('\u{1f}')
            .map(str::trim)
            .filter(|tag| !tag.is_empty())
            .map(str::to_string)
            .collect()
    })
    .unwrap_or_default()
}

pub(crate) fn row_to_summary(row: &Row<'_>) -> rusqlite::Result<NoteSummary> {
    let preview: String = row.get(11)?;
    Ok(NoteSummary {
        id: row.get(0)?,
        title: row.get(1)?,
        excerpt: excerpt_of(&preview),
        pinned: row.get::<_, i64>(2)? != 0,
        favorite: row.get::<_, i64>(3)? != 0,
        task_id: row.get(4)?,
        workspace_id: row.get(5)?,
        source_capture_id: row.get(6)?,
        revision: row.get(7)?,
        created_at: row.get(8)?,
        updated_at: row.get(9)?,
        content_chars: row.get(10)?,
        category_id: row.get(12)?,
        tags: split_tags(row.get(13)?),
    })
}

pub(crate) fn row_to_note(row: &Row<'_>) -> rusqlite::Result<Note> {
    Ok(Note {
        id: row.get(0)?,
        title: row.get(1)?,
        content: row.get(2)?,
        pinned: row.get::<_, i64>(3)? != 0,
        favorite: row.get::<_, i64>(4)? != 0,
        task_id: row.get(5)?,
        workspace_id: row.get(6)?,
        source_capture_id: row.get(7)?,
        revision: row.get(8)?,
        created_at: row.get(9)?,
        updated_at: row.get(10)?,
        category_id: row.get(11)?,
        tags: split_tags(row.get(12)?),
    })
}

pub(crate) fn get_in_conn(conn: &Connection, id: &str) -> AppResult<Note> {
    conn.query_row(
        &format!("SELECT {} FROM notes WHERE id = ?1", NOTE_COLUMNS),
        [id],
        row_to_note,
    )
    .optional()?
    .ok_or_else(|| AppError::NotFound("笔记不存在或已删除".into()))
}

