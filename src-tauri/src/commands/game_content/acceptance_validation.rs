//! 验收时间、豁免有效性与事项关联校验。

use super::acceptance_types::GameAcceptanceWaiverRecord;
use crate::error::{AppError, AppResult};
use chrono::DateTime;
use rusqlite::{params, Connection, OptionalExtension};

pub(super) fn acceptance_timestamp(value: &str) -> Option<DateTime<chrono::FixedOffset>> {
    DateTime::parse_from_rfc3339(value.trim()).ok()
}

pub(super) fn waiver_is_active(record: &GameAcceptanceWaiverRecord, now: &str) -> bool {
    if record.revoked_at.is_some() {
        return false;
    }
    match (
        acceptance_timestamp(&record.expires_at),
        acceptance_timestamp(now),
    ) {
        (Some(expires), Some(reference)) => expires > reference,
        _ => false,
    }
}

pub(super) fn ensure_acceptance_item(
    conn: &Connection,
    project_id: &str,
    item_id: &str,
) -> AppResult<()> {
    let status: Option<String> = conn
        .query_row(
            "SELECT status FROM workspace_items WHERE id = ?1 AND project_id = ?2",
            params![item_id, project_id],
            |row| row.get(0),
        )
        .optional()?;
    match status.as_deref() {
        None => Err(AppError::NotFound(format!(
            "事项不存在或不属于当前项目: {item_id}"
        ))),
        Some("archived") => Err(AppError::Validation("不能把已归档事项关联为阻断项".into())),
        Some(_) => Ok(()),
    }
}
