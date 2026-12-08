//! 章节移卷保留历史审校范围，但使超出范围的问题及父轮次版本失效。
use super::*;
use crate::agent_access::{Principal, Source};
pub fn novel_chapter_save_in_conn(
    conn: &Connection,
    id: Option<String>,
    project_id: String,
    volume_id: Option<String>,
    title: String,
    sort_order: Option<i64>,
) -> AppResult<NovelChapterSummary> {
    novel_chapter_save_with_actor_in_conn(
        conn,
        id,
        project_id,
        volume_id,
        title,
        sort_order,
        &Principal::local(Source::Ui),
    )
}
pub fn novel_chapter_save_with_actor_in_conn(
    conn: &Connection,
    id: Option<String>,
    project_id: String,
    volume_id: Option<String>,
    title: String,
    sort_order: Option<i64>,
    actor: &Principal,
) -> AppResult<NovelChapterSummary> {
    let volume = normalize_optional_id(volume_id.clone(), "所属卷")?;
    let before = id
        .as_deref()
        .map(str::trim)
        .filter(|id| !id.is_empty())
        .map(|id| read_chapter_summary_in_project(conn, project_id.trim(), id))
        .transpose()?;
    let references = if let Some(row) = before.as_ref().filter(|row| row.volume_id != volume) {
        Some(crate::commands::novel_revisions::capture_review_references(
            conn,
            project_id.trim(),
            crate::commands::novel_revisions::ReviewReferenceTarget::Chapter(&row.id),
        )?)
    } else {
        None
    };
    let saved =
        novel_chapter_save_data_in_conn(conn, id, project_id, volume_id, title, sort_order)?;
    if let Some(before) = references {
        crate::commands::novel_revisions::finish_review_chapter_volume_change(conn, before, actor)?;
    }
    Ok(saved)
}
fn novel_chapter_save_data_in_conn(
    conn: &Connection,
    id: Option<String>,
    project_id: String,
    volume_id: Option<String>,
    title: String,
    sort_order: Option<i64>,
) -> AppResult<NovelChapterSummary> {
    let title = validate_text(&title, "章节标题", MAX_NOVEL_TITLE_CHARS, false)?;
    let project_id = project_id.trim().to_string();
    if project_id.is_empty() {
        return Err(AppError::Validation("项目 ID 不能为空".into()));
    }
    let volume_id = normalize_optional_id(volume_id, "所属卷")?;
    let id = id.map(|s| s.trim().to_string()).filter(|s| !s.is_empty());

    let saved_id = (|| {
        ensure_novel_project(conn, &project_id, true)?;
        ensure_volume_belongs(conn, &project_id, volume_id.as_deref())?;
        let now = now_iso();
        match id {
            None => {
                let order = match sort_order {
                    Some(value) => validate_sort_order(value)?,
                    None => next_chapter_sort(conn, &project_id, volume_id.as_deref())?,
                };
                let id = uuid::Uuid::new_v4().to_string();
                conn.execute(
                    "INSERT INTO novel_chapters
                     (id, project_id, volume_id, title, content, word_count, content_sha256,
                      sort_order, created_at, updated_at)
                     VALUES (?1, ?2, ?3, ?4, '', 0, ?5, ?6, ?7, ?7)",
                    params![
                        id,
                        project_id,
                        volume_id,
                        title,
                        content_sha256(""),
                        order,
                        now
                    ],
                )?;
                Ok::<String, AppError>(id)
            }
            Some(id) => {
                let existing: Option<(String, i64)> = conn
                    .query_row(
                        "SELECT project_id, sort_order FROM novel_chapters WHERE id = ?1",
                        params![id],
                        |row| Ok((row.get(0)?, row.get(1)?)),
                    )
                    .optional()?;
                let Some((owner, current_order)) = existing else {
                    return Err(AppError::NotFound("章节不存在或已被删除".into()));
                };
                if owner != project_id {
                    return Err(AppError::Validation("章节不属于当前项目".into()));
                }
                super::chapter_merge::ensure_active_chapter_in_conn(conn, &project_id, &id)?;
                let order = match sort_order {
                    Some(value) => validate_sort_order(value)?,
                    None => current_order,
                };
                conn.execute(
                    "UPDATE novel_chapters
                     SET volume_id = ?2, title = ?3, sort_order = ?4, updated_at = ?5
                     WHERE id = ?1 AND project_id = ?6",
                    params![id, volume_id, title, order, now, project_id],
                )?;
                Ok::<String, AppError>(id)
            }
        }
    })()?;
    read_chapter_summary(conn, &saved_id)
}
