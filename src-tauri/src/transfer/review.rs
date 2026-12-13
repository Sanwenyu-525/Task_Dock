//! 预览绑定本批条目与选项。文件回执不确定时，普通发送也须经过明确核对。

use rusqlite::{params, Connection};
use serde::Serialize;
use std::collections::HashMap;

use super::{content_hash, BatchEntry, ReviewItem, TransferItem, TransferOptions, TransferTarget};
use crate::error::{AppError, AppResult};

pub(super) fn uncertain(code: &str) -> bool {
    matches!(code, "FS_OP_UNKNOWN" | "FS_OP_UNVERIFIED" | "FS_OP_PARTIAL")
}

#[derive(Serialize)]
pub(crate) struct Revision {
    id: String,
    updated: String,
    status: String,
    code: String,
}

impl From<&TransferItem> for Revision {
    fn from(item: &TransferItem) -> Self {
        Self {
            id: item.id.clone(),
            updated: item.updated_at.clone(),
            status: item.status.clone(),
            code: item.error_code.clone(),
        }
    }
}

fn changed() -> AppError {
    AppError::Conflict("工作篮条目或发送选项已变化，请更新预览并核对结果".into())
}

pub(super) fn key(
    revisions: &[Revision],
    target: &TransferTarget,
    options: &TransferOptions,
) -> AppResult<String> {
    let value = serde_json::to_string(&(revisions, &target.module, &target.target_ref, options))?;
    Ok(content_hash(&value))
}

pub(super) fn check(
    revisions: &[Revision],
    target: &TransferTarget,
    options: &TransferOptions,
    preview_key: Option<&str>,
) -> AppResult<()> {
    if let Some(expected) = preview_key {
        if expected != key(revisions, target, options)? {
            return Err(changed());
        }
    } else if revisions.iter().any(|row| uncertain(&row.code)) {
        return Err(AppError::Conflict(
            "上次文件操作结果待核对，请先预览并确认是否重发".into(),
        ));
    }
    Ok(())
}

/// 规划与提交之间可能有其他窗口发送、编辑或完成同一条目。在认领事务中再比对一次。
pub(super) fn verify_versions(conn: &Connection, revisions: &[Revision]) -> AppResult<()> {
    let mut query = conn.prepare_cached(
        "SELECT 1 FROM transfer_items WHERE id=?1 AND updated_at=?2 AND status=?3 AND error_code=?4",
    )?;
    for row in revisions {
        if !query.exists(params![row.id, row.updated, row.status, row.code])? {
            return Err(changed());
        }
    }
    Ok(())
}

pub(super) fn required(conn: &Connection, items: &[TransferItem]) -> AppResult<Vec<ReviewItem>> {
    let mut review: Vec<_> = items
        .iter()
        .filter(|item| uncertain(&item.error_code))
        .map(|item| ReviewItem {
            item_id: item.id.clone(),
            title: item.title.clone(),
            reason: item.error_message.clone(),
            target: None,
        })
        .collect();
    if review.is_empty() {
        return Ok(review);
    }
    // last_target 是最近成功的目标，不能用它猜测中断批次。只取仍有对应回执的目录。
    let mut history = conn.prepare(
        "SELECT target_ref, results_json, created_at FROM transfer_batches
         WHERE status='partial' AND target_module='files' ORDER BY created_at DESC",
    )?;
    // Quick 按逆序导出，恢复后的 rowid 不能表示发生顺序。同刻不同目标不猜测。
    let mut targets: HashMap<String, (String, Option<String>)> = HashMap::new();
    let mut rows = history.query([])?;
    while let Some(row) = rows.next()? {
        let target: String = row.get(0)?;
        let entries: String = row.get(1)?;
        let created: String = row.get(2)?;
        let Ok(entries) = serde_json::from_str::<Vec<BatchEntry>>(&entries) else {
            return Ok(review);
        };
        for entry in entries.into_iter().filter(|e| uncertain(&e.code)) {
            let (latest, path) = targets
                .entry(entry.item_id)
                .or_insert_with(|| (created.clone(), Some(target.clone())));
            if *latest == created && path.as_ref() != Some(&target) {
                *path = None;
            }
        }
    }
    for item in &mut review {
        item.target = targets.remove(&item.item_id).and_then(|(_, path)| path);
    }
    Ok(review)
}
