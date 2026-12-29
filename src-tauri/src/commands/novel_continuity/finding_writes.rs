//! UI 与 CLI 共用连接内核心，调用方持有唯一事务。
use super::*;
use crate::agent_access::{Principal, Source};

pub fn finding_update_impl(
    db: &Db,
    project_id: &str,
    finding_id: &str,
    status: &str,
    reason: &str,
) -> AppResult<()> {
    finding_update_checked_impl(db, project_id, finding_id, status, reason, None)
}
pub fn finding_update_checked_impl(
    db: &Db,
    project_id: &str,
    finding_id: &str,
    status: &str,
    reason: &str,
    expected: Option<i64>,
) -> AppResult<()> {
    db.with_transaction(|conn| {
        finding_update_in_conn(
            conn,
            project_id,
            finding_id,
            status,
            reason,
            expected,
            &Principal::local(Source::Ui),
        )
    })
}
pub fn finding_update_in_conn(
    conn: &Connection,
    project_id: &str,
    finding_id: &str,
    status: &str,
    reason: &str,
    expected: Option<i64>,
    actor: &Principal,
) -> AppResult<()> {
    ensure_finding_write_transaction(conn, actor)?;
    let status = validate_enum(status, "Finding 状态", CONTINUITY_STATUSES)?;
    let reason = validate_text(reason, "状态原因", MAX_REASON, false)?;
    let now = now_iso();
    ensure_project(conn, project_id, true)?;
    let before = begin_finding_write(conn, project_id, finding_id, expected)?;
    let current: Option<String> = conn
        .query_row(
            "SELECT status FROM novel_continuity_findings
             WHERE id = ?1 AND project_id = ?2",
            params![finding_id, project_id],
            |row| row.get(0),
        )
        .optional()?;
    let Some(current) = current else {
        return Err(AppError::NotFound("连续性 Finding 不存在".into()));
    };
    validate_status_transition(&current, &status)?;
    conn.execute(
        "UPDATE novel_continuity_findings
         SET status = ?1, status_reason = ?2, updated_at = ?3
         WHERE id = ?4 AND project_id = ?5",
        params![status, reason, now, finding_id, project_id],
    )?;
    append_history(
        conn, project_id, finding_id, &current, &status, &reason, &now,
    )?;
    note_finding_write(conn, finding_id, &before, &now, expected, actor)?;
    touch_continuity(conn, project_id, actor)?;
    Ok(())
}

pub fn finding_delete_impl(db: &Db, project_id: &str, finding_id: &str) -> AppResult<()> {
    finding_delete_checked_impl(db, project_id, finding_id, None)
}
pub fn finding_delete_checked_impl(
    db: &Db,
    project_id: &str,
    finding_id: &str,
    expected: Option<i64>,
) -> AppResult<()> {
    db.with_transaction(|conn| {
        finding_delete_in_conn(
            conn,
            project_id,
            finding_id,
            expected,
            &Principal::local(Source::Ui),
        )
    })
}
/// 仅 dismissed/fixed/stale 可以删除；证据和历史由外键级联清理。
pub fn finding_delete_in_conn(
    conn: &Connection,
    project_id: &str,
    finding_id: &str,
    expected: Option<i64>,
    actor: &Principal,
) -> AppResult<()> {
    ensure_finding_write_transaction(conn, actor)?;
    ensure_project(conn, project_id, true)?;
    let before = begin_finding_write(conn, project_id, finding_id, expected)?;
    let status: Option<String> = conn
        .query_row(
            "SELECT status FROM novel_continuity_findings
             WHERE id = ?1 AND project_id = ?2",
            params![finding_id, project_id],
            |row| row.get(0),
        )
        .optional()?;
    let Some(status) = status else {
        return Err(AppError::NotFound("连续性 Finding 不存在".into()));
    };
    if !matches!(status.as_str(), "dismissed" | "fixed" | "stale") {
        return Err(AppError::Validation(format!(
            "只能删除已驳回、已修复或已失效的连续性 Finding（当前 {status}）；请先处理该 Finding"
        )));
    }
    conn.execute(
        "DELETE FROM novel_continuity_findings WHERE id = ?1 AND project_id = ?2",
        params![finding_id, project_id],
    )?;
    note_finding_write(conn, finding_id, &before, "", expected, actor)?;
    touch_continuity(conn, project_id, actor)?;
    Ok(())
}

fn ensure_finding_write_transaction(conn: &Connection, actor: &Principal) -> AppResult<()> {
    if conn.is_autocommit() {
        return Err(AppError::Validation("连续性 Finding 状态、证据和历史必须在写事务中一致处理".into()));
    }
    if actor.read_only {
        return Err(AppError::Forbidden("只读主体不能修改或删除连续性 Finding".into()));
    }
    Ok(())
}
