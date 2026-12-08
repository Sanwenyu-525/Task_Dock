//! 连续性发现转入审校的外部权限与 CLI 幂等边界。
use super::super::{
    idempotency,
    policy::{hide_missing_resource, read_snapshot, resolve_authorized_project},
    registry::DomainKind,
};
use crate::{
    agent_access::{store::WriteGuard, Principal},
    commands::novel_continuity as business,
    db::Db,
    error::{AppError, AppResult},
};
use serde_json::{json, Value};

pub fn preview_continuity_review(
    db: &Db,
    actor: &Principal,
    project: &str,
    finding: &str,
    round: &str,
) -> AppResult<Value> {
    read_snapshot(db, |conn| {
        let project = resolve_authorized_project(conn, actor, project, DomainKind::Novel, false)?;
        let preview = business::review_bridge_preview_in_conn(conn, &project, finding, round)
            .map_err(hide_missing_resource)?;
        Ok(json!(preview))
    })
}

pub fn read_continuity_review_source(
    db: &Db,
    actor: &Principal,
    project: &str,
    issue: Option<&str>,
    finding: Option<&str>,
) -> AppResult<Value> {
    read_snapshot(db, |conn| {
        let project = resolve_authorized_project(conn, actor, project, DomainKind::Novel, false)?;
        let source = match (issue, finding) {
            (Some(issue), None) => business::review_bridge_source_in_conn(conn, &project, issue),
            (None, Some(finding)) => {
                business::review_bridge_finding_source_in_conn(conn, &project, finding)
            }
            _ => return Err(AppError::Validation("请指定一个审校问题或连续性发现".into())),
        }
        .map_err(hide_missing_resource)?;
        Ok(json!(source))
    })
}

pub fn convert_continuity_review(
    db: &Db,
    actor: &Principal,
    project: &str,
    input: business::ContinuityReviewConvertInput,
    request: &str,
    guard: &dyn WriteGuard,
) -> AppResult<Value> {
    let payload = json!({"projectId": project, "input": input});
    idempotency::execute_atomic(
        db,
        actor,
        "novel.continuity_review.convert",
        project,
        request,
        &payload,
        guard,
        |_, _, _| Err(AppError::Conflict("此转换的原响应暂不可用".into())),
        |conn, stacked| {
            let project = resolve_authorized_project(conn, actor, project, DomainKind::Novel, true)?;
            let conversion = business::review_bridge_convert_in_conn(conn, &project, input, actor)
                .map_err(hide_missing_resource)?;
            if conversion.created {
                stacked.record_operation(conn, "novel.review_issue", &conversion.issue_id)?;
            }
            Ok(json!(conversion))
        },
    )
}
