//! 小说卷章读写。

use super::*;

//
// 设计边界：卷 → 章两级；正文是纯文本，按章存储；不复制任务系统，不建第二套
// 项目容器。章节的 volume_id 允许为空（未分卷草稿），卷/章都必须属于同一项目；
// 删除卷会级联删除其章节，删除项目会级联删除卷与章（由 v58 外键保证）。

pub const MAX_NOVEL_TITLE_CHARS: usize = 240;
/// 单章正文上限：8 MiB。纯文本按字节计，避免 `String` 复制导致的内存放大。
pub const MAX_CHAPTER_CONTENT_BYTES: usize = 8 * 1024 * 1024;

/// 章节正文哈希列（v116，2026-11-29）：自动保存冲突检测。
///
/// 只追加可空列：旧行保持 NULL，读侧按当前正文惰性计算，下次正文保存时写回，
/// 因此不需要在迁移里回填（SQLite 无内置 SHA-256）。
pub const MIGRATION_116: (i64, &'static str) = (
    116,
    r#"
ALTER TABLE novel_chapters ADD COLUMN content_sha256 TEXT;
"#,
);

/// 正文 SHA-256（小写十六进制），与 `novel_revisions::content_hash` 同口径。
pub fn content_sha256(content: &str) -> String {
    let mut hasher = Sha256::new();
    hasher.update(content.as_bytes());
    hasher
        .finalize()
        .iter()
        .map(|byte| format!("{byte:02x}"))
        .collect()
}

pub fn row_to_volume(row: &rusqlite::Row<'_>) -> rusqlite::Result<NovelVolume> {
    Ok(NovelVolume {
        id: row.get("id")?,
        project_id: row.get("project_id")?,
        title: row.get("title")?,
        sort_order: row.get("sort_order")?,
        created_at: row.get("created_at")?,
        updated_at: row.get("updated_at")?,
    })
}

pub fn row_to_chapter_summary(row: &rusqlite::Row<'_>) -> rusqlite::Result<NovelChapterSummary> {
    Ok(NovelChapterSummary {
        id: row.get("id")?,
        project_id: row.get("project_id")?,
        volume_id: row.get("volume_id")?,
        title: row.get("title")?,
        word_count: row.get("word_count")?,
        target_words: row.get("target_words")?,
        goal_revision: row.get("goal_revision")?,
        sort_order: row.get("sort_order")?,
        created_at: row.get("created_at")?,
        updated_at: row.get("updated_at")?,
        content_sha256: row.get("content_sha256")?,
    })
}

pub fn read_volume(conn: &Connection, id: &str) -> AppResult<NovelVolume> {
    conn.query_row(
        "SELECT id, project_id, title, sort_order, created_at, updated_at
         FROM novel_volumes WHERE id = ?1",
        params![id],
        row_to_volume,
    )
    .optional()?
    .ok_or_else(|| AppError::NotFound("卷不存在或已被删除".into()))
}

pub fn read_chapter_summary(conn: &Connection, id: &str) -> AppResult<NovelChapterSummary> {
    conn.query_row(
        "SELECT id, project_id, volume_id, title, word_count, sort_order, created_at, updated_at,
                content_sha256, target_words, goal_revision
         FROM novel_chapters WHERE id = ?1",
        params![id],
        row_to_chapter_summary,
    )
    .optional()?
    .ok_or_else(|| AppError::NotFound("章节不存在或已被删除".into()))
}

/// 项目作用域章节摘要：不存在与跨项目返回**同一个** `NotFound`。
///
/// Agent 领域入口用它替代「先查归属再查摘要」，由领域层统一映射为
/// 「资源不可访问」，外部主体无法通过错误差异探测其他项目的章节。
pub fn read_chapter_summary_in_project(
    conn: &Connection,
    project_id: &str,
    id: &str,
) -> AppResult<NovelChapterSummary> {
    conn.query_row(
        "SELECT id, project_id, volume_id, title, word_count, sort_order, created_at, updated_at,
                content_sha256, target_words, goal_revision
         FROM novel_chapters WHERE id = ?1 AND project_id = ?2",
        params![id, project_id],
        row_to_chapter_summary,
    )
    .optional()?
    .ok_or_else(|| AppError::NotFound("章节不存在或已被删除".into()))
}

pub fn read_chapter(conn: &Connection, id: &str) -> AppResult<NovelChapter> {
    conn.query_row(
        "SELECT id, project_id, volume_id, title, content, word_count, sort_order,
                created_at, updated_at, content_sha256, target_words, goal_revision
         FROM novel_chapters WHERE id = ?1",
        params![id],
        |row| {
            let mut summary = row_to_chapter_summary(row)?;
            let content: String = row.get("content")?;
            // 旧行没有哈希：读正文时即时计算，保证调用方拿到的校验值可用。
            if summary.content_sha256.is_none() {
                summary.content_sha256 = Some(content_sha256(&content));
            }
            Ok(NovelChapter { summary, content })
        },
    )
    .optional()?
    .ok_or_else(|| AppError::NotFound("章节不存在或已被删除".into()))
}

/// 项目作用域章节正文：单条 SQL 同时限定章节 ID 与项目归属。
///
/// 不存在与跨项目返回同一个 `NotFound`；正文与归属一次读出，不会出现
/// 「取到归属后再读正文时资源已变化」的窗口。
pub fn read_chapter_in_project(
    conn: &Connection,
    project_id: &str,
    id: &str,
) -> AppResult<NovelChapter> {
    conn.query_row(
        "SELECT id, project_id, volume_id, title, content, word_count, sort_order,
                created_at, updated_at, content_sha256, target_words, goal_revision
         FROM novel_chapters WHERE id = ?1 AND project_id = ?2",
        params![id, project_id],
        |row| {
            let mut summary = row_to_chapter_summary(row)?;
            let content: String = row.get("content")?;
            if summary.content_sha256.is_none() {
                summary.content_sha256 = Some(content_sha256(&content));
            }
            Ok(NovelChapter { summary, content })
        },
    )
    .optional()?
    .ok_or_else(|| AppError::NotFound("章节不存在或已被删除".into()))
}

/// 卷必须存在且属于同一项目；None 表示未分卷，直接通过。
pub fn ensure_volume_belongs(
    conn: &Connection,
    project_id: &str,
    volume_id: Option<&str>,
) -> AppResult<()> {
    let Some(volume_id) = volume_id else {
        return Ok(());
    };
    let row: Option<(String, String)> = conn
        .query_row(
            "SELECT id, project_id FROM novel_volumes WHERE id = ?1",
            params![volume_id],
            |r| Ok((r.get(0)?, r.get(1)?)),
        )
        .optional()?;
    let Some((_, owner)) = row else {
        return Err(AppError::Validation("所属卷不存在".into()));
    };
    if owner != project_id {
        return Err(AppError::Validation("所属卷不属于当前项目".into()));
    }
    Ok(())
}

pub fn validate_sort_order(value: i64) -> AppResult<i64> {
    if !(-1_000_000..=1_000_000).contains(&value) {
        return Err(AppError::Validation("排序值超出范围".into()));
    }
    Ok(value)
}

pub fn next_volume_sort(conn: &Connection, project_id: &str) -> AppResult<i64> {
    let max: i64 = conn.query_row(
        "SELECT COALESCE(MAX(sort_order), -1) FROM novel_volumes WHERE project_id = ?1",
        params![project_id],
        |row| row.get(0),
    )?;
    Ok(max.saturating_add(1))
}

pub fn next_chapter_sort(
    conn: &Connection,
    project_id: &str,
    volume_id: Option<&str>,
) -> AppResult<i64> {
    let max: i64 = conn.query_row(
        "SELECT COALESCE(MAX(sort_order), -1) FROM novel_active_chapters
         WHERE project_id = ?1 AND volume_id IS ?2",
        params![project_id, volume_id],
        |row| row.get(0),
    )?;
    Ok(max.saturating_add(1))
}

/// 正文只做大小与控制字符校验，**不去首尾空白**：缩进与空行属于作者内容。
pub fn validate_chapter_body(raw: &str) -> AppResult<String> {
    if raw.len() > MAX_CHAPTER_CONTENT_BYTES {
        return Err(AppError::Validation(format!(
            "正文超过 {} MiB 上限",
            MAX_CHAPTER_CONTENT_BYTES / (1024 * 1024)
        )));
    }
    if raw.contains('\0') {
        return Err(AppError::Validation("正文含非法控制字符".into()));
    }
    Ok(raw.to_string())
}

/// 字数：非空白字符数（中文按字、英文按字符），与编辑器展示口径一致。
pub fn count_chapter_words(raw: &str) -> i64 {
    raw.chars().filter(|c| !c.is_whitespace()).count() as i64
}

/// 旧桌面列表的一次装载上限；长篇目录使用分页，不限制项目总章数。
pub const MAX_NOVEL_CHAPTER_ROWS: i64 = 5000;

pub fn novel_chapter_list_impl(db: &Db, project_id: &str) -> AppResult<Vec<NovelChapterSummary>> {
    Ok(novel_chapter_list_checked_impl(db, project_id)?.0)
}

/// 章节列表 + 是否截断：总数超过防御性上限时 `truncated = true`，
/// 不再静默丢弃超出部分。旧调用方继续使用 [`novel_chapter_list_impl`]。
pub fn novel_chapter_list_checked_impl(
    db: &Db,
    project_id: &str,
) -> AppResult<(Vec<NovelChapterSummary>, bool)> {
    let result = novel_chapter_list_page_impl(db, project_id, None, None, false, None)?;
    Ok((result.chapters, result.truncated))
}

/// 章节分页读取（Agent 领域入口共用；调用方持有读连接，禁止再开 `db.with_read`）。
///
/// 返回 `(当前页, 真实总数)`；列表项仍不含正文。
pub fn novel_chapter_list_page_in_conn(
    conn: &Connection,
    project_id: &str,
    limit: u32,
    offset: u32,
) -> AppResult<(Vec<NovelChapterSummary>, u32)> {
    ensure_novel_project(conn, project_id, false)?;
    let total: i64 = conn.query_row(
        "SELECT COUNT(*) FROM novel_active_chapters WHERE project_id = ?1",
        params![project_id],
        |r| r.get(0),
    )?;
    let mut stmt = conn.prepare(
        "SELECT c.id, c.project_id, c.volume_id, c.title, c.word_count, c.sort_order,
                c.created_at, c.updated_at, c.content_sha256, c.target_words, c.goal_revision
         FROM novel_active_chapters c
         LEFT JOIN novel_volumes v ON v.id = c.volume_id AND v.project_id = c.project_id
         WHERE c.project_id = ?1
         ORDER BY CASE WHEN v.id IS NULL THEN 1 ELSE 0 END,
                  v.sort_order, v.created_at, v.id,
                  c.sort_order, c.created_at, c.id
         LIMIT ?2 OFFSET ?3",
    )?;
    let rows = stmt.query_map(
        params![project_id, limit as i64, offset as i64],
        row_to_chapter_summary,
    )?;
    let mut out = Vec::new();
    for row in rows {
        out.push(row.map_err(AppError::from)?);
    }
    Ok((out, total.max(0) as u32))
}

pub fn novel_chapter_get_impl(db: &Db, id: &str) -> AppResult<NovelChapter> {
    db.with_read(|conn| {
        let project_id = chapter_project_id(conn, id)?;
        ensure_novel_project(conn, &project_id, false)?;
        read_chapter(conn, id)
    })
}

/// 保存章节元信息（新建/改名/移动到卷/调整顺序），正文保持不变。
pub fn novel_chapter_save_impl(
    db: &Db,
    id: Option<String>,
    project_id: String,
    volume_id: Option<String>,
    title: String,
    sort_order: Option<i64>,
) -> AppResult<NovelChapterSummary> {
    db.with_transaction(|conn| {
        let before = id
            .as_deref()
            .filter(|v| !v.trim().is_empty())
            .map(|id| read_chapter_summary(conn, id.trim()))
            .transpose()?;
        let saved = novel_chapter_save_in_conn(conn, id, project_id, volume_id, title, sort_order)?;
        if let Some(before) = before {
            crate::agent_access::domains::revision::note_ui_write(
                conn,
                "novel.chapter",
                &saved.id,
                &before.updated_at,
                &saved.updated_at,
            )?;
        }
        Ok(saved)
    })
}

/// 正文自动保存：只更新 content / word_count / content_sha256 / updated_at。
///
/// 兼容入口：不传期望哈希 = 无条件保存（旧前端行为）。桌面端新调用应使用
/// [`novel_chapter_save_content_checked_impl`] 传入读取正文时拿到的哈希。
pub fn novel_chapter_save_content_impl(
    db: &Db,
    id: &str,
    content: String,
) -> AppResult<NovelChapterSummary> {
    novel_chapter_save_content_checked_impl(db, id, content, None)
}

/// 正文自动保存（可选冲突检测）。
///
/// `expected_sha256` 非空且与库中当前正文哈希不一致时返回
/// `AppError::Conflict`，消息以 `content_conflict` 开头，前端据此提示刷新；
/// 不写库、不推进版本。未传时保持旧行为（向后兼容）。
pub fn novel_chapter_save_content_checked_impl(
    db: &Db,
    id: &str,
    content: String,
    expected_sha256: Option<String>,
) -> AppResult<NovelChapterSummary> {
    Ok(novel_chapter_save_content_with_daily_progress_impl(
        db, id, content, expected_sha256, false,
    )?.chapter)
}

#[derive(Serialize)]
pub struct NovelChapterContentSaved {
    pub chapter: NovelChapterSummary,
    #[serde(rename = "dailyGoal", skip_serializing_if = "Option::is_none")]
    pub daily_goal: Option<serde_json::Value>,
}

/// Opt-in only for the desktop manuscript editor. Other clients and internal
/// domain writes preserve their existing daily-statistics semantics.
pub fn novel_chapter_save_content_with_daily_progress_impl(
    db: &Db,
    id: &str,
    content: String,
    expected_sha256: Option<String>,
    record_daily_progress: bool,
) -> AppResult<NovelChapterContentSaved> {
    let expected = normalize_expected_sha256(expected_sha256);
    db.with_transaction(|conn| {
        let (previous_at, current_hash, previous_words) = chapter_save_baseline(conn, id)?;
        if let Some(expected) = expected.as_deref() {
            if current_hash != expected {
                return Err(AppError::Conflict(format!(
                    "content_conflict: 正文已被其他保存更新（当前 {current_hash}，期望 {expected}），请刷新后重试"
                )));
            }
        }
        let prepared = prepare_chapter_body(content)?;
        // A checked autosave of an already persisted identical body is not a new edit.
        // Compare the actual stored body as well as both cached metadata fields; legacy
        // NULL hashes or stale word counts must still be repaired by the normal save.
        // Deliberately keep the earlier expected-hash conflict check and legacy
        // unconditional-save behavior, rather than treating stale retries as success.
        let unchanged = expected.is_some() && current_hash == prepared.hash && conn.query_row(
            "SELECT EXISTS(SELECT 1 FROM novel_chapters
                           WHERE id=?1 AND content=?2 COLLATE BINARY
                             AND content_sha256=?3 AND word_count=?4)",
            params![id, prepared.content, prepared.hash, prepared.word_count],
            |row| row.get::<_, bool>(0),
        )?;
        let (project_id, word_change) = if unchanged {
            let project_id = chapter_project_id(conn, id)?;
            ensure_novel_project(conn, &project_id, true)?;
            super::chapter_merge::ensure_active_chapter_in_conn(conn, &project_id, id)?;
            (project_id, None)
        } else {
            let word_change = (current_hash != prepared.hash)
                .then_some((previous_words, prepared.word_count));
            let (project_id, saved_at) = save_prepared_chapter_body(conn, id, prepared)?;
            // UI 正文实际写入推进版本；Agent 领域核心走 `_in_conn`，不会重复推进。
            crate::agent_access::domains::revision::note_ui_write(
                conn,
                "novel.chapter",
                id,
                &previous_at,
                &saved_at,
            )?;
            if let Some((before, after)) = word_change {
                crate::commands::novel_writing_activity::record_desktop_save_in_conn(
                    conn, &project_id, id, before, after, &saved_at,
                )?;
            }
            (project_id, word_change)
        };
        let daily_goal = if record_daily_progress {
            use crate::commands::novel_handoff::{daily_goal_state, record_desktop_daily_delta_in_conn};
            let delta = word_change.map_or(0, |(before, after)| after.saturating_sub(before).max(0));
            record_desktop_daily_delta_in_conn(conn, &project_id, delta)?;
            let mut state = daily_goal_state(conn, &project_id)?;
            // Do not read or generate the whole companion payload during autosave.
            // GET can verify publication independently after the existing handoff flush.
            state["snapshotPublication"] = serde_json::json!(if delta > 0 { "pending" } else { "unknown" });
            Some(state)
        } else { None };
        Ok(NovelChapterContentSaved {
            chapter: read_chapter_summary(conn, id)?,
            daily_goal,
        })
    })
}

/// 已有哈希时只读元数据；仅历史缺失哈希的章节需要读取旧正文回算。
fn chapter_save_baseline(conn: &Connection, id: &str) -> AppResult<(String, String, i64)> {
    let (updated_at, stored_hash, word_count): (String, Option<String>, i64) = conn
        .query_row(
            "SELECT updated_at, content_sha256, word_count FROM novel_chapters WHERE id = ?1",
            [id],
            |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?)),
        )
        .optional()?
        .ok_or_else(|| AppError::NotFound("章节不存在或已被删除".into()))?;
    if let Some(hash) = stored_hash.filter(|hash| !hash.trim().is_empty()) {
        return Ok((updated_at, hash, word_count));
    }
    let content: String = conn.query_row(
        "SELECT content FROM novel_chapters WHERE id = ?1",
        [id],
        |row| row.get(0),
    )?;
    Ok((
        updated_at,
        content_sha256(&content),
        count_chapter_words(&content),
    ))
}

/// 规范化期望哈希：去空白、转小写、空串视为未传（旧前端可能传 null/空）。
pub fn normalize_expected_sha256(raw: Option<String>) -> Option<String> {
    raw.map(|value| value.trim().to_lowercase())
        .filter(|value| !value.is_empty())
}

/// 正文写入的事务内实现（Agent 领域层复用）：调用方必须已处于事务中，
/// 这样领域层的版本校验、业务写入与 revision 推进才能原子提交。
///
/// 返回 `(project_id, saved_at)`：`saved_at` 是本次写入的 `updated_at`，供 revision 使用。
pub fn novel_chapter_save_content_in_conn(
    conn: &rusqlite::Connection,
    id: &str,
    content: String,
) -> AppResult<(String, String)> {
    save_prepared_chapter_body(conn, id, prepare_chapter_body(content)?)
}

struct PreparedChapterBody {
    content: String,
    word_count: i64,
    hash: String,
}

fn prepare_chapter_body(content: String) -> AppResult<PreparedChapterBody> {
    let content = validate_chapter_body(&content)?;
    Ok(PreparedChapterBody {
        word_count: count_chapter_words(&content),
        hash: content_sha256(&content),
        content,
    })
}

fn save_prepared_chapter_body(
    conn: &Connection,
    id: &str,
    prepared: PreparedChapterBody,
) -> AppResult<(String, String)> {
    let project_id = chapter_project_id(conn, id)?;
    ensure_novel_project(conn, &project_id, true)?;
    super::chapter_merge::ensure_active_chapter_in_conn(conn, &project_id, id)?;
    let saved_at = now_iso();
    conn.execute(
        "UPDATE novel_chapters
         SET content = ?2, word_count = ?3, content_sha256 = ?4, updated_at = ?5
         WHERE id = ?1",
        params![
            id,
            prepared.content,
            prepared.word_count,
            prepared.hash,
            saved_at
        ],
    )?;
    Ok((project_id, saved_at))
}

/// 读取章节当前的业务更新时间（领域层做版本快照与归属校验用）。
pub fn novel_chapter_updated_at(conn: &rusqlite::Connection, id: &str) -> AppResult<String> {
    conn.query_row(
        "SELECT updated_at FROM novel_chapters WHERE id = ?1",
        params![id],
        |r| r.get(0),
    )
    .optional()?
    .ok_or_else(|| AppError::NotFound("章节不存在或已被删除".into()))
}

#[cfg(test)]
mod manuscript_daily_progress_tests {
    use super::*;
    use crate::commands::novel_handoff::{daily_goal_get_impl, handoff_save_computer_impl};

    fn fixture() -> (Db, String, String) {
        let db = Db::open_in_memory().unwrap();
        let project = workspace_project_save_impl(
            &db, None, "synthetic manuscript daily progress".into(), "novel".into(), None, None, None,
        ).unwrap().id;
        let chapter = novel_chapter_save_impl(&db, None, project.clone(), None, "synthetic chapter".into(), None).unwrap().id;
        (db, project, chapter)
    }

    fn save(db: &Db, chapter: &str, old: &str, new: &str) -> AppResult<NovelChapterContentSaved> {
        novel_chapter_save_content_with_daily_progress_impl(db, chapter, new.into(), Some(content_sha256(old)), true)
    }

    fn computer_words(db: &Db, project: &str) -> i64 {
        daily_goal_get_impl(db, project).unwrap()["todayWords"]["computer"].as_i64().unwrap()
    }

    fn publication(db: &Db, project: &str) -> (Option<String>, i64) {
        db.with_read(|conn| {
            let payload = conn.query_row("SELECT payload FROM novel_mobile_snapshots WHERE project_id=?1", [project], |r| r.get(0)).optional()?;
            let seq = conn.query_row("SELECT COUNT(*) FROM sync_changes WHERE entity='novel_companion' AND id=?1", [project], |r| r.get(0))?;
            Ok((payload, seq))
        }).unwrap()
    }

    #[test]
    fn repeated_checked_save_is_readback_only_but_metadata_repair_and_real_edits_still_write() {
        let (db, project, chapter) = fixture();
        save(&db, &chapter, "", "原稿").unwrap();
        let stored = || db.with_read(|conn| {
            let summary = read_chapter_summary(conn, &chapter)?;
            let revision = crate::agent_access::domains::revision::read_revision_snapshot(
                conn, "novel.chapter", &chapter, &summary.updated_at,
            )?.revision;
            let events: i64 = conn.query_row(
                "SELECT COUNT(*) FROM novel_writing_activity_events WHERE project_id=?1",
                [&project], |row| row.get(0),
            )?;
            Ok((serde_json::to_value(summary)?, revision, events))
        }).unwrap();
        let before = stored();
        db.with_transaction(|conn| {
            conn.execute_batch("CREATE TRIGGER reject_redundant_save BEFORE UPDATE ON novel_chapters BEGIN SELECT RAISE(ABORT,'redundant body write'); END;")?;
            Ok(())
        }).unwrap();
        let unchanged = save(&db, &chapter, "原稿", "原稿").unwrap();
        assert_eq!(serde_json::to_value(unchanged.chapter).unwrap(), before.0);
        assert_eq!(unchanged.daily_goal.unwrap()["todayWords"]["computer"], 2);
        assert_eq!(stored(), before);
        assert!(matches!(save(&db, &chapter, "", "原稿"), Err(AppError::Conflict(_))));
        assert_eq!(stored(), before);
        db.with_transaction(|conn| {
            conn.execute_batch("DROP TRIGGER reject_redundant_save")?;
            // Old records without the stored hash must still be repaired, even for identical text.
            conn.execute("UPDATE novel_chapters SET content_sha256=NULL,word_count=999 WHERE id=?1", [&chapter])?;
            Ok(())
        }).unwrap();
        let repaired = save(&db, &chapter, "原稿", "原稿").unwrap();
        assert_eq!(repaired.chapter.content_sha256, Some(content_sha256("原稿")));
        assert_eq!(repaired.chapter.word_count, 2);
        let after_repair = stored();
        assert_eq!(after_repair.1, before.1 + 1);
        assert_eq!(after_repair.2, before.2);
        assert_eq!(computer_words(&db, &project), 2);
        let changed = save(&db, &chapter, "原稿", "原稿增写").unwrap();
        assert_eq!(changed.chapter.word_count, 4);
        let after_edit = stored();
        assert_eq!(after_edit.1, after_repair.1 + 1);
        assert_eq!(after_edit.2, after_repair.2 + 1);
        assert_eq!(computer_words(&db, &project), 4);
        workspace_project_set_status_impl(&db, &project, "archived".into()).unwrap();
        assert!(save(&db, &chapter, "原稿增写", "原稿增写").is_err());
        assert_eq!(stored(), after_edit);
    }

    #[test]
    fn opt_in_counts_actual_persisted_positive_words_once_without_a_full_snapshot() {
        let (db, project, chapter) = fixture();
        let legacy = novel_chapter_save_content_with_daily_progress_impl(&db, &chapter, "甲".into(), None, false).unwrap();
        assert!(serde_json::to_value(legacy).unwrap().get("dailyGoal").is_none());
        assert_eq!(computer_words(&db, &project), 0);
        let saved = save(&db, &chapter, "甲", "甲乙 😀\n").unwrap();
        assert_eq!(saved.chapter.word_count, 3);
        let goal = saved.daily_goal.unwrap();
        assert_eq!(goal["todayWords"]["computer"], 2);
        assert_eq!(goal["snapshotPublication"], "pending");
        assert_eq!(publication(&db, &project), (None, 0));
        // An unknown reply cannot be retried against the old hash to count again.
        assert!(matches!(save(&db, &chapter, "甲", "甲乙 😀\n"), Err(AppError::Conflict(_))));
        save(&db, &chapter, "甲乙 😀\n", "甲乙 😀\n").unwrap();
        save(&db, &chapter, "甲乙 😀\n", "甲").unwrap();
        assert_eq!(computer_words(&db, &project), 2);
        save(&db, &chapter, "甲", "甲丙").unwrap();
        assert_eq!(computer_words(&db, &project), 3);
        db.with_transaction(|conn| {
            conn.execute("UPDATE workspace_projects SET status='archived' WHERE id=?1", [&project])?;
            Ok(())
        }).unwrap();
        assert!(save(&db, &chapter, "甲丙", "甲丙丁").is_err());
        assert_eq!(computer_words(&db, &project), 3);
        assert_eq!(novel_chapter_get_impl(&db, &chapter).unwrap().content, "甲丙");
    }

    #[test]
    fn daily_counter_failure_rolls_back_body_activity_and_revision_then_retry_is_atomic() {
        let (db, project, chapter) = fixture();
        let old = novel_chapter_get_impl(&db, &chapter).unwrap();
        let stored = || db.with_read(|conn| {
            let revision = crate::agent_access::domains::revision::read_revision_snapshot(conn, "novel.chapter", &chapter, &old.summary.updated_at)?.revision;
            let events: i64 = conn.query_row("SELECT COUNT(*) FROM novel_writing_activity_events WHERE project_id=?1", [&project], |r| r.get(0))?;
            Ok((revision, events))
        }).unwrap();
        let before = stored();
        db.with_conn(|conn| {
            conn.execute_batch("CREATE TRIGGER reject_daily_words BEFORE INSERT ON novel_daily_writing BEGIN SELECT RAISE(ABORT,'synthetic daily write failure'); END;")?;
            Ok(())
        }).unwrap();
        assert!(save(&db, &chapter, "", "甲乙").is_err());
        assert_eq!(novel_chapter_get_impl(&db, &chapter).unwrap().content, "");
        assert_eq!(stored(), before);
        assert_eq!(computer_words(&db, &project), 0);
        db.with_conn(|conn| { conn.execute_batch("DROP TRIGGER reject_daily_words;")?; Ok(()) }).unwrap();
        save(&db, &chapter, "", "甲乙").unwrap();
        assert_eq!(computer_words(&db, &project), 2);
        assert_eq!(stored().1, before.1 + 1);
        assert_eq!(novel_chapter_get_impl(&db, &chapter).unwrap().content, "甲乙");
    }

    #[test]
    fn failed_existing_handoff_publication_preserves_saved_words_and_reports_durable_pending() {
        let (db, project, chapter) = fixture();
        handoff_save_computer_impl(&db, &project, &chapter, 0, "edit", 0).unwrap();
        let before = publication(&db, &project);
        db.with_conn(|conn| {
            conn.execute_batch("CREATE TRIGGER reject_companion_log BEFORE INSERT ON sync_changes WHEN NEW.entity='novel_companion' BEGIN SELECT RAISE(ABORT,'synthetic publication failure'); END;")?;
            Ok(())
        }).unwrap();
        save(&db, &chapter, "", "甲乙").unwrap();
        assert_eq!(computer_words(&db, &project), 2);
        assert!(handoff_save_computer_impl(&db, &project, &chapter, 0, "edit", 50).is_err());
        assert_eq!(publication(&db, &project), before);
        assert_eq!(daily_goal_get_impl(&db, &project).unwrap()["snapshotPublication"], "pending");
        assert_eq!(novel_chapter_get_impl(&db, &chapter).unwrap().content, "甲乙");
        db.with_conn(|conn| { conn.execute_batch("DROP TRIGGER reject_companion_log;")?; Ok(()) }).unwrap();
        handoff_save_computer_impl(&db, &project, &chapter, 0, "edit", 50).unwrap();
        let after = publication(&db, &project);
        assert_eq!(after.1, before.1+1);
        let payload: serde_json::Value = serde_json::from_str(&after.0.unwrap()).unwrap();
        assert_eq!(payload["dailyGoal"]["todayWords"]["computer"], 2);
        assert_eq!(payload["dailyGoal"], payload["settings"]["dailyGoal"]);
        assert_eq!(daily_goal_get_impl(&db, &project).unwrap()["snapshotPublication"], "published");
        assert_eq!(computer_words(&db, &project), 2);
    }
}
