//! 快速捕获：submit 领域。
//! 由 `store/mod.rs` 汇总；跨领域共享项见父模块。

use super::*;

/// 提交捕获（单事务、幂等）。
///
/// 顺序：client_id 查重 → 插入条目（inbox）→ task/todo 同事务建任务 →
/// 回写 converted/task_id → 删草稿 → 提交。任一步失败整体回滚；唯一索引
/// 冲突（并发重复提交）回查已有记录并标记 duplicate。
pub fn submit(db: &Db, input: SubmitCaptureInput) -> AppResult<SubmitCaptureResult> {
    let v = validate_submit(input)?;
    db.with_conn(|conn| {
        let tx = conn.unchecked_transaction()?;
        if let Some(existing) = find_by_client(&tx, &v.client_id)? {
            // 幂等重试已成功过：若草稿仍是本次提交的 kind/content（trim 后），
            // 一并清掉——否则下次唤起会恢复旧草稿，用户再提交会生成新
            // client_id 而重复建任务。草稿已被用户改写时保留，避免误删。
            tx.execute(
                "DELETE FROM quick_capture_draft
                 WHERE id = 'active' AND kind = ?1
                   AND TRIM(content, ' ' || char(9) || char(10) || char(13)) = ?2",
                rusqlite::params![v.kind, v.content],
            )?;
            tx.commit()?;
            return Ok(to_submit_result(existing, true));
        }
        let id = uuid::Uuid::new_v4().to_string();
        let now = now_iso();
        let inserted = tx.execute(
            "INSERT INTO quick_capture_items
               (id, client_id, kind, content, url, note, status, task_id, source, created_at, updated_at)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, 'inbox', NULL, ?7, ?8, ?8)",
            rusqlite::params![
                id,
                v.client_id,
                v.kind,
                v.content,
                v.url,
                v.note,
                SOURCE_CAPTURE,
                now
            ],
        );
        if let Err(err) = inserted {
            if !is_unique_violation(&err) {
                return Err(AppError::from(err));
            }
            // 并发下同一 client_id 已被另一请求提交：回查返回 duplicate
            drop(tx);
            let existing = find_by_client(conn, &v.client_id)?
                .ok_or_else(|| AppError::Conflict("捕获提交冲突，请重试".into()))?;
            // 同上：仅清理与本次提交内容一致的草稿
            conn.execute(
                "DELETE FROM quick_capture_draft
                 WHERE id = 'active' AND kind = ?1
                   AND TRIM(content, ' ' || char(9) || char(10) || char(13)) = ?2",
                rusqlite::params![v.kind, v.content],
            )?;
            return Ok(to_submit_result(existing, true));
        }
        let task_id = create_task_for(&tx, &v.kind, &v.content)?;
        if let Some(tid) = &task_id {
            tx.execute(
                "UPDATE quick_capture_items
                 SET status = 'converted', task_id = ?1, updated_at = ?2
                 WHERE id = ?3",
                rusqlite::params![tid, now, id],
            )?;
        }
        // 附件与正文同事务转正：任一附件已失效（被删除/已被另一次提交转走）就整体
        // 回滚，草稿与图片都留在原处，用户重试不会丢图。
        if !v.attachment_ids.is_empty() {
            let moved = attachments::transfer_to_item(&tx, &v.attachment_ids, &id)?;
            if moved != v.attachment_ids.len() {
                return Err(AppError::Conflict(
                    "图片附件已失效，请重新粘贴后再保存".into(),
                ));
            }
        }
        // 提交成功才清草稿（同一事务，失败时草稿保留供重试）
        tx.execute("DELETE FROM quick_capture_draft WHERE id = 'active'", [])?;
        let item = find_by_id(&tx, &id)?
            .ok_or_else(|| AppError::NotFound("捕获记录不存在".into()))?;
        // 触发器应在本事务内分配不可复用的 ingest_seq；读回断言非空，
        // 缺失即说明序号分配链路异常，整体回滚而不是留下无序号记录。
        let ingest_seq: Option<i64> = tx
            .query_row(
                "SELECT ingest_seq FROM quick_capture_items WHERE id = ?1",
                params![id],
                |r| r.get::<_, Option<i64>>(0),
            )
            .optional()?
            .flatten();
        if ingest_seq.is_none() {
            return Err(AppError::Conflict("入库序号未分配，请重试".into()));
        }
        tx.commit()?;
        Ok(to_submit_result(item, false))
    })
}
