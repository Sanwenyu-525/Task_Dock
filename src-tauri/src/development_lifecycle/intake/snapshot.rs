//! Read the exact duplicate scope and versions used by a manual intake confirmation.
use rusqlite::{params, Connection, OptionalExtension};

use super::types::{LifecycleDuplicateCandidate, LifecycleDuplicateScope};
use crate::collab::{
    actor::Actor,
    issue::{self, DUPLICATE_SCAN_LIMIT},
    model::IssueInput,
    service::Core,
};
use crate::development_lifecycle::links::request_digest;
use crate::error::{AppError, AppResult};

pub(super) const CANDIDATE_LIMIT: usize = 8;

fn writable_versions(
    conn: &Connection,
    root: &str,
    plan: &str,
) -> AppResult<(String, bool, i64, i64, String, String)> {
    let version: Option<(String, bool, i64, i64, String, String)> = conn
        .query_row(
            "SELECT w.status, p.archived, w.revision, p.revision, w.updated_at, p.updated_at
             FROM workspace_projects w JOIN planning_projects p ON p.workspace_project_id=w.id
             WHERE w.id=?1 AND p.id=?2 AND w.kind='development'",
            params![root, plan],
            |row| {
                Ok((
                    row.get(0)?,
                    row.get(1)?,
                    row.get(2)?,
                    row.get(3)?,
                    row.get(4)?,
                    row.get(5)?,
                ))
            },
        )
        .optional()?;
    let version = version.ok_or_else(|| AppError::NotFound("未找到此开发项目的计划".into()))?;
    if version.0 != "active" || version.1 {
        return Err(AppError::Forbidden("归档项目或计划只能读取".into()));
    }
    Ok(version)
}

pub(crate) fn require_writable_plan(conn: &Connection, root: &str, plan: &str) -> AppResult<()> {
    writable_versions(conn, root, plan).map(|_| ())
}

pub(super) struct Snapshot {
    pub candidates: Vec<LifecycleDuplicateCandidate>,
    pub scope: LifecycleDuplicateScope,
    pub candidate_digest: String,
    pub scope_digest: String,
}

pub(super) fn read(
    conn: &Connection,
    root: &str,
    plan: &str,
    input: &IssueInput,
) -> AppResult<Snapshot> {
    let scope_digest = request_digest(&(root, plan, writable_versions(conn, root, plan)?))?;
    if input.title.trim().chars().count() < 2 {
        return Err(AppError::Validation(
            "标题至少需要两个字符，才能执行查重".into(),
        ));
    }
    if input
        .source_session
        .as_deref()
        .is_some_and(|v| !v.trim().is_empty())
    {
        return Err(AppError::Validation("手工登记不接收代理会话".into()));
    }
    let normalized = issue::normalize_manual_input(input)?;
    let duplicates =
        Core::new(conn).detect_duplicates_scoped(&Actor::ui(), plan, root, &normalized)?;
    let mut candidates = Vec::with_capacity(duplicates.len());
    for row in duplicates {
        let candidate = row.candidate;
        candidates.push(LifecycleDuplicateCandidate {
            id: candidate.id,
            revision: row.revision,
            title: candidate.title,
            kind: candidate.kind,
            status: candidate.status,
            priority: row.priority,
            score: candidate.score,
            reason: candidate.reason,
        });
    }
    let total: i64 = conn.query_row(
        "SELECT COUNT(*) FROM collab_issues WHERE project_id=?1 AND kind=?2 AND status<>'archived'
         AND (workspace_project_id='' OR workspace_project_id=?3)",
        params![plan, normalized.kind, root],
        |row| row.get(0),
    )?;
    let scanned = total.min(DUPLICATE_SCAN_LIMIT as i64);
    let scope = LifecycleDuplicateScope {
        same_planning_project: true,
        kind: normalized.kind,
        include_archived: false,
        total,
        scanned,
        scan_limit: DUPLICATE_SCAN_LIMIT,
        candidate_limit: CANDIDATE_LIMIT,
        truncated: total > scanned || candidates.len() > CANDIDATE_LIMIT,
    };
    // Bind every match in the scan window, including matches beyond the display limit.
    let candidate_digest = request_digest(&(&scope, &candidates))?;
    candidates.truncate(CANDIDATE_LIMIT);
    Ok(Snapshot {
        candidates,
        scope,
        candidate_digest,
        scope_digest,
    })
}
