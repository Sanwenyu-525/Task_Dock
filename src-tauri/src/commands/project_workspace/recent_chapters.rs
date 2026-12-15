//! 最近章节投影：计数与窗口共享读取快照，不读取正文。
use super::*;
/// 概览最近编辑专用：按 `updated_at` 取最近章节，不依赖 sortOrder 的前 5000 条。
/// 返回复用 `NovelChapterList`；`truncated=true` 表示项目总章节数大于本次 limit。
pub fn novel_chapter_recent_list_impl(
    db: &Db,
    project_id: &str,
    limit: Option<u32>,
) -> AppResult<NovelChapterList> {
    db.with_read(|conn| {
        let tx = conn.unchecked_transaction()?;
        let value = novel_chapter_recent_list_in_conn(&tx, project_id, limit)?;
        tx.commit()?;
        Ok(value)
    })
}

pub fn novel_chapter_recent_list_in_conn(
    conn: &Connection,
    project_id: &str,
    limit: Option<u32>,
) -> AppResult<NovelChapterList> {
    let project_id = project_id.trim();
    ensure_novel_project(conn, project_id, false)?;
    let limit = limit.unwrap_or(20).clamp(1, 100);
    let total: i64 = conn.query_row(
        "SELECT COUNT(*) FROM novel_active_chapters WHERE project_id = ?1",
        params![project_id],
        |r| r.get(0),
    )?;
    let mut stmt = conn.prepare(
        "SELECT id, project_id, volume_id, title, word_count, sort_order,
                created_at, updated_at, content_sha256, target_words, goal_revision
         FROM novel_active_chapters WHERE project_id = ?1
         ORDER BY updated_at DESC, created_at DESC, id
         LIMIT ?2",
    )?;
    let rows = stmt.query_map(
        params![project_id, i64::from(limit)],
        row_to_chapter_summary,
    )?;
    let mut chapters = Vec::new();
    for row in rows {
        chapters.push(row.map_err(AppError::from)?);
    }
    Ok(NovelChapterList {
        truncated: total > i64::from(limit),
        chapters,
        volumes: None,
        page_tokens: None,
    })
}
