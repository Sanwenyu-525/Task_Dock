//! 重新索引、重建与删除。

use super::*;

/// 单文档的来源元数据（重新索引前读取）。
pub struct DocSourceMeta {
    source_kind: String,
    source_mode: String,
    source_path: Option<String>,
    managed_rel_path: Option<String>,
}

/// 标记来源失败：状态改为 failed、清空旧分块，避免继续用过期内容命中。
pub fn mark_source_failed(conn: &Connection, id: &str, message: &str, now: &str) -> AppResult<()> {
    conn.execute("DELETE FROM knowledge_chunks WHERE doc_id=?1", [id])?;
    conn.execute(
        "UPDATE knowledge_documents SET status='failed', error=?2, chunk_count=0, \
         indexed_at=NULL, updated_at=?3 WHERE id=?1",
        params![id, message, now],
    )?;
    Ok(())
}

/// 重新从真实来源读取正文并建立索引。
///
/// - `reference`：重新读取 `source_path`（原文件），而不是数据库快照；
/// - `imported`：重新读取受管副本 `managed_rel_path`；
/// - `note` / `capture` / `text`：没有可重读的外部文件，继续使用数据库正文。
///
/// 读取失败时写入 `[source_missing|source_unreadable|...]` 诊断并返回错误，
/// 不会静默保留旧的 `indexed` 状态。
pub fn refresh_document_conn(
    conn: &Connection,
    data_dir: &Path,
    id: &str,
    now: &str,
) -> AppResult<()> {
    let meta: DocSourceMeta = conn
        .query_row(
            "SELECT source_kind, source_mode, source_path, managed_rel_path \
             FROM knowledge_documents WHERE id=?1",
            [id],
            |r| {
                Ok(DocSourceMeta {
                    source_kind: r.get(0)?,
                    source_mode: r.get(1)?,
                    source_path: r.get(2)?,
                    managed_rel_path: r.get(3)?,
                })
            },
        )
        .optional()?
        .ok_or_else(|| AppError::NotFound(format!("知识文档不存在: {id}")))?;

    if meta.source_kind == "file" {
        let (path, label) = match meta.source_mode.as_str() {
            "reference" => {
                let raw = meta
                    .source_path
                    .as_deref()
                    .map(str::trim)
                    .filter(|v| !v.is_empty())
                    .ok_or_else(|| {
                        AppError::Validation("[source_missing] 引用模式缺少原始文件路径".into())
                    })?;
                (PathBuf::from(raw), "原始文件")
            }
            "imported" => {
                let rel = meta
                    .managed_rel_path
                    .as_deref()
                    .map(str::trim)
                    .filter(|v| !v.is_empty())
                    .ok_or_else(|| {
                        AppError::Validation("[source_missing] 导入模式缺少受管副本路径".into())
                    })?;
                match safe_managed_path(&knowledge_root(data_dir), rel) {
                    Some(path) => (path, "受管副本"),
                    None => {
                        return Err(AppError::Validation(
                            "[source_unreadable] 受管副本路径非法".into(),
                        ))
                    }
                }
            }
            other => {
                return Err(AppError::Validation(format!(
                    "[source_unreadable] 未知存储模式: {other}"
                )))
            }
        };

        match read_text_file_detailed(&path) {
            Ok((content, mime)) => {
                let hash = content_hash(content.as_bytes());
                let size = content.len() as i64;
                conn.execute(
                    "UPDATE knowledge_documents SET content=?2, mime=?3, size_bytes=?4, \
                     content_hash=?5, status='pending', error='', updated_at=?6 WHERE id=?1",
                    params![id, content, mime, size, hash, now],
                )?;
                index_doc_conn(conn, id, now)?;
            }
            Err(failure) => {
                let message = format!("[{label}] {}", failure.tagged());
                mark_source_failed(conn, id, &message, now)?;
                return Err(AppError::Validation(message));
            }
        }
        return Ok(());
    }

    // 笔记 / 收集箱 / 纯文本：数据库正文就是唯一来源，重新分块即可。
    index_doc_conn(conn, id, now)
}

pub fn reindex_document_impl(db: &Db, data_dir: &Path, id: &str) -> AppResult<KnowledgeDocument> {
    db.with_conn(|conn| {
        read_doc(conn, id)?;
        refresh_document_conn(conn, data_dir, id, &now_iso())?;
        read_doc(conn, id)
    })
}

pub fn rebuild_kb_impl(db: &Db, data_dir: &Path, kb_id: &str) -> AppResult<RebuildReport> {
    let ids: Vec<String> = db.with_read(|conn| {
        ensure_kb(conn, kb_id)?;
        let mut stmt = conn.prepare("SELECT id FROM knowledge_documents WHERE kb_id=?1")?;
        let rows = stmt.query_map([kb_id], |r| r.get::<_, String>(0))?;
        rows.collect::<Result<Vec<_>, _>>().map_err(AppError::from)
    })?;
    let mut report = RebuildReport {
        indexed: 0,
        failed: 0,
        skipped: 0,
    };
    for id in ids {
        match db.with_conn(|conn| refresh_document_conn(conn, data_dir, &id, &now_iso())) {
            Ok(()) => report.indexed += 1,
            Err(_) => report.failed += 1,
        }
    }
    Ok(report)
}

/// 删除文档：引用模式只删记录；导入模式同时删除受管副本；原文件永不删除。
pub fn delete_document_impl(db: &Db, data_dir: &Path, id: &str) -> AppResult<DeleteDocReport> {
    let (managed, source_mode): (Option<String>, String) = db.with_read(|conn| {
        let doc = read_doc(conn, id)?;
        let managed: Option<String> = conn
            .query_row(
                "SELECT managed_rel_path FROM knowledge_documents WHERE id=?1",
                [id],
                |r| r.get(0),
            )
            .optional()?
            .flatten();
        Ok((managed, doc.source_mode))
    })?;
    db.with_conn(|conn| {
        let n = conn.execute("DELETE FROM knowledge_documents WHERE id=?1", [id])?;
        if n == 0 {
            return Err(AppError::NotFound(format!("知识文档不存在: {id}")));
        }
        Ok::<_, AppError>(())
    })?;
    let mut deleted_copy = false;
    if source_mode == "imported" {
        if let Some(rel) = managed {
            if let Some(path) = safe_managed_path(&knowledge_root(data_dir), &rel) {
                if std::fs::remove_file(path).is_ok() {
                    deleted_copy = true;
                }
            }
        }
    }
    Ok(DeleteDocReport { deleted_copy })
}
