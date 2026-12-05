//! 快速笔记数据层：captures 领域。
//! 由 `store/mod.rs` 汇总；跨领域共享项见父模块。

use super::*;

// ── 收集箱转笔记 ────────────────────────────────────────────

pub(crate) fn find_by_source(conn: &Connection, capture_id: &str) -> AppResult<Option<Note>> {
    conn.query_row(
        &format!(
            "SELECT {} FROM notes WHERE source_capture_id = ?1",
            NOTE_COLUMNS
        ),
        [capture_id],
        row_to_note,
    )
    .optional()
    .map_err(AppError::from)
}

pub(crate) fn is_unique_violation(err: &rusqlite::Error) -> bool {
    matches!(
        err,
        rusqlite::Error::SqliteFailure(e, _)
            if e.code == rusqlite::ErrorCode::ConstraintViolation
    )
}

pub(crate) fn first_line_title(content: &str) -> String {
    let line = content.lines().next().unwrap_or("").trim();
    let title: String = line.chars().take(MAX_TITLE).collect();
    if title.is_empty() {
        "收集箱笔记".to_string()
    } else {
        title
    }
}

/// 把收集箱条目转为独立笔记。
///
/// - 原条目不做任何修改（默认保留在收集箱，用户可自行处理）；
/// - 同一 `capture_id` 重试只返回已有笔记（`duplicate = true`），不会重复创建；
/// - 链接条目的 URL / 备注会追加在正文末尾，正文原文完整保留。
pub fn convert_capture(db: &Db, capture_id: &str) -> AppResult<ConvertResult> {
    let capture_id = capture_id.trim();
    if capture_id.is_empty() {
        return Err(AppError::Validation("收集箱条目 ID 不能为空".into()));
    }

    match convert_capture_inner(db, capture_id) {
        Ok(result) => Ok(result),
        Err(AppError::Db(err)) if is_unique_violation(&err) => {
            // 并发竞争兜底：唯一索引命中说明另一请求已创建，按重复返回。
            match db.with_read(|conn| find_by_source(conn, capture_id))? {
                Some(note) => Ok(ConvertResult {
                    note,
                    duplicate: true,
                }),
                None => Err(AppError::Db(err)),
            }
        }
        Err(err) => Err(err),
    }
}

pub(crate) fn convert_capture_inner(db: &Db, capture_id: &str) -> AppResult<ConvertResult> {
    db.with_conn(|conn| {
        let tx = conn.unchecked_transaction()?;
        if let Some(note) = find_by_source(&tx, capture_id)? {
            tx.commit()?;
            return Ok(ConvertResult {
                note,
                duplicate: true,
            });
        }

        let item = tx
            .query_row(
                "SELECT content, url, note FROM quick_capture_items WHERE id = ?1",
                [capture_id],
                |r| {
                    Ok((
                        r.get::<_, String>(0)?,
                        r.get::<_, Option<String>>(1)?,
                        r.get::<_, Option<String>>(2)?,
                    ))
                },
            )
            .optional()?;
        let Some((content, url, note_text)) = item else {
            return Err(AppError::NotFound("收集箱条目不存在或已删除".into()));
        };

        let title = first_line_title(&content);
        let mut body = content;
        if let Some(url) = normalize_link(url) {
            if !body.contains(&url) {
                body.push_str("\n\n");
                body.push_str(&url);
            }
        }
        if let Some(extra) = normalize_link(note_text) {
            body.push_str("\n\n备注：");
            body.push_str(&extra);
        }
        validate(&title, &body)?;

        let now = now_iso();
        let note = Note {
            id: uuid::Uuid::new_v4().to_string(),
            title,
            content: body,
            pinned: false,
            favorite: false,
            task_id: None,
            workspace_id: None,
            source_capture_id: Some(capture_id.to_string()),
            revision: 1,
            created_at: now.clone(),
            updated_at: now,
            category_id: None,
            tags: Vec::new(),
        };
        tx.execute(
            "INSERT INTO notes (id, title, content, pinned, favorite, task_id, workspace_id, \
             source_capture_id, revision, created_at, updated_at) \
             VALUES (?1, ?2, ?3, 0, 0, NULL, NULL, ?4, 1, ?5, ?5)",
            params![
                note.id,
                note.title,
                note.content,
                note.source_capture_id,
                note.created_at
            ],
        )?;
        // 来源关系与笔记同事务写入：旧列 source_capture_id 保留为兼容读，
        // 新关系表承载转换来源与后续追加的顺序。
        tx.execute(
            "INSERT OR IGNORE INTO note_capture_sources \
             (note_id, capture_id, relation_kind, position, created_at) \
             VALUES (?1, ?2, 'converted_from', 0, ?3)",
            params![note.id, capture_id, note.created_at],
        )?;
        tx.commit()?;
        Ok(ConvertResult {
            note,
            duplicate: false,
        })
    })
}

