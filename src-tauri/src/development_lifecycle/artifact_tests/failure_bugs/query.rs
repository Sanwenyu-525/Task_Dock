use super::*;

// Only an explicit verification can identify accepted evidence. A later reopen
// invalidates that decision, including when the Bug is subsequently closed.
fn verification(conn: &Connection, issue: &Issue) -> AppResult<Option<Verification>> {
    if !matches!(issue.status.as_str(), "verified" | "closed" | "archived") {
        return Ok(None);
    }
    let decision: Option<(Option<String>, String)> = conn.query_row(
        "SELECT CASE WHEN action='verify' THEN json_extract(detail_json,'$.evidenceId') END, created_at
         FROM collab_audit WHERE project_id=?1 AND entity_kind='issue' AND entity_id=?2
         AND action IN ('verify','reopen') ORDER BY revision_after DESC,rowid DESC LIMIT 1",
        params![issue.project_id,issue.id], |row| Ok((row.get(0)?,row.get(1)?)),
    ).optional()?;
    let Some((Some(id), verified_at)) = decision else {
        return Ok(None);
    };
    let detail = crate::collab::issue::get_issue(conn, &Actor::ui(), &issue.id)?;
    Ok(detail
        .evidence
        .into_iter()
        .find(|e| e.id == id)
        .map(|e| Verification {
            evidence_id: e.id,
            title: e.title,
            verified_at,
        }))
}

// Deleting a plan removes live issues, but intentionally retains project receipts.
// Count and page the same set of surviving Bugs before applying the limit.
const LINKS: &str = "FROM development_lifecycle_operations o
    JOIN collab_issues i ON i.id=json_extract(o.result_json,'$.bugId')
    JOIN planning_projects p ON p.id=i.project_id AND p.workspace_project_id=o.workspace_project_id
    WHERE o.workspace_project_id=?1 AND o.actor_id=?2 AND o.action=?3
      AND i.kind='bug' AND i.project_id=json_extract(o.result_json,'$.planningProjectId')
      AND (i.workspace_project_id='' OR i.workspace_project_id=o.workspace_project_id)
      AND json_extract(o.result_json,'$.failure.workspaceProjectId')=o.workspace_project_id";

pub fn read(db: &Db, failure: &FailureRef) -> AppResult<Page> {
    db.with_read(|conn| {
        let tx = conn.unchecked_transaction()?;
        let (_, read_only) = failure.load(&tx, false)?;
        let root = &failure.workspace_project_id;
        let mut page = Page { failure: failure.clone(), read_only, bugs: vec![], truncated: false };
        let sql = format!("SELECT o.result_json {LINKS}
            AND json_extract(o.result_json,'$.failure.runId')=?4
            AND json_extract(o.result_json,'$.failure.assertionName')=?5 ORDER BY o.rowid DESC LIMIT 51");
        let mut stmt = tx.prepare(&sql)?;
        let rows = stmt.query_map(
            params![root, Actor::ui().id, ACTION, failure.run_id, failure.assertion_name],
            |r| r.get::<_, String>(0),
        )?;
        for row in rows {
            if page.bugs.len() == 50 {
                page.truncated = true;
                break;
            }
            let receipt: Receipt = serde_json::from_str(&row?)?;
            if receipt.failure != *failure {
                return Err(AppError::Conflict("测试用例与关联回执不符".into()));
            }
            let issue = guard::issue(&tx, root, &receipt.bug_id, None, false)?;
            require_bug(&issue, &receipt.planning_project_id)?;
            page.bugs.push(LinkedBug {
                verification: verification(&tx, &issue)?,
                bug_id: issue.id,
                planning_project_id: issue.project_id,
                title: issue.title,
                priority: issue.priority,
                revision: issue.revision,
                status: issue.status,
                resolution: issue.resolution,
                linked_at: receipt.linked_at,
            });
        }
        drop(stmt);
        tx.commit()?;
        Ok(page)
    })
}

pub fn sources(db: &Db, root: &str, bug_id: &str) -> AppResult<Sources> {
    db.with_read(|conn| {
        let tx = conn.unchecked_transaction()?;
        guard::root(&tx, &Actor::ui(), root, false)?;
        let issue = guard::issue(&tx, root, bug_id, None, false)?;
        require_bug(&issue, &issue.project_id)?;
        let mut page = Sources {
            workspace_project_id: root.into(),
            bug_id: bug_id.into(),
            planning_project_id: issue.project_id,
            sources: vec![],
            unavailable: 0,
            truncated: false,
        };
        let mut stmt = tx.prepare(&format!(
            "SELECT o.result_json {LINKS}
             AND i.id=?4 ORDER BY o.rowid DESC LIMIT 51"
        ))?;
        let rows = stmt.query_map(params![root, Actor::ui().id, ACTION, bug_id], |r| {
            r.get::<_, String>(0)
        })?;
        for row in rows {
            if page.sources.len() + page.unavailable == 50 {
                page.truncated = true;
                break;
            }
            let receipt: Receipt = serde_json::from_str(&row?)?;
            if receipt.failure.workspace_project_id != root
                || receipt.planning_project_id != page.planning_project_id
                || receipt.bug_id != bug_id
            {
                return Err(AppError::Conflict(
                    "Bug 的测试来源归属已变化，请刷新".into(),
                ));
            }
            let run = match receipt.failure.load(&tx, false) {
                Ok((run, _)) => run,
                Err(AppError::Forbidden(_) | AppError::NotFound(_)) => {
                    page.unavailable += 1;
                    continue;
                }
                Err(err) => return Err(err),
            };
            let s = run.snapshot;
            page.sources.push(Source {
                failure: receipt.failure,
                linked_at: receipt.linked_at,
                observed_at: s.report.observed_at,
                dev_project_id: s.target.dev_project_id,
                build_id: s.target.build_id,
                commit: s.current.commit,
                artifact_name: s.current.artifact.name,
                artifact_sha256: s.current.artifact.sha256,
                report_file: format!(
                    "test-reports/{}/{}",
                    s.report.source_name, s.report.report_file
                ),
                report_sha256: s.report.report_sha256,
            });
        }
        drop(stmt);
        tx.commit()?;
        Ok(page)
    })
}

// A single grouped read for the visible history, including when the file has
// since changed. Only return counts, never project current Bug fields here.
pub(in crate::development_lifecycle::artifact_tests) fn counts(
    conn: &Connection,
    root: &str,
    runs: &[Run],
) -> AppResult<Vec<FailureCount>> {
    if !runs.iter().any(|r| r.snapshot.report.failed > 0) {
        return Ok(vec![]);
    }
    let ids: Vec<_> = runs.iter().map(|r| &r.operation_id).collect();
    let mut stmt = conn.prepare(&format!(
        "SELECT json_extract(o.result_json,'$.failure.runId'),
        json_extract(o.result_json,'$.failure.assertionName'),COUNT(*) {LINKS}
        AND json_extract(o.result_json,'$.failure.runId') IN (SELECT value FROM json_each(?4))
        GROUP BY 1,2"
    ))?;
    let rows = stmt.query_map(
        params![root, Actor::ui().id, ACTION, serde_json::to_string(&ids)?],
        |r| {
            Ok(FailureCount {
                run_id: r.get(0)?,
                assertion_name: r.get(1)?,
                count: r.get(2)?,
            })
        },
    )?;
    Ok(rows.collect::<Result<_, _>>()?)
}
