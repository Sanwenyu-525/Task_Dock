use super::*;

pub fn review_workflow_snapshot_impl(
    db: &Db,
    project: &str,
    issue: &str,
) -> AppResult<ReviewWorkflowSnapshot> {
    db.with_read(|conn| {
        let tx = conn.unchecked_transaction()?;
        let value = review_workflow_snapshot_in_conn(&tx, project, issue)?;
        tx.commit()?;
        Ok(value)
    })
}

pub fn review_workflow_snapshot_in_conn(
    conn: &Connection,
    project: &str,
    issue: &str,
) -> AppResult<ReviewWorkflowSnapshot> {
    ensure_novel_project(conn, project, false)?;
    let issue = read_review_issue_in_conn(conn, project, issue, false)?;
    let current_evidence = evidence::current(conn, project, &issue)?.map(|row| row.view);
    let mut entries = store::entries(conn, project, &issue.id)?;
    for row in &mut entries {
        row.before_available = row
            .context
            .before
            .as_ref()
            .map(|reference| evidence::available(conn, project, reference))
            .transpose()?
            .unwrap_or(false);
        row.after_available = row
            .context
            .after
            .as_ref()
            .map(|reference| evidence::available(conn, project, reference))
            .transpose()?
            .unwrap_or(false);
        row.after_matches_current = row.after_available
            && row.context.after.as_ref().is_some_and(|after| {
                current_evidence.as_ref().is_some_and(|current| {
                    current.chapter_id == after.chapter_id
                        && current.content_sha256 == after.content_sha256
                })
            });
    }
    let current_cycle_no = entries
        .iter()
        .map(|row| row.context.cycle_no)
        .max()
        .unwrap_or(0);
    let started = entries
        .iter()
        .any(|row| row.context.cycle_no == current_cycle_no && row.kind == "revision_started");
    let passed = entries
        .iter()
        .any(|row| row.context.cycle_no == current_cycle_no && row.kind == "manual_review_passed");
    let active_cycle_no =
        (issue.status == "in_progress" && started && !passed).then_some(current_cycle_no);
    let latest = entries.last();
    let verified = latest.is_some_and(|row| {
        row.kind == "manual_review_passed"
            && row.context.issue_revision_after == issue.revision
            && row.before_available
            && row.after_available
            && row.after_matches_current
    });
    let verification_state = if issue.status == "fixed" {
        if verified {
            "passed"
        } else if latest.is_some_and(|row| row.kind == "manual_review_passed") {
            "stale"
        } else {
            "manual_fixed"
        }
    } else if active_cycle_no.is_some() {
        if latest.is_some_and(|row| row.kind == "manual_review_failed") {
            "failed"
        } else {
            "in_progress"
        }
    } else {
        "unreviewed"
    };
    let snapshot_publication = crate::commands::novel_mobile_companion::review_snapshot_publication(conn, project, &issue);
    Ok(ReviewWorkflowSnapshot {
        project_id: project.into(),
        issue_id: issue.id,
        issue_revision: issue.revision,
        issue_status: issue.status,
        current_cycle_no,
        active_cycle_no,
        verification_state: verification_state.into(),
        snapshot_publication,
        assignee_label: latest.and_then(|row| row.context.assignee_label.clone()),
        current_evidence,
        entries,
    })
}
