//! 项目级研发门禁。同一套业务函数供桌面和外部 Agent 使用。

mod evidence;
mod gate;
mod references;
mod snapshots;
mod store;
mod types;

use super::validation::{
    ensure_item_belongs, normalize_optional_id, project_kind_status, validate_text,
};
use super::{now_iso, AppError, AppResult, Db};
use crate::commands::game_content::{
    artifact_evidence_reason_in_conn, game_test_fact_get_in_conn, prepare_artifact_evidence,
    require_fresh_artifact_evidence_in_conn, ArtifactCheckScope,
};
use rusqlite::Connection;

pub(super) use references::reference_revision as game_lifecycle_reference_revision;
pub(crate) use types::*;

pub(crate) fn game_lifecycle_get_in_conn(
    conn: &Connection,
    project_id: &str,
) -> AppResult<GameLifecycleState> {
    if conn.is_autocommit() {
        let tx = conn.unchecked_transaction()?;
        let state = current_state(&tx, project_id)?;
        tx.commit()?;
        return Ok(state);
    }
    current_state(conn, project_id)
}

fn current_state(conn: &Connection, project_id: &str) -> AppResult<GameLifecycleState> {
    let active = ensure_project(conn, project_id)?;
    let cursor = store::cursor(conn, project_id)?;
    let mut gate = gate::check(conn, project_id, &cursor, &now_iso())?.gate;
    explain_test_evidence(conn, project_id, &mut gate)?;
    let (evidence, activity) = store::history(conn, project_id)?;
    Ok(GameLifecycleState {
        project_id: project_id.into(),
        stage: cursor.stage,
        iteration: cursor.iteration,
        revision: cursor.revision,
        read_only: !active || cursor.stage == GameLifecycleStage::Retired,
        stages: GameLifecycleStage::ALL
            .iter()
            .map(|&(id, _, label)| GameLifecycleStageLabel { id, label })
            .collect(),
        gate,
        evidence,
        activity,
    })
}

pub(super) fn get(db: &Db, project_id: &str) -> AppResult<GameLifecycleState> {
    let _evidence =
        prepare_artifact_evidence(db, project_id, ArtifactCheckScope::Lifecycle, false)?;
    db.with_read(|conn| game_lifecycle_get_in_conn(conn, project_id))
}

pub(crate) fn game_lifecycle_history_in_conn(
    conn: &Connection,
    project_id: &str,
    before_revision: Option<i64>,
) -> AppResult<GameLifecycleHistoryPage> {
    if before_revision.is_some_and(|revision| revision < 1) {
        return Err(AppError::Validation("历史分页游标必须大于零".into()));
    }
    if conn.is_autocommit() {
        let tx = conn.unchecked_transaction()?;
        let page = game_lifecycle_history_in_conn(&tx, project_id, before_revision)?;
        tx.commit()?;
        return Ok(page);
    }
    ensure_project(conn, project_id)?;
    store::history_page(conn, project_id, before_revision)
}

pub(super) fn apply(
    db: &Db,
    project_id: &str,
    expected_revision: i64,
    action: GameLifecycleAction,
) -> AppResult<GameLifecycleState> {
    let _incoming = match &action {
        GameLifecycleAction::RecordEvidence {
            kind: GameLifecycleEvidenceKind::Test,
            reference_id: Some(id),
            ..
        } if id.starts_with("object_run:") => Some(prepare_artifact_evidence(
            db,
            project_id,
            ArtifactCheckScope::Run(id.strip_prefix("object_run:").expect("已匹配对象运行前缀")),
            false,
        )?),
        GameLifecycleAction::RecordEvidence {
            kind: GameLifecycleEvidenceKind::Build | GameLifecycleEvidenceKind::ReleasePlan,
            reference_id: Some(id),
            ..
        } => Some(prepare_artifact_evidence(
            db,
            project_id,
            ArtifactCheckScope::Build(id),
            false,
        )?),
        _ => None,
    };
    let _evidence = prepare_artifact_evidence(
        db,
        project_id,
        ArtifactCheckScope::Lifecycle,
        requires_fresh_evidence(&action),
    )?;
    db.with_transaction(|conn| {
        game_lifecycle_apply_in_conn(conn, project_id, expected_revision, action, "desktop")
    })
}

/// 在调用方的同一写事务中执行。审核动作的授权与 actor 来源由调用方校验。
pub(crate) fn game_lifecycle_apply_in_conn(
    conn: &Connection,
    project_id: &str,
    expected_revision: i64,
    action: GameLifecycleAction,
    actor: &str,
) -> AppResult<GameLifecycleState> {
    if conn.is_autocommit() {
        return Err(AppError::Validation("游戏生命周期写入需要事务".into()));
    }
    if !ensure_project(conn, project_id)? {
        return Err(AppError::Validation("归档项目的生命周期记录只读".into()));
    }
    let cursor = store::cursor(conn, project_id)?;
    if cursor.revision != expected_revision {
        return Err(AppError::Conflict(
            "游戏生命周期已变化，刷新后再操作".into(),
        ));
    }
    if cursor.stage == GameLifecycleStage::Retired {
        return Err(AppError::Validation("已停止运营的项目生命周期只读".into()));
    }
    let mut activity = GameLifecycleActivity {
        revision: cursor.revision + 1,
        kind: String::new(),
        from_stage: cursor.stage,
        to_stage: cursor.stage,
        iteration: cursor.iteration,
        reason: String::new(),
        actor: validate_text(actor, "操作人", 200, false)?,
        created_at: now_iso(),
        evidence_id: None,
        feedback_id: None,
        item_id: None,
        gate: None,
    };
    match action {
        GameLifecycleAction::RecordEvidence {
            kind,
            title,
            details,
            source,
            reference_id,
            occurred_at,
            version,
            channel,
            rollback_plan,
            artifact_ref,
            artifact_sha256,
        } => {
            let row = evidence::prepare(
                conn,
                project_id,
                &cursor,
                &activity,
                evidence::Input {
                    kind,
                    title,
                    details,
                    source,
                    reference_id,
                    occurred_at,
                    version,
                    channel,
                    rollback_plan,
                    artifact_ref,
                    artifact_sha256,
                },
            )?;
            if row.kind == GameLifecycleEvidenceKind::ReleaseReceipt {
                // prepare 已确认有效预发审批；最后检查本次锁外复核仍覆盖当前证据。
                require_fresh_artifact_evidence_in_conn(
                    conn,
                    project_id,
                    ArtifactCheckScope::Lifecycle,
                )?;
            }
            store::insert_evidence(conn, project_id, &row)?;
            if row.kind == GameLifecycleEvidenceKind::ReleasePlan {
                super::release_scope::bind_plan_in_conn(
                    conn,
                    project_id,
                    &row.id,
                    cursor.iteration,
                    row.reference_id.as_deref().expect("发布计划已校验构建"),
                    row.version.as_deref().expect("发布计划已校验版本"),
                )?;
            }
            activity.kind = "evidence_recorded".into();
            activity.evidence_id = Some(row.id);
        }
        GameLifecycleAction::ReviewStage { decision, reason } => {
            review(conn, project_id, &cursor, &mut activity, decision, reason)?;
        }
        GameLifecycleAction::StartIteration {
            target_stage,
            reason,
            feedback_id,
            item_id,
        } => {
            iterate(
                conn,
                project_id,
                &cursor,
                &mut activity,
                target_stage,
                reason,
                feedback_id,
                item_id,
            )?;
        }
    }
    store::insert_activity(conn, project_id, &activity)?;
    current_state(conn, project_id)
}

pub(super) fn requires_fresh_evidence(action: &GameLifecycleAction) -> bool {
    matches!(
        action,
        GameLifecycleAction::ReviewStage { .. }
            | GameLifecycleAction::RecordEvidence {
                kind: GameLifecycleEvidenceKind::ReleaseReceipt,
                ..
            }
    )
}

fn explain_test_evidence(
    conn: &Connection,
    project_id: &str,
    gate: &mut GameLifecycleGate,
) -> AppResult<()> {
    for requirement in gate
        .requirements
        .iter_mut()
        .filter(|row| row.kind == "test" && !row.met)
    {
        let evidence = requirement
            .evidence_ids
            .first()
            .map(|id| store::evidence_get(conn, project_id, id))
            .transpose()?
            .flatten();
        if let Some(run) = evidence
            .as_ref()
            .and_then(|row| row.reference_id.as_deref())
            .and_then(|id| id.strip_prefix("object_run:"))
        {
            let fact = game_test_fact_get_in_conn(conn, project_id, &format!("object_run:{run}"))?;
            if fact.is_some_and(|fact| fact.evidence_status != "available") {
                if let Some(reason) = artifact_evidence_reason_in_conn(conn, project_id, run)? {
                    requirement.reason = reason;
                }
            }
        }
    }
    Ok(())
}

fn ensure_project(conn: &Connection, project_id: &str) -> AppResult<bool> {
    let (kind, status) = project_kind_status(conn, project_id)?;
    if kind != "game" {
        return Err(AppError::Validation("生命周期仅对游戏项目开放".into()));
    }
    Ok(status == "active")
}

fn review(
    conn: &Connection,
    project_id: &str,
    cursor: &store::Cursor,
    activity: &mut GameLifecycleActivity,
    decision: GameLifecycleReviewDecision,
    reason: String,
) -> AppResult<()> {
    activity.reason = evidence::notes(&reason, "审核意见", 2000)?;
    let mut checked = gate::check(conn, project_id, cursor, &activity.created_at)?;
    explain_test_evidence(conn, project_id, &mut checked.gate)?;
    match decision {
        GameLifecycleReviewDecision::Revise => activity.kind = "changes_requested".into(),
        GameLifecycleReviewDecision::Approve if !checked.gate.ready => {
            let unmet = checked
                .gate
                .requirements
                .iter()
                .filter(|row| !row.met)
                .map(|row| row.reason.as_str())
                .collect::<Vec<_>>()
                .join("、");
            return Err(AppError::Validation(format!("阶段门禁尚未满足：{unmet}")));
        }
        GameLifecycleReviewDecision::Approve => {
            let runs: Vec<_> = checked
                .gate
                .test_fact_snapshots
                .iter()
                .filter(|snapshot| snapshot.fact["recordKind"].as_str() == Some("object_run"))
                .filter_map(|snapshot| snapshot.fact["recordId"].as_str().map(str::to_owned))
                .collect();
            require_fresh_artifact_evidence_in_conn(
                conn,
                project_id,
                ArtifactCheckScope::Runs(&runs),
            )?;
            let next = checked
                .gate
                .next_stage
                .ok_or_else(|| AppError::Validation("此阶段没有后续阶段".into()))?;
            activity.to_stage = next;
            if next == GameLifecycleStage::Release && cursor.stage == next {
                activity.kind = "release_approved".into();
                activity.evidence_id = checked.plan.map(|plan| plan.id);
            } else {
                activity.kind = "stage_approved".into();
                if cursor.stage == GameLifecycleStage::Release {
                    activity.evidence_id = checked
                        .gate
                        .requirements
                        .iter()
                        .find(|row| row.kind == GameLifecycleEvidenceKind::ReleaseReceipt.as_str())
                        .and_then(|row| row.evidence_ids.first().cloned());
                }
            }
        }
    }
    activity.gate = Some(checked.gate);
    Ok(())
}

fn iterate(
    conn: &Connection,
    project_id: &str,
    cursor: &store::Cursor,
    activity: &mut GameLifecycleActivity,
    target_stage: GameLifecycleStage,
    reason: String,
    feedback_id: Option<String>,
    item_id: Option<String>,
) -> AppResult<()> {
    if target_stage > cursor.stage || target_stage >= GameLifecycleStage::LiveOps {
        return Err(AppError::Validation(
            "请选择当前或更早的研发阶段，回流不能跳过门禁".into(),
        ));
    }
    let feedback_id = normalize_optional_id(feedback_id, "反馈记录")?;
    if let Some(id) = feedback_id.as_deref() {
        let feedback = store::evidence_get(conn, project_id, id)?;
        if !feedback.is_some_and(|row| {
            row.kind == GameLifecycleEvidenceKind::Feedback
                && row.iteration == cursor.iteration
                && (cursor.stage != GameLifecycleStage::LiveOps || row.stage == cursor.stage)
        }) {
            return Err(AppError::Validation(
                "请关联本项目当前迭代的反馈记录".into(),
            ));
        }
    } else if cursor.stage == GameLifecycleStage::LiveOps {
        return Err(AppError::Validation(
            "从运营回流时须关联当轮运营反馈".into(),
        ));
    }
    let item_id = normalize_optional_id(item_id, "制作事项")?;
    ensure_item_belongs(conn, project_id, item_id.as_deref())?;
    activity.kind = "iteration_started".into();
    activity.to_stage = target_stage;
    activity.iteration = cursor.iteration + 1;
    activity.reason = evidence::notes(&reason, "启动迭代原因", 2000)?;
    activity.feedback_id = feedback_id;
    activity.item_id = item_id;
    Ok(())
}

#[cfg(test)]
mod tests;
