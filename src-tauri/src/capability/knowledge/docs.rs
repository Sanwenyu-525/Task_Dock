//! 文档列表、详情与分块。

use super::*;

/// 文档详情。`project_id` 非空时按项目视图过滤，不可见与不存在同文案。
pub fn get_document_impl(
    db: &Db,
    id: &str,
    project_id: Option<&str>,
) -> AppResult<KnowledgeDocumentDetail> {
    let project = normalize_project_ref(project_id);
    db.with_read(|conn| {
        let sql = format!(
            "SELECT {}, d.content FROM knowledge_documents d \
             JOIN knowledge_bases kb ON kb.id = d.kb_id \
             WHERE d.id=?1 AND (?2 IS NULL OR {})",
            doc_columns("d"),
            project_doc_visibility("d", "kb", 2)
        );
        let (doc, content): (KnowledgeDocument, String) = conn
            .query_row(&sql, params![id, project], |row| {
                Ok((row_to_doc(row)?, row.get::<_, String>(15)?))
            })
            .optional()?
            .ok_or_else(|| AppError::NotFound(format!("知识文档不存在: {id}")))?;
        let links = read_links(conn, id, project)?;
        let truncated = content.len() > 1024 * 1024;
        let content = if truncated {
            cap_at_bytes(content, 1024 * 1024)
        } else {
            content
        };
        Ok(KnowledgeDocumentDetail {
            document: doc,
            content,
            truncated,
            links,
        })
    })
}

pub fn cap_at_bytes(mut text: String, max: usize) -> String {
    if text.len() <= max {
        return text;
    }
    let mut end = max;
    while end > 0 && !text.is_char_boundary(end) {
        end -= 1;
    }
    text.truncate(end);
    text
}

/// 文档分块的只读分页（索引诊断）。
///
/// - 使用 `db.with_read()`，不写表、不更新时间戳/状态；
/// - `project_id` 非空时复用 `project_doc_visibility()`：不可见与不存在同一 NotFound；
/// - count 与 page 使用同一可见性谓词，`ORDER BY ordinal ASC`；
/// - limit clamp 到 1..=100，LIMIT/OFFSET 参数化绑定。
pub fn get_document_chunks_impl(
    db: &Db,
    doc_id: &str,
    project_id: Option<&str>,
    offset: usize,
    limit: usize,
) -> AppResult<KnowledgeDocumentChunkPage> {
    let limit = limit.clamp(1, 100);
    let project = normalize_project_ref(project_id);
    db.with_read(|conn| {
        let visibility = project_doc_visibility("d", "kb", 2);
        let exists: bool = conn.query_row(
            &format!(
                "SELECT EXISTS(SELECT 1 FROM knowledge_documents d \
                 JOIN knowledge_bases kb ON kb.id = d.kb_id \
                 WHERE d.id = ?1 AND (?2 IS NULL OR {visibility}))"
            ),
            params![doc_id, project],
            |r| r.get(0),
        )?;
        if !exists {
            // 不可见与不存在使用同一文案，避免跨项目探测存在性。
            return Err(AppError::NotFound(format!("知识文档不存在: {doc_id}")));
        }
        let total: i64 = conn.query_row(
            &format!(
                "SELECT COUNT(*) FROM knowledge_chunks c \
                 JOIN knowledge_documents d ON d.id = c.doc_id \
                 JOIN knowledge_bases kb ON kb.id = d.kb_id \
                 WHERE c.doc_id = ?1 AND (?2 IS NULL OR {visibility})"
            ),
            params![doc_id, project],
            |r| r.get(0),
        )?;
        let mut stmt = conn.prepare(&format!(
            "SELECT c.ordinal, c.start_offset, c.content FROM knowledge_chunks c \
             JOIN knowledge_documents d ON d.id = c.doc_id \
             JOIN knowledge_bases kb ON kb.id = d.kb_id \
             WHERE c.doc_id = ?1 AND (?2 IS NULL OR {visibility}) \
             ORDER BY c.ordinal ASC LIMIT ?3 OFFSET ?4"
        ))?;
        let rows = stmt.query_map(
            params![doc_id, project, limit as i64, offset as i64],
            |row| {
                Ok(KnowledgeDocumentChunk {
                    ordinal: row.get(0)?,
                    start_offset: row.get(1)?,
                    content: row.get(2)?,
                })
            },
        )?;
        let chunks = rows.collect::<Result<Vec<_>, _>>()?;
        let has_more = offset.saturating_add(chunks.len()) < total as usize;
        Ok(KnowledgeDocumentChunkPage {
            chunks,
            total,
            offset,
            limit,
            has_more,
        })
    })
}

// ── 导入 ───────────────────────────────────────────────────────────

pub fn count_docs(conn: &Connection, kb_id: &str) -> AppResult<i64> {
    conn.query_row(
        "SELECT COUNT(*) FROM knowledge_documents WHERE kb_id = ?1",
        [kb_id],
        |r| r.get(0),
    )
    .map_err(AppError::from)
}

/// 按内容哈希查重（同库）。
pub fn find_duplicate(
    conn: &Connection,
    kb_id: &str,
    hash: &str,
    exclude: Option<&str>,
) -> AppResult<Option<String>> {
    conn.query_row(
        "SELECT id FROM knowledge_documents WHERE kb_id=?1 AND content_hash=?2 \
         AND (?3 IS NULL OR id <> ?3) LIMIT 1",
        params![kb_id, hash, exclude],
        |r| r.get::<_, String>(0),
    )
    .optional()
    .map_err(AppError::from)
}

/// 写文档并建立索引（调用方负责事务）。
#[allow(clippy::too_many_arguments)]
pub fn upsert_and_index(
    conn: &Connection,
    doc_id: &str,
    kb_id: &str,
    title: &str,
    source_kind: &str,
    source_mode: &str,
    source_path: Option<&str>,
    managed_rel: Option<&str>,
    mime: &str,
    content: &str,
    hash: &str,
    now: &str,
    existing: Option<&str>,
) -> AppResult<()> {
    let size = content.len() as i64;
    if let Some(id) = existing {
        let document = read_doc(conn, id)?;
        if document.content_hash != hash {
            let message = if document.source_mode == "imported"
                && matches!(document.source_kind.as_str(), "file" | "folder")
            {
                "此文档以托管副本为准。再次导入原件不会替换已有快照，可在文档诊断中检查托管副本"
            } else {
                "[source_changed] 来源已更新，请在文档诊断中查看变化并确认更新知识快照"
            };
            return Err(AppError::Conflict(message.into()));
        }
        conn.execute(
            "UPDATE knowledge_documents SET title=?2, source_kind=?3, source_mode=?4, source_path=?5, \
             managed_rel_path=?6, mime=?7, size_bytes=?8, content=?9, content_hash=?10, status='pending', \
             error='', updated_at=?11 WHERE id=?1",
            params![
                id, title, source_kind, source_mode, source_path, managed_rel, mime, size, content,
                hash, now
            ],
        )?;
    } else {
        conn.execute(
            "INSERT INTO knowledge_documents(id,kb_id,title,source_kind,source_mode,source_path,managed_rel_path,mime,size_bytes,content,content_hash,status,error,chunk_count,indexed_at,created_at,updated_at)
             VALUES (?1,?2,?3,?4,?5,?6,?7,?8,?9,?10,?11,'pending','',0,NULL,?12,?12)",
            params![
                doc_id, kb_id, title, source_kind, source_mode, source_path, managed_rel, mime, size,
                content, hash, now
            ],
        )?;
    }
    let id = existing.unwrap_or(doc_id);
    index_doc_conn(conn, id, now)?;
    conn.execute(
        "UPDATE knowledge_bases SET updated_at=?2 WHERE id=?1",
        params![kb_id, now],
    )?;
    Ok(())
}

/// 重建单个文档的分块索引。
pub fn index_doc_conn(conn: &Connection, doc_id: &str, now: &str) -> AppResult<()> {
    let (kb_id, content): (String, String) = conn
        .query_row(
            "SELECT kb_id, content FROM knowledge_documents WHERE id=?1",
            [doc_id],
            |r| Ok((r.get(0)?, r.get(1)?)),
        )
        .optional()?
        .ok_or_else(|| AppError::NotFound(format!("知识文档不存在: {doc_id}")))?;
    conn.execute("DELETE FROM knowledge_chunks WHERE doc_id=?1", [doc_id])?;
    let chunks = chunk_text(&content);
    for (ordinal, (offset, text)) in chunks.iter().enumerate() {
        conn.execute(
            "INSERT INTO knowledge_chunks(doc_id,kb_id,ordinal,start_offset,content) \
             VALUES (?1,?2,?3,?4,?5)",
            params![doc_id, kb_id, ordinal as i64, *offset as i64, text],
        )?;
    }
    conn.execute(
        "UPDATE knowledge_documents SET status='indexed', error='', chunk_count=?2, indexed_at=?3 \
         WHERE id=?1",
        params![doc_id, chunks.len() as i64, now],
    )?;
    Ok(())
}

/// 读笔记正文（只读，不修改笔记）。
pub fn read_note(conn: &Connection, note_id: &str) -> AppResult<(String, String)> {
    let note = crate::notes::store::get_in_conn(conn, note_id)?;
    Ok((note.title, note.content))
}

/// 读收集箱条目正文（只读）。
pub fn read_capture(conn: &Connection, capture_id: &str) -> AppResult<(String, String)> {
    let item = crate::quick_capture::store::find_by_id(conn, capture_id)?
        .ok_or_else(|| AppError::NotFound("收集箱条目不存在或已删除".into()))?;
    Ok((item.kind, item.content))
}

/// 导入被来源确认守卫拦截后，报告仍指向原有文档，便于进入诊断。
pub(super) fn existing_source_document(
    db: &Db,
    kb_id: &str,
    source_kind: &str,
    source_path: &str,
) -> AppResult<KnowledgeDocument> {
    db.with_read(|conn| {
        conn.query_row(
            &format!("SELECT {DOC_COLUMNS} FROM knowledge_documents WHERE kb_id=?1 AND (source_kind=?2 OR (?2='file' AND source_kind='folder')) AND source_path=?3"),
            params![kb_id, source_kind, source_path],
            row_to_doc,
        ).map_err(AppError::from)
    })
}

/// 受管 KB id 词法校验：只允许作为安全目录名，拒绝 `..`、路径分隔符、控制字符与绝对路径。
pub fn validate_kb_id_lexical(kb_id: &str) -> AppResult<()> {
    if kb_id.is_empty() || kb_id.chars().count() > 64 {
        return Err(AppError::Validation("知识库 ID 非法".into()));
    }
    if kb_id.chars().any(|c| c.is_control())
        || kb_id.contains("..")
        || kb_id.contains('/')
        || kb_id.contains('\\')
    {
        return Err(AppError::Validation("知识库 ID 含非法路径字符".into()));
    }
    Ok(())
}
