use rusqlite::Connection;

use super::references::{has_failed_test, quality_blockers, reference_revision};
use super::store::{self, Cursor};
use super::types::{
    GameLifecycleActivity, GameLifecycleEvidence,
    GameLifecycleEvidenceKind::{self, *},
    GameLifecycleGate, GameLifecycleRequirement,
    GameLifecycleStage::{self, *},
};
use crate::error::AppResult;

pub(super) fn requirements_for(stage: GameLifecycleStage) -> &'static [GameLifecycleEvidenceKind] {
    match stage {
        Concept => &[Brief],
        PreProduction => &[Design],
        Prototype | Production | Alpha | Beta => &[Build, Test],
        VerticalSlice => &[Design, Build, Test],
        Release => &[ReleasePlan, Test, ReleaseReceipt],
        LiveOps => &[Operations],
        Retired => &[],
    }
}

pub(super) struct GateCheck {
    pub gate: GameLifecycleGate,
    pub plan: Option<GameLifecycleEvidence>,
    pub approval: Option<GameLifecycleActivity>,
}

pub(super) fn check(
    conn: &Connection,
    project_id: &str,
    cursor: &Cursor,
    at: &str,
) -> AppResult<GateCheck> {
    let mut gate = GameLifecycleGate {
        next_stage: cursor.stage.next(),
        ready: false,
        review_label: match cursor.stage {
            LiveOps => "批准停止运营",
            Retired => "",
            _ => "批准阶段",
        }
        .into(),
        requirements: Vec::new(),
    };
    let mut candidate = None;
    let mut plan = None;
    for &kind in requirements_for(cursor.stage) {
        if kind == ReleaseReceipt {
            continue;
        }
        let evidence = if kind == Test && candidate.is_none() {
            None
        } else {
            let filter = if kind == Test {
                candidate.as_deref()
            } else {
                None
            };
            store::stage_evidence(conn, project_id, cursor, kind, filter)?
        };
        let compatible_plan = kind != ReleasePlan
            || evidence
                .as_ref()
                .is_some_and(|row| row.artifact_ref.is_some() && row.artifact_sha256.is_some());
        let valid = compatible_plan
            && match &evidence {
                Some(row) => match &row.reference_id {
                    Some(id) => reference_revision(conn, project_id, kind, id)?
                        .is_some_and(|revision| Some(revision) == row.reference_revision),
                    None => matches!(kind, Brief | Design | Operations),
                },
                None => false,
            };
        let mut reason = if valid {
            "已有本轮阶段证据"
        } else {
            missing_message(kind)
        };
        if !valid && evidence.is_some() {
            reason = "关联记录已变更或失效，请重新登记证据";
        }
        if kind == ReleasePlan && evidence.is_some() && !compatible_plan {
            reason = "请重新登记含产物引用和 SHA-256 的候选计划";
        }
        let failed_test = match (kind, candidate.as_deref()) {
            (Test, Some(build_id)) => has_failed_test(conn, project_id, build_id)?,
            _ => false,
        };
        if failed_test {
            reason = "候选构建仍有失败或阻塞的测试，请完成同范围复测";
        }
        gate.requirements.push(requirement(
            kind,
            valid && !failed_test,
            reason,
            evidence.as_ref(),
        ));
        if valid && matches!(kind, Build | ReleasePlan) {
            candidate = evidence.as_ref().and_then(|row| row.reference_id.clone());
        }
        if valid && kind == ReleasePlan {
            plan = evidence;
        }
    }
    if matches!(cursor.stage, Alpha | Beta | Release) {
        let blockers = quality_blockers(conn, project_id, at)?;
        let met = blockers.is_empty();
        gate.requirements.push(GameLifecycleRequirement {
            kind: "quality_blockers".into(),
            label: "P0 / P1 阻断".into(),
            met,
            reason: if met {
                "没有未处理的 P0 / P1 阻断"
            } else {
                "请解决 P0，或解决 / 豁免 P1 阻断"
            }
            .into(),
            evidence_ids: Vec::new(),
            blockers: Some(blockers),
        });
    }
    let mut approval = None;
    if cursor.stage == Release {
        let plan_id = plan.as_ref().map(|row| row.id.as_str());
        if let Some(review) = store::last_release_review(conn, project_id, cursor.iteration)? {
            let still_valid = gate.requirements.iter().all(|row| row.met)
                && review
                    .gate
                    .as_ref()
                    .is_some_and(|snapshot| same_evidence(snapshot, &gate));
            if still_valid
                && review.kind == "release_approved"
                && review.evidence_id.as_deref() == plan_id
            {
                approval = Some(review);
            }
        }
        if let Some(review) = &approval {
            gate.review_label = "确认发布并进入运营".into();
            let receipt = store::stage_evidence(conn, project_id, cursor, ReleaseReceipt, None)?;
            let matched = receipt.as_ref().is_some_and(|row| {
                row.reference_id == candidate
                    && row.reference_revision.as_deref()
                        == Some(review.revision.to_string().as_str())
            });
            gate.requirements.push(requirement(
                ReleaseReceipt,
                matched,
                if matched {
                    "已登记本次批准对应的外部发布回执"
                } else {
                    missing_message(ReleaseReceipt)
                },
                receipt.as_ref().filter(|_| matched),
            ));
        } else {
            gate.next_stage = Some(Release);
            gate.review_label = "批准发布候选".into();
        }
    }
    gate.ready = gate.next_stage.is_some() && gate.requirements.iter().all(|row| row.met);
    Ok(GateCheck {
        gate,
        plan,
        approval,
    })
}

fn same_evidence(snapshot: &GameLifecycleGate, current: &GameLifecycleGate) -> bool {
    snapshot.requirements.len() == current.requirements.len()
        && snapshot
            .requirements
            .iter()
            .zip(&current.requirements)
            .all(|(old, new)| old.kind == new.kind && old.evidence_ids == new.evidence_ids)
}

fn requirement(
    kind: GameLifecycleEvidenceKind,
    met: bool,
    reason: &str,
    row: Option<&GameLifecycleEvidence>,
) -> GameLifecycleRequirement {
    let label = match kind {
        Brief => "立项材料",
        Design => "设计基线",
        Build => "候选构建",
        Test => "同构建测试",
        ReleasePlan => "候选构建与发布计划",
        ReleaseReceipt => "外部发布回执",
        Operations => "运营复盘与结束计划",
        Feedback => "反馈",
    };
    GameLifecycleRequirement {
        kind: kind.as_str().into(),
        label: label.into(),
        met,
        reason: reason.into(),
        evidence_ids: row.into_iter().map(|row| row.id.clone()).collect(),
        blockers: None,
    }
}

fn missing_message(kind: GameLifecycleEvidenceKind) -> &'static str {
    match kind {
        Brief => "登记核心体验、MVP 范围、主要风险及负责人",
        Design => "登记设计文档、基线和评审结果",
        Build => "关联本项目登记成功的构建",
        Test => "登记与当前候选构建一致的已通过测试",
        ReleasePlan => "登记候选构建、版本、渠道与回退方案",
        ReleaseReceipt => "登记已批准候选构建的外部发布回执",
        Operations => "登记运营数据来源、复盘结论及停运行动",
        Feedback => "登记反馈与影响范围",
    }
}
