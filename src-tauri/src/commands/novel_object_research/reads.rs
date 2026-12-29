//! 按项目/类型/稳定对象分页；目标消失后历史仍可读，原关联失效则拒绝当前笔记。
use super::*;
use crate::commands::novel_workspace::ensure_novel_project;

pub fn object_research_list_impl(
    db: &Db,
    project_id: &str,
    target_kind: Option<&str>,
    target_id: Option<&str>,
    limit: i64,
    offset: i64,
) -> AppResult<ObjectResearchPage> {
    if !(1..=MAX_HISTORY_LIMIT).contains(&limit) || !(0..=MAX_HISTORY_OFFSET).contains(&offset) {
        return Err(AppError::Validation("对象调研分页范围非法".into()));
    }
    db.with_read(|conn| {
        let tx = conn.unchecked_transaction()?;
        let mut items = list_object_research_for_notes_in_conn(
            &tx,
            project_id,
            target_kind,
            target_id,
            limit + 1,
            offset,
            None,
        )?;
        let has_more = items.len() > limit as usize;
        items.truncate(limit as usize);
        Ok(ObjectResearchPage {
            items,has_more,
            supports_request_id: source::supports_ui_request(&tx,source::ResearchKind::Object)?,
            supports_pending_operations: crate::commands::novel_pending_operations::available(&tx)?,
        })
    })
}

pub fn list_object_research_in_conn(
    conn: &Connection,
    project_id: &str,
    target_kind: Option<&str>,
    target_id: Option<&str>,
    limit: i64,
    offset: i64,
) -> AppResult<Vec<ObjectResearchRecord>> {
    list_object_research_for_notes_in_conn(
        conn,
        project_id,
        target_kind,
        target_id,
        limit,
        offset,
        None,
    )
}

/// 调用方持有读快照；可读笔记 ID 在 SQL 的 LIMIT/OFFSET 前过滤。
pub fn list_object_research_for_notes_in_conn(
    conn: &Connection,
    project_id: &str,
    target_kind: Option<&str>,
    target_id: Option<&str>,
    limit: i64,
    offset: i64,
    readable_notes_json: Option<&str>,
) -> AppResult<Vec<ObjectResearchRecord>> {
    ensure_novel_project(conn, project_id, false)?;
    validate_filter(target_kind, target_id)?;
    if !(1..=MAX_HISTORY_LIMIT + 1).contains(&limit) || !(0..=MAX_HISTORY_OFFSET).contains(&offset)
    {
        return Err(AppError::Validation("对象调研分页范围非法".into()));
    }
    let mut statement = conn.prepare(&format!(
        "WITH current_research_chapters AS ({}) {RECORD_COLUMNS}
         FROM novel_object_research a WHERE a.project_id=?1
             AND (?4 IS NULL OR a.target_kind=?4) AND (?5 IS NULL OR a.target_id=?5)
             AND (?6 IS NULL OR a.note_id IN (SELECT value FROM json_each(?6)))
         ORDER BY a.created_at DESC,a.id DESC LIMIT ?2 OFFSET ?3",
        source::CURRENT_RESEARCH_CHAPTERS
    ))?;
    let rows = statement.query_map(
        params![
            project_id,
            limit,
            offset,
            target_kind,
            target_id,
            readable_notes_json
        ],
        row_to_record,
    )?;
    Ok(rows.collect::<rusqlite::Result<Vec<_>>>()?)
}

const RECORD_COLUMNS: &str = "SELECT a.id,a.target_kind,a.target_id,a.target_title,
            CASE a.target_kind
              WHEN 'worldview' THEN EXISTS(SELECT 1 FROM novel_worldview_entries w
                WHERE w.project_id=a.project_id AND w.id=a.target_id)
              WHEN 'timeline_event' THEN EXISTS(SELECT 1 FROM novel_timeline_events e
                WHERE e.project_id=a.project_id AND e.id=a.target_id)
              WHEN 'scene' THEN EXISTS(SELECT 1 FROM novel_scene_plans s
                JOIN current_research_chapters c ON c.project_id=s.project_id AND c.id=s.chapter_id
                WHERE s.project_id=a.project_id AND s.id=a.target_id)
            END,a.link_id,a.note_id,a.note_revision,a.note_title,a.source_excerpts,
            a.applied_text,a.created_at,
            EXISTS(SELECT 1 FROM workspace_resource_links l JOIN notes n ON n.id=l.target
                WHERE l.id=a.link_id AND l.project_id=a.project_id
                    AND l.kind='note' AND n.id=a.note_id)";

fn row_to_record(row: &rusqlite::Row<'_>) -> rusqlite::Result<ObjectResearchRecord> {
    let raw: String = row.get(9)?;
    let source_excerpts = serde_json::from_str(&raw).map_err(|error| {
        rusqlite::Error::FromSqlConversionFailure(
            9,
            rusqlite::types::Type::Text,
            Box::new(error),
        )
    })?;
    Ok(ObjectResearchRecord {
        id: row.get(0)?,
        target_kind: row.get(1)?,
        target_id: row.get(2)?,
        target_title: row.get(3)?,
        target_available: row.get(4)?,
        link_id: row.get(5)?,
        note_id: row.get(6)?,
        note_revision: row.get(7)?,
        note_title: row.get(8)?,
        source_excerpts,
        applied_text: row.get(10)?,
        created_at: row.get(11)?,
        source_available: row.get(12)?,
    })
}

/// Return the exact immutable historical record. Check availability in this
/// transaction, not the state that was observed when the original save ran.
pub(super) fn read_object_research_receipt(
    conn: &Connection,
    project_id: &str,
    id: &str,
) -> AppResult<ObjectResearchRecord> {
    ensure_novel_project(conn,project_id,false)?;
    Ok(conn.query_row(
        &format!("WITH current_research_chapters AS ({}) {RECORD_COLUMNS}
            FROM novel_object_research a WHERE a.project_id=?1 AND a.id=?2",source::CURRENT_RESEARCH_CHAPTERS),
        params![project_id,id],row_to_record,
    )?)
}

pub fn read_object_research_note_in_conn(
    conn: &Connection,
    project_id: &str,
    record_id: &str,
) -> AppResult<Note> {
    ensure_novel_project(conn, project_id, false)?;
    let note_id: String = conn
        .query_row(
            "SELECT a.note_id FROM novel_object_research a
         JOIN workspace_resource_links l ON l.id=a.link_id AND l.project_id=a.project_id
             AND l.kind='note' AND l.target=a.note_id
         JOIN notes n ON n.id=a.note_id WHERE a.project_id=?1 AND a.id=?2",
            params![project_id, record_id],
            |row| row.get(0),
        )
        .optional()?
        .ok_or_else(|| AppError::NotFound("该对象调研来源已不可用".into()))?;
    crate::notes::store::get_in_conn(conn, &note_id)
}
