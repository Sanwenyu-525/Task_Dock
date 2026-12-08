use super::*;

fn entry(row: &rusqlite::Row<'_>) -> rusqlite::Result<ReviewWorkflowEntry> {
    let raw: String = row.get(8)?;
    let context: ReviewWorkflowContext = serde_json::from_str(&raw).map_err(|error| {
        rusqlite::Error::FromSqlConversionFailure(8, rusqlite::types::Type::Text, Box::new(error))
    })?;
    Ok(ReviewWorkflowEntry {
        id: row.get(0)?,
        project_id: row.get(1)?,
        issue_id: row.get(2)?,
        from_status: row.get(3)?,
        to_status: row.get(4)?,
        reason: row.get(5)?,
        changed_at: row.get(6)?,
        kind: row.get(7)?,
        context,
        before_available: false,
        after_available: false,
        after_matches_current: false,
    })
}

const SELECT: &str = "SELECT id,project_id,issue_id,from_status,to_status,reason,changed_at,
    workflow_kind,workflow_context_json FROM novel_review_issue_history";

fn validate(row: &ReviewWorkflowEntry) -> AppResult<()> {
    let ctx = &row.context;
    let valid_action = match row.kind.as_str() {
        "revision_started" => ctx.before.is_some() && ctx.after.is_none() && ctx.outcome.is_none(),
        "reopened" => ctx.before.is_none() && ctx.after.is_none() && ctx.outcome.is_none(),
        "manual_review_passed" => {
            ctx.before.is_some() && ctx.after.is_some() && ctx.outcome.as_deref() == Some("passed")
        }
        "manual_review_failed" => {
            ctx.before.is_some() && ctx.after.is_some() && ctx.outcome.as_deref() == Some("failed")
        }
        _ => false,
    };
    let valid_transition = match row.kind.as_str() {
        "revision_started" => {
            row.to_status == "in_progress"
                && matches!(
                    row.from_status.as_str(),
                    "open" | "accepted" | "in_progress"
                )
        }
        "reopened" => {
            row.to_status == "open"
                && matches!(
                    row.from_status.as_str(),
                    "fixed" | "wont_fix" | "false_positive" | "in_progress"
                )
        }
        "manual_review_passed" => row.from_status == "in_progress" && row.to_status == "fixed",
        "manual_review_failed" => {
            row.from_status == "in_progress" && row.to_status == "in_progress"
        }
        _ => false,
    };
    let manual = row.kind.starts_with("manual_review_");
    let valid_observation = ctx.continuity_observation.as_ref().is_none_or(|reference| {
        manual
            && reference.coverage == "structured_rules"
            && matches!(reference.outcome.as_str(), "matched" | "not_matched")
            && reference.sequence > 0
            && reference.rule_version > 0
            && [
                &reference.observation_id,
                &reference.finding_id,
                &reference.run_id,
                &reference.baseline_id,
                &reference.rule_id,
            ]
            .iter()
            .all(|id| !id.trim().is_empty())
    });
    if ctx.version != 1
        || ctx.cycle_no < 1
        || ctx.request_id.is_empty()
        || ctx.request_actor.is_empty()
        || (manual && (ctx.actor_kind != "human" || ctx.request_actor != "local"))
        || !valid_transition
        || !valid_action
        || !valid_observation
    {
        return Err(AppError::Validation(
            "修订复核历史上下文无效，不能作为复核通过证据".into(),
        ));
    }
    Ok(())
}

pub(super) fn entries(
    conn: &Connection,
    project: &str,
    issue: &str,
) -> AppResult<Vec<ReviewWorkflowEntry>> {
    let mut stmt = conn.prepare(&format!(
        "{SELECT} WHERE project_id=?1 AND issue_id=?2
        AND workflow_kind IS NOT NULL ORDER BY rowid"
    ))?;
    let rows = stmt.query_map(params![project, issue], entry)?;
    let mut result = Vec::new();
    for row in rows {
        let row = row?;
        validate(&row)?;
        result.push(row);
    }
    Ok(result)
}

pub(super) fn replay(
    conn: &Connection,
    project: &str,
    actor: &str,
    request: &str,
    fingerprint: &str,
) -> AppResult<Option<ReviewWorkflowActionResult>> {
    let row = conn
        .query_row(
            &format!(
                "{SELECT} WHERE project_id=?1 AND workflow_kind IS NOT NULL
        AND json_extract(workflow_context_json,'$.requestActor')=?2
        AND json_extract(workflow_context_json,'$.requestId')=?3"
            ),
            params![project, actor, request],
            entry,
        )
        .optional()?;
    let Some(row) = row else {
        return Ok(None);
    };
    validate(&row)?;
    if row.context.request_fingerprint != fingerprint {
        return Err(AppError::Conflict(
            "同一修订复核请求 ID 不能更换动作或内容".into(),
        ));
    }
    Ok(Some(result(row)))
}

pub(super) fn append(conn: &Connection, row: &ReviewWorkflowEntry) -> AppResult<()> {
    validate(row)?;
    conn.execute("INSERT INTO novel_review_issue_history
        (id,project_id,issue_id,from_status,to_status,reason,changed_at,workflow_kind,workflow_context_json)
        VALUES (?1,?2,?3,?4,?5,?6,?7,?8,?9)", params![row.id,row.project_id,row.issue_id,row.from_status,
        row.to_status,row.reason,row.changed_at,row.kind,serde_json::to_string(&row.context)?])?;
    Ok(())
}

pub(super) fn result(row: ReviewWorkflowEntry) -> ReviewWorkflowActionResult {
    ReviewWorkflowActionResult {
        issue_id: row.issue_id,
        issue_revision: row.context.issue_revision_after,
        history_id: row.id,
        cycle_no: row.context.cycle_no,
        kind: row.kind,
        from_status: row.from_status,
        to_status: row.to_status,
        context: row.context,
    }
}
