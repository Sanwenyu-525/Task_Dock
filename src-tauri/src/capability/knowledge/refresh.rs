//! 重新索引、重建与删除。

use super::*;

/// 标记来源失败：状态改为 failed、清空旧分块，避免继续用过期内容命中。
pub fn mark_source_failed(conn: &Connection, id: &str, message: &str, now: &str) -> AppResult<()> {
    let tx = conn.unchecked_transaction()?;
    tx.execute("DELETE FROM knowledge_chunks WHERE doc_id=?1", [id])?;
    tx.execute(
        "UPDATE knowledge_documents SET status='failed', error=?2, chunk_count=0, \
         indexed_at=NULL, updated_at=?3 WHERE id=?1",
        params![id, message, now],
    )?;
    tx.commit()?;
    Ok(())
}

/// 重建已有知识快照的分块。文件仍检查可读性，但变化来源必须显式确认更新。
/// note / capture 保持既有快照重建语义；读取最新记录只允许走更新入口。
pub fn refresh_document_conn(
    conn: &Connection,
    data_dir: &Path,
    id: &str,
    now: &str,
) -> AppResult<()> {
    let meta = source::read_source_meta(conn, id, None)?;
    if matches!(meta.document.source_kind.as_str(), "file" | "folder") {
        match source::read_source_content(conn, data_dir, &meta) {
            Ok(Some(source)) if source.hash != meta.document.content_hash => {
                return Err(AppError::Conflict(
                    "[source_changed] 来源已更新，请先查看变化并确认更新知识快照".into(),
                ));
            }
            Err(problem) => {
                let error = problem.error();
                mark_source_failed(conn, id, &error.to_string(), now)?;
                return Err(error);
            }
            _ => {}
        }
    }
    let tx = conn.unchecked_transaction()?;
    index_doc_conn(&tx, id, now)?;
    tx.commit()?;
    Ok(())
}

/// 用户明确确认后的来源替换。客户端哈希只用于乐观一致性，正文由后端重读。
pub fn update_document_from_source_impl(
    db: &Db,
    data_dir: &Path,
    id: &str,
    expected_source_hash: &str,
    expected_indexed_hash: &str,
    project_id: Option<&str>,
) -> AppResult<KnowledgeDocument> {
    db.with_transaction(|conn| {
        let meta = source::read_source_meta(conn, id, project_id)?;
        if meta.document.content_hash != expected_indexed_hash {
            return Err(AppError::Conflict("知识快照已改变，请重新查看变化".into()));
        }
        let source = source::read_source_content(conn, data_dir, &meta)
            .map_err(|problem| problem.error())?
            .ok_or_else(|| AppError::Validation("独立知识没有可更新的外部来源".into()))?;
        if source.hash != expected_source_hash || source.hash == meta.document.content_hash {
            return Err(AppError::Conflict(
                "来源已改变或无需更新，请重新检查来源".into(),
            ));
        }
        let now = now_iso();
        conn.execute(
            "UPDATE knowledge_documents SET content=?2,mime=?3,size_bytes=?4,content_hash=?5, \
             status='pending',error='',updated_at=?6 WHERE id=?1",
            params![
                id,
                source.content,
                source.mime,
                source.content.len() as i64,
                source.hash,
                now
            ],
        )?;
        index_doc_conn(conn, id, &now)?;
        conn.execute(
            "UPDATE knowledge_bases SET updated_at=?2 WHERE id=?1",
            params![meta.document.kb_id, now],
        )?;
        read_doc(conn, id)
    })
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
            Err(AppError::Conflict(_)) => report.skipped += 1,
            Err(_) => report.failed += 1,
        }
    }
    Ok(report)
}

/// 删除文档：引用模式只删记录；导入模式同时删除受管副本；原文件永不删除。
pub fn delete_document_impl(db: &Db, data_dir: &Path, id: &str) -> AppResult<DeleteDocReport> {
    let jobs = db.with_transaction(|conn| {
        let doc = read_doc(conn, id)?;
        let jobs = cleanup::enqueue(conn, &doc.kb_id, Some(id))?;
        conn.execute("DELETE FROM knowledge_documents WHERE id=?1", [id])?;
        Ok(jobs)
    })?;
    let deleted_copy = cleanup::run_jobs(db, data_dir, &jobs) != 0;
    Ok(DeleteDocReport { deleted_copy })
}
