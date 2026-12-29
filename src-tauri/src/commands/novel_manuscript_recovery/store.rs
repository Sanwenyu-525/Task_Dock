use super::{RecoveryDetail, RecoveryMeta, RecoveryWrite};
use crate::agents::now_iso;
use crate::commands::project_workspace::{self as workspace, MAX_CHAPTER_CONTENT_BYTES};
use crate::error::{AppError, AppResult};
use rusqlite::{params, Connection, OptionalExtension};

const COLUMNS: &str = "id,project_id,chapter_id,sequence,base_sha256,content_sha256,updated_at,selection_start,selection_end,scroll_top";
const MAX_SAFE_INTEGER: i64 = 9_007_199_254_740_991;
const MAX_RECOVERY_BYTES: i64 = 64 * 1024 * 1024;
const MAX_CHAPTER_DRAFTS: i64 = 20;

pub(super) fn ensure_scope(
    conn: &Connection,
    project: &str,
    chapter: &str,
    write: bool,
) -> AppResult<()> {
    workspace::ensure_novel_project(conn, project, write)?;
    workspace::read_chapter_summary_in_project(conn, project, chapter)?;
    Ok(())
}

fn row_meta(row: &rusqlite::Row<'_>) -> rusqlite::Result<RecoveryMeta> {
    Ok(RecoveryMeta {
        id: row.get(0)?,
        project_id: row.get(1)?,
        chapter_id: row.get(2)?,
        sequence: row.get(3)?,
        base_sha256: row.get(4)?,
        content_sha256: row.get(5)?,
        updated_at: row.get(6)?,
        selection_start: row.get(7)?,
        selection_end: row.get(8)?,
        scroll_top: row.get(9)?,
        owner_active: false,
    })
}

fn missing() -> AppError {
    AppError::NotFound("本机恢复草稿不存在或已处理".into())
}
fn stale() -> AppError {
    AppError::Conflict("恢复草稿已变化，请重新读取后再操作".into())
}

pub fn list_in_conn(
    conn: &Connection,
    project: &str,
    chapter: &str,
) -> AppResult<Vec<RecoveryMeta>> {
    ensure_scope(conn, project, chapter, false)?;
    let mut stmt = conn.prepare(&format!(
        "SELECT {COLUMNS} FROM novel_manuscript_recovery_drafts
         WHERE project_id=?1 AND chapter_id=?2 AND cleared=0 ORDER BY updated_at DESC,id"
    ))?;
    let rows = stmt.query_map(params![project, chapter], row_meta)?;
    Ok(rows.collect::<rusqlite::Result<Vec<_>>>()?)
}

pub fn get_in_conn(
    conn: &Connection,
    project: &str,
    chapter: &str,
    id: &str,
    expected: i64,
) -> AppResult<RecoveryDetail> {
    ensure_scope(conn, project, chapter, false)?;
    let detail = conn
        .query_row(
            &format!(
                "SELECT {COLUMNS},content FROM novel_manuscript_recovery_drafts
         WHERE id=?1 AND project_id=?2 AND chapter_id=?3 AND cleared=0"
            ),
            params![id, project, chapter],
            |row| {
                Ok(RecoveryDetail {
                    meta: row_meta(row)?,
                    content: row.get(10)?,
                })
            },
        )
        .optional()?
        .ok_or_else(missing)?;
    if detail.meta.sequence != expected {
        return Err(stale());
    }
    if workspace::content_sha256(&detail.content) != detail.meta.content_sha256 {
        return Err(AppError::Validation("恢复草稿校验失败，无法载入".into()));
    }
    Ok(detail)
}

fn validate(input: &RecoveryWrite) -> AppResult<String> {
    if uuid::Uuid::parse_str(&input.id).is_err()
        || input.sequence <= 0
        || input.sequence > MAX_SAFE_INTEGER
    {
        return Err(AppError::Validation("恢复草稿标识或序号无效".into()));
    }
    if input.base_sha256.len() != 64 || !input.base_sha256.bytes().all(|b| b.is_ascii_hexdigit()) {
        return Err(AppError::Validation("缺少有效的正文基线校验值".into()));
    }
    if input.content.len() > MAX_CHAPTER_CONTENT_BYTES || input.content.contains('\0') {
        return Err(AppError::Validation(
            "恢复草稿超过8 MiB或含非法控制字符".into(),
        ));
    }
    let length = input.content.encode_utf16().count() as i64;
    if input.selection_start < 0
        || input.selection_end < input.selection_start
        || input.selection_end > length
        || !input.scroll_top.is_finite()
        || input.scroll_top < 0.0
    {
        return Err(AppError::Validation("恢复草稿的选区或滚动位置无效".into()));
    }
    Ok(workspace::content_sha256(&input.content))
}

/// 调用方持有写事务。只借用正文，不在校验或回包中复制全文。
pub fn write_in_conn(conn: &Connection, input: &RecoveryWrite) -> AppResult<RecoveryMeta> {
    let hash = validate(input)?;
    ensure_scope(conn, &input.project_id, &input.chapter_id, true)?;
    workspace::chapter_merge::ensure_active_chapter_in_conn(
        conn,
        &input.project_id,
        &input.chapter_id,
    )?;
    let existing = conn
        .query_row(
            &format!("SELECT {COLUMNS},cleared FROM novel_manuscript_recovery_drafts WHERE id=?1"),
            [&input.id],
            |row| Ok((row_meta(row)?, row.get::<_, bool>(10)?)),
        )
        .optional()?;
    if let Some((meta, cleared)) = &existing {
        if meta.project_id != input.project_id || meta.chapter_id != input.chapter_id {
            return Err(missing());
        }
        if input.sequence < meta.sequence || (input.sequence == meta.sequence && *cleared) {
            return Err(stale());
        }
        if input.sequence == meta.sequence {
            if meta.content_sha256 != hash
                || meta.base_sha256 != input.base_sha256.to_ascii_lowercase()
                || meta.selection_start != input.selection_start
                || meta.selection_end != input.selection_end
                || meta.scroll_top != input.scroll_top
            {
                return Err(stale());
            }
            return Ok(meta.clone());
        }
    }
    let (count, bytes): (i64, i64) = conn.query_row(
        "SELECT COALESCE(SUM(CASE WHEN project_id=?1 AND chapter_id=?2 THEN 1 ELSE 0 END),0),
                COALESCE(SUM(content_bytes),0)
         FROM novel_manuscript_recovery_drafts WHERE cleared=0 AND id<>?3",
        params![input.project_id, input.chapter_id, input.id],
        |row| Ok((row.get(0)?, row.get(1)?)),
    )?;
    if count >= MAX_CHAPTER_DRAFTS || bytes + input.content.len() as i64 > MAX_RECOVERY_BYTES {
        return Err(AppError::Overloaded(
            "本机恢复草稿已达容量上限，请先处理已有草稿".into(),
        ));
    }
    let base = input.base_sha256.to_ascii_lowercase();
    let now = now_iso();
    conn.execute(
        "INSERT INTO novel_manuscript_recovery_drafts
         (id,project_id,chapter_id,sequence,base_sha256,content_sha256,content,selection_start,selection_end,scroll_top,updated_at,content_bytes)
         VALUES (?1,?2,?3,?4,?5,?6,?7,?8,?9,?10,?11,?12)
         ON CONFLICT(id) DO UPDATE SET sequence=excluded.sequence,base_sha256=excluded.base_sha256,
           content_sha256=excluded.content_sha256,content=excluded.content,selection_start=excluded.selection_start,
           selection_end=excluded.selection_end,scroll_top=excluded.scroll_top,updated_at=excluded.updated_at,
           content_bytes=excluded.content_bytes,cleared=0",
        params![input.id,input.project_id,input.chapter_id,input.sequence,base,hash,input.content,
            input.selection_start,input.selection_end,input.scroll_top,now,input.content.len() as i64])?;
    Ok(RecoveryMeta {
        id: input.id.clone(),
        project_id: input.project_id.clone(),
        chapter_id: input.chapter_id.clone(),
        sequence: input.sequence,
        base_sha256: base,
        content_sha256: hash,
        updated_at: now,
        selection_start: input.selection_start,
        selection_end: input.selection_end,
        scroll_top: input.scroll_top,
        owner_active: false,
    })
}

/// 保留序号水位，迟到的同序号写入不得让已清除内容复活。
pub fn clear_in_conn(
    conn: &Connection,
    project: &str,
    chapter: &str,
    id: &str,
    expected: i64,
) -> AppResult<()> {
    ensure_scope(conn, project, chapter, true)?;
    workspace::chapter_merge::ensure_active_chapter_in_conn(conn, project, chapter)?;
    let current = conn.query_row(
        "SELECT sequence FROM novel_manuscript_recovery_drafts WHERE id=?1 AND project_id=?2 AND chapter_id=?3",
        params![id,project,chapter], |row| row.get::<_, i64>(0)).optional()?.ok_or_else(missing)?;
    if current != expected {
        return Err(stale());
    }
    conn.execute(
        "UPDATE novel_manuscript_recovery_drafts SET content='',content_bytes=0,cleared=1,updated_at=?4
         WHERE id=?1 AND project_id=?2 AND chapter_id=?3",
        params![id,project,chapter,now_iso()])?;
    Ok(())
}

fn expected_body_hash(raw: &str) -> AppResult<String> {
    if raw.len() != 64 || !raw.bytes().all(|byte| byte.is_ascii_hexdigit()) {
        return Err(AppError::Validation(
            "缺少有效的正文及恢复副本校验值，未清理恢复稿".into(),
        ));
    }
    Ok(raw.to_ascii_lowercase())
}

fn saved_body_conflict() -> AppError {
    AppError::Conflict(
        "content_conflict: 当前正式稿或恢复副本已变化，原恢复稿仍保留，请重新审阅".into(),
    )
}

/// 必须由调用方持有 SQLite IMMEDIATE 写事务。只自动清理仍与实际权威正文
/// 逐字相同的同一份恢复副本；哈希缓存、另一次只读预览都不能替代这里的校验。
pub fn clear_saved_in_conn(
    conn: &Connection,
    project: &str,
    chapter: &str,
    id: &str,
    expected_sequence: i64,
    expected_formal_sha256: &str,
    expected_recovery_sha256: &str,
) -> AppResult<()> {
    ensure_scope(conn, project, chapter, true)?;
    workspace::chapter_merge::ensure_active_chapter_in_conn(conn, project, chapter)?;
    let formal_hash = expected_body_hash(expected_formal_sha256)?;
    let recovery_hash = expected_body_hash(expected_recovery_sha256)?;
    if formal_hash != recovery_hash {
        return Err(saved_body_conflict());
    }
    let (sequence, cleared, stored_recovery_hash, recovery_content): (i64, bool, String, String) =
        conn.query_row(
            "SELECT sequence,cleared,content_sha256,content
             FROM novel_manuscript_recovery_drafts
             WHERE id=?1 AND project_id=?2 AND chapter_id=?3",
            params![id, project, chapter],
            |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?, row.get(3)?)),
        )
        .optional()?
        .ok_or_else(missing)?;
    if sequence != expected_sequence {
        return Err(stale());
    }
    if !stored_recovery_hash.eq_ignore_ascii_case(&recovery_hash) {
        return Err(saved_body_conflict());
    }
    // A replay of the already-cleared exact version does not destroy any
    // further data, does not update its tombstone, and cannot clear newer seq.
    if cleared {
        return Ok(());
    }
    if workspace::content_sha256(&recovery_content) != recovery_hash {
        return Err(saved_body_conflict());
    }
    let formal = workspace::read_chapter_in_project(conn, project, chapter)?;
    let actual_formal_hash = workspace::content_sha256(&formal.content);
    // Legacy NULL hashes are calculated by read_chapter_in_project; a stale
    // non-null hash is not accepted in place of the actual manuscript body.
    if actual_formal_hash != formal_hash
        || formal.summary.content_sha256.as_deref() != Some(actual_formal_hash.as_str())
        || formal.content != recovery_content
    {
        return Err(saved_body_conflict());
    }
    clear_in_conn(conn, project, chapter, id, expected_sequence)
}

/// 仅回收本进程明确释放的水位；其他进程的会话不在本机注册表里，不能反推其失活。
pub(super) fn prune_cleared_in_conn(conn: &Connection, released_ids: &[String]) -> AppResult<()> {
    for id in released_ids {
        conn.execute(
            "DELETE FROM novel_manuscript_recovery_drafts WHERE id=?1 AND cleared=1",
            [id],
        )?;
    }
    Ok(())
}
