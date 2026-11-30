//! 小说快照查询，IPC 与 CLI 共用连接内核心。
use super::*;

pub fn continuity_snapshot_impl(db: &Db, project_id: &str) -> AppResult<NovelContinuitySnapshot> {
    db.with_read(|conn| continuity_snapshot_in_conn(conn, project_id))
}

pub fn continuity_snapshot_in_conn(
    conn: &Connection,
    project_id: &str,
) -> AppResult<NovelContinuitySnapshot> {
    ensure_project(conn, project_id, false)?;
    let findings = read_findings(conn, project_id)?;
    let runs = read_runs(conn, project_id)?;
    Ok(NovelContinuitySnapshot {
        summary: summary(&findings, &runs),
        findings,
        runs,
        rules: read_rules(),
    })
}
