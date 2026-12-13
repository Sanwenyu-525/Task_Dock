//! 观察追加、事项关联与分诊状态转换。

use crate::agents::now_iso;
use crate::commands::game_workspace::ensure_game_project;
use crate::db::Db;
use crate::error::{AppError, AppResult};
use rusqlite::OptionalExtension;
use rusqlite::{params, Connection};

use super::object_queries::ensure_object_linkable;
use super::playtest_queries::load_playtest_observation;
use super::playtest_types::{
    GamePlaytestObservation, GamePlaytestObservationCreateInput, GamePlaytestObservationStatusInput,
};
use super::policy::{
    MAX_PLAYTEST_DESCRIPTION_CHARS, MAX_PLAYTEST_EXPECTED_CHARS, MAX_PLAYTEST_IMPACT_CHARS,
    MAX_PLAYTEST_NOTE_CHARS, MAX_PLAYTEST_OBSERVATIONS, MAX_PLAYTEST_TIMECODE_CHARS,
    PLAYTEST_CATEGORIES, PLAYTEST_CONFIDENCES, PLAYTEST_STATUSES,
};
use super::validation::{clean_enum, clean_text, optional_id};

pub fn game_content_playtest_observation_create_impl(
    db: &Db,
    input: GamePlaytestObservationCreateInput,
) -> AppResult<GamePlaytestObservation> {
    let project_id = input.project_id.trim().to_string();
    let session_id = input.session_id.trim().to_string();
    let object_id = input.object_id.trim().to_string();
    if project_id.is_empty() || session_id.is_empty() || object_id.is_empty() {
        return Err(AppError::Validation("项目、会话和对象 ID 不能为空".into()));
    }
    let description = clean_text(
        input.description,
        "观察描述",
        MAX_PLAYTEST_DESCRIPTION_CHARS,
        true,
    )?;
    let expected = clean_text(
        input.expected,
        "期望表现",
        MAX_PLAYTEST_EXPECTED_CHARS,
        false,
    )?;
    let actual = clean_text(input.actual, "实际表现", MAX_PLAYTEST_EXPECTED_CHARS, false)?;
    let category = clean_enum(&input.category, "观察类别", PLAYTEST_CATEGORIES)?;
    let impact_scope = clean_text(
        input.impact_scope,
        "影响范围",
        MAX_PLAYTEST_IMPACT_CHARS,
        false,
    )?;
    let evidence_asset_id = optional_id(input.evidence_asset_id);
    let evidence_timecode = clean_text(
        input.evidence_timecode,
        "证据时间点",
        MAX_PLAYTEST_TIMECODE_CHARS,
        false,
    )?;
    let confidence = clean_enum(
        input.confidence.as_deref().unwrap_or("medium"),
        "置信度",
        PLAYTEST_CONFIDENCES,
    )?;

    db.with_transaction(|conn| {
        ensure_game_project(conn, &project_id, true)?;
        ensure_object_linkable(conn, &project_id, &object_id)?;
        let session_exists: bool = conn.query_row(
            "SELECT EXISTS(
               SELECT 1 FROM game_playtest_session_objects
               WHERE project_id = ?1 AND session_id = ?2 AND object_id = ?3
             )",
            params![project_id, session_id, object_id],
            |row| row.get(0),
        )?;
        if !session_exists {
            return Err(AppError::NotFound(
                "试玩会话不存在，或未关联当前对象".into(),
            ));
        }
        // Keep every new observation visible in the object-scoped session list.
        let observation_count: i64 = conn.query_row(
            "SELECT COUNT(*) FROM game_playtest_observations
             WHERE project_id = ?1 AND session_id = ?2 AND object_id = ?3",
            params![project_id, session_id, object_id],
            |row| row.get(0),
        )?;
        if observation_count >= MAX_PLAYTEST_OBSERVATIONS {
            return Err(AppError::Validation(format!(
                "当前试玩会话中此对象最多记录 {MAX_PLAYTEST_OBSERVATIONS} 条观察，请新建会话后继续记录"
            )));
        }
        if let Some(id) = evidence_asset_id.as_deref() {
            let exists: bool = conn.query_row(
                "SELECT EXISTS(SELECT 1 FROM game_assets
                 WHERE id = ?1 AND project_id = ?2)",
                params![id, project_id],
                |row| row.get(0),
            )?;
            if !exists {
                return Err(AppError::NotFound(format!(
                    "证据资源不存在或不属于当前项目: {id}"
                )));
            }
        }
        let observation_id = uuid::Uuid::new_v4().to_string();
        let now = now_iso();
        conn.execute(
            "INSERT INTO game_playtest_observations
             (id, project_id, session_id, object_id, description, expected, actual,
              category, impact_scope, evidence_asset_id, evidence_timecode, confidence,
              status, note, item_id, revision, created_at, updated_at)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12,
                     'open', '', NULL, 1, ?13, ?13)",
            params![
                observation_id,
                project_id,
                session_id,
                object_id,
                description,
                expected,
                actual,
                category,
                impact_scope,
                evidence_asset_id,
                evidence_timecode,
                confidence,
                now
            ],
        )?;
        load_playtest_observation(conn, &project_id, &observation_id)
    })
}

fn ensure_playtest_item(conn: &Connection, project_id: &str, item_id: &str) -> AppResult<()> {
    let status: Option<String> = conn
        .query_row(
            "SELECT status FROM workspace_items
             WHERE id = ?1 AND project_id = ?2",
            params![item_id, project_id],
            |row| row.get(0),
        )
        .optional()?;
    match status.as_deref() {
        None => Err(AppError::NotFound(format!(
            "事项不存在或不属于当前项目: {item_id}"
        ))),
        Some("archived") => Err(AppError::Validation(
            "事项已归档，不能作为观察处理动作".into(),
        )),
        Some(_) => Ok(()),
    }
}

fn playtest_transition_allowed(from: &str, to: &str) -> bool {
    matches!(
        (from, to),
        ("open", "triaged")
            | ("open", "dismissed")
            | ("triaged", "action_linked")
            | ("triaged", "resolved")
            | ("triaged", "dismissed")
            | ("action_linked", "resolved")
            | ("action_linked", "dismissed")
    )
}

pub fn game_content_playtest_observation_status_impl(
    db: &Db,
    input: GamePlaytestObservationStatusInput,
) -> AppResult<GamePlaytestObservation> {
    let project_id = input.project_id.trim().to_string();
    let observation_id = input.observation_id.trim().to_string();
    if project_id.is_empty() || observation_id.is_empty() {
        return Err(AppError::Validation("项目 ID 和观察 ID 不能为空".into()));
    }
    let target = clean_enum(&input.status, "观察状态", PLAYTEST_STATUSES)?;
    let expected_revision = input.expected_revision.ok_or_else(|| {
        AppError::Validation("缺少 expectedRevision，无法安全更新观察状态".into())
    })?;
    let note = clean_text(input.note, "处理说明", MAX_PLAYTEST_NOTE_CHARS, false)?;
    if matches!(target.as_str(), "resolved" | "dismissed") && note.is_empty() {
        return Err(AppError::Validation(match target.as_str() {
            "resolved" => "解决观察必须填写处理说明".into(),
            _ => "忽略观察必须填写理由".into(),
        }));
    }

    db.with_transaction(|conn| {
        ensure_game_project(conn, &project_id, true)?;
        let current: Option<(String, i64, Option<String>, String)> = conn
            .query_row(
                "SELECT status, revision, item_id, object_id
                 FROM game_playtest_observations
                 WHERE id = ?1 AND project_id = ?2",
                params![observation_id, project_id],
                |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?, row.get(3)?)),
            )
            .optional()?;
        let (current_status, current_revision, current_item_id, object_id) =
            current.ok_or_else(|| {
                AppError::NotFound(format!("试玩观察不存在: {observation_id}"))
            })?;
        ensure_object_linkable(conn, &project_id, &object_id)?;
        if current_revision != expected_revision {
            return Err(AppError::Conflict(format!(
                "观察已被修改（当前 revision {current_revision}，提交 {expected_revision}），请刷新后重试"
            )));
        }
        if !playtest_transition_allowed(&current_status, &target) {
            return Err(AppError::Validation(format!(
                "观察状态不能从 {current_status} 流转到 {target}"
            )));
        }

        let mut item_id = current_item_id;
        if target == "action_linked" {
            let some_item = optional_id(input.item_id)
                .ok_or_else(|| AppError::Validation("关联事项时必须选择事项".into()))?;
            ensure_playtest_item(conn, &project_id, &some_item)?;
            item_id = Some(some_item);
        } else if target == "dismissed" {
            // 忽略动作时解除事项关联，避免已忽略观察仍显示为有执行动作。
            item_id = None;
        }

        let now = now_iso();
        let changed = conn.execute(
            "UPDATE game_playtest_observations
             SET status = ?1, note = ?2, item_id = ?3, revision = revision + 1,
                 updated_at = ?4
             WHERE id = ?5 AND project_id = ?6 AND revision = ?7",
            params![
                target,
                note,
                item_id,
                now,
                observation_id,
                project_id,
                expected_revision
            ],
        )?;
        if changed == 0 {
            return Err(AppError::Conflict(
                "观察 revision 已变化，请刷新后重试".into(),
            ));
        }
        load_playtest_observation(conn, &project_id, &observation_id)
    })
}
