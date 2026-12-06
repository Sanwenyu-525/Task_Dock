use rusqlite::{params, Connection, OptionalExtension};

use super::targets::{field, invalidate, target};
use super::types::{GameRequirementLinkKind, GameRequirementTarget};
use crate::commands::game_workspace::lifecycle::{
    game_lifecycle_reference_revision, GameLifecycleEvidenceKind,
};
use crate::error::AppResult;

/// Final confirmation must point to this receipt; a release plan alone is not a release.
pub(super) const VALID_SQL: &str = "e.kind = 'release_receipt' AND e.stage = 'release'
    AND length(trim(e.source)) > 0 AND length(trim(e.details)) > 0
    AND length(trim(e.version)) > 0 AND length(trim(e.channel)) > 0
    AND length(trim(e.artifact_ref)) > 0 AND length(e.artifact_sha256) = 64
    AND EXISTS (
      SELECT 1 FROM game_lifecycle_activity a
      JOIN game_lifecycle_evidence p ON p.project_id = a.project_id AND p.id = a.evidence_id
      JOIN game_builds b ON b.project_id = p.project_id AND b.id = p.reference_id
      WHERE a.project_id = e.project_id AND a.type = 'release_approved'
        AND CAST(a.revision AS TEXT) = e.reference_revision AND a.iteration = e.iteration
        AND p.kind = 'release_plan' AND p.reference_id = e.reference_id
        AND p.version = e.version AND p.channel = e.channel
        AND p.artifact_ref = e.artifact_ref AND p.artifact_sha256 = e.artifact_sha256
        AND b.status = 'success' AND julianday(e.occurred_at) >= julianday(a.created_at)
    )
    AND EXISTS (SELECT 1 FROM game_lifecycle_activity a WHERE a.project_id = e.project_id
        AND a.evidence_id = e.id AND a.type = 'evidence_recorded')
    AND EXISTS (SELECT 1 FROM game_lifecycle_activity a WHERE a.project_id = e.project_id
        AND a.evidence_id = e.id AND a.iteration = e.iteration AND a.type = 'stage_approved'
        AND a.from_stage = 'release' AND a.to_stage = 'live_ops')";

pub(super) fn resolve(
    conn: &Connection,
    project_id: &str,
    id: &str,
) -> AppResult<Option<GameRequirementTarget>> {
    let sql = format!("SELECT e.title, e.details, e.source, e.reference_id, e.occurred_at,
        e.recorded_at, e.recorded_by, e.version, e.channel, e.artifact_ref, e.artifact_sha256,
        e.reference_revision, ({VALID_SQL})
        FROM game_lifecycle_evidence e WHERE e.project_id = ?1 AND e.id = ?2 AND e.kind = 'release_receipt'");
    let found = conn
        .query_row(&sql, params![project_id, id], |row| {
            let mut result = target(
                GameRequirementLinkKind::ReleaseReceipt,
                id,
                row.get(0)?,
                "released".into(),
            );
            result.details = vec![
                field("回执详情", row.get::<_, String>(1)?),
                field("回执来源", row.get::<_, String>(2)?),
                field(
                    "构建 ID",
                    row.get::<_, Option<String>>(3)?.unwrap_or_default(),
                ),
                field("实际发布时间", row.get::<_, String>(4)?),
                field("登记时间", row.get::<_, String>(5)?),
                field("登记人", row.get::<_, String>(6)?),
                field(
                    "发行版本",
                    row.get::<_, Option<String>>(7)?.unwrap_or_default(),
                ),
                field(
                    "发行渠道",
                    row.get::<_, Option<String>>(8)?.unwrap_or_default(),
                ),
                field(
                    "发行产物",
                    row.get::<_, Option<String>>(9)?.unwrap_or_default(),
                ),
                field(
                    "SHA-256",
                    row.get::<_, Option<String>>(10)?.unwrap_or_default(),
                ),
                field(
                    "审批版本",
                    row.get::<_, Option<String>>(11)?.unwrap_or_default(),
                ),
            ];
            if !row.get::<_, Option<bool>>(12)?.unwrap_or(false) {
                result.status = "invalid".into();
                invalidate(
                    &mut result,
                    "回执未完成正式发行确认，或批准计划、构建及实发产物证据已失效",
                );
            }
            Ok(result)
        })
        .optional()?;
    let Some(mut result) = found else {
        return Ok(None);
    };
    if result.valid {
        let (build_id, expected): (String, Option<String>) = conn.query_row(
            "SELECT p.reference_id, p.reference_revision FROM game_lifecycle_evidence e
             JOIN game_lifecycle_activity a ON a.project_id = e.project_id
               AND CAST(a.revision AS TEXT) = e.reference_revision AND a.type = 'release_approved'
             JOIN game_lifecycle_evidence p ON p.project_id = a.project_id AND p.id = a.evidence_id
             WHERE e.project_id = ?1 AND e.id = ?2",
            params![project_id, id],
            |row| Ok((row.get(0)?, row.get(1)?)),
        )?;
        let actual = game_lifecycle_reference_revision(
            conn,
            project_id,
            GameLifecycleEvidenceKind::ReleasePlan,
            &build_id,
        )?;
        if expected.is_none() || actual != expected {
            result.status = "invalid".into();
            invalidate(&mut result, "获批发行构建的内容已变化，请重新核对发行证据");
        }
    }
    Ok(Some(result))
}
