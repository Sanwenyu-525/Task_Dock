//! 游戏研发阶段的 CLI 授权、并发检查与写入审计。

use serde_json::{json, Value};

use crate::agent_access::Identity;
use crate::commands::game_content::{prepare_artifact_evidence, ArtifactCheckScope};
use crate::commands::game_workspace::{
    game_lifecycle_apply_in_conn, game_lifecycle_get_in_conn, game_lifecycle_history_in_conn,
    GameLifecycleAction, GameLifecycleEvidenceKind, GameLifecycleReviewDecision,
};

use super::*;

pub(crate) fn get(db: &Db, principal: &Principal, project_ref: &str) -> AppResult<Value> {
    let project = read_snapshot(db, |conn| {
        resolve_authorized_project(conn, principal, project_ref, DomainKind::Game, false)
    })?;
    let _evidence = prepare_artifact_evidence(db, &project, ArtifactCheckScope::Lifecycle, false)?;
    read_snapshot(db, |conn| {
        let project =
            resolve_authorized_project(conn, principal, project_ref, DomainKind::Game, false)?;
        Ok(projection::for_agent(serde_json::to_value(
            game_lifecycle_get_in_conn(conn, &project)?,
        )?))
    })
}

pub(crate) fn history(
    db: &Db,
    principal: &Principal,
    project_ref: &str,
    before: Option<i64>,
) -> AppResult<Value> {
    read_snapshot(db, |conn| {
        let project =
            resolve_authorized_project(conn, principal, project_ref, DomainKind::Game, false)?;
        Ok(projection::for_agent(serde_json::to_value(
            game_lifecycle_history_in_conn(conn, &project, before)?,
        )?))
    })
}

pub(crate) fn apply(
    db: &Db,
    principal: &Principal,
    project_ref: &str,
    operation: &'static DomainOperationDef,
    input: Value,
    request_id: &str,
    guard: &dyn WriteGuard,
) -> AppResult<Value> {
    let action_kind = match operation.id {
        "game.lifecycle.record" => "record_evidence",
        "game.lifecycle.review" => {
            if principal.identity != Identity::LocalHuman {
                return Err(AppError::Forbidden("阶段评审需要本机用户身份".into()));
            }
            "review_stage"
        }
        "game.lifecycle.iterate" => "start_iteration",
        _ => return Err(AppError::Validation("未知的游戏生命周期操作".into())),
    };
    let mut fields = input
        .as_object()
        .cloned()
        .ok_or_else(|| AppError::Validation("生命周期载荷必须为 JSON 对象".into()))?;
    let revision = fields
        .remove("expectedRevision")
        .and_then(|value| value.as_i64())
        .ok_or_else(|| AppError::Validation("必须提供整数 expectedRevision".into()))?;
    if fields.insert("type".into(), json!(action_kind)).is_some() {
        return Err(AppError::Validation("生命周期操作类型由命令决定".into()));
    }
    let action: GameLifecycleAction = serde_json::from_value(Value::Object(fields))
        .map_err(|_| AppError::Validation("载荷不符合该生命周期操作的参数契约".into()))?;
    let fingerprint_payload = json!({"projectId": project_ref, "input": input});
    // 本机空请求 ID 仍由原回放入口拒绝；其余请求先授权，再在事务外复核文件。
    let evidence_project =
        if principal.identity == Identity::LocalHuman && request_id.trim().is_empty() {
            None
        } else {
            Some(read_snapshot(db, |conn| {
                guard.check(conn)?;
                resolve_authorized_project(conn, principal, project_ref, DomainKind::Game, true)
            })?)
        };
    let _incoming = match (&action, evidence_project.as_deref()) {
        (
            GameLifecycleAction::RecordEvidence {
                kind: GameLifecycleEvidenceKind::Test,
                reference_id: Some(id),
                ..
            },
            Some(project),
        ) if id.starts_with("object_run:") => Some(prepare_artifact_evidence(
            db,
            project,
            ArtifactCheckScope::Run(id.strip_prefix("object_run:").expect("已匹配对象运行前缀")),
            false,
        )?),
        (
            GameLifecycleAction::RecordEvidence {
                kind: GameLifecycleEvidenceKind::Build | GameLifecycleEvidenceKind::ReleasePlan,
                reference_id: Some(id),
                ..
            },
            Some(project),
        ) => Some(prepare_artifact_evidence(
            db,
            project,
            ArtifactCheckScope::Build(id),
            false,
        )?),
        _ => None,
    };
    // 持有共享守卫直到原幂等写事务结束，保留本次进程的最终确认凭证。
    let _evidence = evidence_project
        .as_deref()
        .map(|project| {
            prepare_artifact_evidence(
                db,
                project,
                ArtifactCheckScope::Lifecycle,
                matches!(
                    &action,
                    GameLifecycleAction::ReviewStage {
                        decision: GameLifecycleReviewDecision::Approve,
                        ..
                    } | GameLifecycleAction::RecordEvidence {
                        kind: GameLifecycleEvidenceKind::ReleaseReceipt,
                        ..
                    }
                ),
            )
        })
        .transpose()?;
    super::local_replay::execute(
        db,
        principal,
        project_ref,
        operation,
        request_id,
        &fingerprint_payload,
        guard,
        |conn, stacked, project| {
            let actor = if principal.agent_id.is_empty() {
                "local"
            } else {
                principal.agent_id.as_str()
            };
            let mut state = game_lifecycle_apply_in_conn(conn, project, revision, action, actor)?;
            stacked.record_operation_at_revision(
                conn,
                operation.resource_kind,
                project,
                state.revision,
            )?;
            // 幂等缓存只保存本次写入的当前状态和最新记录，完整日志由查询入口返回。
            state.evidence.truncate(1);
            state.activity.truncate(1);
            Ok(projection::for_agent(serde_json::to_value(state)?))
        },
    )
}
