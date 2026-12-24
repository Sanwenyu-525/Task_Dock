//! 第三批 I/K：桌面端阅读接力、每日写作目标与电脑字数记录。
//!
//! 手机端进度通过 `mobile_sync::novel_handoff_sync` 写入；本模块负责桌面命令、
//! 快照聚合以及写入后刷新 `novel_companion` 同步快照。所有写操作都不修改章节正文。

use std::sync::Arc;

use chrono::Datelike;
use rusqlite::{params, Connection, OptionalExtension};
use serde_json::{json, Map, Value};
use tauri::State;

use crate::commands::novel_mobile_companion::{ensure_novel_project, push_impl};
use crate::db::Db;
use crate::error::{AppError, AppResult};
use crate::mobile_sync::sync::{local_day, parse_time_ms};
use crate::util::time::now_ms;

const MAX_PARAGRAPH_INDEX: i64 = 1_000_000;
const MAX_DELTA_WORDS: i64 = 200_000;
const MIN_DAILY_TARGET: i64 = 300;
const MAX_DAILY_TARGET: i64 = 10_000;

struct HandoffData {
    computer: Option<Value>,
    phone: Option<Value>,
    chapters: Vec<Value>,
    synced_at: Option<i64>,
}

fn chapter_list(conn: &Connection, project_id: &str) -> AppResult<Vec<(String, String)>> {
    let mut stmt = conn.prepare(
        "SELECT id, title
           FROM novel_chapters
          WHERE project_id = ?1
          ORDER BY sort_order ASC, created_at ASC, id ASC",
    )?;
    let rows = stmt.query_map(params![project_id], |row| {
        Ok((row.get::<_, String>(0)?, row.get::<_, String>(1)?))
    })?;
    let mut out = Vec::new();
    for row in rows {
        out.push(row?);
    }
    Ok(out)
}

fn chapter_json(chapters: &[(String, String)]) -> Vec<Value> {
    chapters
        .iter()
        .map(|(id, title)| json!({ "id": id, "title": title }))
        .collect()
}

fn computer_progress(
    conn: &Connection,
    project_id: &str,
) -> AppResult<Option<Value>> {
    let row = conn
        .query_row(
            "SELECT h.chapter_id, COALESCE(c.title, ''), h.paragraph_index,
                    h.mode, h.percent, h.updated_at
               FROM novel_handoff_progress h
               LEFT JOIN novel_chapters c
                 ON c.id = h.chapter_id AND c.project_id = h.project_id
              WHERE h.project_id = ?1",
            params![project_id],
            |row| {
                Ok((
                    row.get::<_, String>(0)?,
                    row.get::<_, String>(1)?,
                    row.get::<_, i64>(2)?,
                    row.get::<_, String>(3)?,
                    row.get::<_, i64>(4)?,
                    row.get::<_, String>(5)?,
                ))
            },
        )
        .optional()?;

    Ok(row.map(
        |(chapter_id, chapter_title, paragraph_index, mode, percent, updated_at)| {
            json!({
                "chapterId": chapter_id,
                "chapterTitle": chapter_title,
                "paragraphIndex": paragraph_index,
                "mode": mode,
                "percent": percent,
                "updatedAt": parse_time_ms(&updated_at).unwrap_or(0),
            })
        },
    ))
}

fn phone_progress(conn: &Connection, project_id: &str) -> AppResult<Option<Value>> {
    let row = conn
        .query_row(
            "SELECT chapter_id, chapter_title, paragraph_index, mode, percent, updated_at
               FROM novel_mobile_progress
              WHERE project_id = ?1",
            params![project_id],
            |row| {
                Ok((
                    row.get::<_, String>(0)?,
                    row.get::<_, String>(1)?,
                    row.get::<_, i64>(2)?,
                    row.get::<_, String>(3)?,
                    row.get::<_, i64>(4)?,
                    row.get::<_, String>(5)?,
                ))
            },
        )
        .optional()?;

    Ok(row.map(
        |(chapter_id, chapter_title, paragraph_index, mode, percent, updated_at)| {
            json!({
                "chapterId": chapter_id,
                "chapterTitle": chapter_title,
                "paragraphIndex": paragraph_index,
                "mode": mode,
                "percent": percent,
                "updatedAt": parse_time_ms(&updated_at).unwrap_or(0),
            })
        },
    ))
}

fn snapshot_updated_at(conn: &Connection, project_id: &str) -> AppResult<Option<i64>> {
    let updated_at = conn
        .query_row(
            "SELECT updated_at
               FROM novel_mobile_snapshots
              WHERE project_id = ?1",
            params![project_id],
            |row| row.get::<_, String>(0),
        )
        .optional()?;
    Ok(updated_at.and_then(|raw| parse_time_ms(&raw)))
}

fn load_handoff_data(conn: &Connection, project_id: &str) -> AppResult<HandoffData> {
    let chapters = chapter_list(conn, project_id)?;
    Ok(HandoffData {
        computer: computer_progress(conn, project_id)?,
        phone: phone_progress(conn, project_id)?,
        chapters: chapter_json(&chapters),
        synced_at: snapshot_updated_at(conn, project_id)?,
    })
}

/// `novel_companion` 顶层 `handoff` 字段；只包含契约规定的三个键。
pub(crate) fn handoff_snapshot(conn: &Connection, project_id: &str) -> AppResult<Value> {
    let data = load_handoff_data(conn, project_id)?;
    Ok(json!({
        "computer": data.computer,
        "phone": data.phone,
        "chapters": data.chapters,
    }))
}

fn chapter_exists(data: &HandoffData) -> bool {
    let Some(chapter_id) = data
        .computer
        .as_ref()
        .and_then(|computer| computer["chapterId"].as_str())
    else {
        return false;
    };
    if chapter_id.is_empty() {
        return false;
    }
    data.chapters
        .iter()
        .any(|chapter| chapter["id"].as_str() == Some(chapter_id))
}

pub(crate) fn handoff_state(conn: &Connection, project_id: &str) -> AppResult<Value> {
    let data = load_handoff_data(conn, project_id)?;
    Ok(json!({
        "projectId": project_id,
        "computer": data.computer,
        "phone": data.phone,
        "chapterExists": chapter_exists(&data),
        "chapters": data.chapters,
        "syncedAt": data.synced_at,
    }))
}

fn parse_rest_days(raw: &str) -> Vec<i64> {
    let mut days = serde_json::from_str::<Vec<i64>>(raw).unwrap_or_default();
    days.retain(|day| (0..=6).contains(day));
    days.sort_unstable();
    days.dedup();
    days
}

fn writing_words(
    conn: &Connection,
    project_id: &str,
    day: &str,
    source: &str,
) -> AppResult<i64> {
    let words = conn
        .query_row(
            "SELECT COALESCE(SUM(words), 0)
               FROM novel_daily_writing
              WHERE project_id = ?1 AND day = ?2 AND source = ?3",
            params![project_id, day, source],
            |row| row.get::<_, i64>(0),
        )
        .optional()?
        .unwrap_or(0);
    Ok(words.max(0))
}

struct GoalData {
    target: Option<i64>,
    rest_days: Vec<i64>,
    updated_at: Option<i64>,
    computer_words: i64,
    phone_words: i64,
}

fn load_goal_data(conn: &Connection, project_id: &str) -> AppResult<GoalData> {
    let day = local_day();
    let row = conn
        .query_row(
            "SELECT daily_target, rest_days, updated_at
               FROM novel_daily_goals
              WHERE project_id = ?1",
            params![project_id],
            |row| {
                Ok((
                    row.get::<_, Option<i64>>(0)?,
                    row.get::<_, String>(1)?,
                    row.get::<_, String>(2)?,
                ))
            },
        )
        .optional()?;

    let (target, rest_days, updated_at) = match row {
        Some((target, rest_raw, updated_raw)) => (
            target,
            parse_rest_days(&rest_raw),
            parse_time_ms(&updated_raw),
        ),
        None => (None, Vec::new(), None),
    };

    let computer_words = writing_words(conn, project_id, &day, "computer")?;
    let phone_words = writing_words(conn, project_id, &day, "phone")?;

    Ok(GoalData {
        target,
        rest_days,
        updated_at,
        computer_words,
        phone_words,
    })
}

fn goal_json(data: &GoalData, day: &str) -> Value {
    let total = data.computer_words + data.phone_words;
    let is_rest_day = data
        .rest_days
        .contains(&(chrono::Local::now().date_naive().weekday().num_days_from_sunday() as i64));
    let achieved = data.target.is_some_and(|target| total >= target);
    let remaining = data
        .target
        .map(|target| (target - total).max(0));

    json!({
        "date": day,
        "target": data.target,
        "restDays": data.rest_days,
        "isRestDay": is_rest_day,
        "todayWords": {
            "computer": data.computer_words,
            "phone": data.phone_words,
            "total": total,
        },
        "achieved": achieved,
        "remaining": remaining,
        "updatedAt": data.updated_at,
    })
}

/// `novel_companion` 顶层 `dailyGoal` 字段；不含 `projectId` / `remaining`。
pub(crate) fn daily_goal_snapshot(
    conn: &Connection,
    project_id: &str,
) -> AppResult<Value> {
    let day = local_day();
    let data = load_goal_data(conn, project_id)?;
    let mut goal = goal_json(&data, &day);
    if let Some(object) = goal.as_object_mut() {
        object.remove("remaining");
    }
    Ok(goal)
}

pub(crate) fn daily_goal_state(conn: &Connection, project_id: &str) -> AppResult<Value> {
    let day = local_day();
    let data = load_goal_data(conn, project_id)?;
    let goal = goal_json(&data, &day);
    let Some(mut object) = goal.as_object().cloned() else {
        return Ok(goal);
    };

    let remaining = object.remove("remaining").unwrap_or(Value::Null);
    let mut ordered = Map::new();
    ordered.insert("projectId".to_string(), json!(project_id));
    for (key, value) in object {
        ordered.insert(key, value);
    }
    ordered.insert("remaining".to_string(), remaining);
    Ok(Value::Object(ordered))
}

pub fn handoff_get_impl(db: &Db, project_id: &str) -> AppResult<Value> {
    let project_id = project_id.trim();
    if project_id.is_empty() {
        return Err(AppError::Validation("projectId 不能为空".into()));
    }
    db.with_read(|conn| {
        ensure_novel_project(conn, project_id)?;
        handoff_state(conn, project_id)
    })
}

pub fn handoff_save_computer_impl(
    db: &Db,
    project_id: &str,
    chapter_id: &str,
    paragraph_index: i64,
    mode: &str,
    percent: i64,
) -> AppResult<Value> {
    let project_id = project_id.trim();
    let chapter_id = chapter_id.trim();
    let mode = mode.trim();
    if project_id.is_empty() {
        return Err(AppError::Validation("projectId 不能为空".into()));
    }
    if chapter_id.is_empty() {
        return Err(AppError::Validation("chapterId 不能为空".into()));
    }
    if !(0..=MAX_PARAGRAPH_INDEX).contains(&paragraph_index) {
        return Err(AppError::Validation(
            "paragraphIndex 必须在 0 到 1000000 之间".into(),
        ));
    }
    if mode != "read" && mode != "edit" {
        return Err(AppError::Validation("mode 只能是 read 或 edit".into()));
    }
    if !(0..=100).contains(&percent) {
        return Err(AppError::Validation("percent 必须在 0 到 100 之间".into()));
    }

    db.with_transaction(|conn| {
        ensure_novel_project(conn, project_id)?;
        let chapter_exists = conn
            .query_row(
                "SELECT 1
                   FROM novel_chapters
                  WHERE id = ?1 AND project_id = ?2",
                params![chapter_id, project_id],
                |_| Ok(()),
            )
            .optional()?
            .is_some();
        if !chapter_exists {
            return Err(AppError::NotFound("章节不存在或不属于当前项目".into()));
        }

        let updated_at = now_ms().to_string();
        conn.execute(
            "INSERT INTO novel_handoff_progress
               (project_id, chapter_id, paragraph_index, mode, percent, updated_at)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6)
             ON CONFLICT(project_id) DO UPDATE SET
               chapter_id = excluded.chapter_id,
               paragraph_index = excluded.paragraph_index,
               mode = excluded.mode,
               percent = excluded.percent,
               updated_at = excluded.updated_at",
            params![
                project_id,
                chapter_id,
                paragraph_index,
                mode,
                percent,
                updated_at
            ],
        )?;
        Ok(())
    })?;

    // 写入快照并更新 novel_companion 变更日志；不触碰章节正文。
    push_impl(db, project_id)?;
    handoff_get_impl(db, project_id)
}

pub fn daily_goal_get_impl(db: &Db, project_id: &str) -> AppResult<Value> {
    let project_id = project_id.trim();
    if project_id.is_empty() {
        return Err(AppError::Validation("projectId 不能为空".into()));
    }
    db.with_read(|conn| {
        ensure_novel_project(conn, project_id)?;
        daily_goal_state(conn, project_id)
    })
}

pub fn daily_goal_set_impl(
    db: &Db,
    project_id: &str,
    daily_target: Option<i64>,
    rest_days: Vec<i64>,
) -> AppResult<Value> {
    let project_id = project_id.trim();
    if project_id.is_empty() {
        return Err(AppError::Validation("projectId 不能为空".into()));
    }
    if let Some(target) = daily_target {
        if !(MIN_DAILY_TARGET..=MAX_DAILY_TARGET).contains(&target) {
            return Err(AppError::Validation(format!(
                "dailyTarget 必须在 {MIN_DAILY_TARGET} 到 {MAX_DAILY_TARGET} 之间"
            )));
        }
    }
    for day in &rest_days {
        if !(0..=6).contains(day) {
            return Err(AppError::Validation(
                "restDays 只能包含 0 到 6 的星期值".into(),
            ));
        }
    }

    let mut rest_days = rest_days;
    rest_days.sort_unstable();
    rest_days.dedup();
    let rest_days_json = serde_json::to_string(&rest_days)
        .unwrap_or_else(|_| "[]".to_string());

    db.with_transaction(|conn| {
        ensure_novel_project(conn, project_id)?;
        let updated_at = now_ms().to_string();
        conn.execute(
            "INSERT INTO novel_daily_goals
               (project_id, daily_target, rest_days, updated_at)
             VALUES (?1, ?2, ?3, ?4)
             ON CONFLICT(project_id) DO UPDATE SET
               daily_target = excluded.daily_target,
               rest_days = excluded.rest_days,
               updated_at = excluded.updated_at",
            params![project_id, daily_target, rest_days_json, updated_at],
        )?;
        Ok(())
    })?;

    push_impl(db, project_id)?;
    daily_goal_get_impl(db, project_id)
}

pub fn daily_goal_record_desktop_impl(
    db: &Db,
    project_id: &str,
    delta_words: i64,
) -> AppResult<Value> {
    let project_id = project_id.trim();
    if project_id.is_empty() {
        return Err(AppError::Validation("projectId 不能为空".into()));
    }
    if delta_words <= 0 {
        // 非正增量不写库、不触发快照推送，直接返回当前状态。
        return daily_goal_get_impl(db, project_id);
    }
    if delta_words > MAX_DELTA_WORDS {
        return Err(AppError::Validation(format!(
            "deltaWords 不能超过 {MAX_DELTA_WORDS}"
        )));
    }

    let day = local_day();
    db.with_transaction(|conn| {
        ensure_novel_project(conn, project_id)?;
        let updated_at = now_ms().to_string();
        conn.execute(
            "INSERT INTO novel_daily_writing
               (project_id, day, source, words, updated_at)
             VALUES (?1, ?2, 'computer', ?3, ?4)
             ON CONFLICT(project_id, day, source) DO UPDATE SET
               words = novel_daily_writing.words + excluded.words,
               updated_at = excluded.updated_at",
            params![project_id, day, delta_words, updated_at],
        )?;
        Ok(())
    })?;

    push_impl(db, project_id)?;
    daily_goal_get_impl(db, project_id)
}

#[tauri::command]
pub fn novel_handoff_get(
    db: State<'_, Arc<Db>>,
    project_id: String,
) -> AppResult<Value> {
    handoff_get_impl(&db, &project_id)
}

#[tauri::command]
pub fn novel_handoff_save_computer(
    db: State<'_, Arc<Db>>,
    project_id: String,
    chapter_id: String,
    paragraph_index: i64,
    mode: String,
    percent: i64,
) -> AppResult<Value> {
    handoff_save_computer_impl(
        &db,
        &project_id,
        &chapter_id,
        paragraph_index,
        &mode,
        percent,
    )
}

#[tauri::command]
pub fn novel_daily_goal_get(
    db: State<'_, Arc<Db>>,
    project_id: String,
) -> AppResult<Value> {
    daily_goal_get_impl(&db, &project_id)
}

#[tauri::command]
pub fn novel_daily_goal_set(
    db: State<'_, Arc<Db>>,
    project_id: String,
    daily_target: Option<i64>,
    rest_days: Vec<i64>,
) -> AppResult<Value> {
    daily_goal_set_impl(&db, &project_id, daily_target, rest_days)
}

#[tauri::command]
pub fn novel_daily_goal_record_desktop(
    db: State<'_, Arc<Db>>,
    project_id: String,
    delta_words: i64,
) -> AppResult<Value> {
    daily_goal_record_desktop_impl(&db, &project_id, delta_words)
}
