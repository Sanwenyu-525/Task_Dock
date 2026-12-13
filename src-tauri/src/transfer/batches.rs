//! 批次记录：一次批量发送的真实结果、进度来源与撤销信息。
//!
//! 设计：
//! - 批次只记录「这一次发送」，不替代条目状态机；
//! - 进度不单独存表，由 fsops 的 `JobRegistry` 快照聚合后回写（单一事实来源）；
//! - `results_json` 存逐条结果（最多 [`super::MAX_FAILURES`] 条失败明细）；
//! - 撤销信息只记「本批次创建/复制出的目标路径」，绝不记源文件。

use rusqlite::{params, Connection, OptionalExtension};

use crate::agents::now_iso;
use crate::db::Db;
use crate::error::{AppError, AppResult};

use super::{BatchEntry, TransferBatch, TransferTarget, MAX_BATCH_HISTORY, MAX_FAILURES};

pub(super) struct NewBatch<'a> {
    pub id: &'a str,
    pub target: &'a TransferTarget,
    pub operation: &'a str,
    pub total: usize,
    pub plan: &'a serde_json::Value,
    pub item_ids: &'a [String],
    pub revisions: &'a [super::review::Revision],
    pub retry_only: bool,
}

/// 先持久化逐项计划并认领可执行条目。任何一步失败都不得启动文件任务。
pub(super) fn create(db: &Db, new: NewBatch<'_>) -> AppResult<()> {
    let now = now_iso();
    let plan_json = serde_json::to_string(new.plan)?;
    db.with_transaction(|tx| {
        super::review::verify_versions(tx, new.revisions)?;
        let inserted = tx.execute(
            "INSERT INTO transfer_batches (
                id, target_module, target_ref, operation, status, total, plan_json,
                error_message, created_at, updated_at
             ) VALUES (?1,?2,?3,?4,'pending',?5,?6,'正在准备文件任务',?7,?7)",
            params![
                new.id,
                new.target.module,
                new.target.target_ref,
                new.operation,
                new.total as i64,
                plan_json,
                now,
            ],
        )?;
        if inserted != 1 {
            return Err(AppError::Conflict("未能创建发送批次".into()));
        }
        mark_sending(tx, new.item_ids, new.retry_only)?;
        // 只保留最近 N 条终态批次，避免表无限增长（运行中的批次永不淘汰）。
        tx.execute(
            "DELETE FROM transfer_batches WHERE id IN (
                SELECT id FROM transfer_batches
                WHERE status IN ('completed','partial','failed','cancelled')
                ORDER BY created_at DESC LIMIT -1 OFFSET ?1
             )",
            params![MAX_BATCH_HISTORY as i64],
        )?;
        Ok(())
    })
}

pub(super) fn mark_sending(conn: &Connection, ids: &[String], retry_only: bool) -> AppResult<()> {
    let now = now_iso();
    for id in ids {
        if conn.execute(
            "UPDATE transfer_items SET status = 'sending', updated_at = ?2
             WHERE id = ?1 AND status <> 'sending' AND (?3 = 0 OR status = 'failed')",
            params![id, now, retry_only],
        )? != 1
        {
            return Err(AppError::Conflict(
                "条目正在发送或状态已变化，请刷新工作篮。旧记录若无回执，请核对目标目录后移除并重新加入。".into(),
            ));
        }
    }
    Ok(())
}

/// 禁止在途条目被改写或删后以原 ID 重建。无作业映射的历史孤项仍可手动处理。
pub(super) fn ensure_editable(conn: &Connection, id: &str) -> AppResult<()> {
    let active: bool = conn.query_row(
        "SELECT EXISTS(SELECT 1 FROM transfer_items WHERE id = ?1 AND status = 'sending')
         AND EXISTS(SELECT 1 FROM transfer_batches b,
            json_each(b.plan_json, '$.jobs') j, json_each(j.value, '$.items') i,
            json_each(i.value, '$.itemIds') ids
            WHERE b.status IN ('pending','running') AND json_extract(j.value, '$.kind') <> 'skip'
            AND ids.value = ?1)",
        params![id],
        |row| row.get(0),
    )?;
    if active {
        return Err(AppError::Conflict(
            "条目正在发送，请在发送结束后再编辑或移除".into(),
        ));
    }
    Ok(())
}

/// 历史批次上限 30，文件队列最多 34 个在途任务。限制单次读取，避免重启时无界扫描。
pub(super) fn active_ids(db: &Db) -> AppResult<Vec<String>> {
    db.with_conn(|conn| {
        let mut stmt = conn.prepare(
            "SELECT id FROM transfer_batches WHERE status IN ('pending','running')
             ORDER BY created_at LIMIT 64",
        )?;
        let rows = stmt.query_map([], |row| row.get(0))?;
        Ok(rows.collect::<Result<Vec<_>, _>>()?)
    })
}

/// 回填作业 ID 和条目映射。提交失败的任务也有计划，便于和已执行任务分别核对。
pub(super) fn attach_jobs(
    db: &Db,
    id: &str,
    job_ids: &[String],
    plan: &serde_json::Value,
) -> AppResult<()> {
    let job_ids_json = serde_json::to_string(job_ids)?;
    let plan_json = serde_json::to_string(plan)?;
    db.with_conn(|conn| {
        let changed = conn.execute(
            "UPDATE transfer_batches SET job_ids_json = ?2, plan_json = ?3, status = 'running',
             error_message = '正在发送', updated_at = ?4 WHERE id = ?1 AND status = 'pending'",
            params![id, job_ids_json, plan_json, now_iso()],
        )?;
        if changed == 0 {
            return Err(AppError::Conflict("批次已变化，无法关联文件任务".into()));
        }
        Ok(())
    })
}

/// 撤销状态机：available / partial / used / unavailable。
pub fn set_undo_state(db: &Db, id: &str, state: &str) -> AppResult<()> {
    db.with_conn(|conn| {
        let changed = conn.execute(
            "UPDATE transfer_batches SET undo_state = ?2, updated_at = ?3 WHERE id = ?1",
            params![id, state, now_iso()],
        )?;
        if changed == 0 {
            return Err(AppError::NotFound("批次不存在".into()));
        }
        Ok(())
    })
}

pub(super) struct BatchUpdate<'a> {
    pub status: &'a str,
    pub ok: usize,
    pub failed: usize,
    pub skipped: usize,
    pub entries: &'a [BatchEntry],
    pub undo_state: &'a str,
    pub undo_payload: serde_json::Value,
    pub message: &'a str,
}

/// 只允许已读取到相同作业映射的刷新方收尾。调用方在同一事务中回写条目。
pub(super) fn update_in_conn(
    conn: &Connection,
    row: &BatchRow,
    update: BatchUpdate<'_>,
) -> AppResult<bool> {
    if update.entries.len() > MAX_FAILURES {
        return Err(AppError::Validation("批次结果超过明细上限".into()));
    }
    let results_json = serde_json::to_string(update.entries)?;
    let undo_payload_json = serde_json::to_string(&update.undo_payload)?;
    let changed = conn.execute(
        "UPDATE transfer_batches SET status = ?2, ok = ?3, failed = ?4, skipped = ?5,
         results_json = ?6, undo_state = ?7, error_message = ?8, updated_at = ?9,
         undo_kind = CASE WHEN ?7 = 'unavailable' THEN 'none' ELSE 'recycle' END,
         undo_payload_json = ?10
         WHERE id = ?1 AND status IN ('pending','running') AND status = ?11
           AND job_ids_json = ?12 AND plan_json = ?13",
        params![
            row.id,
            update.status,
            update.ok as i64,
            update.failed as i64,
            update.skipped as i64,
            results_json,
            update.undo_state,
            update.message,
            now_iso(),
            undo_payload_json,
            row.status,
            row.job_ids_json,
            row.plan_json,
        ],
    )?;
    Ok(changed == 1)
}

pub fn mark_undo_used(db: &Db, id: &str) -> AppResult<()> {
    set_undo_state(db, id, "used")
}

pub struct BatchRow {
    pub id: String,
    pub target_module: String,
    pub target_ref: String,
    pub operation: String,
    pub status: String,
    pub total: i64,
    pub ok: i64,
    pub failed: i64,
    pub skipped: i64,
    pub job_ids_json: String,
    pub plan_json: String,
    pub entries_json: String,
    pub undo_kind: String,
    pub undo_state: String,
    pub undo_payload_json: String,
    pub message: String,
    pub created_at: String,
    pub updated_at: String,
}

fn read_row(row: &rusqlite::Row<'_>) -> rusqlite::Result<BatchRow> {
    Ok(BatchRow {
        id: row.get(0)?,
        target_module: row.get(1)?,
        target_ref: row.get(2)?,
        operation: row.get(3)?,
        status: row.get(4)?,
        total: row.get(5)?,
        ok: row.get(6)?,
        failed: row.get(7)?,
        skipped: row.get(8)?,
        job_ids_json: row.get(9)?,
        plan_json: row.get(10)?,
        entries_json: row.get(11)?,
        undo_kind: row.get(12)?,
        undo_state: row.get(13)?,
        undo_payload_json: row.get(14)?,
        message: row.get(15)?,
        created_at: row.get(16)?,
        updated_at: row.get(17)?,
    })
}

pub fn load_row(db: &Db, id: &str) -> AppResult<BatchRow> {
    db.with_conn(|conn| load_row_in_conn(conn, id))
}

pub(super) fn load_row_in_conn(conn: &Connection, id: &str) -> AppResult<BatchRow> {
    conn.query_row(
        "SELECT id, target_module, target_ref, operation, status, total, ok, failed, skipped,
         job_ids_json, plan_json, results_json, undo_kind, undo_state, undo_payload_json,
         error_message, created_at, updated_at FROM transfer_batches WHERE id = ?1",
        params![id],
        read_row,
    )
    .optional()?
    .ok_or_else(|| AppError::NotFound("批次不存在".into()))
}

pub fn row_to_batch(row: BatchRow) -> TransferBatch {
    let job_ids: Vec<String> = serde_json::from_str(&row.job_ids_json).unwrap_or_default();
    let entries: Vec<BatchEntry> = serde_json::from_str(&row.entries_json).unwrap_or_default();
    let undo_state = if matches!(row.undo_state.as_str(), "available" | "partial")
        && (matches!(row.status.as_str(), "pending" | "running")
            || undo_identities(&row).is_empty())
    {
        "unavailable".to_string()
    } else {
        row.undo_state.clone()
    };
    let undo_reason = match undo_state.as_str() {
        "available" => "仅移除本批次新建且身份未变化的文件，能否恢复取决于系统设置".to_string(),
        "partial" => "仅可移除身份可核对的新文件，移动的源文件不恢复".to_string(),
        "used" => "已撤销".to_string(),
        _ => "没有可确认由本批次新建的文件，无法撤销".to_string(),
    };
    TransferBatch {
        id: row.id,
        target_module: row.target_module,
        target_ref: row.target_ref,
        operation: row.operation,
        status: row.status,
        total: row.total.max(0) as usize,
        ok: row.ok.max(0) as usize,
        failed: row.failed.max(0) as usize,
        skipped: row.skipped.max(0) as usize,
        job_ids,
        entries,
        undo_state,
        undo_reason,
        message: row.message,
        created_at: row.created_at,
        updated_at: row.updated_at,
    }
}

pub fn get(db: &Db, id: &str) -> AppResult<TransferBatch> {
    Ok(row_to_batch(load_row(db, id)?))
}

pub fn list(db: &Db, limit: usize) -> AppResult<Vec<TransferBatch>> {
    db.with_conn(|conn| {
        let mut stmt = conn.prepare(
            "SELECT id, target_module, target_ref, operation, status, total, ok, failed, skipped,
             job_ids_json, plan_json, results_json, undo_kind, undo_state, undo_payload_json,
             error_message, created_at, updated_at FROM transfer_batches
             ORDER BY created_at DESC LIMIT ?1",
        )?;
        let rows = stmt.query_map(params![limit.clamp(1, 100) as i64], read_row)?;
        let mut out = Vec::new();
        for row in rows {
            out.push(row_to_batch(row?));
        }
        Ok(out)
    })
}

#[derive(serde::Serialize, serde::Deserialize)]
pub(super) struct CreatedFile {
    pub item_id: String,
    pub identity: String,
}

pub(super) type CreatedFiles = std::collections::BTreeMap<String, CreatedFile>;

pub(super) fn undo_payload(files: &CreatedFiles) -> serde_json::Value {
    serde_json::json!({"paths": files.keys().collect::<Vec<_>>(), "identities": files})
}

pub(super) fn finish_undo(
    db: &Db,
    row: &BatchRow,
    remaining: &CreatedFiles,
) -> AppResult<TransferBatch> {
    let payload = serde_json::to_string(&undo_payload(remaining))?;
    let state = if remaining.is_empty() {
        "used"
    } else {
        "partial"
    };
    db.with_transaction(|conn| {
        let changed = conn.execute(
            "UPDATE transfer_batches SET undo_state = ?2, undo_payload_json = ?3, updated_at = ?4
             WHERE id = ?1 AND undo_state IN ('available','partial') AND undo_payload_json = ?5",
            params![row.id, state, payload, now_iso(), row.undo_payload_json],
        )?;
        if changed != 1 {
            return Err(AppError::Conflict(
                "撤销状态已变化，请重新核对目标目录".into(),
            ));
        }
        Ok(row_to_batch(load_row_in_conn(conn, &row.id)?))
    })
}

/// 旧版只保存预估路径，不能证明该文件由本批次创建。
pub(super) fn undo_identities(row: &BatchRow) -> CreatedFiles {
    serde_json::from_str::<serde_json::Value>(&row.undo_payload_json)
        .ok()
        .and_then(|value| value.get("identities").cloned())
        .and_then(|value| serde_json::from_value(value).ok())
        .unwrap_or_default()
}
