use super::*;

pub fn review_workflow_start_impl(
    db: &Db,
    project: &str,
    input: ReviewWorkflowStartInput,
    actor: &Principal,
) -> AppResult<ReviewWorkflowActionResult> {
    db.with_transaction(|conn| review_workflow_start_in_conn(conn, project, input, actor))
}
pub fn review_workflow_start_in_conn(
    conn: &Connection,
    project: &str,
    input: ReviewWorkflowStartInput,
    actor: &Principal,
) -> AppResult<ReviewWorkflowActionResult> {
    let request = request(
        conn,
        project,
        "revision_started",
        &input.request_id,
        input.confirm,
        &input,
        actor,
    )?;
    if let Some(result) = store::replay(
        conn,
        project,
        &request.actor,
        &request.id,
        &request.fingerprint,
    )? {
        return Ok(result);
    }
    actions::start(conn, project, input, actor, request)
}
pub fn review_workflow_review_impl(
    db: &Db,
    project: &str,
    input: ReviewWorkflowReviewInput,
    actor: &Principal,
) -> AppResult<ReviewWorkflowActionResult> {
    db.with_transaction(|conn| review_workflow_review_in_conn(conn, project, input, actor))
}
pub fn review_workflow_review_in_conn(
    conn: &Connection,
    project: &str,
    input: ReviewWorkflowReviewInput,
    actor: &Principal,
) -> AppResult<ReviewWorkflowActionResult> {
    if actor.identity != Identity::LocalHuman {
        return Err(AppError::Forbidden(
            "人工复核必须由本机作者明确确认，Agent 不能冒充人工结论".into(),
        ));
    }
    let request = request(
        conn,
        project,
        "manual_review",
        &input.request_id,
        input.confirm,
        &input,
        actor,
    )?;
    if let Some(result) = store::replay(
        conn,
        project,
        &request.actor,
        &request.id,
        &request.fingerprint,
    )? {
        return Ok(result);
    }
    actions::review(conn, project, input, actor, request)
}
pub fn review_workflow_reopen_impl(
    db: &Db,
    project: &str,
    input: ReviewWorkflowReopenInput,
    actor: &Principal,
) -> AppResult<ReviewWorkflowActionResult> {
    db.with_transaction(|conn| review_workflow_reopen_in_conn(conn, project, input, actor))
}
pub fn review_workflow_reopen_in_conn(
    conn: &Connection,
    project: &str,
    input: ReviewWorkflowReopenInput,
    actor: &Principal,
) -> AppResult<ReviewWorkflowActionResult> {
    let request = request(
        conn,
        project,
        "reopened",
        &input.request_id,
        input.confirm,
        &input,
        actor,
    )?;
    if let Some(result) = store::replay(
        conn,
        project,
        &request.actor,
        &request.id,
        &request.fingerprint,
    )? {
        return Ok(result);
    }
    actions::reopen(conn, project, input, actor, request)
}

pub(super) struct Request {
    pub actor: String,
    pub id: String,
    pub fingerprint: String,
}

fn request<T: Serialize>(
    conn: &Connection,
    project: &str,
    action: &str,
    request_id: &str,
    confirm: bool,
    input: &T,
    actor: &Principal,
) -> AppResult<Request> {
    if conn.is_autocommit() {
        return Err(AppError::Validation(
            "修订复核动作必须在写事务内执行".into(),
        ));
    }
    if actor.read_only {
        return Err(AppError::Forbidden("只读主体不能执行修订复核动作".into()));
    }
    ensure_novel_project(conn, project, true)?;
    if !confirm {
        return Err(AppError::Validation(
            "请核对正文证据并明确确认本次修订复核动作".into(),
        ));
    }
    let id = text(request_id, "修订复核请求 ID", 200, false)?;
    let key = match actor.identity {
        Identity::LocalHuman => "local".into(),
        Identity::RegisteredAgent => format!(
            "agent:{}",
            actor
                .agent_row_id
                .as_deref()
                .ok_or_else(|| AppError::Forbidden("Agent 身份缺少主体记录".into()))?
        ),
        Identity::SystemInternal => "system".into(),
        Identity::FileImport => {
            return Err(AppError::Forbidden("文件导入不能发起修订复核动作".into()))
        }
    };
    let fingerprint = crate::agent_access::domains::idempotency::fingerprint(
        action,
        &serde_json::to_value(input)?,
    );
    Ok(Request {
        actor: key,
        id,
        fingerprint,
    })
}

pub(super) fn text(value: &str, label: &str, max: usize, multiline: bool) -> AppResult<String> {
    let value = validate_text(value, label, max, false)?;
    if value
        .chars()
        .any(|c| c.is_control() && !(multiline && matches!(c, '\n' | '\r' | '\t')))
    {
        return Err(AppError::Validation(format!("{label}含非法控制字符")));
    }
    Ok(value)
}
pub(super) fn assignee(value: Option<String>) -> AppResult<Option<String>> {
    value
        .filter(|s| !s.trim().is_empty())
        .map(|s| text(&s, "项目内处理人称呼", 160, false))
        .transpose()
}
pub(super) fn issue(
    conn: &Connection,
    project: &str,
    id: &str,
    expected: i64,
) -> AppResult<NovelReviewIssue> {
    let id = text(id, "审校问题标识", 200, false)?;
    let issue = read_review_issue_in_conn(conn, project, &id, false)?;
    check_review_expected(Some(issue.revision), Some(expected))?;
    let round = read_review_round_in_conn(conn, project, &issue.round_id)?;
    if !round.scope_valid {
        return Err(AppError::Validation(
            "审校轮次的范围已失效，请先修复范围关联".into(),
        ));
    }
    if let Some(scene) = issue.scene_id.as_deref() {
        let chapter: Option<String> = conn
            .query_row(
                "SELECT chapter_id FROM novel_scene_plans WHERE project_id=?1 AND id=?2",
                params![project, scene],
                |row| row.get(0),
            )
            .optional()?;
        if chapter.as_deref() != issue.chapter_id.as_deref() {
            return Err(AppError::Validation(
                "问题场景与章节关联已变化，请先核实原问题定位".into(),
            ));
        }
    }
    ensure_issue_in_round_scope(
        conn,
        project,
        &issue.round_id,
        issue.chapter_id.as_deref(),
        issue.scene_id.as_deref(),
    )?;
    Ok(issue)
}

pub(super) struct Change {
    pub kind: &'static str,
    pub to: &'static str,
    pub reason: String,
    pub cycle: i64,
    pub assignee: Option<String>,
    pub before: Option<ReviewWorkflowEvidenceRef>,
    pub after: Option<ReviewWorkflowEvidenceRef>,
    pub outcome: Option<String>,
    pub continuity_observation: Option<ReviewWorkflowContinuityObservationRef>,
}
pub(super) fn record(
    conn: &Connection,
    project: &str,
    issue: NovelReviewIssue,
    actor: &Principal,
    request: Request,
    change: Change,
) -> AppResult<ReviewWorkflowActionResult> {
    let now = now_iso();
    conn.execute(
        "UPDATE novel_review_issues SET status=?3,updated_at=?4 WHERE project_id=?1 AND id=?2",
        params![project, issue.id, change.to, now],
    )?;
    let revision = note_review_write(
        conn,
        "novel.review_issue",
        &issue.id,
        &issue.updated_at,
        &now,
        Some(issue.revision),
        actor,
    )?;
    touch_review_round(conn, project, &issue.round_id, actor)?;
    let row = ReviewWorkflowEntry {
        id: uuid::Uuid::new_v4().to_string(),
        project_id: project.into(),
        issue_id: issue.id.clone(),
        kind: change.kind.into(),
        from_status: issue.status.clone(),
        to_status: change.to.into(),
        reason: change.reason,
        changed_at: now,
        context: ReviewWorkflowContext {
            version: 1,
            cycle_no: change.cycle,
            assignee_label: change.assignee,
            actor_kind: actor.actor_kind.as_str().into(),
            actor_label: actor.label(),
            before: change.before,
            after: change.after,
            outcome: change.outcome,
            continuity_observation: change.continuity_observation,
            issue_revision_after: revision,
            request_actor: request.actor,
            request_id: request.id,
            request_fingerprint: request.fingerprint,
        },
        before_available: false,
        after_available: false,
        after_matches_current: false,
    };
    store::append(conn, &row)?;
    // Explicit manual-review history is the business result. Update only the
    // state of this previously shared review row; publication has its own
    // recoverable savepoint and never broadens the stored scope.
    crate::commands::novel_mobile_companion::try_refresh_published_review_snapshot(
        conn, project, &issue, &row.to_status, &row.changed_at,
    )?;
    Ok(store::result(row))
}
