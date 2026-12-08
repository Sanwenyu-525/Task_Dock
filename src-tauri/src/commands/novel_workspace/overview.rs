//! 小说概览聚合与项目字数目标，UI/CLI 共用连接内核心。
use super::*;

const MAX_TARGET_WORDS: i64 = 50_000_000;

pub fn novel_overview_stats_impl(db: &Db, project_id: &str) -> AppResult<NovelOverviewStats> {
    db.with_read(|conn| {
        let tx = conn.unchecked_transaction()?;
        let result = novel_overview_stats_in_conn(&tx, project_id)?;
        tx.commit()?;
        Ok(result)
    })
}

pub fn novel_overview_stats_in_conn(
    conn: &Connection,
    project_id: &str,
) -> AppResult<NovelOverviewStats> {
    let project_id = project_id.trim();
    if project_id.is_empty() {
        return Err(AppError::Validation("项目 ID 不能为空".into()));
    }
    // 归档项目仍然可读概览（只读不等于不可见）。
    ensure_novel_project(conn, &project_id, false)?;
    let count = |sql: &str| -> AppResult<i64> {
        Ok(conn.query_row(sql, params![project_id], |row| row.get::<_, i64>(0))?)
    };
    let volumes = count("SELECT COUNT(*) FROM novel_volumes WHERE project_id = ?1")?;
    let chapters = count("SELECT COUNT(*) FROM novel_active_chapters WHERE project_id = ?1")?;
    let words =
        count("SELECT COALESCE(SUM(word_count), 0) FROM novel_active_chapters WHERE project_id = ?1")?;
    let characters = count("SELECT COUNT(*) FROM novel_characters WHERE project_id = ?1")?;
    let worldviews = count("SELECT COUNT(*) FROM novel_worldview_entries WHERE project_id = ?1")?;
    let locations = conn.query_row(
        "SELECT COUNT(*) FROM novel_worldview_entries WHERE project_id = ?1 AND kind = 'location'",
        params![project_id],
        |row| row.get::<_, i64>(0),
    )?;
    let last_chapter: Option<NovelLastChapter> = conn
        .query_row(
            "SELECT c.id, c.title, COALESCE(v.title, ''), c.word_count, c.updated_at
             FROM novel_active_chapters c
             LEFT JOIN novel_volumes v ON v.id = c.volume_id AND v.project_id = c.project_id
             WHERE c.project_id = ?1
             ORDER BY c.updated_at DESC, c.id DESC
             LIMIT 1",
            params![project_id],
            |row| {
                Ok(NovelLastChapter {
                    chapter_id: row.get(0)?,
                    title: row.get(1)?,
                    volume_title: row.get(2)?,
                    word_count: row.get(3)?,
                    updated_at: row.get(4)?,
                })
            },
        )
        .optional()?;
    // julianday 支持带时区偏移的 ISO8601，和 updated_at 的存储格式一致。
    let (recent_chapters, recent_words): (i64, i64) = conn.query_row(
        "SELECT COUNT(*), COALESCE(SUM(word_count), 0) FROM novel_active_chapters
         WHERE project_id = ?1 AND julianday(updated_at) >= julianday('now', '-7 days')",
        params![project_id],
        |row| Ok((row.get(0)?, row.get(1)?)),
    )?;
    let target: Option<(i64, String)> = conn
        .query_row(
            "SELECT target_words, updated_at FROM novel_project_settings WHERE project_id = ?1",
            params![project_id],
            |row| Ok((row.get::<_, i64>(0)?, row.get::<_, String>(1)?)),
        )
        .optional()?;
    // 数据库允许零目标行；版本依据原行时间，展示上的 None 不得改变版本口径。
    let goal_revision = crate::agent_access::domains::revision::read_revision_snapshot(
        conn,
        "novel.project_goal",
        project_id,
        target.as_ref().map_or("", |(_, stamp)| stamp.as_str()),
    )?
    .revision;
    // 0 表示「未设置」：不能拿 0 当分母算完成率。
    let (target_words, target_updated_at) = match target {
        Some((value, stamp)) if value > 0 => (Some(value), Some(stamp)),
        _ => (None, None),
    };
    Ok(NovelOverviewStats {
        volumes,
        chapters,
        words,
        characters,
        locations,
        worldviews,
        recent_chapters,
        recent_words,
        last_chapter,
        target_words,
        target_updated_at,
        goal_revision,
    })
}

pub fn novel_project_goal_save_impl(db: &Db, project_id: &str, target_words: i64) -> AppResult<()> {
    novel_project_goal_save_checked_impl(db, project_id, target_words, None)
}

pub fn novel_project_goal_save_checked_impl(
    db: &Db,
    project_id: &str,
    target_words: i64,
    expected_revision: Option<i64>,
) -> AppResult<()> {
    db.with_transaction(|conn| {
        ensure_novel_project(conn, project_id.trim(), true)?;
        let before = novel_goal_updated_at(conn, project_id)?;
        if let Some(expected) = expected_revision {
            if crate::agent_access::domains::revision::read_revision_snapshot(
                conn,
                "novel.project_goal",
                project_id.trim(),
                &before,
            )?
            .revision
                != expected
            {
                return Err(AppError::Conflict(
                    "目标已被外部修改，请保留草稿并重新读取后提交".into(),
                ));
            }
        }
        novel_project_goal_save_in_conn(conn, project_id, target_words)?;
        let after = novel_goal_updated_at(conn, project_id)?;
        crate::agent_access::domains::revision::note_ui_write(
            conn,
            "novel.project_goal",
            project_id.trim(),
            &before,
            &after,
        )?;
        Ok(())
    })
}

/// 未设置目标时使用空业务时间；清除后的计数器也以空时间作为稳定基线。
pub fn novel_goal_updated_at(conn: &Connection, project_id: &str) -> AppResult<String> {
    Ok(conn
        .query_row(
            "SELECT updated_at FROM novel_project_settings WHERE project_id=?1",
            params![project_id.trim()],
            |row| row.get(0),
        )
        .optional()?
        .unwrap_or_default())
}

/// target_words=0 清除业务行，项目资源版本仍由调用方保留并推进。
pub fn novel_project_goal_save_in_conn(
    conn: &Connection,
    project_id: &str,
    target_words: i64,
) -> AppResult<()> {
    if !(0..=MAX_TARGET_WORDS).contains(&target_words) {
        return Err(AppError::Validation(format!(
            "全书目标字数需在 0 ~ {MAX_TARGET_WORDS} 之间（0 表示清除目标）"
        )));
    }
    let project_id = project_id.trim().to_string();
    if project_id.is_empty() {
        return Err(AppError::Validation("项目 ID 不能为空".into()));
    }
    ensure_novel_project(conn, &project_id, true)?;
    if target_words == 0 {
        conn.execute(
            "DELETE FROM novel_project_settings WHERE project_id = ?1",
            params![project_id],
        )?;
    } else {
        let now = now_iso();
        conn.execute(
            "INSERT INTO novel_project_settings (project_id, target_words, updated_at)
             VALUES (?1, ?2, ?3)
             ON CONFLICT(project_id) DO UPDATE SET
               target_words = excluded.target_words,
               updated_at = excluded.updated_at",
            params![project_id, target_words, now],
        )?;
    }
    Ok(())
}
