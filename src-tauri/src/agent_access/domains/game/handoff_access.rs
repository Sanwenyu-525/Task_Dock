//! 对象交接读取与 reported 回执，身份和权限由统一主体注入。

use super::*;

pub fn get_handoff(
    db: &Db,
    principal: &Principal,
    project_ref: &str,
    handoff_id: &str,
) -> AppResult<serde_json::Value> {
    read_snapshot(db, |conn| {
        let project =
            resolve_authorized_project(conn, principal, project_ref, DomainKind::Game, false)?;
        crate::agent_access::permissions::require_in_conn(
            conn,
            principal,
            crate::mcp::permissions::Capability::HandoffsRead,
            &project,
        )?;
        let handoff = get_handoff_context_in_conn(conn, &project, handoff_id)?;
        resource_owner_scope(Ok(serde_json::to_value(handoff)?))
    })
}

/// Agent 回执输入：身份、项目、requestId 由入口提供，不接受自报。
#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub struct SubmitDeliveryInput {
    #[serde(alias = "handoff_id")]
    pub handoff_id: String,
    #[serde(alias = "expected_handoff_revision")]
    pub expected_handoff_revision: i64,
    pub result: String,
    pub summary: String,
    #[serde(default)]
    #[serde(alias = "completed_items")]
    pub completed_items: Vec<String>,
    #[serde(default)]
    #[serde(alias = "changed_files")]
    pub changed_files: Vec<String>,
    #[serde(default)]
    #[serde(alias = "commit_refs")]
    pub commit_refs: Vec<String>,
    #[serde(default)]
    #[serde(alias = "test_commands")]
    pub test_commands: Vec<String>,
    #[serde(default)]
    #[serde(alias = "test_results")]
    pub test_results: Vec<String>,
    #[serde(default)]
    pub evidence: Vec<String>,
    #[serde(default)]
    #[serde(alias = "unverified_scope")]
    pub unverified_scope: String,
    #[serde(default)]
    pub deviations: String,
    #[serde(default)]
    pub risks: String,
    #[serde(default)]
    #[serde(alias = "rollback_plan")]
    pub rollback_plan: String,
}

fn delivery_command_input(
    project_id: &str,
    principal: &Principal,
    request_id: &str,
    input: SubmitDeliveryInput,
) -> GameDeliveryCreateInput {
    GameDeliveryCreateInput {
        project_id: project_id.to_string(),
        handoff_id: input.handoff_id,
        expected_handoff_revision: input.expected_handoff_revision,
        result: input.result,
        summary: input.summary,
        completed_items: input.completed_items,
        changed_files: input.changed_files,
        commit_refs: input.commit_refs,
        test_commands: input.test_commands,
        test_results: input.test_results,
        evidence: input.evidence,
        unverified_scope: input.unverified_scope,
        deviations: input.deviations,
        risks: input.risks,
        rollback_plan: input.rollback_plan,
        submitted_by: if principal.agent_id.trim().is_empty() {
            "local".to_string()
        } else {
            principal.agent_id.clone()
        },
        request_id: request_id.to_string(),
    }
}

pub(super) fn recover_delivery(
    conn: &Connection,
    principal: &Principal,
    project_ref: &str,
    id: &str,
) -> AppResult<serde_json::Value> {
    let project = resolve_authorized_project(conn, principal, project_ref, DomainKind::Game, true)?;
    let report = get_delivery_report_in_conn(conn, &project, id)?;
    Ok(serde_json::to_value(report)?)
}

pub fn submit_delivery_with_request(
    db: &Db,
    principal: &Principal,
    project_ref: &str,
    input: SubmitDeliveryInput,
    request_id: &str,
    guard: &dyn WriteGuard,
) -> AppResult<serde_json::Value> {
    let payload = serde_json::json!({"projectId": project_ref, "input": input});
    super::super::idempotency::execute(
        db,
        principal,
        "game.delivery.create",
        project_ref,
        request_id,
        &payload,
        guard,
        |conn, kind, id| {
            if kind != "game.delivery" {
                return Err(resource_access_error());
            }
            recover_delivery(conn, principal, project_ref, id)
        },
        |conn, stacked| {
            let project =
                resolve_authorized_project(conn, principal, project_ref, DomainKind::Game, true)?;
            crate::agent_access::permissions::require_in_conn(
                conn,
                principal,
                crate::mcp::permissions::Capability::HandoffsWrite,
                &project,
            )?;
            let command = delivery_command_input(&project, principal, request_id, input);
            validate_payload(&command)?;
            let report = create_delivery_in_conn(conn, command)?;
            stacked.record_operation(conn, "game.delivery", &report.id)?;
            Ok(serde_json::to_value(report)?)
        },
    )
}

pub fn submit_delivery_with_guard(
    db: &Db,
    principal: &Principal,
    project_ref: &str,
    input: SubmitDeliveryInput,
    request_id: &str,
    guard: &dyn WriteGuard,
) -> AppResult<serde_json::Value> {
    db.with_transaction(|conn| {
        guard.check(conn)?;
        let value =
            submit_delivery_in_conn(conn, principal, project_ref, input, request_id, guard)?;
        guard.complete(conn)?;
        Ok(value)
    })
}

pub fn submit_delivery_in_conn(
    conn: &Connection,
    principal: &Principal,
    project_ref: &str,
    input: SubmitDeliveryInput,
    request_id: &str,
    guard: &dyn WriteGuard,
) -> AppResult<serde_json::Value> {
    let project = resolve_authorized_project(conn, principal, project_ref, DomainKind::Game, true)?;
    crate::agent_access::permissions::require_in_conn(
        conn,
        principal,
        crate::mcp::permissions::Capability::HandoffsWrite,
        &project,
    )?;
    let command = delivery_command_input(&project, principal, request_id, input);
    validate_payload(&command)?;
    let report = create_delivery_in_conn(conn, command)?;
    guard.record_operation(conn, "game.delivery", &report.id)?;
    Ok(serde_json::to_value(report)?)
}
