//! 试玩会话及观察记录的读取和行映射。

use crate::commands::game_workspace::ensure_game_project;
use crate::db::Db;
use crate::error::{AppError, AppResult};
use rusqlite::OptionalExtension;
use rusqlite::{params, Connection};
use std::path::Path;

use super::object_queries::ensure_object_exists;
use super::playtest_types::{
    GamePlaytestObservation, GamePlaytestSession, GamePlaytestSessionList,
    GamePlaytestSessionObject,
};
use super::policy::{MAX_PLAYTEST_OBSERVATIONS, MAX_PLAYTEST_SESSIONS};

// ── W4b：试玩会话与观察 ────────────────────────────────────────────────────

const PLAYTEST_OBSERVATION_SELECT: &str = "SELECT
  o.id, o.project_id, o.session_id, o.object_id, o.description, o.expected, o.actual,
  o.category, o.impact_scope, o.evidence_asset_id, a.name, a.path, o.evidence_timecode,
  o.confidence, o.status, o.note, o.item_id, i.title, i.status, o.revision,
  o.created_at, o.updated_at
FROM game_playtest_observations o
LEFT JOIN game_assets a
  ON a.id = o.evidence_asset_id AND a.project_id = o.project_id
LEFT JOIN workspace_items i
  ON i.id = o.item_id AND i.project_id = o.project_id";

fn playtest_observation_from_row(
    row: &rusqlite::Row<'_>,
) -> rusqlite::Result<GamePlaytestObservation> {
    let asset_path: Option<String> = row.get(11)?;
    let evidence_asset_status = asset_path.as_deref().map(|path| {
        if Path::new(path).exists() {
            "available".to_string()
        } else {
            "missing".to_string()
        }
    });
    Ok(GamePlaytestObservation {
        id: row.get(0)?,
        project_id: row.get(1)?,
        session_id: row.get(2)?,
        object_id: row.get(3)?,
        description: row.get(4)?,
        expected: row.get(5)?,
        actual: row.get(6)?,
        category: row.get(7)?,
        impact_scope: row.get(8)?,
        evidence_asset_id: row.get(9)?,
        evidence_asset_name: row.get(10)?,
        evidence_asset_path: asset_path,
        evidence_asset_status,
        evidence_timecode: row.get(12)?,
        confidence: row.get(13)?,
        status: row.get(14)?,
        note: row.get(15)?,
        item_id: row.get(16)?,
        item_title: row.get(17)?,
        item_status: row.get(18)?,
        revision: row.get(19)?,
        created_at: row.get(20)?,
        updated_at: row.get(21)?,
    })
}

pub(super) fn load_playtest_observation(
    conn: &Connection,
    project_id: &str,
    observation_id: &str,
) -> AppResult<GamePlaytestObservation> {
    conn.query_row(
        &format!(
            "{PLAYTEST_OBSERVATION_SELECT}
             WHERE o.project_id = ?1 AND o.id = ?2"
        ),
        params![project_id, observation_id],
        playtest_observation_from_row,
    )
    .optional()?
    .ok_or_else(|| AppError::NotFound(format!("试玩观察不存在: {observation_id}")))
}

pub(super) fn load_playtest_session(
    conn: &Connection,
    project_id: &str,
    session_id: &str,
    object_filter: Option<&str>,
) -> AppResult<GamePlaytestSession> {
    let mut session = conn
        .query_row(
            "SELECT s.id, s.project_id, s.build_id, s.external_version, s.environment,
                    s.goal, s.participants, s.played_at, s.source, s.notes,
                    s.created_at, s.updated_at, b.target, b.status
             FROM game_playtest_sessions s
             LEFT JOIN game_builds b
               ON b.id = s.build_id AND b.project_id = s.project_id
             WHERE s.project_id = ?1 AND s.id = ?2",
            params![project_id, session_id],
            |row| {
                Ok(GamePlaytestSession {
                    id: row.get(0)?,
                    project_id: row.get(1)?,
                    build_id: row.get(2)?,
                    external_version: row.get(3)?,
                    environment: row.get(4)?,
                    goal: row.get(5)?,
                    participants: row.get(6)?,
                    played_at: row.get(7)?,
                    source: row.get(8)?,
                    notes: row.get(9)?,
                    objects: Vec::new(),
                    observations: Vec::new(),
                    created_at: row.get(10)?,
                    updated_at: row.get(11)?,
                    build_target: row.get(12)?,
                    build_status: row.get(13)?,
                })
            },
        )
        .optional()?
        .ok_or_else(|| AppError::NotFound(format!("试玩会话不存在: {session_id}")))?;
    let mut object_stmt = conn.prepare(
        "SELECT so.object_id, o.object_type, o.name, so.design_version_id,
                dv.version_no, dv.status
         FROM game_playtest_session_objects so
         JOIN game_content_objects o
           ON o.id = so.object_id AND o.project_id = so.project_id
         LEFT JOIN game_design_versions dv
           ON dv.id = so.design_version_id AND dv.project_id = so.project_id
         WHERE so.project_id = ?1 AND so.session_id = ?2
         ORDER BY o.sort_order, o.name, so.object_id",
    )?;
    session.objects = object_stmt
        .query_map(params![project_id, session_id], |row| {
            Ok(GamePlaytestSessionObject {
                object_id: row.get(0)?,
                object_type: row.get(1)?,
                name: row.get(2)?,
                design_version_id: row.get(3)?,
                design_version_no: row.get(4)?,
                design_version_status: row.get(5)?,
            })
        })?
        .collect::<rusqlite::Result<Vec<_>>>()?;

    session.observations = if let Some(object_id) = object_filter {
        let mut stmt = conn.prepare(&format!(
            "{PLAYTEST_OBSERVATION_SELECT}
             WHERE o.project_id = ?1 AND o.session_id = ?2 AND o.object_id = ?3
             ORDER BY o.created_at, o.id LIMIT ?4"
        ))?;
        let rows = stmt
            .query_map(
                params![project_id, session_id, object_id, MAX_PLAYTEST_OBSERVATIONS],
                playtest_observation_from_row,
            )?
            .collect::<rusqlite::Result<Vec<_>>>()?;
        rows
    } else {
        let mut stmt = conn.prepare(&format!(
            "{PLAYTEST_OBSERVATION_SELECT}
             WHERE o.project_id = ?1 AND o.session_id = ?2
             ORDER BY o.created_at, o.id LIMIT ?3"
        ))?;
        let rows = stmt
            .query_map(
                params![project_id, session_id, MAX_PLAYTEST_OBSERVATIONS],
                playtest_observation_from_row,
            )?
            .collect::<rusqlite::Result<Vec<_>>>()?;
        rows
    };
    Ok(session)
}

pub fn game_content_playtest_session_list_impl(
    db: &Db,
    project_id: &str,
    object_id: &str,
    limit: Option<i64>,
    offset: Option<i64>,
) -> AppResult<GamePlaytestSessionList> {
    let project_id = project_id.trim().to_string();
    let object_id = object_id.trim().to_string();
    if project_id.is_empty() || object_id.is_empty() {
        return Err(AppError::Validation("项目 ID 和对象 ID 不能为空".into()));
    }
    let limit = limit.unwrap_or(20).clamp(1, MAX_PLAYTEST_SESSIONS);
    let offset = offset.unwrap_or(0).max(0);
    db.with_read(|conn| {
        ensure_game_project(conn, &project_id, false)?;
        ensure_object_exists(conn, &project_id, &object_id)?;
        let total: i64 = conn.query_row(
            "SELECT COUNT(DISTINCT s.id)
             FROM game_playtest_sessions s
             JOIN game_playtest_session_objects so
               ON so.session_id = s.id AND so.project_id = s.project_id
             WHERE s.project_id = ?1 AND so.object_id = ?2",
            params![project_id, object_id],
            |row| row.get(0),
        )?;
        let mut stmt = conn.prepare(
            "SELECT s.id
             FROM game_playtest_sessions s
             JOIN game_playtest_session_objects so
               ON so.session_id = s.id AND so.project_id = s.project_id
             WHERE s.project_id = ?1 AND so.object_id = ?2
             ORDER BY s.played_at DESC, s.created_at DESC, s.id
             LIMIT ?3 OFFSET ?4",
        )?;
        let ids = stmt
            .query_map(params![project_id, object_id, limit, offset], |row| {
                row.get::<_, String>(0)
            })?
            .collect::<rusqlite::Result<Vec<_>>>()?;
        let mut sessions = Vec::with_capacity(ids.len());
        for id in ids {
            sessions.push(load_playtest_session(
                conn,
                &project_id,
                &id,
                Some(&object_id),
            )?);
        }
        Ok(GamePlaytestSessionList { sessions, total })
    })
}
