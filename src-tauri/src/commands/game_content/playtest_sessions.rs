//! 试玩会话创建及对象绑定。

use crate::agents::now_iso;
use crate::commands::game_workspace::ensure_game_project;
use crate::db::Db;
use crate::error::{AppError, AppResult};
use rusqlite::params;
use std::collections::HashSet;

use super::design_versions::design_version_by_id;
use super::object_queries::ensure_object_linkable;
use super::playtest_queries::load_playtest_session;
use super::playtest_types::{GamePlaytestSession, GamePlaytestSessionCreateInput};
use super::policy::{
    MAX_PLAYTEST_ENVIRONMENT_CHARS, MAX_PLAYTEST_GOAL_CHARS, MAX_PLAYTEST_NOTE_CHARS,
    MAX_PLAYTEST_OBJECTS, MAX_PLAYTEST_PARTICIPANTS_CHARS, MAX_PLAYTEST_TIME_CHARS,
    MAX_PLAYTEST_VERSION_CHARS, PLAYTEST_SOURCES,
};
use super::validation::{clean_enum, clean_text, optional_id};

pub fn game_content_playtest_session_create_impl(
    db: &Db,
    input: GamePlaytestSessionCreateInput,
) -> AppResult<GamePlaytestSession> {
    let project_id = input.project_id.trim().to_string();
    if project_id.is_empty() {
        return Err(AppError::Validation("项目 ID 不能为空".into()));
    }
    if input.object_links.is_empty() {
        return Err(AppError::Validation("试玩会话至少关联一个对象".into()));
    }
    if input.object_links.len() > MAX_PLAYTEST_OBJECTS {
        return Err(AppError::Validation(format!(
            "试玩会话最多关联 {MAX_PLAYTEST_OBJECTS} 个对象"
        )));
    }
    let build_id = optional_id(input.build_id);
    let external_version = clean_text(
        input.external_version,
        "外部版本",
        MAX_PLAYTEST_VERSION_CHARS,
        false,
    )?;
    let environment = clean_text(
        input.environment,
        "试玩环境",
        MAX_PLAYTEST_ENVIRONMENT_CHARS,
        false,
    )?;
    let goal = clean_text(input.goal, "试玩目标", MAX_PLAYTEST_GOAL_CHARS, false)?;
    let participants = clean_text(
        input.participants,
        "参与者",
        MAX_PLAYTEST_PARTICIPANTS_CHARS,
        false,
    )?;
    let played_at = clean_text(input.played_at, "试玩时间", MAX_PLAYTEST_TIME_CHARS, true)?;
    let source = clean_enum(
        input.source.as_deref().unwrap_or("manual"),
        "来源",
        PLAYTEST_SOURCES,
    )?;
    let notes = clean_text(input.notes, "会话备注", MAX_PLAYTEST_NOTE_CHARS, false)?;
    if build_id.is_none() && external_version.is_empty() {
        return Err(AppError::Validation(
            "试玩会话必须关联构建或填写外部版本".into(),
        ));
    }

    db.with_transaction(|conn| {
        ensure_game_project(conn, &project_id, true)?;
        if let Some(id) = build_id.as_deref() {
            let exists: bool = conn.query_row(
                "SELECT EXISTS(SELECT 1 FROM game_builds
                 WHERE id = ?1 AND project_id = ?2)",
                params![id, project_id],
                |row| row.get(0),
            )?;
            if !exists {
                return Err(AppError::NotFound(format!(
                    "构建不存在或不属于当前项目: {id}"
                )));
            }
        }
        let mut object_ids = HashSet::new();
        for link in &input.object_links {
            let object_id = link.object_id.trim().to_string();
            if object_id.is_empty() {
                return Err(AppError::Validation("关联对象 ID 不能为空".into()));
            }
            if !object_ids.insert(object_id.clone()) {
                return Err(AppError::Validation("同一对象在会话中重复关联".into()));
            }
            ensure_object_linkable(conn, &project_id, &object_id)?;
            if let Some(version_id) = link
                .design_version_id
                .as_deref()
                .map(str::trim)
                .filter(|value| !value.is_empty())
            {
                let version = design_version_by_id(conn, version_id)?
                    .ok_or_else(|| AppError::NotFound(format!("设计版本不存在: {version_id}")))?;
                if version.project_id != project_id || version.object_id != object_id {
                    return Err(AppError::Validation(format!(
                        "设计版本 {version_id} 不属于对象 {object_id}"
                    )));
                }
            }
        }

        let id = uuid::Uuid::new_v4().to_string();
        let now = now_iso();
        conn.execute(
            "INSERT INTO game_playtest_sessions
             (id, project_id, build_id, external_version, environment, goal,
              participants, played_at, source, notes, created_at, updated_at)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?11)",
            params![
                id,
                project_id,
                build_id,
                external_version,
                environment,
                goal,
                participants,
                played_at,
                source,
                notes,
                now
            ],
        )?;
        for link in &input.object_links {
            let object_id = link.object_id.trim();
            let version_id = link
                .design_version_id
                .as_deref()
                .map(str::trim)
                .filter(|value| !value.is_empty());
            conn.execute(
                "INSERT INTO game_playtest_session_objects
                 (project_id, session_id, object_id, design_version_id, created_at)
                 VALUES (?1, ?2, ?3, ?4, ?5)",
                params![project_id, id, object_id, version_id, now],
            )?;
        }
        load_playtest_session(conn, &project_id, &id, None)
    })
}
