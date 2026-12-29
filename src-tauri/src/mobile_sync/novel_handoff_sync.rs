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
    raw.trim().parse::<i64>().ok().or_else(|| iso_to_ms(raw))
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

/// A handoff always refers to the actual current chapter of an active novel.
/// Use its canonical title instead of uploading/retaining a stale draft title.
fn active_novel_chapter_title(
    conn: &Connection,
    project_id: &str,
    chapter_id: &str,
) -> AppResult<Option<String>> {
    Ok(conn
        .query_row(
            "SELECT c.title FROM novel_active_chapters c
          JOIN workspace_projects p ON p.id=c.project_id
         WHERE p.id=?1 AND c.id=?2 AND p.kind='novel' AND p.status='active'",
            params![project_id, chapter_id],
            |row| row.get(0),
        )
        .optional()?)
}

fn required_string<'a>(op: &'a SyncOp, key: &str) -> Result<&'a str, String> {
    match op.patch.get(key) {
        Some(Value::String(value)) => Ok(value.as_str()),
        _ => Err(format!("missing_or_invalid_{key}")),
    }
}

fn required_i64(op: &SyncOp, key: &str) -> Result<i64, String> {
    match op.patch.get(key) {
        Some(Value::Number(number)) => number.as_i64().ok_or_else(|| format!("invalid_{key}")),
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

    let project_id = required_string(op, "projectId")
        .map(str::trim)
        .unwrap_or("");
    let chapter_id = required_string(op, "chapterId")
        .map(str::trim)
        .unwrap_or("");
    let chapter_title = required_string(op, "chapterTitle").unwrap_or("");
    let paragraph_index = required_i64(op, "paragraphIndex").unwrap_or(-1);
    let mode = required_string(op, "mode").unwrap_or("");
    let percent = required_i64(op, "percent").unwrap_or(-1);
    let day = required_string(op, "day").unwrap_or("");
    let today_words = required_i64(op, "todayWords").unwrap_or(-1);
    let updated_at = required_i64(op, "updatedAt").unwrap_or(-1);

    let valid = !op.op_id.trim().is_empty()
        && !project_id.is_empty()
        && !chapter_id.is_empty()
        && op.id == project_id
        && chapter_title.chars().count() <= 240
        && (0..=1_000_000).contains(&paragraph_index)
        && (mode == "read" || mode == "edit")
        && (0..=100).contains(&percent)
        && valid_day(day)
        && (0..=10_000_000).contains(&today_words)
        && updated_at > 0;

    if !valid {
        conflicts.push(conflict(op, "invalid_patch", None));
        return Ok(());
    }

    let Some(chapter_title) = active_novel_chapter_title(conn, project_id, chapter_id)? else {
        // Do not reveal whether an incompatible/archived/foreign target exists.
        conflicts.push(conflict(op, "record_missing", None));
        return Ok(());
    };
    let updated_at_text = updated_at.to_string();
    // This read and the write run in the caller's push transaction. Compare the
    // actual epoch values (legacy rows may contain RFC3339) rather than
    // lexicographically comparing TEXT timestamps with different lengths.
    let current_updated_at: Option<String> = conn
        .query_row(
            "SELECT updated_at FROM novel_mobile_progress WHERE project_id=?1",
            [project_id],
            |row| row.get(0),
        )
        .optional()?;
    let current_ms = current_updated_at.as_deref().and_then(parse_time_ms);
    if current_ms.map_or(true, |current| updated_at >= current) {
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
             ",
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
    }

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

#[cfg(test)]
mod progress_scope_tests {
    use super::*;

    fn progress(id: &str, project: &str, chapter: &str, words: i64) -> SyncOp {
        SyncOp {
            op_id: id.into(),
            entity: "novel_progress".into(),
            id: project.into(),
            base_rev: 0,
            patch: serde_json::Map::from_iter([
                ("projectId".into(), serde_json::json!(project)),
                ("chapterId".into(), serde_json::json!(chapter)),
                ("chapterTitle".into(), serde_json::json!("旧页面标题")),
                ("paragraphIndex".into(), serde_json::json!(2)),
                ("mode".into(), serde_json::json!("read")),
                ("percent".into(), serde_json::json!(40)),
                ("day".into(), serde_json::json!(local_day())),
                ("todayWords".into(), serde_json::json!(words)),
                ("updatedAt".into(), serde_json::json!(1234)),
            ]),
            deleted: false,
            base_fields: serde_json::Map::new(),
        }
    }

    #[test]
    fn progress_requires_active_novel_exact_chapter_and_keeps_known_ack() {
        let db = Db::open_in_memory().unwrap();
        db.with_transaction(|conn| {
            for (id, kind, status, chapter) in [
                ("p1", "novel", "active", "c1"),
                ("p2", "novel", "archived", "c2"),
                ("p3", "general", "active", "c3"),
            ] {
                conn.execute(
                    "INSERT INTO workspace_projects(id,name,kind,status,created_at,updated_at)
                     VALUES(?1,'test',?2,?3,'1','1')",
                    params![id, kind, status],
                )?;
                conn.execute(
                    "INSERT INTO novel_chapters(id,project_id,title,created_at,updated_at)
                     VALUES(?1,?2,'规范标题','1','1')",
                    params![chapter, id],
                )?;
            }
            Ok(())
        })
        .unwrap();
        for (project, chapter) in [
            ("p1", "c2"),
            ("p2", "c2"),
            ("p3", "c3"),
            ("p1", "missing"),
            ("missing", "c1"),
        ] {
            let outcome = apply_push(
                &db,
                "phone-a",
                &[progress("invalid", project, chapter, 9000)],
            )
            .unwrap();
            assert!(outcome.ack.is_empty());
            assert_eq!(outcome.conflicts[0].reason, "record_missing");
        }
        let mut wrong_id = progress("wrong-id", "p1", "c1", 9000);
        wrong_id.id = "p2".into();
        let outcome = apply_push(&db, "phone-a", &[wrong_id]).unwrap();
        assert!(outcome.ack.is_empty());
        assert_eq!(outcome.conflicts[0].reason, "invalid_patch");
        db.with_conn(|conn| {
            assert_eq!(
                conn.query_row("SELECT COUNT(*) FROM novel_mobile_progress", [], |r| r
                    .get::<_, i64>(0))?,
                0
            );
            assert_eq!(
                conn.query_row("SELECT COUNT(*) FROM novel_daily_writing", [], |r| r
                    .get::<_, i64>(0))?,
                0
            );
            Ok(())
        })
        .unwrap();

        let accepted = || progress("valid", "p1", "c1", 123);
        assert_eq!(
            apply_push(&db, "phone-a", &[accepted()]).unwrap().ack,
            vec!["valid".to_string()]
        );
        db.with_transaction(|conn| {
            let row: (String, i64) = conn.query_row(
                "SELECT chapter_title,today_words FROM novel_mobile_progress WHERE project_id='p1'",
                [],
                |r| Ok((r.get(0)?, r.get(1)?)),
            )?;
            assert_eq!(row, ("规范标题".into(), 123));
            Ok(())
        })
        .unwrap();
        let mut newer = progress("newer", "p1", "c1", 200);
        newer
            .patch
            .insert("updatedAt".into(), serde_json::json!(10000));
        newer.patch.insert("percent".into(), serde_json::json!(55));
        assert_eq!(
            apply_push(&db, "phone-a", &[newer]).unwrap().ack,
            vec!["newer".to_string()]
        );
        let mut stale = progress("stale", "p1", "c1", 100);
        stale
            .patch
            .insert("updatedAt".into(), serde_json::json!(9999));
        stale.patch.insert("percent".into(), serde_json::json!(10));
        assert_eq!(
            apply_push(&db, "phone-a", &[stale]).unwrap().ack,
            vec!["stale".to_string()]
        );
        db.with_transaction(|conn| {
            let row: (i64,i64,String) = conn.query_row(
                "SELECT percent,today_words,updated_at FROM novel_mobile_progress WHERE project_id='p1'",
                [], |r| Ok((r.get(0)?,r.get(1)?,r.get(2)?)),
            )?;
            assert_eq!(row, (55,200,"10000".into()));
            conn.execute("UPDATE workspace_projects SET status='archived' WHERE id='p1'",[])?;
            conn.execute("DELETE FROM novel_chapters WHERE id='c1'",[])?;
            Ok(())
        }).unwrap();
        // Already accepted idempotent writes are ACK'd even after scope removal,
        // but an unknown new write can't create/update stale progress or words.
        assert_eq!(
            apply_push(&db, "phone-a", &[accepted()]).unwrap().ack,
            vec!["valid".to_string()]
        );
        assert!(
            apply_push(&db, "phone-a", &[progress("late", "p1", "c1", 9999)])
                .unwrap()
                .ack
                .is_empty()
        );
        db.with_conn(|conn| {
            assert_eq!(conn.query_row(
                "SELECT today_words FROM novel_mobile_progress WHERE project_id='p1'", [], |r|r.get::<_,i64>(0)
            )?,200);
            assert_eq!(conn.query_row(
                "SELECT words FROM novel_daily_writing WHERE project_id='p1' AND source='phone'", [], |r|r.get::<_,i64>(0)
            )?,200);
            Ok(())
        }).unwrap();
    }
}
