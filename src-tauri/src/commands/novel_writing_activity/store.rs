use super::*;
use crate::commands::novel_workspace::ensure_novel_project;
use chrono::{DateTime, NaiveDate, Utc};
use sha2::{Digest, Sha256};

fn settings(conn: &Connection, project_id: &str) -> AppResult<WritingActivitySettings> {
    Ok(conn
        .query_row(
            "SELECT enabled,timezone FROM novel_writing_activity_settings WHERE project_id=?1",
            [project_id],
            |row| {
                Ok(WritingActivitySettings {
                    enabled: row.get(0)?,
                    timezone: row.get(1)?,
                })
            },
        )
        .optional()?
        .unwrap_or_default())
}

/// 连接级入口不打开嵌套事务；调用方负责把多次读取放进同一个快照。
pub fn get_in_conn(
    conn: &Connection,
    project_id: &str,
    month: Option<&str>,
) -> AppResult<WritingActivitySnapshot> {
    get_at_in_conn(conn, project_id, month, Utc::now())
}

pub(super) fn get_at_in_conn(
    conn: &Connection,
    project_id: &str,
    month: Option<&str>,
    now: DateTime<Utc>,
) -> AppResult<WritingActivitySnapshot> {
    ensure_novel_project(conn, project_id, false)?;
    let settings = settings(conn, project_id)?;
    let (today, _) = time::local_stamp(&settings.timezone, now)?;
    let month = month
        .map(str::to_owned)
        .unwrap_or_else(|| today.format("%Y-%m").to_string());
    let (first, last) = time::month_bounds(&month)?;
    let mut stmt = conn.prepare(
        "SELECT local_date,SUM(net_word_delta),COUNT(*) FROM novel_writing_activity_events
         WHERE project_id=?1 AND local_date>=?2 AND local_date<=?3
         GROUP BY local_date ORDER BY local_date",
    )?;
    let days = stmt
        .query_map(params![project_id, first, last], |row| {
            Ok(WritingActivityDay {
                date: row.get(0)?,
                net_words: row.get(1)?,
                save_count: row.get(2)?,
            })
        })?
        .collect::<Result<Vec<_>, _>>()?;
    let streak = streak(conn, project_id, today)?;
    Ok(WritingActivitySnapshot {
        settings,
        today: today.to_string(),
        month,
        days,
        streak,
    })
}

fn streak(conn: &Connection, project_id: &str, today: NaiveDate) -> AppResult<u64> {
    let mut stmt = conn.prepare(
        "SELECT local_date FROM novel_writing_activity_events
         WHERE project_id=?1 AND local_date<=?2 GROUP BY local_date ORDER BY local_date DESC",
    )?;
    let mut rows = stmt.query(params![project_id, today.to_string()])?;
    let mut expected = today;
    let mut count = 0;
    while let Some(row) = rows.next()? {
        let day = time::validate_date(&row.get::<_, String>(0)?)?;
        if count == 0 && today.pred_opt() == Some(day) {
            expected = day;
        }
        if day != expected {
            break;
        }
        count += 1;
        let Some(previous) = expected.pred_opt() else {
            break;
        };
        expected = previous;
    }
    Ok(count)
}

pub fn settings_save_in_conn(
    conn: &Connection,
    project_id: &str,
    enabled: bool,
    timezone: &str,
) -> AppResult<WritingActivitySettings> {
    ensure_novel_project(conn, project_id, true)?;
    let timezone = time::normalize_timezone(timezone)?;
    conn.execute(
        "INSERT INTO novel_writing_activity_settings(project_id,enabled,timezone) VALUES (?1,?2,?3)
         ON CONFLICT(project_id) DO UPDATE SET enabled=excluded.enabled,timezone=excluded.timezone",
        params![project_id, enabled, timezone],
    )?;
    Ok(WritingActivitySettings { enabled, timezone })
}

/// 仅桌面自动保存调用；必须在正文实际变化且正文/版本写入成功后的同一事务内。
pub(crate) fn record_desktop_save_in_conn(
    conn: &Connection,
    project_id: &str,
    chapter_id: &str,
    start_word_count: i64,
    end_word_count: i64,
    saved_at: &str,
) -> AppResult<()> {
    let settings = settings(conn, project_id)?;
    if !settings.enabled {
        return Ok(());
    }
    let instant = DateTime::parse_from_rfc3339(saved_at)
        .map_err(|_| AppError::Validation("正文保存时间无效".into()))?
        .with_timezone(&Utc);
    let (date, offset) = time::local_stamp(&settings.timezone, instant)?;
    conn.execute(
        "INSERT INTO novel_writing_activity_events
         (project_id,chapter_id,occurred_at,local_date,timezone,utc_offset_seconds,
          start_word_count,end_word_count,net_word_delta) VALUES (?1,?2,?3,?4,?5,?6,?7,?8,?9)",
        params![
            project_id,
            chapter_id,
            saved_at,
            date.to_string(),
            settings.timezone,
            offset,
            start_word_count,
            end_word_count,
            end_word_count - start_word_count
        ],
    )?;
    Ok(())
}

fn check_scope(
    conn: &Connection,
    project_id: &str,
    date: Option<&str>,
    write: bool,
) -> AppResult<()> {
    ensure_novel_project(conn, project_id, write)?;
    if let Some(date) = date {
        time::validate_date(date)?;
    }
    Ok(())
}

/// CLI 在自己的写事务中比对此指纹，再删除；只读预览允许查看归档项目。
pub fn clear_preview_in_conn(
    conn: &Connection,
    project_id: &str,
    date: Option<&str>,
) -> AppResult<WritingActivityClearPreview> {
    check_scope(conn, project_id, date, false)?;
    let mut stmt = conn.prepare(
        "SELECT id,chapter_id,occurred_at,local_date,timezone,utc_offset_seconds,
                start_word_count,end_word_count,net_word_delta,source
         FROM novel_writing_activity_events
         WHERE project_id=?1 AND (?2 IS NULL OR local_date=?2) ORDER BY id",
    )?;
    let mut rows = stmt.query(params![project_id, date])?;
    let mut hasher = Sha256::new();
    hasher.update(b"novel-writing-activity-clear-v2\n");
    hasher.update(serde_json::to_vec(&(project_id, date))?);
    hasher.update(b"\n");
    let mut count = 0;
    // 逐行哈希真实记录，兼容备份恢复后 COUNT/MAX 相同但历史已替换的情况。
    while let Some(row) = rows.next()? {
        let record = (
            row.get::<_, i64>(0)?,
            row.get::<_, String>(1)?,
            row.get::<_, String>(2)?,
            row.get::<_, String>(3)?,
            row.get::<_, String>(4)?,
            row.get::<_, i32>(5)?,
            row.get::<_, i64>(6)?,
            row.get::<_, i64>(7)?,
            row.get::<_, i64>(8)?,
            row.get::<_, String>(9)?,
        );
        hasher.update(serde_json::to_vec(&record)?);
        hasher.update(b"\n");
        count += 1;
    }
    let preview_hash = format!("{:x}", hasher.finalize());
    Ok(WritingActivityClearPreview {
        count,
        preview_hash,
    })
}

pub fn clear_in_conn(
    conn: &Connection,
    project_id: &str,
    date: Option<&str>,
) -> AppResult<WritingActivityClearResult> {
    check_scope(conn, project_id, date, true)?;
    let deleted = conn.execute(
        "DELETE FROM novel_writing_activity_events
         WHERE project_id=?1 AND (?2 IS NULL OR local_date=?2)",
        params![project_id, date],
    )? as u64;
    Ok(WritingActivityClearResult { deleted })
}
