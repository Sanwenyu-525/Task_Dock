//! 第三批 I/K：桌面端阅读接力、每日写作目标与电脑字数记录。
//!
//! 手机端进度通过 `mobile_sync::novel_handoff_sync` 写入；本模块负责桌面命令、
//! 快照聚合以及写入后刷新 `novel_companion` 同步快照。所有写操作都不修改章节正文。

use std::sync::Arc;

use chrono::{Datelike, NaiveDate};
use rusqlite::{params, Connection, OptionalExtension};
use serde_json::{json, Map, Value};
use tauri::State;

use crate::commands::novel_mobile_companion::{ensure_novel_project, push_snapshot_in_conn};
use crate::commands::project_workspace::ensure_novel_project as ensure_novel_project_state;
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
           FROM novel_active_chapters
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

fn load_goal_data(conn: &Connection, project_id: &str, day: &str) -> AppResult<GoalData> {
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

    let computer_words = writing_words(conn, project_id, day, "computer")?;
    let phone_words = writing_words(conn, project_id, day, "phone")?;

    Ok(GoalData {
        target,
        rest_days,
        updated_at,
        computer_words,
        phone_words,
    })
}

// Capture the desktop calendar day once per read. Query keys, weekday and the
// published date must refer to the same day even if the clock crosses midnight.
fn daily_goal_on(conn: &Connection, project_id: &str, date: NaiveDate) -> AppResult<Value> {
    let day = date.format("%Y-%m-%d").to_string();
    let data = load_goal_data(conn, project_id, &day)?;
    let total = data.computer_words + data.phone_words;
    let is_rest_day = data
        .rest_days
        .contains(&(date.weekday().num_days_from_sunday() as i64));
    let achieved = data.target.is_some_and(|target| total >= target);
    let remaining = data
        .target
        .map(|target| (target - total).max(0));

    Ok(json!({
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
    }))
}

/// `novel_companion` 顶层 `dailyGoal` 字段；不含 `projectId` / `remaining`。
pub(crate) fn daily_goal_snapshot(
    conn: &Connection,
    project_id: &str,
) -> AppResult<Value> {
    let mut goal = daily_goal_on(conn, project_id, chrono::Local::now().date_naive())?;
    if let Some(object) = goal.as_object_mut() {
        object.remove("remaining");
    }
    Ok(goal)
}

pub(crate) fn daily_goal_state(conn: &Connection, project_id: &str) -> AppResult<Value> {
    let goal = daily_goal_on(conn, project_id, chrono::Local::now().date_naive())?;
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

/// The desktop manuscript save owns this increment and the chapter write in one
/// transaction. Do not publish a full companion snapshot from this path.
pub(crate) fn record_desktop_daily_delta_in_conn(
    conn: &Connection,
    project_id: &str,
    delta_words: i64,
) -> AppResult<()> {
    if delta_words <= 0 {
        return Ok(());
    }
    ensure_novel_project_state(conn, project_id, true)?;
    conn.execute(
        "INSERT INTO novel_daily_writing
           (project_id, day, source, words, updated_at)
         VALUES (?1, ?2, 'computer', ?3, ?4)
         ON CONFLICT(project_id, day, source) DO UPDATE SET
           words = novel_daily_writing.words + excluded.words,
           updated_at = excluded.updated_at",
        params![project_id, local_day(), delta_words, now_ms().to_string()],
    )?;
    Ok(())
}

/// Read-only publication evidence. A matching snapshot is available for pull,
/// not proof that any phone has received it. Absolute comparison survives a
/// failed handoff publication, project navigation and process restart.
pub(crate) fn daily_goal_with_publication(conn: &Connection, project_id: &str) -> AppResult<Value> {
    let mut state = daily_goal_state(conn, project_id)?;
    let mut expected = state.clone();
    if let Some(object) = expected.as_object_mut() {
        object.remove("projectId");
        object.remove("remaining");
    }
    let snapshot = conn.query_row(
        "SELECT payload FROM novel_mobile_snapshots WHERE project_id=?1",
        [project_id], |row| row.get::<_, String>(0),
    ).optional()?;
    let publication = match snapshot {
        None => "pending",
        Some(raw) => match serde_json::from_str::<Value>(&raw) {
            Ok(payload) if payload["version"].as_i64() == Some(1)
                && payload["projectId"].as_str() == Some(project_id)
                && raw.encode_utf16().count() <= 2_000_000 => {
                if payload["dailyGoal"] == expected && payload["settings"]["dailyGoal"] == expected {
                    let logged: bool = conn.query_row(
                        "SELECT COALESCE((SELECT deleted=0 FROM sync_changes
                          WHERE entity='novel_companion' AND id=?1 ORDER BY seq DESC LIMIT 1),0)",
                        [project_id], |row| row.get(0),
                    )?;
                    if logged { "published" } else { "pending" }
                } else { "pending" }
            }
            _ => "unavailable",
        },
    };
    state["snapshotPublication"] = json!(publication);
    Ok(state)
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
                   FROM novel_active_chapters c
                   JOIN workspace_projects p ON p.id = c.project_id
                  WHERE c.id = ?1 AND c.project_id = ?2 AND p.status = 'active'",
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
        // 位置、快照和变更日志同一事务；失败不能留下只在电脑生效的新位置。
        push_snapshot_in_conn(conn, project_id)?;
        handoff_state(conn, project_id)
    })
}

pub fn daily_goal_get_impl(db: &Db, project_id: &str) -> AppResult<Value> {
    let project_id = project_id.trim();
    if project_id.is_empty() {
        return Err(AppError::Validation("projectId 不能为空".into()));
    }
    db.with_read(|conn| {
        ensure_novel_project(conn, project_id)?;
        daily_goal_with_publication(conn, project_id)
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
        ensure_novel_project_state(conn, project_id, true)?;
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
        // 目标设置与设备同步快照一并提交，返回同一事务内的状态。
        push_snapshot_in_conn(conn, project_id)?;
        daily_goal_with_publication(conn, project_id)
    })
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

    db.with_transaction(|conn| {
        record_desktop_daily_delta_in_conn(conn, project_id, delta_words)?;
        // The additive word delta and its publication must commit together.
        // A reported failure must not consume the delta before a retry.
        push_snapshot_in_conn(conn, project_id)?;
        daily_goal_with_publication(conn, project_id)
    })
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


#[cfg(test)]
mod daily_atomic_tests {
    use super::*;

    #[test]
    fn desktop_word_delta_rolls_back_with_failed_snapshot_and_can_retry_once() {
        let db = Db::open_in_memory().unwrap();
        let project = crate::commands::project_workspace::workspace_project_save_impl(
            &db,None,"synthetic daily goal".into(),"novel".into(),None,None,None
        ).unwrap().id;
        let first = daily_goal_record_desktop_impl(&db,&project,100).unwrap();
        assert_eq!(first["todayWords"]["computer"],100);
        let stored = |db: &Db| db.with_read(|conn| {
            let payload: String = conn.query_row(
                "SELECT payload FROM novel_mobile_snapshots WHERE project_id=?1",
                [&project],|r| r.get(0)
            )?;
            let changes: i64 = conn.query_row(
                "SELECT COUNT(*) FROM sync_changes WHERE entity='novel_companion' AND id=?1",
                [&project],|r| r.get(0)
            )?;
            Ok((payload,changes))
        }).unwrap();
        let before = stored(&db);

        // Inject failure after the snapshot payload update, at the sync log.
        // This exercises the real production write path and transaction.
        db.with_conn(|conn| {
            conn.execute_batch("CREATE TRIGGER fail_companion_log BEFORE INSERT ON sync_changes
                WHEN NEW.entity='novel_companion'
                BEGIN SELECT RAISE(ABORT,'synthetic companion log failure'); END;")?;
            Ok(())
        }).unwrap();
        assert!(daily_goal_record_desktop_impl(&db,&project,37).is_err());
        assert_eq!(daily_goal_get_impl(&db,&project).unwrap()["todayWords"]["computer"],100);
        assert_eq!(stored(&db),before);
        db.with_conn(|conn| {
            conn.execute_batch("DROP TRIGGER fail_companion_log")?;
            Ok(())
        }).unwrap();
        let retried = daily_goal_record_desktop_impl(&db,&project,37).unwrap();
        assert_eq!(retried["todayWords"]["computer"],137);
        let (payload,changes) = stored(&db);
        assert_eq!(changes,before.1+1);
        assert_eq!(serde_json::from_str::<Value>(&payload).unwrap()["dailyGoal"]["todayWords"]["computer"],137);
    }

    fn new_project_chapter(db: &Db) -> (String, String) {
        use crate::commands::project_workspace as workspace;
        let project = workspace::workspace_project_save_impl(
            db, None, "synthetic handoff atomic".into(), "novel".into(), None, None, None,
        ).unwrap().id;
        let chapter = workspace::novel_chapter_save_impl(
            db, None, project.clone(), None, "synthetic chapter".into(), None,
        ).unwrap().id;
        (project, chapter)
    }

    #[test]
    fn one_calendar_day_controls_counts_label_and_rest_day_across_midnight() {
        let db = Db::open_in_memory().unwrap();
        let (project, _) = new_project_chapter(&db);
        db.with_transaction(|conn| {
            conn.execute(
                "INSERT INTO novel_daily_goals(project_id,daily_target,rest_days,updated_at)
                 VALUES(?1,300,'[0]','1')", [&project],
            )?;
            for (day, source, words) in [
                ("2000-01-01", "computer", 250), ("2000-01-01", "phone", 60),
                ("2000-01-02", "computer", 10), ("2000-01-02", "phone", 5),
            ] {
                conn.execute(
                    "INSERT INTO novel_daily_writing(project_id,day,source,words,updated_at)
                     VALUES(?1,?2,?3,?4,'1')", params![project,day,source,words],
                )?;
            }
            let saturday = NaiveDate::from_ymd_opt(2000, 1, 1).unwrap();
            let sunday = saturday.succ_opt().unwrap();
            let a = daily_goal_on(conn, &project, saturday)?;
            let b = daily_goal_on(conn, &project, sunday)?;
            assert_eq!(a["date"], "2000-01-01");
            assert_eq!(a["todayWords"], json!({"computer":250,"phone":60,"total":310}));
            assert_eq!(a["isRestDay"], false);
            assert_eq!(a["achieved"], true);
            assert_eq!(a["remaining"], 0);
            assert_eq!(b["date"], "2000-01-02");
            assert_eq!(b["todayWords"], json!({"computer":10,"phone":5,"total":15}));
            assert_eq!(b["isRestDay"], true);
            assert_eq!(b["achieved"], false);
            assert_eq!(b["remaining"], 285);
            Ok(())
        }).unwrap();
    }

    fn stored_companion(db: &Db, project: &str) -> (String, i64, String, i64) {
        db.with_read(|conn| {
            let (payload, generated_at, updated_at) = conn.query_row(
                "SELECT payload,generated_at,updated_at FROM novel_mobile_snapshots WHERE project_id=?1",
                [project], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)),
            )?;
            let count = conn.query_row(
                "SELECT COUNT(*) FROM sync_changes WHERE entity='novel_companion' AND id=?1",
                [project], |r| r.get(0),
            )?;
            Ok((payload, generated_at, updated_at, count))
        }).unwrap()
    }

    fn fail_snapshot_log(db: &Db) {
        db.with_conn(|conn| {
            conn.execute_batch("CREATE TRIGGER fail_companion_log BEFORE INSERT ON sync_changes
                WHEN NEW.entity='novel_companion'
                BEGIN SELECT RAISE(ABORT,'synthetic companion log failure'); END;")?;
            Ok(())
        }).unwrap();
    }

    fn allow_snapshot_log(db: &Db) {
        db.with_conn(|conn| {
            conn.execute_batch("DROP TRIGGER fail_companion_log")?;
            Ok(())
        }).unwrap();
    }

    #[test]
    fn handoff_position_and_snapshot_roll_back_on_publication_failure_then_retry_once() {
        let db = Db::open_in_memory().unwrap();
        let (project, chapter) = new_project_chapter(&db);
        let before = handoff_save_computer_impl(&db, &project, &chapter, 3, "read", 20).unwrap();
        assert_eq!(before["computer"]["paragraphIndex"], 3);
        let stored = stored_companion(&db, &project);

        fail_snapshot_log(&db);
        assert!(handoff_save_computer_impl(&db, &project, &chapter, 11, "edit", 65).is_err());
        assert_eq!(handoff_get_impl(&db, &project).unwrap(), before);
        assert_eq!(stored_companion(&db, &project), stored);

        allow_snapshot_log(&db);
        let after = handoff_save_computer_impl(&db, &project, &chapter, 11, "edit", 65).unwrap();
        assert_eq!(after["computer"]["chapterId"], chapter);
        assert_eq!(after["computer"]["paragraphIndex"], 11);
        assert_eq!(after["computer"]["mode"], "edit");
        assert_eq!(after["computer"]["percent"], 65);
        let (payload, _, _, count) = stored_companion(&db, &project);
        assert_eq!(count, stored.3 + 1);
        assert_eq!(serde_json::from_str::<Value>(&payload).unwrap()["handoff"]["computer"], after["computer"]);
    }

    #[test]
    fn daily_target_and_snapshot_roll_back_on_publication_failure_then_retry_once() {
        let db = Db::open_in_memory().unwrap();
        let (project, _) = new_project_chapter(&db);
        let before = daily_goal_set_impl(&db, &project, Some(500), vec![0,6]).unwrap();
        let stored = stored_companion(&db, &project);
        assert_eq!(before["target"], 500);
        assert_eq!(before["restDays"], json!([0,6]));

        fail_snapshot_log(&db);
        assert!(daily_goal_set_impl(&db, &project, Some(1200), vec![3,2,3]).is_err());
        assert_eq!(daily_goal_get_impl(&db, &project).unwrap(), before);
        assert_eq!(stored_companion(&db, &project), stored);

        allow_snapshot_log(&db);
        let after = daily_goal_set_impl(&db, &project, Some(1200), vec![3,2,3]).unwrap();
        assert_eq!(after["target"], 1200);
        assert_eq!(after["restDays"], json!([2,3]));
        let (payload, _, _, count) = stored_companion(&db, &project);
        let payload: Value = serde_json::from_str(&payload).unwrap();
        assert_eq!(payload["dailyGoal"]["target"], 1200);
        assert_eq!(payload["dailyGoal"]["restDays"], json!([2,3]));
        assert_eq!(count, stored.3 + 1);
    }

    #[test]
    fn archived_novel_retains_existing_handoff_and_goal_but_rejects_all_positive_writes() {
        let db = Db::open_in_memory().unwrap();
        let (project, chapter) = new_project_chapter(&db);
        daily_goal_set_impl(&db, &project, Some(600), vec![6]).unwrap();
        let goal_before = daily_goal_record_desktop_impl(&db, &project, 100).unwrap();
        let handoff_before = handoff_save_computer_impl(&db, &project, &chapter, 5, "read", 35).unwrap();
        let (other, other_chapter) = new_project_chapter(&db);
        handoff_save_computer_impl(&db, &other, &other_chapter, 1, "read", 10).unwrap();
        let before = stored_companion(&db, &project);
        let other_before = stored_companion(&db, &other);
        db.with_transaction(|conn| {
            conn.execute("UPDATE workspace_projects SET status='archived' WHERE id=?1", [&project])?;
            Ok(())
        }).unwrap();

        assert!(handoff_save_computer_impl(&db, &project, &chapter, 15, "edit", 90).is_err());
        assert!(daily_goal_set_impl(&db, &project, None, vec![]).is_err());
        assert!(daily_goal_record_desktop_impl(&db, &project, 37).is_err());
        // Legacy non-positive increments still act as read-only status queries.
        assert_eq!(daily_goal_record_desktop_impl(&db, &project, 0).unwrap(), goal_before);
        assert_eq!(daily_goal_record_desktop_impl(&db, &project, -10).unwrap(), goal_before);
        assert_eq!(daily_goal_get_impl(&db, &project).unwrap(), goal_before);
        let archived_handoff = handoff_get_impl(&db, &project).unwrap();
        assert_eq!(archived_handoff["computer"], handoff_before["computer"]);
        assert_eq!(archived_handoff["phone"], handoff_before["phone"]);
        assert_eq!(archived_handoff["syncedAt"], handoff_before["syncedAt"]);
        assert_eq!(stored_companion(&db, &project), before);
        assert_eq!(stored_companion(&db, &other), other_before);
    }

}
