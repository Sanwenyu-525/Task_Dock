//! 专门处置动作；不放宽通用更新对 closed/verified 的限制。
use super::{
    actor::{assert_project_scope, write_audit, Actor, Capability},
    issue::load_issue,
    model::{Issue, MAX_DESCRIPTION},
    util::{now_iso, validate_text},
};
use crate::error::{AppError, AppResult};
use rusqlite::{params, Connection};

fn writable(conn: &Connection, actor: &Actor, id: &str, expected: i64) -> AppResult<Issue> {
    actor.require(Capability::IssuesWrite)?;
    let issue = load_issue(conn, id)?;
    assert_project_scope(conn, actor, &issue.project_id)?;
    let (archived, root_status): (bool, Option<String>) = conn.query_row(
        "SELECT p.archived,w.status FROM planning_projects p LEFT JOIN workspace_projects w
         ON w.id=p.workspace_project_id WHERE p.id=?1",
        [&issue.project_id],
        |r| Ok((r.get(0)?, r.get(1)?)),
    )?;
    if issue.status == "archived"
        || archived
        || root_status.is_some_and(|status| status != "active")
    {
        return Err(AppError::Forbidden("归档项目、计划或需求只能读取".into()));
    }
    if issue.revision != expected {
        return Err(AppError::Conflict("工作项已被更新，请读取最新版本".into()));
    }
    Ok(issue)
}

fn save(
    conn: &Connection,
    actor: &Actor,
    issue: &Issue,
    status: &str,
    action: &str,
    reason: &str,
) -> AppResult<Issue> {
    let reason = validate_text(reason, "处置理由", MAX_DESCRIPTION, true)?;
    let label = match action {
        "close" => "关闭说明",
        "reject" => "分诊拒绝",
        "reopen" => "重新打开",
        "duplicate" => "重复标记",
        _ => "处理结果",
    };
    let resolution = validate_text(
        &format!(
            "{}{}{}：{}",
            issue.resolution,
            if issue.resolution.is_empty() {
                ""
            } else {
                "\n"
            },
            label,
            reason
        ),
        "处置记录",
        MAX_DESCRIPTION,
        true,
    )?;
    let changed = conn.execute("UPDATE collab_issues SET status=?2,resolution=?3,revision=revision+1,updated_by=?4,updated_at=?5
        WHERE id=?1 AND revision=?6", params![issue.id,status,resolution,actor.id,now_iso(),issue.revision])?;
    if changed == 0 {
        return Err(AppError::Conflict("工作项已被更新，请读取最新版本".into()));
    }
    write_audit(
        conn,
        &issue.project_id,
        "issue",
        &issue.id,
        action,
        actor,
        Some(issue.revision),
        Some(issue.revision + 1),
        serde_json::json!({"from":issue.status,"to":status,"reason":reason,"grantsVerification":false}),
    )?;
    load_issue(conn, &issue.id)
}

pub(super) fn resolve(
    conn: &Connection,
    actor: &Actor,
    id: &str,
    expected: i64,
    reason: &str,
) -> AppResult<Issue> {
    let issue = writable(conn, actor, id, expected)?;
    if issue.kind == "bug" || !matches!(issue.status.as_str(), "open" | "triaged" | "in_progress") {
        return Err(AppError::Conflict("当前状态无法记录需求处理结果".into()));
    }
    save(
        conn,
        actor,
        &issue,
        "resolved",
        "resolve_requirement",
        reason,
    )
}

pub(super) fn close(
    conn: &Connection,
    actor: &Actor,
    id: &str,
    expected: i64,
    reason: &str,
    gate: Option<&crate::development_lifecycle::requirement_close::Prepared>,
) -> AppResult<Issue> {
    actor.require_review()?;
    let issue = writable(conn, actor, id, expected)?;
    if (issue.kind == "bug" && issue.status != "verified")
        || (issue.kind != "bug" && issue.status != "resolved")
    {
        return Err(AppError::Conflict(
            "Bug 需先人工验证，普通需求需先记录处理结果，才能正常关闭".into(),
        ));
    }
    let decision = crate::development_lifecycle::requirement_close::confirm(conn, &issue, gate)?;
    let reason = validate_text(reason, "关闭理由", MAX_DESCRIPTION, true)?;
    let reason = if let Some(report) = decision {
        write_audit(
            conn,
            &issue.project_id,
            "issue",
            id,
            "close_exception",
            actor,
            Some(expected),
            Some(expected + 1),
            serde_json::json!({"reason":reason,"gate":report,"grantsVerification":false}),
        )?;
        format!("【人工例外】{reason}")
    } else {
        reason
    };
    save(conn, actor, &issue, "closed", "close", &reason)
}

pub(super) fn reject(
    conn: &Connection,
    actor: &Actor,
    id: &str,
    expected: i64,
    reason: &str,
) -> AppResult<Issue> {
    actor.require_review()?;
    let issue = writable(conn, actor, id, expected)?;
    if !matches!(issue.status.as_str(), "open" | "triaged") {
        return Err(AppError::Conflict(
            "仅待处理或已分诊的工作项可以登记拒绝决定".into(),
        ));
    }
    save(conn, actor, &issue, "closed", "reject", reason)
}

pub(super) fn reopen(
    conn: &Connection,
    actor: &Actor,
    id: &str,
    expected: i64,
    reason: &str,
) -> AppResult<Issue> {
    actor.require_review()?;
    let issue = writable(conn, actor, id, expected)?;
    if !matches!(issue.status.as_str(), "resolved" | "verified" | "closed") {
        return Err(AppError::Conflict(
            "仅已解决、已验证或已关闭的工作项可以重新打开".into(),
        ));
    }
    save(conn, actor, &issue, "open", "reopen", reason)
}

pub(super) fn duplicate(
    conn: &Connection,
    actor: &Actor,
    id: &str,
    expected: i64,
    target_id: &str,
    target_expected: i64,
    reason: &str,
) -> AppResult<Issue> {
    actor.require_review()?;
    let issue = writable(conn, actor, id, expected)?;
    let target = writable(conn, actor, target_id, target_expected)?;
    if issue.id == target.id || issue.project_id != target.project_id {
        return Err(AppError::Validation(
            "重复目标必须是同一计划内的另一条需求或 Bug".into(),
        ));
    }
    validate_text(reason, "处置理由", MAX_DESCRIPTION, true)?;
    super::issue::link_issue(conn, actor, id, "issue", target_id, "duplicate")?;
    save(conn, actor, &issue, &issue.status, "duplicate", reason)
}
