//! 验收基线、阻断、豁免、决定及发布引用读取。

use crate::agents::now_iso;
use crate::error::{AppError, AppResult};
use rusqlite::OptionalExtension;
use rusqlite::{params, Connection};

use super::acceptance_types::{
    GameAcceptanceBlocker, GameAcceptanceDecision, GameAcceptanceGateSnapshot,
    GameAcceptanceGateSummary, GameAcceptanceWaiverRecord, GameReleaseRef,
};
use super::acceptance_validation::waiver_is_active;
use super::policy::{
    MAX_ACCEPTANCE_BLOCKERS, MAX_ACCEPTANCE_DECISIONS, MAX_ACCEPTANCE_WAIVERS, MAX_RELEASE_REFS,
};

pub(super) fn latest_approved_design_version(
    conn: &Connection,
    project_id: &str,
    object_id: &str,
) -> AppResult<Option<String>> {
    conn.query_row(
        "SELECT id FROM game_design_versions
         WHERE project_id = ?1 AND object_id = ?2 AND status = 'approved'
         ORDER BY version_no DESC, created_at DESC LIMIT 1",
        params![project_id, object_id],
        |row| row.get(0),
    )
    .optional()
    .map_err(AppError::from)
}

pub(super) fn latest_successful_build(
    conn: &Connection,
    project_id: &str,
) -> AppResult<Option<String>> {
    conn.query_row(
        "SELECT id FROM game_builds
         WHERE project_id = ?1 AND status = 'success'
         ORDER BY built_at DESC, created_at DESC LIMIT 1",
        params![project_id],
        |row| row.get(0),
    )
    .optional()
    .map_err(AppError::from)
}

pub(super) fn load_acceptance_blockers(
    conn: &Connection,
    project_id: &str,
    object_id: &str,
) -> AppResult<Vec<GameAcceptanceBlocker>> {
    let mut stmt = conn.prepare(
        "SELECT b.id, b.project_id, b.object_id, b.severity, b.title, b.detail,
                b.item_id, i.title, i.status, b.status, b.resolution, b.resolved_at,
                b.revision, b.created_at, b.updated_at
         FROM game_acceptance_blockers b
         LEFT JOIN workspace_items i
           ON i.id = b.item_id AND i.project_id = b.project_id
         WHERE b.project_id = ?1 AND b.object_id = ?2
         ORDER BY CASE WHEN b.status = 'open' THEN 0 ELSE 1 END,
                  CASE b.severity WHEN 'P0' THEN 0 WHEN 'P1' THEN 1
                                   WHEN 'P2' THEN 2 ELSE 3 END,
                  b.created_at DESC, b.id
         LIMIT ?3",
    )?;
    let rows = stmt
        .query_map(
            params![project_id, object_id, MAX_ACCEPTANCE_BLOCKERS],
            |row| {
                let item_id: Option<String> = row.get(6)?;
                let item_title: Option<String> = row.get(7)?;
                let item_status: Option<String> = row.get(8)?;
                Ok(GameAcceptanceBlocker {
                    id: row.get(0)?,
                    project_id: row.get(1)?,
                    object_id: row.get(2)?,
                    severity: row.get(3)?,
                    title: row.get(4)?,
                    detail: row.get(5)?,
                    item_id,
                    item_title,
                    item_status,
                    item_exists: row.get::<_, Option<String>>(7)?.is_some(),
                    status: row.get(9)?,
                    resolution: row.get(10)?,
                    resolved_at: row.get(11)?,
                    revision: row.get(12)?,
                    created_at: row.get(13)?,
                    updated_at: row.get(14)?,
                })
            },
        )?
        .collect::<Result<Vec<_>, _>>()?;
    Ok(rows)
}

pub(super) fn load_acceptance_blocker(
    conn: &Connection,
    project_id: &str,
    blocker_id: &str,
) -> AppResult<Option<GameAcceptanceBlocker>> {
    let mut stmt = conn.prepare(
        "SELECT b.id, b.project_id, b.object_id, b.severity, b.title, b.detail,
                b.item_id, i.title, i.status, b.status, b.resolution, b.resolved_at,
                b.revision, b.created_at, b.updated_at
         FROM game_acceptance_blockers b
         LEFT JOIN workspace_items i
           ON i.id = b.item_id AND i.project_id = b.project_id
         WHERE b.project_id = ?1 AND b.id = ?2",
    )?;
    let row = stmt
        .query_row(params![project_id, blocker_id], |row| {
            let item_id: Option<String> = row.get(6)?;
            let item_title: Option<String> = row.get(7)?;
            let item_status: Option<String> = row.get(8)?;
            Ok(GameAcceptanceBlocker {
                id: row.get(0)?,
                project_id: row.get(1)?,
                object_id: row.get(2)?,
                severity: row.get(3)?,
                title: row.get(4)?,
                detail: row.get(5)?,
                item_id,
                item_title,
                item_status,
                item_exists: row.get::<_, Option<String>>(7)?.is_some(),
                status: row.get(9)?,
                resolution: row.get(10)?,
                resolved_at: row.get(11)?,
                revision: row.get(12)?,
                created_at: row.get(13)?,
                updated_at: row.get(14)?,
            })
        })
        .optional()?;
    Ok(row)
}

pub(super) fn load_acceptance_waivers(
    conn: &Connection,
    project_id: &str,
    object_id: &str,
) -> AppResult<Vec<GameAcceptanceWaiverRecord>> {
    let now = now_iso();
    let mut stmt = conn.prepare(
        "SELECT w.id, w.project_id, w.object_id, w.target_type, w.target_id,
                COALESCE(c.title, b.title), c.id, b.id, w.reason, w.approved_by,
                w.expires_at, w.revoked_at, w.created_at
         FROM game_acceptance_waivers w
         LEFT JOIN game_test_cases c
           ON w.target_type = 'test_case' AND c.id = w.target_id
              AND c.project_id = w.project_id
         LEFT JOIN game_acceptance_blockers b
           ON w.target_type = 'blocker' AND b.id = w.target_id
              AND b.project_id = w.project_id
         WHERE w.project_id = ?1 AND w.object_id = ?2
         ORDER BY w.created_at DESC, w.id
         LIMIT ?3",
    )?;
    let rows = stmt
        .query_map(
            params![project_id, object_id, MAX_ACCEPTANCE_WAIVERS],
            |row| {
                let target_title: Option<String> = row.get(5)?;
                let target_exists = row.get::<_, Option<String>>(6)?.is_some()
                    || row.get::<_, Option<String>>(7)?.is_some();
                Ok(GameAcceptanceWaiverRecord {
                    id: row.get(0)?,
                    project_id: row.get(1)?,
                    object_id: row.get(2)?,
                    target_type: row.get(3)?,
                    target_id: row.get(4)?,
                    target_title,
                    target_exists,
                    reason: row.get(8)?,
                    approved_by: row.get(9)?,
                    expires_at: row.get(10)?,
                    active: false,
                    revoked_at: row.get(11)?,
                    created_at: row.get(12)?,
                })
            },
        )?
        .collect::<Result<Vec<_>, _>>()?;
    Ok(rows
        .into_iter()
        .map(|mut record| {
            record.active = waiver_is_active(&record, &now);
            record
        })
        .collect())
}

pub(super) fn load_acceptance_waiver(
    conn: &Connection,
    project_id: &str,
    waiver_id: &str,
) -> AppResult<Option<GameAcceptanceWaiverRecord>> {
    let now = now_iso();
    let row = conn
        .query_row(
            "SELECT w.id, w.project_id, w.object_id, w.target_type, w.target_id,
                    COALESCE(c.title, b.title), c.id, b.id, w.reason, w.approved_by,
                    w.expires_at, w.revoked_at, w.created_at
             FROM game_acceptance_waivers w
             LEFT JOIN game_test_cases c
               ON w.target_type = 'test_case' AND c.id = w.target_id
                  AND c.project_id = w.project_id
             LEFT JOIN game_acceptance_blockers b
               ON w.target_type = 'blocker' AND b.id = w.target_id
                  AND b.project_id = w.project_id
             WHERE w.project_id = ?1 AND w.id = ?2",
            params![project_id, waiver_id],
            |row| {
                let target_title: Option<String> = row.get(5)?;
                let target_exists = row.get::<_, Option<String>>(6)?.is_some()
                    || row.get::<_, Option<String>>(7)?.is_some();
                Ok(GameAcceptanceWaiverRecord {
                    id: row.get(0)?,
                    project_id: row.get(1)?,
                    object_id: row.get(2)?,
                    target_type: row.get(3)?,
                    target_id: row.get(4)?,
                    target_title,
                    target_exists,
                    reason: row.get(8)?,
                    approved_by: row.get(9)?,
                    expires_at: row.get(10)?,
                    active: false,
                    revoked_at: row.get(11)?,
                    created_at: row.get(12)?,
                })
            },
        )
        .optional()?;
    Ok(row.map(|mut record| {
        record.active = waiver_is_active(&record, &now);
        record
    }))
}

const ACCEPTANCE_DECISION_BASE: &str = "SELECT d.id, d.project_id, d.object_id,
     d.design_version_id, dv.version_no, dv.status, d.build_id, b.target, b.status,
     d.conclusion, d.gate_status, d.scope, d.rationale, d.decided_by, d.decided_at,
     d.gate_snapshot_json, d.created_at,
     (SELECT COUNT(*) FROM game_release_refs rr
      WHERE rr.project_id = d.project_id AND rr.decision_id = d.id)
     FROM game_acceptance_decisions d
     LEFT JOIN game_design_versions dv
       ON dv.id = d.design_version_id AND dv.project_id = d.project_id
     LEFT JOIN game_builds b
       ON b.id = d.build_id AND b.project_id = d.project_id";

pub(super) fn load_acceptance_decisions(
    conn: &Connection,
    project_id: &str,
    object_id: &str,
) -> AppResult<Vec<GameAcceptanceDecision>> {
    let mut stmt = conn.prepare(&format!(
        "{ACCEPTANCE_DECISION_BASE}
         WHERE d.project_id = ?1 AND d.object_id = ?2
         ORDER BY d.decided_at DESC, d.created_at DESC LIMIT ?3"
    ))?;
    let rows = stmt
        .query_map(
            params![project_id, object_id, MAX_ACCEPTANCE_DECISIONS],
            acceptance_decision_from_row,
        )?
        .collect::<Result<Vec<_>, _>>()?;
    rows.into_iter()
        .map(|mut row| {
            update_decision_validity(conn, &mut row)?;
            Ok(row)
        })
        .collect()
}

pub(super) fn load_acceptance_decision(
    conn: &Connection,
    project_id: &str,
    decision_id: &str,
) -> AppResult<Option<GameAcceptanceDecision>> {
    let sql = format!(
        "{ACCEPTANCE_DECISION_BASE}
         WHERE d.project_id = ?1 AND d.id = ?2"
    );
    let mut decision = conn
        .query_row(
            &sql,
            params![project_id, decision_id],
            acceptance_decision_from_row,
        )
        .optional()?;
    if let Some(row) = decision.as_mut() {
        update_decision_validity(conn, row)?;
    }
    Ok(decision)
}

fn update_decision_validity(
    conn: &Connection,
    decision: &mut GameAcceptanceDecision,
) -> AppResult<()> {
    let (_, reasons) = super::acceptance_gate::acceptance_decision_check_in_conn(
        conn,
        &decision.project_id,
        &decision.object_id,
        &decision.id,
        &decision.build_id,
    )?;
    decision.current_valid = reasons.is_empty();
    decision.invalid_reasons = reasons;
    Ok(())
}

fn acceptance_decision_from_row(
    row: &rusqlite::Row<'_>,
) -> rusqlite::Result<GameAcceptanceDecision> {
    let design_version_no: Option<i64> = row.get(4)?;
    let design_version_status: Option<String> = row.get(5)?;
    let build_target: Option<String> = row.get(7)?;
    let build_status: Option<String> = row.get(8)?;
    let gate_snapshot_json: String = row.get(15)?;
    let snapshot: Option<GameAcceptanceGateSnapshot> =
        serde_json::from_str(&gate_snapshot_json).ok();
    let (gate_summary, reasons, snapshot_valid) = match snapshot {
        Some(snapshot) => (snapshot.summary, snapshot.reasons, true),
        None => (GameAcceptanceGateSummary::default(), Vec::new(), false),
    };
    Ok(GameAcceptanceDecision {
        id: row.get(0)?,
        project_id: row.get(1)?,
        object_id: row.get(2)?,
        design_version_id: row.get(3)?,
        design_version_no,
        design_version_status,
        build_id: row.get(6)?,
        build_exists: build_target.is_some(),
        build_target,
        build_status,
        conclusion: row.get(9)?,
        gate_status: row.get(10)?,
        scope: row.get(11)?,
        rationale: row.get(12)?,
        decided_by: row.get(13)?,
        decided_at: row.get(14)?,
        gate_summary,
        reasons,
        snapshot_valid,
        current_valid: false,
        invalid_reasons: Vec::new(),
        release_count: row.get(17)?,
        created_at: row.get(16)?,
    })
}

pub(super) fn load_release_refs(
    conn: &Connection,
    project_id: &str,
    object_id: &str,
) -> AppResult<Vec<GameReleaseRef>> {
    let mut stmt = conn.prepare(
        "SELECT id, project_id, object_id, decision_id, release_name, channel,
                url, note, created_at
         FROM game_release_refs
         WHERE project_id = ?1 AND object_id = ?2
         ORDER BY created_at DESC, id LIMIT ?3",
    )?;
    let rows = stmt
        .query_map(params![project_id, object_id, MAX_RELEASE_REFS], |row| {
            Ok(GameReleaseRef {
                id: row.get(0)?,
                project_id: row.get(1)?,
                object_id: row.get(2)?,
                decision_id: row.get(3)?,
                release_name: row.get(4)?,
                channel: row.get(5)?,
                url: row.get(6)?,
                note: row.get(7)?,
                created_at: row.get(8)?,
            })
        })?
        .collect::<Result<Vec<_>, _>>()?;
    Ok(rows)
}
