//! 审批时冻结可编辑台账与执行回执事实，后续读取历史不再回查来源拼装。
use std::collections::BTreeSet;

use rusqlite::{params, Connection, OptionalExtension};
use serde_json::Value;

use super::store;
use super::types::{
    GameLifecycleEvidenceKind, GameLifecycleEvidenceSnapshot, GameLifecycleGate,
    GameLifecycleRequirement, GameLifecycleTestFactSnapshot,
};
use crate::commands::game_content::{
    game_test_execution_get_by_request_in_conn, game_test_fact_get_in_conn,
};
use crate::error::AppResult;

pub(super) fn capture(
    conn: &Connection,
    project_id: &str,
    gate: &mut GameLifecycleGate,
) -> AppResult<()> {
    let evidence_ids = gate
        .requirements
        .iter()
        .flat_map(|row| row.evidence_ids.iter())
        .cloned()
        .collect::<BTreeSet<_>>();
    let mut evidence_snapshots = Vec::new();
    let mut fact_ids = BTreeSet::new();
    for id in evidence_ids {
        let Some(mut evidence) = store::evidence_get(conn, project_id, &id)? else {
            continue;
        };
        let build = if matches!(
            evidence.kind,
            GameLifecycleEvidenceKind::Build | GameLifecycleEvidenceKind::ReleasePlan
        ) {
            match evidence.reference_id.as_deref() {
                Some(id) => build_snapshot(conn, project_id, id)?,
                None => None,
            }
        } else {
            None
        };
        if evidence.kind == GameLifecycleEvidenceKind::Test {
            if let Some(id) = &evidence.reference_id {
                fact_ids.insert(id.clone());
            }
        }
        evidence_snapshots.push(GameLifecycleEvidenceSnapshot {
            reference_revision: evidence.reference_revision.take(),
            evidence,
            build,
        });
    }
    if let Some(scope) = &gate.release_scope {
        for item in &scope.scope.items {
            for id in &item.run_ids {
                fact_ids.insert(format!("object_run:{id}"));
            }
        }
    }
    let mut test_fact_snapshots = Vec::new();
    let mut seen_facts = BTreeSet::new();
    for id in fact_ids {
        let Some(fact) = game_test_fact_get_in_conn(conn, project_id, &id)? else {
            continue;
        };
        if !seen_facts.insert(fact.fact_id.clone()) {
            continue;
        }
        let execution = fact
            .execution_request_id
            .as_deref()
            .map(|id| {
                game_test_execution_get_by_request_in_conn(conn, project_id, id)
                    .and_then(|execution| Ok(serde_json::to_value(execution)?))
            })
            .transpose()?;
        let run = if fact.record_kind == "object_run" {
            run_snapshot(conn, project_id, &fact.record_id)?
        } else {
            None
        };
        let mut fact = serde_json::to_value(fact)?;
        // 当前检查时间/事件不属于历史业务依据；相同内容复核不使既有批准误失效。
        if let Some(fields) = fact.as_object_mut() {
            fields.remove("artifactCheck");
        }
        let execution = execution.map(|mut execution| {
            if let Some(fields) = execution.as_object_mut() {
                fields.remove("artifactCheck");
            }
            execution
        });
        test_fact_snapshots.push(GameLifecycleTestFactSnapshot {
            fact,
            run,
            execution,
        });
    }
    gate.evidence_snapshots = evidence_snapshots;
    gate.test_fact_snapshots = test_fact_snapshots;
    Ok(())
}

fn build_snapshot(conn: &Connection, project_id: &str, id: &str) -> AppResult<Option<Value>> {
    let json: Option<String> = conn.query_row(
        "SELECT json_object('id',id,'projectId',project_id,'target',target,'engine',engine,
         'config',config,'status',status,'builtAt',built_at,'logPath',log_path,'logSummary',log_summary,
         'artifactPath',artifact_path,'source',source,'itemId',item_id,'note',note,
         'createdAt',created_at,'updatedAt',updated_at) FROM game_builds WHERE project_id=?1 AND id=?2",
        params![project_id,id], |row| row.get(0),
    ).optional()?;
    json.map(|json| Ok(serde_json::from_str(&json)?))
        .transpose()
}

fn run_snapshot(conn: &Connection, project_id: &str, id: &str) -> AppResult<Option<Value>> {
    let json: Option<String> = conn.query_row(
        "SELECT json_object('id',r.id,'projectId',r.project_id,'caseId',r.case_id,
         'caseRevision',r.case_revision,'designVersionId',r.design_version_id,
         'caseSnapshot',json(r.case_snapshot_json),'buildId',r.build_id,'result',r.result,
         'actualResult',r.actual_result,'evidenceAssetId',r.evidence_asset_id,
         'evidenceTimecode',r.evidence_timecode,'source',r.source,'executedBy',r.executed_by,
         'executedAt',r.executed_at,'environment',r.environment,'itemId',r.item_id,
         'note',r.note,'createdAt',r.created_at,
         'evidenceAsset',CASE WHEN a.id IS NULL THEN NULL ELSE json_object('id',a.id,'name',a.name,
             'path',a.path,'sizeBytes',a.size_bytes,'modifiedAt',a.modified_at,'updatedAt',a.updated_at) END)
         FROM game_test_runs r LEFT JOIN game_assets a ON a.project_id=r.project_id AND a.id=r.evidence_asset_id
         WHERE r.project_id=?1 AND r.id=?2",
        params![project_id,id], |row| row.get(0),
    ).optional()?;
    json.map(|json| Ok(serde_json::from_str(&json)?))
        .transpose()
}

pub(super) fn check_artifact_digest(gate: &mut GameLifecycleGate, plan_sha256: Option<&str>) {
    let mut receipts = 0;
    let mut mismatched = false;
    for snapshot in &gate.test_fact_snapshots {
        if snapshot.fact["evidenceStatus"].as_str() != Some("available") {
            continue;
        }
        let Some(execution) = &snapshot.execution else {
            continue;
        };
        let receipt = &execution["receipt"];
        if receipt["executorId"].as_str() != Some("taskdock.artifact_sha256.v1")
            || receipt["result"].as_str() != Some("passed")
        {
            continue;
        }
        receipts += 1;
        if receipt["actualSha256"].as_str() != plan_sha256 {
            mismatched = true;
        }
    }
    if receipts == 0 {
        return;
    }
    gate.requirements.push(GameLifecycleRequirement {
        kind: "controlled_artifact_digest".into(),
        label: "受控产物摘要与发布候选".into(),
        met: !mismatched,
        reason: if mismatched {
            "受控校验产物 SHA-256 与候选发布计划不一致，请核对实际发行包"
        } else {
            "受控校验回执的 SHA-256 与候选发布计划一致"
        }
        .into(),
        evidence_ids: Vec::new(),
        blockers: None,
    });
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::commands::game_workspace::GameLifecycleStage;
    use serde_json::json;

    fn gate(controlled: bool) -> GameLifecycleGate {
        GameLifecycleGate {
            next_stage: Some(GameLifecycleStage::Release),
            ready: false,
            review_label: "批准发布候选".into(),
            requirements: Vec::new(),
            release_scope: None,
            evidence_snapshots: Vec::new(),
            test_fact_snapshots: vec![GameLifecycleTestFactSnapshot {
                fact: json!({"factId":"object_run:1","source":if controlled {"automated"} else {"manual"},
                    "evidenceStatus":"available"}),
                run: None,
                execution: controlled.then(|| {
                    json!({"receipt":{"executorId":"taskdock.artifact_sha256.v1",
                    "result":"passed","actualSha256":"ad".repeat(32)}})
                }),
            }],
        }
    }

    #[test]
    fn controlled_receipt_digest_must_match_the_release_plan() {
        let mut matching = gate(true);
        check_artifact_digest(&mut matching, Some(&"ad".repeat(32)));
        assert!(matching.requirements[0].met);
        let mut mismatching = gate(true);
        check_artifact_digest(&mut mismatching, Some(&"bc".repeat(32)));
        assert!(!mismatching.requirements[0].met);
        assert!(mismatching.requirements[0].reason.contains("不一致"));
        let mut manual = gate(false);
        check_artifact_digest(&mut manual, Some(&"bc".repeat(32)));
        assert!(
            manual.requirements.is_empty(),
            "人工证据不应生成受控字节校验声明"
        );
    }
}
