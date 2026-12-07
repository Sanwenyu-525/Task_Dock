use rusqlite::{params, Connection, OptionalExtension, Row};
use serde::de::DeserializeOwned;

use super::types::{
    GameLifecycleActivity, GameLifecycleEvidence, GameLifecycleEvidenceKind,
    GameLifecycleHistoryPage, GameLifecycleStage,
};
use crate::error::AppResult;

const HISTORY_LIMIT: i64 = 100;
const EVIDENCE_COLUMNS: &str = "e.id, e.stage, e.iteration, e.kind, e.title, e.details, e.source,
    e.reference_id, e.occurred_at, e.recorded_at, e.recorded_by, e.version, e.channel,
    e.rollback_plan, e.reference_revision, e.artifact_ref, e.artifact_sha256";
const ACTIVITY_COLUMNS: &str = "revision, type, from_stage, to_stage, iteration, reason,
    actor, created_at, evidence_id, feedback_id, item_id, gate_json";

pub(super) struct Cursor {
    pub stage: GameLifecycleStage,
    pub iteration: i64,
    pub revision: i64,
}

pub(super) fn cursor(conn: &Connection, project_id: &str) -> AppResult<Cursor> {
    Ok(conn
        .query_row(
            "SELECT to_stage, iteration, revision FROM game_lifecycle_activity
             WHERE project_id = ?1 ORDER BY revision DESC LIMIT 1",
            [project_id],
            |row| {
                Ok(Cursor {
                    stage: enum_column(row, 0)?,
                    iteration: row.get(1)?,
                    revision: row.get(2)?,
                })
            },
        )
        .optional()?
        .unwrap_or(Cursor {
            stage: GameLifecycleStage::Concept,
            iteration: 1,
            revision: 0,
        }))
}

fn enum_column<T: DeserializeOwned>(row: &Row<'_>, index: usize) -> rusqlite::Result<T> {
    serde_json::from_value(serde_json::Value::String(row.get(index)?)).map_err(|error| {
        rusqlite::Error::FromSqlConversionFailure(
            index,
            rusqlite::types::Type::Text,
            Box::new(error),
        )
    })
}

fn map_evidence(row: &Row<'_>) -> rusqlite::Result<GameLifecycleEvidence> {
    Ok(GameLifecycleEvidence {
        id: row.get(0)?,
        stage: enum_column(row, 1)?,
        iteration: row.get(2)?,
        kind: enum_column(row, 3)?,
        title: row.get(4)?,
        details: row.get(5)?,
        source: row.get(6)?,
        reference_id: row.get(7)?,
        occurred_at: row.get(8)?,
        recorded_at: row.get(9)?,
        recorded_by: row.get(10)?,
        version: row.get(11)?,
        channel: row.get(12)?,
        rollback_plan: row.get(13)?,
        reference_revision: row.get(14)?,
        artifact_ref: row.get(15)?,
        artifact_sha256: row.get(16)?,
    })
}

fn map_activity(row: &Row<'_>) -> rusqlite::Result<GameLifecycleActivity> {
    let gate = row
        .get::<_, Option<String>>(11)?
        .map(|json| serde_json::from_str(&json))
        .transpose()
        .map_err(|error| {
            rusqlite::Error::FromSqlConversionFailure(
                11,
                rusqlite::types::Type::Text,
                Box::new(error),
            )
        })?;
    Ok(GameLifecycleActivity {
        revision: row.get(0)?,
        kind: row.get(1)?,
        from_stage: enum_column(row, 2)?,
        to_stage: enum_column(row, 3)?,
        iteration: row.get(4)?,
        reason: row.get(5)?,
        actor: row.get(6)?,
        created_at: row.get(7)?,
        evidence_id: row.get(8)?,
        feedback_id: row.get(9)?,
        item_id: row.get(10)?,
        gate,
    })
}

pub(super) fn evidence_get(
    conn: &Connection,
    project_id: &str,
    id: &str,
) -> AppResult<Option<GameLifecycleEvidence>> {
    Ok(conn
        .query_row(
            &format!(
                "SELECT {EVIDENCE_COLUMNS} FROM game_lifecycle_evidence e
                      WHERE e.project_id = ?1 AND e.id = ?2"
            ),
            params![project_id, id],
            map_evidence,
        )
        .optional()?)
}

pub(super) fn stage_evidence(
    conn: &Connection,
    project_id: &str,
    cursor: &Cursor,
    kind: GameLifecycleEvidenceKind,
    build_id: Option<&str>,
) -> AppResult<Option<GameLifecycleEvidence>> {
    Ok(conn
        .query_row(
            &format!(
                "SELECT {EVIDENCE_COLUMNS} FROM game_lifecycle_evidence e
                      JOIN game_lifecycle_activity a ON a.project_id = e.project_id
                        AND a.evidence_id = e.id AND a.type = 'evidence_recorded'
                      WHERE e.project_id = ?1 AND e.iteration = ?2 AND e.stage = ?3 AND e.kind = ?4
                        AND (?5 IS NULL OR EXISTS(SELECT 1 FROM game_tests t
                          WHERE t.project_id = ?1 AND t.id = e.reference_id AND t.build_id = ?5)
                          OR EXISTS(SELECT 1 FROM game_test_runs r
                          WHERE r.project_id = ?1 AND ('object_run:' || r.id) = e.reference_id AND r.build_id = ?5))
                      ORDER BY a.revision DESC LIMIT 1"
            ),
            params![
                project_id,
                cursor.iteration,
                cursor.stage.as_str(),
                kind.as_str(),
                build_id
            ],
            map_evidence,
        )
        .optional()?)
}

pub(super) fn last_release_review(
    conn: &Connection,
    project_id: &str,
    iteration: i64,
) -> AppResult<Option<GameLifecycleActivity>> {
    Ok(conn
        .query_row(
            &format!(
                "SELECT {ACTIVITY_COLUMNS} FROM game_lifecycle_activity
                  WHERE project_id = ?1 AND iteration = ?2 AND from_stage = 'release'
                    AND type IN ('release_approved', 'changes_requested')
                  ORDER BY revision DESC LIMIT 1"
            ),
            params![project_id, iteration],
            map_activity,
        )
        .optional()?)
}

pub(super) fn history(
    conn: &Connection,
    project_id: &str,
) -> AppResult<(Vec<GameLifecycleEvidence>, Vec<GameLifecycleActivity>)> {
    let mut evidence_stmt = conn.prepare(&format!(
        "SELECT {EVIDENCE_COLUMNS} FROM game_lifecycle_activity a
         JOIN game_lifecycle_evidence e ON e.project_id = a.project_id AND e.id = a.evidence_id
         WHERE a.project_id = ?1 AND a.type = 'evidence_recorded' ORDER BY a.revision DESC LIMIT ?2"
    ))?;
    let evidence = evidence_stmt
        .query_map(params![project_id, HISTORY_LIMIT], map_evidence)?
        .collect::<rusqlite::Result<_>>()?;
    let mut activity_stmt = conn.prepare(&format!(
        "SELECT {ACTIVITY_COLUMNS} FROM game_lifecycle_activity
         WHERE project_id = ?1 ORDER BY revision DESC LIMIT ?2"
    ))?;
    let activity = activity_stmt
        .query_map(params![project_id, HISTORY_LIMIT], map_activity)?
        .collect::<rusqlite::Result<_>>()?;
    Ok((evidence, activity))
}

pub(super) fn history_page(
    conn: &Connection,
    project_id: &str,
    before_revision: Option<i64>,
) -> AppResult<GameLifecycleHistoryPage> {
    let mut activity_stmt = conn.prepare(&format!(
        "SELECT {ACTIVITY_COLUMNS} FROM game_lifecycle_activity
         WHERE project_id = ?1 AND (?2 IS NULL OR revision < ?2)
         ORDER BY revision DESC LIMIT ?3"
    ))?;
    let mut activity: Vec<_> = activity_stmt
        .query_map(
            params![project_id, before_revision, HISTORY_LIMIT + 1],
            map_activity,
        )?
        .collect::<rusqlite::Result<_>>()?;
    let has_more = activity.len() > HISTORY_LIMIT as usize;
    activity.truncate(HISTORY_LIMIT as usize);
    let next_before_revision = activity.last().filter(|_| has_more).map(|row| row.revision);
    let mut evidence = Vec::new();
    for row in activity
        .iter()
        .filter(|row| row.kind == "evidence_recorded")
    {
        if let Some(id) = row.evidence_id.as_deref() {
            if let Some(item) = evidence_get(conn, project_id, id)? {
                evidence.push(item);
            }
        }
    }
    Ok(GameLifecycleHistoryPage {
        activity,
        evidence,
        next_before_revision,
    })
}

pub(super) fn insert_evidence(
    conn: &Connection,
    project_id: &str,
    e: &GameLifecycleEvidence,
) -> AppResult<()> {
    conn.execute(
        "INSERT INTO game_lifecycle_evidence (
           id, project_id, stage, iteration, kind, title, details, source, reference_id,
           occurred_at, recorded_at, recorded_by, version, channel, rollback_plan, reference_revision,
           artifact_ref, artifact_sha256
         ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14, ?15, ?16, ?17, ?18)",
        params![e.id, project_id, e.stage.as_str(), e.iteration, e.kind.as_str(), e.title,
            e.details, e.source, e.reference_id, e.occurred_at, e.recorded_at, e.recorded_by,
            e.version, e.channel, e.rollback_plan, e.reference_revision, e.artifact_ref, e.artifact_sha256],
    )?;
    Ok(())
}

pub(super) fn insert_activity(
    conn: &Connection,
    project_id: &str,
    a: &GameLifecycleActivity,
) -> AppResult<()> {
    let gate = a.gate.as_ref().map(serde_json::to_string).transpose()?;
    conn.execute(
        "INSERT INTO game_lifecycle_activity (
           project_id, revision, type, from_stage, to_stage, iteration, reason, actor,
           created_at, evidence_id, feedback_id, item_id, gate_json
         ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13)",
        params![
            project_id,
            a.revision,
            a.kind,
            a.from_stage.as_str(),
            a.to_stage.as_str(),
            a.iteration,
            a.reason,
            a.actor,
            a.created_at,
            a.evidence_id,
            a.feedback_id,
            a.item_id,
            gate
        ],
    )?;
    Ok(())
}
