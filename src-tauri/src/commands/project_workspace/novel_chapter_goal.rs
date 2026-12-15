//! 章级写作目标：与正文独立计版，目标随章节备份和恢复。

use super::*;

pub const MAX_CHAPTER_TARGET_WORDS: i64 = 50_000_000;
pub const MIGRATION_SQL: &str = include_str!("novel_chapter_goal/migration.sql");

/// `target_words=0` 清除目标；读取时未设置为 `None`。版本必须取自最近一次章节读取。
pub fn novel_chapter_goal_save_impl(
    db: &Db,
    project_id: &str,
    chapter_id: &str,
    target_words: i64,
    expected_revision: i64,
) -> AppResult<NovelChapterSummary> {
    db.with_transaction(|conn| {
        novel_chapter_goal_save_in_conn(
            conn,
            project_id,
            chapter_id,
            target_words,
            expected_revision,
        )
    })
}

/// CLI/领域入口复用；调用方须持有写事务，版本校验与保存才能原子提交。
pub fn novel_chapter_goal_save_in_conn(
    conn: &Connection,
    project_id: &str,
    chapter_id: &str,
    target_words: i64,
    expected_revision: i64,
) -> AppResult<NovelChapterSummary> {
    if !(0..=MAX_CHAPTER_TARGET_WORDS).contains(&target_words) {
        return Err(AppError::Validation(format!(
            "本章目标字数需在 0 ~ {MAX_CHAPTER_TARGET_WORDS} 之间（0 表示清除目标）"
        )));
    }
    if expected_revision < 0 {
        return Err(AppError::Validation("本章目标版本不能为负数".into()));
    }
    let project_id = project_id.trim();
    let chapter_id = chapter_id.trim();
    ensure_novel_project(conn, project_id, true)?;
    chapter_merge::ensure_active_chapter_in_conn(conn, project_id, chapter_id)?;
    let before = read_chapter_summary_in_project(conn, project_id, chapter_id)?;
    if before.goal_revision != expected_revision {
        return Err(AppError::Conflict(
            "chapter_goal_conflict: 本章目标已被其他保存更新，请保留草稿并重新读取后提交".into(),
        ));
    }
    let target = (target_words > 0).then_some(target_words);
    if before.target_words == target {
        return Ok(before);
    }
    // 不改正文更新时间、哈希或正文资源版本，避免干扰正文自动保存和最近编辑投影。
    conn.execute(
        "UPDATE novel_chapters SET target_words=?3, goal_revision=goal_revision+1
         WHERE project_id=?1 AND id=?2 AND goal_revision=?4",
        params![project_id, chapter_id, target, expected_revision],
    )?;
    read_chapter_summary_in_project(conn, project_id, chapter_id)
}

#[tauri::command]
pub fn novel_chapter_goal_save(
    db: State<'_, Arc<Db>>,
    project_id: String,
    chapter_id: String,
    target_words: i64,
    expected_revision: i64,
) -> AppResult<NovelChapterSaved> {
    Ok(NovelChapterSaved {
        chapter: novel_chapter_goal_save_impl(
            &db,
            &project_id,
            &chapter_id,
            target_words,
            expected_revision,
        )?,
    })
}

#[cfg(test)]
mod tests;
