//! 连续性检查只产生 Finding；授权、版本、幂等与结果在一个事务内。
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
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};

#[derive(Deserialize, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct RunContinuityInput {
    pub expected_revision: i64,
    pub scope_kind: String,
    pub scope_id: Option<String>,
    #[serde(default)]
    pub rule_ids: Vec<String>,
}
#[derive(Deserialize, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct ImportContinuityInput {
    pub expected_revision: i64,
    pub candidates: Vec<Value>,
}
#[derive(Deserialize, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct UpdateContinuityInput {
    pub id: String,
    pub expected_revision: i64,
    pub status: String,
    pub reason: String,
}

pub fn get_continuity_observation(
    db: &Db,
    actor: &Principal,
    project: &str,
    observation: &str,
) -> AppResult<business::NovelContinuityObservation> {
    read_snapshot(db, |conn| {
        let project = resolve_authorized_project(conn, actor, project, DomainKind::Novel, false)?;
        business::read_continuity_observation_in_conn(conn, &project, observation)
            .map_err(hide_missing_resource)
    })
}

pub fn list_continuity_observations(
    db: &Db,
    actor: &Principal,
    project: &str,
    finding: &str,
    limit: Option<u32>,
    offset: Option<u32>,
) -> AppResult<business::NovelContinuityObservationPage> {
    read_snapshot(db, |conn| {
        let project = resolve_authorized_project(conn, actor, project, DomainKind::Novel, false)?;
        business::list_continuity_observations_in_conn(
            conn,
            &project,
            finding,
            limit.unwrap_or(20),
            offset.unwrap_or_default(),
        )
        .map_err(hide_missing_resource)
    })
}
fn check_fields(value: &Value, fields: &[&str]) -> AppResult<()> {
    let object = value
        .as_object()
        .ok_or_else(|| AppError::Validation("AI 建议和证据必须是 JSON 对象".into()))?;
    if object.keys().any(|key| !fields.contains(&key.as_str())) {
        return Err(AppError::Validation("AI 建议或证据包含不支持的字段".into()));
    }
    Ok(())
}
fn candidates(values: Vec<Value>) -> AppResult<Vec<business::NovelContinuityAiCandidate>> {
    values
        .into_iter()
        .map(|value| {
            check_fields(
                &value,
                &[
                    "title",
                    "explanation",
                    "severity",
                    "confidence",
                    "targetType",
                    "targetId",
                    "scopeChapterId",
                    "scopeSceneId",
                    "evidence",
                ],
            )?;
            if let Some(evidence) = value.get("evidence") {
                let evidence = evidence
                    .as_array()
                    .ok_or_else(|| AppError::Validation("evidence 必须是数组".into()))?;
                for item in evidence {
                    check_fields(item, &["refType", "refId", "role", "label", "excerpt"])?;
                }
            }
            serde_json::from_value(value)
                .map_err(|_| AppError::Validation("AI 建议不符合导入契约".into()))
        })
        .collect()
}
pub fn get_continuity_finding(db: &Db, p: &Principal, project: &str, id: &str) -> AppResult<Value> {
    read_snapshot(db, |conn| {
        let project = resolve_authorized_project(conn, p, project, DomainKind::Novel, false)?;
        Ok(json!(
            business::read_versioned_finding(conn, &project, id).map_err(hide_missing_resource)?
        ))
    })
}
pub fn run_continuity(
    db: &Db,
    p: &Principal,
    project: &str,
    input: RunContinuityInput,
    request: &str,
    guard: &dyn WriteGuard,
) -> AppResult<Value> {
    let payload = json!({"projectId":project,"input":input});
    idempotency::execute_atomic(
        db,
        p,
        "novel.continuity.run",
        project,
        request,
        &payload,
        guard,
        |_, _, _| Err(AppError::Conflict("运行结果必须从完整响应缓存恢复".into())),
        |conn, stacked| {
            let project = resolve_authorized_project(conn, p, project, DomainKind::Novel, true)?;
            let result = business::continuity_run_in_conn(
                conn,
                &project,
                &input.scope_kind,
                input.scope_id.as_deref(),
                input.rule_ids,
                Some(input.expected_revision),
                p,
            )?;
            let mut result = json!(result);
            result["projectId"] = json!(project);
            result["revision"] = json!(business::continuity_revision_in_conn(conn, &project)?);
            stacked.record_operation(conn, "novel.continuity", &project)?;
            Ok(result)
        },
    )
}
pub fn import_continuity(
    db: &Db,
    p: &Principal,
    project: &str,
    input: ImportContinuityInput,
    request: &str,
    guard: &dyn WriteGuard,
) -> AppResult<Value> {
    let payload = json!({"projectId":project,"input":input});
    idempotency::execute_atomic(
        db,
        p,
        "novel.continuity.ai_import",
        project,
        request,
        &payload,
        guard,
        |_, _, _| Err(AppError::Conflict("导入结果必须从完整响应缓存恢复".into())),
        |conn, stacked| {
            let project = resolve_authorized_project(conn, p, project, DomainKind::Novel, true)?;
            let result = business::ai_import_in_conn(
                conn,
                &project,
                candidates(input.candidates)?,
                Some(input.expected_revision),
                p,
            )?;
            let mut result = json!(result);
            result["projectId"] = json!(project);
            result["revision"] = json!(business::continuity_revision_in_conn(conn, &project)?);
            stacked.record_operation(conn, "novel.continuity", &project)?;
            Ok(result)
        },
    )
}
pub fn update_continuity_finding(
    db: &Db,
    p: &Principal,
    project: &str,
    input: UpdateContinuityInput,
    request: &str,
    guard: &dyn WriteGuard,
) -> AppResult<Value> {
    let payload = json!({"projectId":project,"input":input});
    idempotency::execute_atomic(
        db,
        p,
        "novel.continuity_finding.update",
        project,
        request,
        &payload,
        guard,
        |_, _, _| Err(AppError::Conflict("处理结果必须从完整响应缓存恢复".into())),
        |conn, stacked| {
            let project = resolve_authorized_project(conn, p, project, DomainKind::Novel, true)?;
            business::finding_update_in_conn(
                conn,
                &project,
                &input.id,
                &input.status,
                &input.reason,
                Some(input.expected_revision),
                p,
            )
            .map_err(hide_missing_resource)?;
            let result = business::read_versioned_finding(conn, &project, &input.id)
                .map_err(hide_missing_resource)?;
            stacked.record_operation(conn, "novel.continuity_finding", &input.id)?;
            Ok(json!(result))
        },
    )
}
