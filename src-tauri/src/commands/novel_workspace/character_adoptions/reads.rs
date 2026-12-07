//! 人物删除后仍可按项目和历史人物 ID 分页；当前笔记必须经原资源关联回查。
use super::*;

pub fn character_adoptions_list_impl(
    db: &Db,
    project_id: &str,
    character_id: Option<&str>,
    limit: i64,
    offset: i64,
) -> AppResult<CharacterAdoptionPage> {
    if !(1..=MAX_HISTORY_LIMIT).contains(&limit) || !(0..=MAX_HISTORY_OFFSET).contains(&offset) {
        return Err(AppError::Validation("人物来源分页范围非法".into()));
    }
    db.with_read(|conn| {
        let mut items =
            list_character_adoptions_in_conn(conn, project_id, character_id, limit + 1, offset)?;
        let has_more = items.len() > limit as usize;
        items.truncate(limit as usize);
        Ok(CharacterAdoptionPage { items, has_more })
    })
}

pub fn list_character_adoptions_in_conn(
    conn: &Connection,
    project_id: &str,
    character_id: Option<&str>,
    limit: i64,
    offset: i64,
) -> AppResult<Vec<CharacterAdoption>> {
    list_character_adoptions_for_notes_in_conn(conn, project_id, character_id, limit, offset, None)
}

/// Agent 在同一授权快照传入可读笔记 ID；过滤在 SQL 分页前执行。
pub fn list_character_adoptions_for_notes_in_conn(
    conn: &Connection,
    project_id: &str,
    character_id: Option<&str>,
    limit: i64,
    offset: i64,
    readable_notes_json: Option<&str>,
) -> AppResult<Vec<CharacterAdoption>> {
    ensure_novel_project(conn, project_id, false)?;
    if !(1..=MAX_HISTORY_LIMIT + 1).contains(&limit) || !(0..=MAX_HISTORY_OFFSET).contains(&offset)
    {
        return Err(AppError::Validation("人物来源分页范围非法".into()));
    }
    if let Some(id) = character_id {
        sources::validate_id(id)?;
    }
    let filter = if character_id.is_some() {
        "AND a.character_id=?4"
    } else {
        "AND ?4 IS NULL"
    };
    let sql = format!(
        "SELECT a.id,a.character_id,a.character_name,a.character_revision,
            EXISTS(SELECT 1 FROM novel_characters c WHERE c.id=a.character_id AND c.project_id=a.project_id),
            a.link_id,a.note_id,a.note_revision,a.note_title,a.field,a.source_excerpts,
            a.applied_text,a.created_at,
            EXISTS(SELECT 1 FROM workspace_resource_links l JOIN notes n ON n.id=l.target
                WHERE l.id=a.link_id AND l.project_id=a.project_id
                    AND l.kind='note' AND n.id=a.note_id)
         FROM novel_character_adoptions a WHERE a.project_id=?1 {filter}
             AND (?5 IS NULL OR a.note_id IN (SELECT value FROM json_each(?5)))
         ORDER BY a.created_at DESC,a.id DESC LIMIT ?2 OFFSET ?3"
    );
    let mut statement = conn.prepare(&sql)?;
    let rows = statement.query_map(
        params![project_id, limit, offset, character_id, readable_notes_json],
        |row| {
            let raw: String = row.get(10)?;
            let excerpts = serde_json::from_str(&raw).map_err(|error| {
                rusqlite::Error::FromSqlConversionFailure(
                    10,
                    rusqlite::types::Type::Text,
                    Box::new(error),
                )
            })?;
            Ok(CharacterAdoption {
                id: row.get(0)?,
                character_id: row.get(1)?,
                character_name: row.get(2)?,
                character_revision: row.get(3)?,
                character_available: row.get(4)?,
                link_id: row.get(5)?,
                note_id: row.get(6)?,
                note_revision: row.get(7)?,
                note_title: row.get(8)?,
                field: row.get(9)?,
                source_excerpts: excerpts,
                applied_text: row.get(11)?,
                created_at: row.get(12)?,
                source_available: row.get(13)?,
            })
        },
    )?;
    Ok(rows.collect::<rusqlite::Result<Vec<_>>>()?)
}

/// 调用方持有读快照，避免关联校验与完整笔记来自不同提交。
pub fn read_character_adoption_note_in_conn(
    conn: &Connection,
    project_id: &str,
    adoption_id: &str,
) -> AppResult<Note> {
    ensure_novel_project(conn, project_id, false)?;
    let note_id: String = conn
        .query_row(
            "SELECT a.note_id FROM novel_character_adoptions a
         JOIN workspace_resource_links l ON l.id=a.link_id AND l.project_id=a.project_id
             AND l.kind='note' AND l.target=a.note_id
         JOIN notes n ON n.id=a.note_id
         WHERE a.project_id=?1 AND a.id=?2",
            params![project_id, adoption_id],
            |row| row.get(0),
        )
        .optional()?
        .ok_or_else(|| AppError::NotFound("该人物来源已不可用".into()))?;
    crate::notes::store::get_in_conn(conn, &note_id)
}
