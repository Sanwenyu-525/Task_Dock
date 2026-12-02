//! Finding 与连续性聚合状态共用既有资源版本表。
use super::*;
use crate::agent_access::domains::revision::{bump_revision_from, read_revision_snapshot};
use crate::agent_access::Principal;

pub fn continuity_revision_in_conn(conn: &Connection, project: &str) -> AppResult<i64> {
    Ok(read_revision_snapshot(conn, "novel.continuity", project, "")?.revision)
}
pub(super) fn check_continuity_expected(
    conn: &Connection,
    project: &str,
    expected: Option<i64>,
) -> AppResult<()> {
    let actual = continuity_revision_in_conn(conn, project)?;
    if expected.is_some_and(|expected| expected != actual) {
        return Err(AppError::Conflict(
            "连续性检查状态已变化，请重新读取后确认".into(),
        ));
    }
    Ok(())
}
pub(super) fn touch_continuity(
    conn: &Connection,
    project: &str,
    actor: &Principal,
) -> AppResult<i64> {
    bump_revision_from(conn, "novel.continuity", project, None, actor, "", "", "")
}
pub(super) fn finding_updated_at(conn: &Connection, project: &str, id: &str) -> AppResult<String> {
    conn.query_row(
        "SELECT updated_at FROM novel_continuity_findings WHERE project_id=?1 AND id=?2",
        params![project, id],
        |r| r.get(0),
    )
    .optional()?
    .ok_or_else(|| AppError::NotFound("连续性 Finding 不存在".into()))
}
pub(super) fn begin_finding_write(
    conn: &Connection,
    project: &str,
    id: &str,
    expected: Option<i64>,
) -> AppResult<String> {
    let before = finding_updated_at(conn, project, id)?;
    let actual = read_revision_snapshot(conn, "novel.continuity_finding", id, &before)?.revision;
    if expected.is_some_and(|expected| expected != actual) {
        return Err(AppError::Conflict(
            "连续性 Finding 已变化，请重新读取后确认".into(),
        ));
    }
    Ok(before)
}
pub(super) fn note_finding_write(
    conn: &Connection,
    id: &str,
    before: &str,
    after: &str,
    expected: Option<i64>,
    actor: &Principal,
) -> AppResult<i64> {
    bump_revision_from(
        conn,
        "novel.continuity_finding",
        id,
        expected,
        actor,
        before,
        after,
        "",
    )
}
pub(super) fn upsert_versioned_candidate(
    conn: &Connection,
    project: &str,
    candidate: &Candidate,
    now: &str,
    actor: &Principal,
) -> AppResult<UpsertOutcome> {
    let before: Option<String> = conn.query_row(
        "SELECT updated_at FROM novel_continuity_findings WHERE project_id=?1 AND fingerprint=?2",
        params![project,candidate.fingerprint],|r|r.get(0)).optional()?;
    let result = upsert_candidate(conn, project, candidate, now)?;
    let id: String = conn.query_row(
        "SELECT id FROM novel_continuity_findings WHERE project_id=?1 AND fingerprint=?2",
        params![project, candidate.fingerprint],
        |r| r.get(0),
    )?;
    note_finding_write(conn, &id, before.as_deref().unwrap_or(""), now, None, actor)?;
    Ok(result)
}
