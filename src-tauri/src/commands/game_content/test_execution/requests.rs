use rusqlite::{params, Connection, OptionalExtension};
use sha2::{Digest, Sha256};

use super::super::design_versions::design_version_by_id;
use super::super::object_queries::ensure_object_linkable;
use super::super::test_cases::load_test_case;
use super::super::test_types::GameContentTestCaseSnapshot;
use super::{GameTestExecution, GameTestExecutionInput, GameTestExecutionReceipt};
use crate::agent_access::domains::policy::resolve_authorized_project;
use crate::agent_access::domains::registry::DomainKind;
use crate::agent_access::{Identity, Principal, Source};
use crate::agents::now_iso;
use crate::commands::game_workspace::ensure_game_project;
use crate::error::{AppError, AppResult};

pub(super) fn build_fingerprint(
    conn: &Connection,
    project: &str,
    build: &str,
) -> AppResult<String> {
    super::super::acceptance_gate::acceptance_build_fingerprint_in_conn(conn, project, build)
}

fn require_actor(conn: &Connection, project: &str, actor: &str) -> AppResult<()> {
    if actor == "local" {
        return ensure_game_project(conn, project, true);
    }
    let row = actor
        .strip_prefix("agent:")
        .filter(|id| !id.is_empty())
        .ok_or_else(|| AppError::Forbidden("执行请求缺少已认证身份".into()))?;
    let current = crate::mcp::auth::find_active_agent_by_row_id(conn, row)?
        .ok_or_else(|| AppError::Forbidden("执行请求的发起身份已撤销".into()))?;
    let principal = Principal::agent(current.row_id, current.agent_id, Source::System);
    debug_assert_eq!(principal.identity, Identity::RegisteredAgent);
    resolve_authorized_project(conn, &principal, project, DomainKind::Game, true)?;
    Ok(())
}

pub(super) fn validate_request_context(
    conn: &Connection,
    request: &GameTestExecution,
) -> AppResult<()> {
    require_actor(conn, &request.project_id, &request.actor)?;
    ensure_object_linkable(conn, &request.project_id, &request.object_id)?;
    let case = load_test_case(conn, &request.project_id, &request.case_id)?;
    if case.object_id != request.object_id
        || case.status != "active"
        || case.revision != request.case_revision
        || case.automation_kind != "artifact_sha256"
        || case.design_version_id.as_deref() != Some(request.design_version_id.as_str())
    {
        return Err(AppError::Conflict(
            "用例、设计基线或受控执行授权已变化，请创建新请求".into(),
        ));
    }
    let version = design_version_by_id(conn, &request.design_version_id)?
        .ok_or_else(|| AppError::Conflict("请求的设计基线已不存在".into()))?;
    if version.project_id != request.project_id
        || version.object_id != request.object_id
        || version.status != "approved"
    {
        return Err(AppError::Conflict("请求的设计基线已失效".into()));
    }
    let (_, _, live_hash) = super::super::acceptance_gate::current_design_binding_in_conn(
        conn,
        &request.project_id,
        &request.object_id,
    )?;
    if live_hash != version.content_hash {
        return Err(AppError::Conflict(
            "对象设计已偏离批准基线，请先批准新版本".into(),
        ));
    }
    if build_fingerprint(conn, &request.project_id, &request.build_id)? != request.build_fingerprint
    {
        return Err(AppError::Conflict(
            "请求绑定的构建已变化，请创建新请求".into(),
        ));
    }
    Ok(())
}

pub(crate) fn load_execution(
    conn: &Connection,
    project: &str,
    request_id: &str,
) -> AppResult<GameTestExecution> {
    conn.query_row(
        "SELECT q.id,q.project_id,q.object_id,q.case_id,q.case_revision,q.design_version_id,
          q.build_id,q.build_fingerprint,q.request_id,q.actor,q.expected_sha256,q.status,q.requested_at,
          r.executor_id,r.environment,r.started_at,r.completed_at,r.result,r.reason,
          r.actual_sha256,r.artifact_path,r.artifact_size,r.run_id
         FROM game_test_execution_requests q
         LEFT JOIN game_test_execution_receipts r ON r.execution_id=q.id AND r.project_id=q.project_id
         WHERE q.project_id=?1 AND q.request_id=?2",
        params![project,request_id], |row| {
            let executor: Option<String> = row.get(13)?;
            Ok(GameTestExecution {
                id:row.get(0)?, project_id:row.get(1)?, object_id:row.get(2)?, case_id:row.get(3)?,
                case_revision:row.get(4)?, design_version_id:row.get(5)?, build_id:row.get(6)?,
                build_fingerprint:row.get(7)?, request_id:row.get(8)?, actor:row.get(9)?,
                expected_sha256:row.get(10)?, status:row.get(11)?, requested_at:row.get(12)?,
                receipt: executor.map(|executor_id| Ok::<_,rusqlite::Error>(GameTestExecutionReceipt {
                    executor_id,environment:row.get(14)?,started_at:row.get(15)?,completed_at:row.get(16)?,
                    result:row.get(17)?,reason:row.get(18)?,actual_sha256:row.get(19)?,artifact_path:row.get(20)?,
                    artifact_size:row.get(21)?,run_id:row.get(22)?,
                })).transpose()?,
            })
        },
    ).optional()?.ok_or_else(|| AppError::NotFound("执行请求不存在或不属于当前项目".into()))
}

pub(crate) fn game_test_execution_request_in_conn(
    conn: &Connection,
    mut input: GameTestExecutionInput,
    actor: &str,
) -> AppResult<GameTestExecution> {
    input.project_id = input.project_id.trim().to_owned();
    input.object_id = input.object_id.trim().to_owned();
    input.case_id = input.case_id.trim().to_owned();
    input.build_id = input.build_id.trim().to_owned();
    input.request_id = input.request_id.trim().to_owned();
    input.expected_sha256 = input.expected_sha256.trim().to_ascii_lowercase();
    if input.request_id.is_empty()
        || input.request_id.len() > 200
        || input.request_id.chars().any(char::is_control)
        || input.expected_sha256.len() != 64
        || !input.expected_sha256.bytes().all(|b| b.is_ascii_hexdigit())
    {
        return Err(AppError::Validation("请求 ID 或预期 SHA-256 无效".into()));
    }
    require_actor(conn, &input.project_id, actor)?;
    let payload = serde_json::json!({"project":input.project_id,"object":input.object_id,"case":input.case_id,
        "revision":input.expected_case_revision,"build":input.build_id,"sha256":input.expected_sha256,"actor":actor});
    let hash = format!("{:x}", Sha256::digest(payload.to_string().as_bytes()));
    let existing: Option<String> = conn.query_row(
        "SELECT payload_hash FROM game_test_execution_requests WHERE project_id=?1 AND request_id=?2",
        params![input.project_id,input.request_id],|row| row.get(0),
    ).optional()?;
    if let Some(prior) = existing {
        if prior != hash {
            return Err(AppError::Conflict(
                "IDEMPOTENCY_KEY_REUSED: 执行请求 ID 已用于不同内容".into(),
            ));
        }
        return load_execution(conn, &input.project_id, &input.request_id);
    }
    let build_fingerprint = build_fingerprint(conn, &input.project_id, &input.build_id)?;
    let case = load_test_case(conn, &input.project_id, &input.case_id)?;
    let request = GameTestExecution {
        id: uuid::Uuid::new_v4().to_string(),
        project_id: input.project_id,
        object_id: input.object_id,
        case_id: input.case_id,
        case_revision: input.expected_case_revision,
        design_version_id: case.design_version_id.clone().unwrap_or_default(),
        build_id: input.build_id,
        build_fingerprint,
        request_id: input.request_id,
        actor: actor.to_owned(),
        expected_sha256: input.expected_sha256,
        status: "requested".into(),
        requested_at: now_iso(),
        receipt: None,
    };
    validate_request_context(conn, &request)?;
    let snapshot = GameContentTestCaseSnapshot {
        schema_version: 2,
        automation_kind: case.automation_kind,
        object_id: case.object_id,
        case_revision: case.revision,
        design_version_id: case.design_version_id,
        title: case.title,
        precondition: case.precondition,
        steps: case.steps,
        expected: case.expected,
        platform: case.platform,
        mandatory: case.mandatory,
        note: case.note,
    };
    conn.execute(
        "INSERT INTO game_test_execution_requests
      (id,project_id,object_id,case_id,case_revision,design_version_id,build_id,build_fingerprint,
       case_snapshot_json,request_id,actor,payload_hash,expected_sha256,status,requested_at)
      VALUES (?1,?2,?3,?4,?5,?6,?7,?8,?9,?10,?11,?12,?13,'requested',?14)",
        params![
            request.id,
            request.project_id,
            request.object_id,
            request.case_id,
            request.case_revision,
            request.design_version_id,
            request.build_id,
            request.build_fingerprint,
            serde_json::to_string(&snapshot)?,
            request.request_id,
            request.actor,
            hash,
            request.expected_sha256,
            request.requested_at
        ],
    )?;
    Ok(request)
}

pub(crate) fn game_test_execution_list_in_conn(
    conn: &Connection,
    project_id: &str,
    object_id: Option<&str>,
) -> AppResult<Vec<GameTestExecution>> {
    ensure_game_project(conn, project_id, false)?;
    let mut stmt = conn.prepare(
        "SELECT request_id FROM game_test_execution_requests
       WHERE project_id=?1 AND (?2 IS NULL OR object_id=?2)
       ORDER BY requested_at DESC,id DESC LIMIT 200",
    )?;
    let keys = stmt
        .query_map(params![project_id, object_id], |row| {
            row.get::<_, String>(0)
        })?
        .collect::<rusqlite::Result<Vec<_>>>()?;
    keys.into_iter()
        .map(|id| load_execution(conn, project_id, &id))
        .collect()
}

pub(crate) fn game_test_execution_get_in_conn(
    conn: &Connection,
    project_id: &str,
    id: &str,
) -> AppResult<GameTestExecution> {
    ensure_game_project(conn, project_id, false)?;
    let request_id: String = conn
        .query_row(
            "SELECT request_id FROM game_test_execution_requests WHERE project_id=?1 AND id=?2",
            params![project_id, id],
            |row| row.get(0),
        )
        .optional()?
        .ok_or_else(|| AppError::NotFound("执行请求不存在或不属于当前项目".into()))?;
    load_execution(conn, project_id, &request_id)
}
