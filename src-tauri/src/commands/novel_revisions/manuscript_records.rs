//! 正文不可变快照的连接内核心，UI 与 CLI 共用。
use super::*;
use sha2::{Digest, Sha256};

pub fn content_hash(content: &str) -> String {
    let mut hasher = Sha256::new();
    hasher.update(content.as_bytes());
    hasher
        .finalize()
        .iter()
        .map(|byte| format!("{byte:02x}"))
        .collect()
}

pub fn snapshot_version(conn: &Connection, id: &str, created: &str) -> AppResult<i64> {
    Ok(
        crate::agent_access::domains::revision::read_revision_snapshot(
            conn,
            "novel.manuscript_revision",
            id,
            created,
        )?
        .revision,
    )
}
pub fn chapter_version(conn: &Connection, id: &str, updated: &str) -> AppResult<i64> {
    Ok(
        crate::agent_access::domains::revision::read_revision_snapshot(
            conn,
            "novel.chapter",
            id,
            updated,
        )?
        .revision,
    )
}
pub fn history_version(conn: &Connection, chapter: &str) -> AppResult<i64> {
    Ok(
        crate::agent_access::domains::revision::read_revision_snapshot(
            conn,
            "novel.manuscript_history",
            chapter,
            "",
        )?
        .revision,
    )
}
pub fn note_snapshot_write(
    conn: &Connection,
    id: &str,
    before: &str,
    after: &str,
    expected: Option<i64>,
    actor: &crate::agent_access::Principal,
) -> AppResult<i64> {
    crate::agent_access::domains::revision::bump_revision_from(
        conn,
        "novel.manuscript_revision",
        id,
        expected,
        actor,
        before,
        after,
        "",
    )
}
pub fn note_history_write(
    conn: &Connection,
    chapter: &str,
    actor: &crate::agent_access::Principal,
) -> AppResult<i64> {
    crate::agent_access::domains::revision::bump_revision_from(
        conn,
        "novel.manuscript_history",
        chapter,
        None,
        actor,
        "",
        "",
        "",
    )
}
pub fn check_manuscript_expected(actual: i64, expected: Option<i64>) -> AppResult<()> {
    if expected.is_some_and(|expected| expected != actual) {
        return Err(AppError::Conflict(
            "正文或稿件历史已变化，请重新读取并确认".into(),
        ));
    }
    Ok(())
}
pub fn insert_revision_record(
    conn: &Connection,
    project_id: &str,
    chapter_id: &str,
    content: &str,
    source: &str,
    note: &str,
    allow_empty: bool,
    actor: &crate::agent_access::Principal,
) -> AppResult<NovelManuscriptRevision> {
    let source = validate_enum(source, "快照来源", REVISION_SOURCES)?;
    let note = validate_text(note, "快照备注", MAX_NOTE, true)?;
    if !allow_empty {
        validate_snapshot_content(content)?;
    } else if content.len() > MAX_SNAPSHOT_BYTES || content.contains('\0') {
        return Err(AppError::Validation("当前正文无法创建快照".into()));
    }
    let count: i64 = conn.query_row(
        "SELECT COUNT(*) FROM novel_manuscript_revisions WHERE project_id = ?1 AND chapter_id = ?2",
        params![project_id, chapter_id],
        |row| row.get(0),
    )?;
    if count >= MAX_REVISIONS_PER_CHAPTER {
        return Err(AppError::Validation(format!(
            "每章最多保留 {MAX_REVISIONS_PER_CHAPTER} 个快照，请先整理历史版本"
        )));
    }
    let next_no: i64 = conn.query_row(
        "SELECT COALESCE(MAX(revision_no), 0) + 1
         FROM novel_manuscript_revisions WHERE project_id = ?1 AND chapter_id = ?2",
        params![project_id, chapter_id],
        |row| row.get(0),
    )?;
    let id = uuid::Uuid::new_v4().to_string();
    let now = now_iso();
    let created_by = if actor.actor_kind == crate::agent_access::ActorKind::Agent {
        actor.label()
    } else {
        "author".into()
    };
    let hash = content_hash(content);
    let word_count = count_words(content);
    let char_count = count_chars(content);
    conn.execute(
        "INSERT INTO novel_manuscript_revisions
         (id, project_id, chapter_id, revision_no, content, word_count, char_count,
          content_sha256, source, note, created_by, created_at)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12)",
        params![
            id, project_id, chapter_id, next_no, content, word_count, char_count, hash, source,
            note, created_by, now
        ],
    )?;
    // 快照创建时与当前正文一致是常态（手动/里程碑快照）；恢复前的 pre_restore
    // 在被恢复内容写回前也与当前正文一致。必须如实返回，不能固定为 false。
    let matches_current = conn
        .query_row(
            "SELECT content FROM novel_chapters WHERE id = ?1 AND project_id = ?2",
            params![chapter_id, project_id],
            |row| row.get::<_, String>(0),
        )
        .optional()?
        .is_some_and(|current| content_hash(&current) == hash);
    let revision = note_snapshot_write(conn, &id, "", &now, None, actor)?;
    note_history_write(conn, chapter_id, actor)?;
    Ok(NovelManuscriptRevision {
        revision,
        id,
        project_id: project_id.to_string(),
        chapter_id: chapter_id.to_string(),
        revision_no: next_no,
        word_count,
        char_count,
        content_sha256: hash,
        source,
        note,
        created_by,
        created_at: now,
        matches_current,
    })
}
