//! 业务删除与清理意图一同提交。每个副本独立确认，进程中断后可重放。

use super::*;

/// 调用方持有业务删除事务；导入模式与非空托管路径决定副本归属，不依赖来源分类。
pub(super) fn enqueue(conn: &Connection, kb_id: &str, doc_id: Option<&str>) -> AppResult<Vec<i64>> {
    let mut stmt = conn.prepare(
        "INSERT INTO knowledge_managed_delete_jobs(kb_id,doc_id,managed_rel_path)
         SELECT kb_id,id,managed_rel_path FROM knowledge_documents
         WHERE kb_id=?1 AND (?2 IS NULL OR id=?2) AND source_mode='imported'
           AND NULLIF(TRIM(managed_rel_path), '') IS NOT NULL
         RETURNING id",
    )?;
    let rows = stmt.query_map(params![kb_id, doc_id], |r| r.get(0))?;
    Ok(rows.collect::<Result<_, _>>()?)
}

fn run_one(db: &Db, data_dir: &Path, id: i64) -> AppResult<bool> {
    // 单任务写事务串行化删除、恢复和并发消费。只持锁处理一个本地副本。
    db.with_transaction(|conn| {
        let task: Option<(String, String)> = conn
            .query_row(
                "SELECT kb_id,managed_rel_path FROM knowledge_managed_delete_jobs
             WHERE id=?1 AND status IN ('pending','failed')",
                [id],
                |r| Ok((r.get(0)?, r.get(1)?)),
            )
            .optional()?;
        let Some((kb_id, rel)) = task else {
            return Ok(false);
        };
        let in_use: bool = conn.query_row(
            "SELECT EXISTS(SELECT 1 FROM knowledge_documents WHERE kb_id=?1
             AND managed_rel_path=?2 COLLATE NOCASE)",
            params![kb_id, rel],
            |r| r.get(0),
        )?;
        let outcome = if in_use {
            Err(std::io::Error::other("副本仍被现有知识文档使用"))
        } else {
            super::managed_file::remove_managed_copy(data_dir, &kb_id, &rel)
        };
        let (status, reason, removed) = match outcome {
            Ok(removed) => ("done", String::new(), removed),
            Err(error) => ("failed", error.to_string(), false),
        };
        conn.execute(
            "UPDATE knowledge_managed_delete_jobs SET status=?2,attempts=attempts+1,
             last_error=?3,updated_at=?4 WHERE id=?1",
            params![id, status, reason, now_iso()],
        )?;
        Ok(removed)
    })
}

/// 删除 IPC 保留立即清理的报告。业务事务已提交，即使此时数据库繁忙也保留任务。
pub(super) fn run_jobs(db: &Db, data_dir: &Path, ids: &[i64]) -> usize {
    let mut removed = 0;
    for &id in ids {
        match run_one(db, data_dir, id) {
            Ok(true) => removed += 1,
            Ok(false) => {}
            Err(error) => tracing::warn!(id, %error, "知识库清理任务未确认"),
        }
    }
    removed
}

pub(crate) fn retry_managed_deletes(db: &Db, data_dir: &Path) -> AppResult<()> {
    let ids: Vec<i64> = db.with_read(|conn| {
        let mut stmt = conn.prepare(
            "SELECT id FROM knowledge_managed_delete_jobs WHERE status IN ('pending','failed')
             ORDER BY attempts,id LIMIT 64",
        )?;
        let rows = stmt.query_map([], |r| r.get(0))?;
        Ok(rows.collect::<Result<_, _>>()?)
    })?;
    run_jobs(db, data_dir, &ids);
    Ok(())
}
