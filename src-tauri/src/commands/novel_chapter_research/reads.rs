//! 读快照内分页并计算当前位置；每页同一章只读/哈希一次，不自动重定位旧锚点。
use super::*;
use crate::commands::novel_workspace::ensure_novel_project;
use crate::commands::project_workspace::content_sha256;
use std::collections::HashMap;

pub fn chapter_research_list_impl(
    db: &Db,
    project_id: &str,
    chapter_id: Option<&str>,
    limit: i64,
    offset: i64,
) -> AppResult<ChapterResearchPage> {
    if !(1..=MAX_HISTORY_LIMIT).contains(&limit) || !(0..=MAX_HISTORY_OFFSET).contains(&offset) {
        return Err(AppError::Validation("本章调研分页范围非法".into()));
    }
    db.with_read(|conn| {
        let tx = conn.unchecked_transaction()?;
        let mut items = list_chapter_research_for_notes_in_conn(
            &tx,
            project_id,
            chapter_id,
            limit + 1,
            offset,
            None,
        )?;
        let has_more = items.len() > limit as usize;
        items.truncate(limit as usize);
        Ok(ChapterResearchPage {
            items,has_more,
            supports_request_id: source::supports_ui_request(&tx,source::ResearchKind::Chapter)?,
            supports_pending_operations: crate::commands::novel_pending_operations::available(&tx)?,
        })
    })
}

pub fn list_chapter_research_in_conn(
    conn: &Connection,
    project_id: &str,
    chapter_id: Option<&str>,
    limit: i64,
    offset: i64,
) -> AppResult<Vec<ChapterResearchRecord>> {
    list_chapter_research_for_notes_in_conn(conn, project_id, chapter_id, limit, offset, None)
}

/// 调用方持有读快照；按 note ID 权限过滤在分页前完成，空数组不暴露任何记录。
pub fn list_chapter_research_for_notes_in_conn(
    conn: &Connection,
    project_id: &str,
    chapter_id: Option<&str>,
    limit: i64,
    offset: i64,
    readable_notes_json: Option<&str>,
) -> AppResult<Vec<ChapterResearchRecord>> {
    ensure_novel_project(conn, project_id, false)?;
    if !(1..=MAX_HISTORY_LIMIT + 1).contains(&limit) || !(0..=MAX_HISTORY_OFFSET).contains(&offset)
    {
        return Err(AppError::Validation("本章调研分页范围非法".into()));
    }
    if let Some(id) = chapter_id {
        source::validate_id(id)?;
    }
    let filter = if chapter_id.is_some() {
        "AND a.chapter_id=?4"
    } else {
        "AND ?4 IS NULL"
    };
    let sql = format!(
        "{RECORD_COLUMNS}
         FROM novel_chapter_research a WHERE a.project_id=?1 {filter}
             AND (?5 IS NULL OR a.note_id IN (SELECT value FROM json_each(?5)))
         ORDER BY a.created_at DESC,a.id DESC LIMIT ?2 OFFSET ?3"
    );
    let mut statement = conn.prepare(&sql)?;
    let mut items = statement
        .query_map(
            params![project_id, limit, offset, chapter_id, readable_notes_json],
            row_to_record,
        )?
        .collect::<rusqlite::Result<Vec<_>>>()?;
    let mut chapters = HashMap::new();
    for item in &mut items {
        if !chapters.contains_key(&item.chapter_id) {
            let body=source::current_research_chapter_content(conn,project_id,&item.chapter_id)?;
            chapters.insert(
                item.chapter_id.clone(),
                body.map(|body| content_sha256(&body)),
            );
        }
        let current = chapters.get(&item.chapter_id).and_then(Option::as_deref);
        item.chapter_available = current.is_some();
        item.location_current = current == Some(item.content_sha256.as_str());
    }
    Ok(items)
}

const RECORD_COLUMNS: &str = "SELECT a.id,a.chapter_id,a.chapter_title,a.content_sha256,a.anchor_start,a.anchor_end,
            a.anchor_text,a.link_id,a.note_id,a.note_revision,a.note_title,a.source_excerpts,
            a.applied_text,a.created_at,
            EXISTS(SELECT 1 FROM workspace_resource_links l JOIN notes n ON n.id=l.target
                WHERE l.id=a.link_id AND l.project_id=a.project_id
                    AND l.kind='note' AND n.id=a.note_id)";

/// Exact committed row only; do not re-execute the write against a new body.
/// Recompute current chapter availability/hash and original association state
/// while retaining the historical titles, anchor, note revision and excerpts.
pub(super) fn read_chapter_research_receipt(
    conn: &Connection,
    project_id: &str,
    id: &str,
) -> AppResult<ChapterResearchRecord> {
    ensure_novel_project(conn,project_id,false)?;
    let mut row=conn.query_row(
        &format!("{RECORD_COLUMNS} FROM novel_chapter_research a WHERE a.project_id=?1 AND a.id=?2"),
        params![project_id,id],row_to_record,
    )?;
    let current=source::current_research_chapter_content(conn,project_id,&row.chapter_id)?;
    row.chapter_available=current.is_some();
    row.location_current=current.as_deref().map(content_sha256).as_deref()==Some(row.content_sha256.as_str());
    Ok(row)
}

fn row_to_record(row: &rusqlite::Row<'_>) -> rusqlite::Result<ChapterResearchRecord> {
    let anchor = row
        .get::<_, Option<u32>>(4)?
        .map(|start| {
            Ok::<_, rusqlite::Error>(ChapterResearchAnchor {
                start,
                end: row.get(5)?,
                text: row.get(6)?,
            })
        })
        .transpose()?;
    let raw: String = row.get(11)?;
    let source_excerpts = serde_json::from_str(&raw).map_err(|error| {
        rusqlite::Error::FromSqlConversionFailure(11, rusqlite::types::Type::Text, Box::new(error))
    })?;
    Ok(ChapterResearchRecord {
        id: row.get(0)?,
        chapter_id: row.get(1)?,
        chapter_title: row.get(2)?,
        chapter_available: false,
        location_current: false,
        content_sha256: row.get(3)?,
        anchor,
        link_id: row.get(7)?,
        note_id: row.get(8)?,
        note_revision: row.get(9)?,
        note_title: row.get(10)?,
        source_excerpts,
        applied_text: row.get(12)?,
        created_at: row.get(13)?,
        source_available: row.get(14)?,
    })
}

/// 当前原笔记只经最初的关联 ID 回查；删章不妨碍有权项目查看仍有效来源。
pub fn read_chapter_research_note_in_conn(
    conn: &Connection,
    project_id: &str,
    record_id: &str,
) -> AppResult<Note> {
    ensure_novel_project(conn, project_id, false)?;
    let note_id: String = conn
        .query_row(
            "SELECT a.note_id FROM novel_chapter_research a
         JOIN workspace_resource_links l ON l.id=a.link_id AND l.project_id=a.project_id
             AND l.kind='note' AND l.target=a.note_id
         JOIN notes n ON n.id=a.note_id WHERE a.project_id=?1 AND a.id=?2",
            params![project_id, record_id],
            |row| row.get(0),
        )
        .optional()?
        .ok_or_else(|| AppError::NotFound("该本章调研来源已不可用".into()))?;
    crate::notes::store::get_in_conn(conn, &note_id)
}
