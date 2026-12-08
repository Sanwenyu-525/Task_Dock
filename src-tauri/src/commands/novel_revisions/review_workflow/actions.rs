use super::*;
use service::{Change, Request};

pub(super) fn start(
    conn: &Connection,
    project: &str,
    input: ReviewWorkflowStartInput,
    actor: &Principal,
    request: Request,
) -> AppResult<ReviewWorkflowActionResult> {
    let issue = service::issue(
        conn,
        project,
        &input.issue_id,
        input.expected_issue_revision,
    )?;
    if !matches!(issue.status.as_str(), "open" | "accepted" | "in_progress") {
        return Err(AppError::Validation(
            "已关闭的问题必须先显式重开修订周期".into(),
        ));
    }
    let entries = store::entries(conn, project, &issue.id)?;
    let latest = entries.last();
    if issue.status == "in_progress"
        && latest.is_some_and(|row| {
            matches!(
                row.kind.as_str(),
                "revision_started" | "manual_review_failed"
            )
        })
    {
        return Err(AppError::Conflict(
            "本问题已有进行中的修订周期，请继续复核或显式重开".into(),
        ));
    }
    let cycle = if let Some(row) = latest.filter(|row| row.kind == "reopened") {
        row.context.cycle_no
    } else {
        entries
            .iter()
            .map(|r| r.context.cycle_no)
            .max()
            .unwrap_or(0)
            + 1
    };
    let reason = service::text(&input.reason, "开始修订原因", MAX_REASON, true)?;
    let assignee = service::assignee(input.assignee_label)?.or_else(|| {
        latest
            .filter(|row| row.kind == "reopened")
            .and_then(|row| row.context.assignee_label.clone())
    });
    let current = evidence::current(conn, project, &issue)?.ok_or_else(|| {
        AppError::Validation("请先为问题关联需要修订的章节，才能保存修前正文证据".into())
    })?;
    evidence::check_current(
        &current,
        &input.chapter_id,
        input.expected_chapter_revision,
        &input.expected_content_sha256,
    )?;
    let before = evidence::capture(
        conn,
        project,
        current,
        "审校修订开始时保存的修前版本",
        actor,
    )?;
    service::record(
        conn,
        project,
        issue,
        actor,
        request,
        Change {
            kind: "revision_started",
            to: "in_progress",
            reason,
            cycle,
            assignee,
            before: Some(before),
            after: None,
            outcome: None,
            continuity_observation: None,
        },
    )
}

pub(super) fn review(
    conn: &Connection,
    project: &str,
    input: ReviewWorkflowReviewInput,
    actor: &Principal,
    request: Request,
) -> AppResult<ReviewWorkflowActionResult> {
    let issue = service::issue(
        conn,
        project,
        &input.issue_id,
        input.expected_issue_revision,
    )?;
    if issue.status != "in_progress" {
        return Err(AppError::Validation(
            "请先开始修订，再提交人工复核结论".into(),
        ));
    }
    let outcome = validate_enum(&input.outcome, "人工复核结论", &["passed", "failed"])?;
    let reason = service::text(&input.conclusion, "人工复核说明", MAX_REASON, true)?;
    let entries = store::entries(conn, project, &issue.id)?;
    let latest_cycle = entries
        .iter()
        .map(|r| r.context.cycle_no)
        .max()
        .unwrap_or(0);
    if latest_cycle != input.cycle_no {
        return Err(AppError::Conflict(
            "修订周期已变化，请重新读取当前周期".into(),
        ));
    }
    let start = entries
        .iter()
        .find(|r| r.context.cycle_no == input.cycle_no && r.kind == "revision_started")
        .ok_or_else(|| AppError::Validation("本周期尚无修前正文证据，请先开始修订".into()))?;
    if entries
        .iter()
        .any(|r| r.context.cycle_no == input.cycle_no && r.kind == "manual_review_passed")
    {
        return Err(AppError::Conflict(
            "本周期已经复核通过，继续修改须显式重开新周期".into(),
        ));
    }
    let before = start
        .context
        .before
        .clone()
        .ok_or_else(|| AppError::Validation("修前证据缺失，不能冒充复核通过".into()))?;
    let current = evidence::current(conn, project, &issue)?
        .ok_or_else(|| AppError::Validation("当前关联章节已不可用".into()))?;
    evidence::check_current(
        &current,
        &input.chapter_id,
        input.expected_chapter_revision,
        &input.expected_content_sha256,
    )?;
    evidence::require_before(conn, project, &before, &current.view.chapter_id)?;
    let continuity_observation =
        observation::capture(conn, project, &issue.id, input.observation_id.as_deref())?;
    let after = evidence::capture(conn, project, current, "作者人工复核所见的修后版本", actor)?;
    let (kind, to) = if outcome == "passed" {
        ("manual_review_passed", "fixed")
    } else {
        ("manual_review_failed", "in_progress")
    };
    service::record(
        conn,
        project,
        issue,
        actor,
        request,
        Change {
            kind,
            to,
            reason,
            cycle: input.cycle_no,
            assignee: start.context.assignee_label.clone(),
            before: Some(before),
            after: Some(after),
            outcome: Some(outcome),
            continuity_observation,
        },
    )
}

pub(super) fn reopen(
    conn: &Connection,
    project: &str,
    input: ReviewWorkflowReopenInput,
    actor: &Principal,
    request: Request,
) -> AppResult<ReviewWorkflowActionResult> {
    let issue = service::issue(
        conn,
        project,
        &input.issue_id,
        input.expected_issue_revision,
    )?;
    if !matches!(
        issue.status.as_str(),
        "fixed" | "wont_fix" | "false_positive" | "in_progress"
    ) {
        return Err(AppError::Validation(
            "仅已关闭或正在修订的问题需要重开周期".into(),
        ));
    }
    let reason = service::text(&input.reason, "重开周期原因", MAX_REASON, true)?;
    let assignee = service::assignee(input.assignee_label)?;
    let cycle = store::entries(conn, project, &issue.id)?
        .iter()
        .map(|r| r.context.cycle_no)
        .max()
        .unwrap_or(0)
        + 1;
    service::record(
        conn,
        project,
        issue,
        actor,
        request,
        Change {
            kind: "reopened",
            to: "open",
            reason,
            cycle,
            assignee,
            before: None,
            after: None,
            outcome: None,
            continuity_observation: None,
        },
    )
}
