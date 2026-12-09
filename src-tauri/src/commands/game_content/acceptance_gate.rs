//! 基于同一数据库连接派生对象级验收门禁。

mod integrity;
pub(crate) use integrity::{
    acceptance_build_fingerprint_in_conn, acceptance_decision_check_in_conn,
    acceptance_snapshot_fingerprint, current_design_binding_in_conn,
};

use crate::agents::now_iso;
use crate::error::{AppError, AppResult};
use rusqlite::OptionalExtension;
use rusqlite::{params, Connection};

use super::acceptance_queries::{load_acceptance_blockers, load_acceptance_waivers};
use super::acceptance_types::{
    GameAcceptanceGateBlocker, GameAcceptanceGateCase, GameAcceptanceGateSnapshot,
    GameAcceptanceGateSummary, GameAcceptanceGateWaiver,
};
use super::design_versions::design_version_by_id;

// ── W5b：门禁计算与验收服务 ─────────────────────────────────────────────

struct GateCaseRow {
    id: String,
    title: String,
    mandatory: bool,
    revision: i64,
    design_version_id: Option<String>,
    design_version_no: Option<i64>,
    design_version_status: Option<String>,
}

struct GateRunRow {
    id: String,
    result: String,
    case_revision: i64,
    design_version_id: Option<String>,
    executed_at: String,
    evidence_asset_id: Option<String>,
    evidence_asset_name: Option<String>,
}

pub(crate) fn acceptance_gate_for_conn(
    conn: &Connection,
    project_id: &str,
    object_id: &str,
    design_version_id: &str,
    build_id: &str,
) -> AppResult<GameAcceptanceGateSnapshot> {
    let version = design_version_by_id(conn, design_version_id)?
        .ok_or_else(|| AppError::NotFound(format!("设计版本不存在: {design_version_id}")))?;
    if version.project_id != project_id || version.object_id != object_id {
        return Err(AppError::NotFound(format!(
            "设计版本不属于当前对象: {design_version_id}"
        )));
    }
    if version.status != "approved" {
        return Err(AppError::Validation(
            "只有已批准的设计版本可以作为验收基线".into(),
        ));
    }
    let (object_revision, lifecycle, live_hash) =
        integrity::current_design_binding_in_conn(conn, project_id, object_id)?;
    let design_current = live_hash == version.content_hash
        && !matches!(lifecycle.as_str(), "deprecated" | "archived");
    let build_fingerprint = acceptance_build_fingerprint_in_conn(conn, project_id, build_id)?;
    let build_status: Option<String> = conn
        .query_row(
            "SELECT status FROM game_builds WHERE id = ?1 AND project_id = ?2",
            params![build_id, project_id],
            |row| row.get(0),
        )
        .optional()?;
    let build_status = build_status
        .ok_or_else(|| AppError::NotFound(format!("构建不存在或不属于当前项目: {build_id}")))?;
    if build_status != "success" {
        return Err(AppError::Validation(
            "只有成功构建可以作为验收运行载体".into(),
        ));
    }

    let now = now_iso();
    let waivers = load_acceptance_waivers(conn, project_id, object_id)?;
    let blockers = load_acceptance_blockers(conn, project_id, object_id)?;

    let mut stmt = conn.prepare(
        "SELECT c.id, c.title, c.mandatory, c.revision, c.design_version_id,
                dv.version_no, dv.status
         FROM game_test_cases c
         LEFT JOIN game_design_versions dv ON dv.id = c.design_version_id
         WHERE c.project_id = ?1 AND c.object_id = ?2 AND c.status = 'active'
         ORDER BY CASE WHEN c.mandatory = 1 THEN 0 ELSE 1 END,
                  c.created_at, c.id",
    )?;
    let case_rows = stmt
        .query_map(params![project_id, object_id], |row| {
            Ok(GateCaseRow {
                id: row.get(0)?,
                title: row.get(1)?,
                mandatory: row.get(2)?,
                revision: row.get(3)?,
                design_version_id: row.get(4)?,
                design_version_no: row.get(5)?,
                design_version_status: row.get(6)?,
            })
        })?
        .collect::<Result<Vec<_>, _>>()?;

    let mut cases = Vec::with_capacity(case_rows.len());
    let mut summary = GameAcceptanceGateSummary::default();
    summary.total_cases = case_rows.len() as i64;

    for row in case_rows {
        let latest_run: Option<GateRunRow> = conn
            .query_row(
                "SELECT r.id, r.result, r.case_revision, r.design_version_id,
                        r.executed_at, r.evidence_asset_id, a.name
                 FROM game_test_runs r
                 LEFT JOIN game_assets a
                   ON a.id = r.evidence_asset_id AND a.project_id = r.project_id
                 WHERE r.project_id = ?1 AND r.case_id = ?2 AND r.build_id = ?3
                 ORDER BY COALESCE(julianday(r.executed_at), 0) DESC, r.created_at DESC, r.id DESC
                 LIMIT 1",
                params![project_id, row.id, build_id],
                |record| {
                    Ok(GateRunRow {
                        id: record.get(0)?,
                        result: record.get(1)?,
                        case_revision: record.get(2)?,
                        design_version_id: record.get(3)?,
                        executed_at: record.get(4)?,
                        evidence_asset_id: record.get(5)?,
                        evidence_asset_name: record.get(6)?,
                    })
                },
            )
            .optional()?;

        let evidence_status = match latest_run.as_ref() {
            Some(run) => {
                super::test_execution::run_evidence_status_in_conn(conn, project_id, &run.id)?
            }
            None => "missing".into(),
        };

        let evidence_reason = match latest_run.as_ref() {
            Some(run) if evidence_status != "available" => {
                super::artifact_evidence_reason_in_conn(conn, project_id, &run.id)?
            }
            _ => None,
        };
        let (mut status, mut reason) = if !design_current {
            (
                "stale".to_string(),
                "对象当前设计或生命周期已变化，请批准当前设计后重新验收".to_string(),
            )
        } else if row.design_version_id.as_deref() != Some(design_version_id) {
            (
                "stale".to_string(),
                "用例绑定的设计版本与所选验收基线不一致".to_string(),
            )
        } else if row.design_version_status.as_deref() != Some("approved") {
            (
                "stale".to_string(),
                "用例绑定的设计版本已不再批准".to_string(),
            )
        } else {
            match latest_run.as_ref() {
                None => (
                    "not_tested".to_string(),
                    "所选构建上没有该用例的运行记录".to_string(),
                ),
                Some(run) if run.case_revision != row.revision => (
                    "stale".to_string(),
                    format!(
                        "最新运行基于 revision {}，当前用例 revision {}",
                        run.case_revision, row.revision
                    ),
                ),
                Some(run) if run.design_version_id.as_deref() != Some(design_version_id) => (
                    "stale".to_string(),
                    "最新运行使用的设计版本与所选基线不一致".to_string(),
                ),
                Some(run) => match run.result.as_str() {
                    "passed" if evidence_status != "available" => (
                        "stale".to_string(),
                        evidence_reason.unwrap_or_else(|| "通过的运行缺少可读取的证据文件".into()),
                    ),
                    "passed" => ("pass".to_string(), "已通过并附可读证据".to_string()),
                    "failed" => ("fail".to_string(), "最新运行失败".to_string()),
                    "blocked" => ("blocked".to_string(), "最新运行被阻塞".to_string()),
                    "skipped" => ("not_tested".to_string(), "最新运行被跳过".to_string()),
                    _ => ("not_tested".to_string(), "最新运行结果未知".to_string()),
                },
            }
        };

        let active_waiver = waivers.iter().find(|waiver| {
            waiver.active && waiver.target_type == "test_case" && waiver.target_id == row.id
        });
        if design_current && status != "pass" && status != "waived" {
            if let Some(waiver) = active_waiver {
                status = "waived".to_string();
                reason = format!("已豁免：{}（到期 {}）", waiver.reason, waiver.expires_at);
            }
        }

        if row.mandatory {
            summary.mandatory_total += 1;
            match status.as_str() {
                "pass" => summary.pass += 1,
                "fail" => summary.fail += 1,
                "blocked" => summary.blocked += 1,
                "stale" => summary.stale += 1,
                "waived" => summary.waived += 1,
                _ => summary.not_tested += 1,
            }
        } else {
            summary.optional_total += 1;
        }

        let waiver_id = if status == "waived" {
            active_waiver.map(|waiver| waiver.id.clone())
        } else {
            None
        };
        let waiver_expires_at = if status == "waived" {
            active_waiver.map(|waiver| waiver.expires_at.clone())
        } else {
            None
        };
        cases.push(GameAcceptanceGateCase {
            case_id: row.id,
            title: row.title,
            mandatory: row.mandatory,
            case_revision: row.revision,
            design_version_id: row.design_version_id,
            design_version_no: row.design_version_no,
            status,
            reason,
            run_id: latest_run.as_ref().map(|run| run.id.clone()),
            run_result: latest_run.as_ref().map(|run| run.result.clone()),
            run_case_revision: latest_run.as_ref().map(|run| run.case_revision),
            run_design_version_id: latest_run
                .as_ref()
                .and_then(|run| run.design_version_id.clone()),
            run_executed_at: latest_run.as_ref().map(|run| run.executed_at.clone()),
            evidence_asset_id: latest_run
                .as_ref()
                .and_then(|run| run.evidence_asset_id.clone()),
            evidence_asset_name: latest_run
                .as_ref()
                .and_then(|run| run.evidence_asset_name.clone()),
            evidence_status,
            waiver_id,
            waiver_expires_at,
        });
    }

    let mut gate_blockers = Vec::new();
    for blocker in blockers
        .iter()
        .filter(|blocker| blocker.status == "open")
        .filter(|blocker| matches!(blocker.severity.as_str(), "P0" | "P1"))
    {
        let active_waiver = waivers.iter().find(|waiver| {
            waiver.active && waiver.target_type == "blocker" && waiver.target_id == blocker.id
        });
        if blocker.severity == "P0" {
            summary.p0_open += 1;
            gate_blockers.push(GameAcceptanceGateBlocker {
                id: blocker.id.clone(),
                severity: blocker.severity.clone(),
                title: blocker.title.clone(),
                status: "open".to_string(),
                reason: "P0 阻断项未解决，不能批准".to_string(),
                item_id: blocker.item_id.clone(),
                item_title: blocker.item_title.clone(),
                item_exists: blocker.item_exists,
                waiver_id: None,
                waiver_expires_at: None,
            });
        } else if let Some(waiver) = active_waiver {
            summary.p1_waived += 1;
            gate_blockers.push(GameAcceptanceGateBlocker {
                id: blocker.id.clone(),
                severity: blocker.severity.clone(),
                title: blocker.title.clone(),
                status: "waived".to_string(),
                reason: format!("P1 已豁免：{}（到期 {}）", waiver.reason, waiver.expires_at),
                item_id: blocker.item_id.clone(),
                item_title: blocker.item_title.clone(),
                item_exists: blocker.item_exists,
                waiver_id: Some(waiver.id.clone()),
                waiver_expires_at: Some(waiver.expires_at.clone()),
            });
        } else {
            summary.p1_open += 1;
            gate_blockers.push(GameAcceptanceGateBlocker {
                id: blocker.id.clone(),
                severity: blocker.severity.clone(),
                title: blocker.title.clone(),
                status: "open".to_string(),
                reason: "P1 阻断项未豁免，默认阻止批准".to_string(),
                item_id: blocker.item_id.clone(),
                item_title: blocker.item_title.clone(),
                item_exists: blocker.item_exists,
                waiver_id: None,
                waiver_expires_at: None,
            });
        }
    }

    let mut reasons = Vec::new();
    let status = if !design_current {
        reasons.push("对象当前设计与所选批准版本不一致，或对象已废弃/归档".to_string());
        "stale"
    } else if summary.mandatory_total == 0 {
        reasons.push("没有强制用例，无法批准".to_string());
        "not_tested"
    } else if summary.p0_open > 0 {
        reasons.push(format!("存在 {} 个未解决 P0 阻断项", summary.p0_open));
        "blocked"
    } else if summary.p1_open > 0 {
        reasons.push(format!("存在 {} 个未豁免 P1 阻断项", summary.p1_open));
        "blocked"
    } else if summary.blocked > 0 {
        reasons.push(format!("{} 个强制用例被阻塞", summary.blocked));
        "blocked"
    } else if summary.fail > 0 {
        reasons.push(format!("{} 个强制用例失败", summary.fail));
        "fail"
    } else if summary.stale > 0 {
        reasons.push(format!(
            "{} 个强制用例结果过期（用例修订、设计版本或证据不匹配）",
            summary.stale
        ));
        "stale"
    } else if summary.not_tested > 0 {
        reasons.push(format!("{} 个强制用例未测试", summary.not_tested));
        "not_tested"
    } else if summary.waived > 0 || summary.p1_waived > 0 {
        reasons.push(format!(
            "{} 个强制用例、{} 个 P1 阻断项已豁免；豁免不计为通过",
            summary.waived, summary.p1_waived
        ));
        "waived"
    } else {
        "pass"
    }
    .to_string();

    let approvable = design_current
        && summary.mandatory_total > 0
        && summary.p0_open == 0
        && summary.p1_open == 0
        && summary.fail == 0
        && summary.blocked == 0
        && summary.stale == 0
        && summary.not_tested == 0;

    let gate_waivers = waivers
        .iter()
        .filter(|waiver| waiver.active)
        .map(|waiver| GameAcceptanceGateWaiver {
            id: waiver.id.clone(),
            target_type: waiver.target_type.clone(),
            target_id: waiver.target_id.clone(),
            reason: waiver.reason.clone(),
            approved_by: waiver.approved_by.clone(),
            expires_at: waiver.expires_at.clone(),
        })
        .collect();

    Ok(GameAcceptanceGateSnapshot {
        schema_version: 2,
        object_revision: Some(object_revision),
        design_content_hash: Some(version.content_hash),
        build_fingerprint: Some(build_fingerprint),
        object_id: object_id.to_string(),
        design_version_id: design_version_id.to_string(),
        build_id: build_id.to_string(),
        computed_at: now,
        status,
        approvable,
        reasons,
        cases,
        blockers: gate_blockers,
        waivers: gate_waivers,
        summary,
    })
}
