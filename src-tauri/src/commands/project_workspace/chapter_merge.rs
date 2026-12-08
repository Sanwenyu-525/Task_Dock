//! 作者确认合章：正文、不可变稿件、当前规划归属及来源同步在同一事务提交。
use super::*;
use crate::agent_access::{
    domains::{idempotency, revision},
    Principal, Source,
};
use crate::commands::novel_revisions as manuscript;

mod apply;
mod current_links;
mod snapshot;
mod types;
pub use types::*;

/// 由数据库迁移注册；备份依赖顺序须把合章账本放在快照和来源溯源之后。
pub const CHAPTER_MERGE_SCHEMA: &str = include_str!("chapter_merge/schema.sql");

fn checked_id(raw: &str) -> AppResult<String> {
    let id = raw.trim();
    if id.is_empty() || id.len() > 200 || id.chars().any(char::is_control) {
        return Err(AppError::Validation("合章的资源 ID 非法".into()));
    }
    Ok(id.into())
}

fn normalize_input(mut input: NovelChapterMergeInput) -> AppResult<NovelChapterMergeInput> {
    input.target_chapter_id = checked_id(&input.target_chapter_id)?;
    input.source_chapter_id = checked_id(&input.source_chapter_id)?;
    if input.target_chapter_id == input.source_chapter_id {
        return Err(AppError::Validation("请选择两个不同的现行章节".into()));
    }
    Ok(input)
}

/// 现行操作共用的显式门禁；旧稿件/审校证据读取仍可使用保留的原章节 ID。
pub fn ensure_active_chapter_in_conn(
    conn: &Connection,
    project_id: &str,
    chapter_id: &str,
) -> AppResult<()> {
    let active: bool = conn.query_row(
        "SELECT EXISTS(SELECT 1 FROM novel_active_chapters WHERE project_id=?1 AND id=?2)",
        params![project_id, chapter_id],
        |row| row.get(0),
    )?;
    if !active {
        return Err(AppError::NotFound("现行章节不存在或已合入其他章节".into()));
    }
    Ok(())
}

pub fn novel_chapter_merge_preview_impl(
    db: &Db,
    project_id: &str,
    input: NovelChapterMergeInput,
) -> AppResult<NovelChapterMergePreview> {
    let project = checked_id(project_id)?;
    let input = normalize_input(input)?;
    db.with_read(|conn| {
        let tx = conn.unchecked_transaction()?;
        let preview = snapshot::prepare_merge(&tx, &project, &input)?.preview;
        tx.commit()?;
        Ok(preview)
    })
}

pub fn novel_chapter_merge_apply_impl(
    db: &Db,
    project_id: &str,
    input: NovelChapterMergeInput,
    preview_hash: &str,
) -> AppResult<NovelChapterMergeResult> {
    let project = checked_id(project_id)?;
    let input = normalize_input(input)?;
    db.with_transaction(|conn| {
        let prepared = snapshot::prepare_merge(conn, &project, &input)?;
        if prepared.preview.preview_hash != preview_hash {
            return Err(AppError::Conflict(
                "正文、目录或关联已变化，请重新预览后确认合章".into(),
            ));
        }
        apply::apply_merge(conn, &project, prepared)
    })
}

pub fn novel_chapter_merge_list_impl(
    db: &Db,
    project_id: &str,
    chapter_id: &str,
) -> AppResult<Vec<NovelChapterMergeRecord>> {
    let project = checked_id(project_id)?;
    let chapter = checked_id(chapter_id)?;
    db.with_read(|conn| {
        ensure_novel_project(conn, &project, false)?;
        read_chapter_in_project(conn, &project, &chapter)?;
        let mut stmt = conn.prepare(
            "WITH RECURSIVE lineage(chapter_id) AS (
                SELECT ?2 UNION SELECT m.source_chapter_id FROM novel_chapter_merges m
                JOIN lineage l ON l.chapter_id=m.target_chapter_id WHERE m.project_id=?1
             ) SELECT m.* FROM novel_chapter_merges m WHERE m.project_id=?1
               AND m.target_chapter_id IN(SELECT chapter_id FROM lineage)
             ORDER BY m.created_at DESC,m.id DESC",
        )?;
        let rows = stmt.query_map(params![project, chapter], types::map_merge_record)?;
        Ok(rows.collect::<rusqlite::Result<Vec<_>>>()?)
    })
}

#[tauri::command]
pub fn novel_chapter_merge_preview(
    db: State<'_, Arc<Db>>,
    project_id: String,
    input: NovelChapterMergeInput,
) -> AppResult<NovelChapterMergePreview> {
    novel_chapter_merge_preview_impl(&db, &project_id, input)
}

#[tauri::command]
pub fn novel_chapter_merge_apply(
    db: State<'_, Arc<Db>>,
    project_id: String,
    input: NovelChapterMergeInput,
    preview_hash: String,
) -> AppResult<NovelChapterMergeResult> {
    novel_chapter_merge_apply_impl(&db, &project_id, input, &preview_hash)
}

#[tauri::command]
pub fn novel_chapter_merge_list(
    db: State<'_, Arc<Db>>,
    project_id: String,
    chapter_id: String,
) -> AppResult<Vec<NovelChapterMergeRecord>> {
    novel_chapter_merge_list_impl(&db, &project_id, &chapter_id)
}

#[cfg(test)]
mod tests;
