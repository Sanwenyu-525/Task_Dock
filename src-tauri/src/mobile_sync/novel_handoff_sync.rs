//! 第三批 I/K：手机阅读进度与每日写作字数的 push 接收。
//!
//! 边界：
//! - `novel_progress` 是手机到桌面的特殊写操作，只走 push；不进入 pull 实体白名单，
//!   也不写 `sync_changes`，手机通过 `novel_companion` 快照获取合并后的状态。
//! - 同一项目的阅读进度只保留更新时间不旧于当前行的上报；今日字数按
//!   `(project, day, source='phone')` 取最大值，重复上报不累加。
//! - 幂等由 `sync_ops` 保证；同一 `op_id` 重放时 `apply_push` 会直接 ack。

use super::*;

/// v173：阅读接力进度、手机进度与每日写作目标/字数。
pub const MIGRATION_173: (i64, &str) = (
    173,
    r#"
CREATE TABLE IF NOT EXISTS novel_handoff_progress (
  project_id TEXT PRIMARY KEY NOT NULL,
  chapter_id TEXT NOT NULL,
  paragraph_index INTEGER NOT NULL DEFAULT 0,
  mode TEXT NOT NULL DEFAULT 'read',
  percent INTEGER NOT NULL DEFAULT 0,
  updated_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS novel_mobile_progress (
  project_id TEXT PRIMARY KEY NOT NULL,
  chapter_id TEXT NOT NULL DEFAULT '',
  chapter_title TEXT NOT NULL DEFAULT '',
  paragraph_index INTEGER NOT NULL DEFAULT 0,
  mode TEXT NOT NULL DEFAULT 'read',
  percent INTEGER NOT NULL DEFAULT 0,
  day TEXT NOT NULL DEFAULT '',
  today_words INTEGER NOT NULL DEFAULT 0,
  updated_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS novel_daily_goals (
  project_id TEXT PRIMARY KEY NOT NULL,
  daily_target INTEGER,
  rest_days TEXT NOT NULL DEFAULT '[]',
  updated_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS novel_daily_writing (
  project_id TEXT NOT NULL,
  day TEXT NOT NULL,
  source TEXT NOT NULL,
  words INTEGER NOT NULL DEFAULT 0,
  updated_at TEXT NOT NULL,
  PRIMARY KEY (project_id, day, source)
);
"#,
);

/// 桌面本地自然日（`YYYY-MM-DD`）。
pub(crate) fn local_day() -> String {
    chrono::Local::now()
        .date_naive()
        .format("%Y-%m-%d")
        .to_string()
}

/// 新表的 `updated_at` 允许存 Unix 毫秒字符串或 RFC3339；统一转 epoch ms。
pub(crate) fn parse_time_ms(raw: &str) -> Option<i64> {
    raw.trim()
        .parse::<i64>()
        .ok()
        .or_else(|| iso_to_ms(raw))
}

fn valid_day(day: &str) -> bool {
    if day.is_empty() {
        return true;
    }
    if day.len() != 10 || !day.is_ascii() {
        return false;
    }
    let bytes = day.as_bytes();
    if bytes[4] != b'-' || bytes[7] != b'-' {
        return false;
    }
    chrono::NaiveDate::parse_from_str(day, "%Y-%m-%d").is_ok()
}

fn project_is_novel(conn: &Connection, project_id: &str) -> AppResult<bool> {
    let kind = conn
        .query_row(
            "SELECT kind FROM workspace_projects WHERE id = ?1",
            params![project_id],
            |row| row.get::<_, String>(0),
        )
        .optional()?;
    Ok(kind.as_deref() == Some("novel"))
}

fn required_string<'a>(op: &'a SyncOp, key: &str) -> Result<&'a str, String> {
    match op.patch.get(key) {
        Some(Value::String(value)) => Ok(value.as_str()),
        _ => Err(format!("missing_or_invalid_{key}")),
    }
}

fn required_i64(op: &SyncOp, key: &str) -> Result<i64, String> {
    match op.patch.get(key) {
        Some(Value::Number(number)) => number
            .as_i64()
            .ok_or_else(|| format!("invalid_{key}")),
        _ => Err(format!("missing_or_invalid_{key}")),
    }
}

/// 接收手机阅读进度；非法字段返回 `invalid_patch` 冲突且不写库、不 ack。
pub(crate) fn apply_novel_progress_op(
    conn: &Connection,
    device_id: &str,
    op: &SyncOp,
    ack: &mut Vec<String>,
    conflicts: &mut Vec<SyncConflict>,
) -> AppResult<()> {
    if op.deleted {
        conflicts.push(conflict(op, "invalid_patch", None));
        return Ok(());
    }

    let project_id = required_string(op, "projectId").map(str::trim).unwrap_or("");
    let chapter_id = required_string(op, "chapterId").map(str::trim).unwrap_or("");
    let chapter_title = required_string(op, "chapterTitle").unwrap_or("");
    let paragraph_index = required_i64(op, "paragraphIndex").unwrap_or(-1);
    let mode = required_string(op, "mode").unwrap_or("");
    let percent = required_i64(op, "percent").unwrap_or(-1);
    let day = required_string(op, "day").unwrap_or("");
    let today_words = required_i64(op, "todayWords").unwrap_or(-1);
    let updated_at = required_i64(op, "updatedAt").unwrap_or(-1);

    let valid = !op.op_id.trim().is_empty()
        && !project_id.is_empty()
        && chapter_title.chars().count() <= 240
        && (0..=1_000_000).contains(&paragraph_index)
        && (mode == "read" || mode == "edit")
        && (0..=100).contains(&percent)
        && valid_day(day)
        && (0..=10_000_000).contains(&today_words)
        && updated_at > 0
        && project_is_novel(conn, project_id)?;

    if !valid {
        conflicts.push(conflict(op, "invalid_patch", None));
        return Ok(());
    }

    let updated_at_text = updated_at.to_string();
    conn.execute(
        "INSERT INTO novel_mobile_progress
           (project_id, chapter_id, chapter_title, paragraph_index, mode, percent,
            day, today_words, updated_at)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9)
         ON CONFLICT(project_id) DO UPDATE SET
           chapter_id = excluded.chapter_id,
           chapter_title = excluded.chapter_title,
           paragraph_index = excluded.paragraph_index,
           mode = excluded.mode,
           percent = excluded.percent,
           day = excluded.day,
           today_words = excluded.today_words,
           updated_at = excluded.updated_at
         WHERE excluded.updated_at >= novel_mobile_progress.updated_at",
        params![
            project_id,
            chapter_id,
            chapter_title,
            paragraph_index,
            mode,
            percent,
            day,
            today_words,
            updated_at_text,
        ],
    )?;

    if day == local_day() {
        conn.execute(
            "INSERT INTO novel_daily_writing
               (project_id, day, source, words, updated_at)
             VALUES (?1, ?2, 'phone', ?3, ?4)
             ON CONFLICT(project_id, day, source) DO UPDATE SET
               words = MAX(novel_daily_writing.words, excluded.words),
               updated_at = excluded.updated_at",
            params![project_id, day, today_words, updated_at_text],
        )?;
    }

    ack_op(conn, device_id, op, ack)?;
    Ok(())
}
