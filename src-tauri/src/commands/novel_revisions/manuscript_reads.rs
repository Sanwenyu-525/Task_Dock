//! 正文不可变快照的连接内核心，UI 与 CLI 共用。
use super::*;

pub fn read_chapter_state(
    conn: &Connection,
    project_id: &str,
    chapter_id: &str,
) -> AppResult<(String, String, String, i64, String)> {
    conn.query_row(
        "SELECT project_id, title, content, word_count, updated_at
         FROM novel_chapters WHERE id = ?1 AND project_id = ?2",
        params![chapter_id, project_id],
        |row| {
            Ok((
                row.get(0)?,
                row.get(1)?,
                row.get(2)?,
                row.get(3)?,
                row.get(4)?,
            ))
        },
    )
    .optional()?
    .ok_or_else(|| AppError::NotFound("章节不存在或已被删除".into()))
}

fn revision_meta_from_row(
    row: &Row<'_>,
    current_hash: &str,
) -> rusqlite::Result<NovelManuscriptRevision> {
    let hash: String = row.get("content_sha256")?;
    Ok(NovelManuscriptRevision {
        revision: 0,
        id: row.get("id")?,
        project_id: row.get("project_id")?,
        chapter_id: row.get("chapter_id")?,
        revision_no: row.get("revision_no")?,
        word_count: row.get("word_count")?,
        char_count: row.get("char_count")?,
        content_sha256: hash.clone(),
        source: row.get("source")?,
        note: row.get("note")?,
        created_by: row.get("created_by")?,
        created_at: row.get("created_at")?,
        matches_current: hash == current_hash,
    })
}

pub fn read_revision_meta(
    conn: &Connection,
    project_id: &str,
    revision_id: &str,
    current_hash: &str,
) -> AppResult<NovelManuscriptRevision> {
    let mut meta = conn
        .query_row(
            "SELECT id, project_id, chapter_id, revision_no, word_count, char_count,
                content_sha256, source, note, created_by, created_at
         FROM novel_manuscript_revisions
         WHERE id = ?1 AND project_id = ?2",
            params![revision_id, project_id],
            |row| revision_meta_from_row(row, current_hash),
        )
        .optional()?
        .ok_or_else(|| AppError::NotFound("正文快照不存在或已被删除".into()))?;
    meta.revision = snapshot_version(conn, &meta.id, &meta.created_at)?;
    Ok(meta)
}

pub fn revision_list_impl(
    db: &Db,
    project_id: &str,
    chapter_id: &str,
) -> AppResult<NovelManuscriptRevisionList> {
    db.with_read(|conn| {
        let tx = conn.unchecked_transaction()?;
        let result = revision_list_in_conn(&tx, project_id, chapter_id)?;
        tx.commit()?;
        Ok(result)
    })
}

pub fn revision_list_in_conn(
    conn: &Connection,
    project_id: &str,
    chapter_id: &str,
) -> AppResult<NovelManuscriptRevisionList> {
    ensure_novel_project(conn, project_id, false)?;
    ensure_chapter(conn, project_id, chapter_id)?;
    let (owner, title, content, word_count, updated_at) =
        read_chapter_state(conn, project_id, chapter_id)?;
    if owner != project_id {
        return Err(AppError::Validation("章节不属于当前项目".into()));
    }
    let current_hash = content_hash(&content);
    let char_count = count_chars(&content);
    let revisions = {
        let mut stmt = conn.prepare(
            "SELECT id, project_id, chapter_id, revision_no, word_count, char_count,
                        content_sha256, source, note, created_by, created_at
                 FROM novel_manuscript_revisions
                 WHERE project_id = ?1 AND chapter_id = ?2
                 ORDER BY revision_no DESC, created_at DESC",
        )?;
        let rows = stmt.query_map(params![project_id, chapter_id], |row| {
            revision_meta_from_row(row, &current_hash)
        })?;
        let mut out = Vec::new();
        for row in rows {
            let mut row = row?;
            row.revision = snapshot_version(conn, &row.id, &row.created_at)?;
            out.push(row);
        }
        out
    };
    Ok(NovelManuscriptRevisionList {
        chapter: NovelRevisionChapterInfo {
            revision: chapter_version(conn, chapter_id, &updated_at)?,
            history_revision: history_version(conn, chapter_id)?,
            id: chapter_id.to_string(),
            title,
            word_count,
            char_count,
            content_sha256: current_hash,
            updated_at,
            revision_count: revisions.len() as i64,
        },
        revisions,
    })
}

pub fn revision_get_impl(
    db: &Db,
    project_id: &str,
    revision_id: &str,
) -> AppResult<NovelManuscriptRevisionDetail> {
    db.with_read(|conn| {
        let tx = conn.unchecked_transaction()?;
        let result = revision_get_in_conn(&tx, project_id, revision_id)?;
        tx.commit()?;
        Ok(result)
    })
}

pub fn revision_get_in_conn(
    conn: &Connection,
    project_id: &str,
    revision_id: &str,
) -> AppResult<NovelManuscriptRevisionDetail> {
    ensure_novel_project(conn, project_id, false)?;
    let (chapter_id, content, hash) = conn
        .query_row(
            "SELECT chapter_id, content, content_sha256
                 FROM novel_manuscript_revisions WHERE id = ?1 AND project_id = ?2",
            params![revision_id, project_id],
            |row| {
                Ok((
                    row.get::<_, String>(0)?,
                    row.get::<_, String>(1)?,
                    row.get::<_, String>(2)?,
                ))
            },
        )
        .optional()?
        .ok_or_else(|| AppError::NotFound("正文快照不存在或已被删除".into()))?;
    if content_hash(&content) != hash {
        return Err(AppError::Validation(
            "正文快照校验失败，内容可能已损坏，请从备份恢复".into(),
        ));
    }
    let current: String = conn.query_row(
        "SELECT content FROM novel_chapters WHERE id = ?1 AND project_id = ?2",
        params![chapter_id, project_id],
        |row| row.get(0),
    )?;
    let current_hash = content_hash(&current);
    let meta = read_revision_meta(conn, project_id, revision_id, &current_hash)?;
    Ok(NovelManuscriptRevisionDetail {
        revision: meta,
        content,
    })
}
