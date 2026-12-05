//! 快速捕获：mutate 领域。
//! 由 `store/mod.rs` 汇总；跨领域共享项见父模块。

use super::*;

/// 标记已处理。已 converted 的条目保持 converted（任务已存在，不降级）。
pub fn mark_handled(db: &Db, id: &str) -> AppResult<CaptureItem> {
    db.with_conn(|conn| {
        let item = find_by_id(conn, id)?
            .ok_or_else(|| AppError::NotFound(format!("捕获记录不存在: {}", id)))?;
        if item.status == "converted" {
            return Ok(item);
        }
        let now = now_iso();
        conn.execute(
            "UPDATE quick_capture_items SET status = 'handled', updated_at = ?1 WHERE id = ?2",
            rusqlite::params![now, id],
        )?;
        Ok(CaptureItem {
            status: "handled".into(),
            updated_at: now,
            ..item
        })
    })
}

/// 删除收集箱条目（已 converted 的条目删除不影响已建任务）。
/// 关联的图片在同一个事务里删行、提交后删文件：行与文件不会出现「半删」。
pub fn delete(db: &Db, id: &str, files: &CaptureFiles) -> AppResult<()> {
    let removed_files = db.with_conn(|conn| {
        let tx = conn.unchecked_transaction()?;
        let n = tx.execute(
            "DELETE FROM quick_capture_items WHERE id = ?1",
            rusqlite::params![id],
        )?;
        if n == 0 {
            return Err(AppError::NotFound(format!("捕获记录不存在: {}", id)));
        }
        let attachments = attachments::take_item_attachments(&tx, id)?;
        tx.commit()?;
        Ok::<_, AppError>(attachments)
    })?;
    attachments::remove_files(files, &removed_files);
    Ok(())
}

/// 把收集箱条目转为任务：任务与状态回写同事务；已 converted 幂等返回。
pub fn convert_to_task(db: &Db, id: &str) -> AppResult<CaptureItem> {
    db.with_conn(|conn| {
        let tx = conn.unchecked_transaction()?;
        let item = convert_to_task_tx(&tx, id)?;
        tx.commit()?;
        Ok(item)
    })
}

/// 在调用方事务内转任务；批量操作以 SAVEPOINT 包裹实现逐项成功/失败。
pub(crate) fn convert_to_task_tx(tx: &Transaction<'_>, id: &str) -> AppResult<CaptureItem> {
    let item =
        find_by_id(tx, id)?.ok_or_else(|| AppError::NotFound(format!("捕获记录不存在: {}", id)))?;
    if item.status == "converted" {
        return Ok(item);
    }
    let input = build_task_input("task", &item.content)?;
    let task_id = create_task_tx(tx, input)?;
    let now = now_iso();
    tx.execute(
        "UPDATE quick_capture_items
         SET status = 'converted', task_id = ?1, updated_at = ?2
         WHERE id = ?3",
        rusqlite::params![task_id, now, id],
    )?;
    Ok(CaptureItem {
        status: "converted".into(),
        task_id: Some(task_id),
        updated_at: now,
        ..item
    })
}
