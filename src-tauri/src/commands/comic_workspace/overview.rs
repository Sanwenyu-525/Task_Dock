//! 项目概览统计聚合。

use super::*;

pub fn comic_overview_stats_impl(db: &Db, project_id: &str) -> AppResult<ComicOverviewStats> {
    let project_id = project_id.trim().to_string();
    if project_id.is_empty() {
        return Err(AppError::Validation("项目 ID 不能为空".into()));
    }
    db.with_read(|conn| {
        ensure_comic_project(conn, &project_id, false)?;

        let (episode_count, completed_episode_count): (i64, i64) = conn.query_row(
            "SELECT COUNT(*),
                    COALESCE(SUM(CASE WHEN status = 'done' THEN 1 ELSE 0 END), 0)
             FROM comic_episodes WHERE project_id = ?1",
            params![project_id],
            |r| Ok((r.get(0)?, r.get(1)?)),
        )?;

        let (
            shot_count,
            completed_shot_count,
            pending_shot_count,
            doing_shot_count,
            blocked_shot_count,
        ): (i64, i64, i64, i64, i64) = conn.query_row(
            "SELECT COUNT(*),
                    COALESCE(SUM(CASE WHEN status = 'done' THEN 1 ELSE 0 END), 0),
                    COALESCE(SUM(CASE WHEN status = 'todo' THEN 1 ELSE 0 END), 0),
                    COALESCE(SUM(CASE WHEN status = 'doing' THEN 1 ELSE 0 END), 0),
                    COALESCE(SUM(CASE WHEN status = 'blocked' THEN 1 ELSE 0 END), 0)
             FROM comic_shots WHERE project_id = ?1",
            params![project_id],
            |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?, r.get(4)?)),
        )?;

        let character_count: i64 = conn.query_row(
            "SELECT COUNT(*) FROM comic_characters WHERE project_id = ?1",
            params![project_id],
            |r| r.get(0),
        )?;
        let scene_count: i64 = conn.query_row(
            "SELECT COUNT(*) FROM comic_scenes WHERE project_id = ?1",
            params![project_id],
            |r| r.get(0),
        )?;

        let (media_count, adopted_media_count): (i64, i64) = conn.query_row(
            "SELECT COUNT(*),
                    COALESCE(SUM(CASE WHEN status = 'adopted' THEN 1 ELSE 0 END), 0)
             FROM comic_media_versions WHERE project_id = ?1",
            params![project_id],
            |r| Ok((r.get(0)?, r.get(1)?)),
        )?;

        // 最近一次领域数据更新时间；全空时 MAX 为 NULL，如实返回 None。
        // 五个 `updated_at` 都是同一 ISO8601 写入格式，字符串比较即时间先后。
        let updated_at: Option<String> = conn.query_row(
            "SELECT MAX(updated_at) FROM (
                 SELECT MAX(updated_at) AS updated_at FROM comic_episodes WHERE project_id = ?1
                 UNION ALL SELECT MAX(updated_at) FROM comic_shots WHERE project_id = ?1
                 UNION ALL SELECT MAX(updated_at) FROM comic_characters WHERE project_id = ?1
                 UNION ALL SELECT MAX(updated_at) FROM comic_scenes WHERE project_id = ?1
                 UNION ALL SELECT MAX(updated_at) FROM comic_media_versions WHERE project_id = ?1
             )",
            params![project_id],
            |r| r.get::<_, Option<String>>(0),
        )?;

        Ok(ComicOverviewStats {
            project_id,
            episode_count,
            completed_episode_count,
            shot_count,
            completed_shot_count,
            pending_shot_count,
            doing_shot_count,
            blocked_shot_count,
            character_count,
            scene_count,
            media_count,
            adopted_media_count,
            updated_at,
        })
    })
}

// ── 提示词模板与不可变版本（v96）──────────────────────────────────────

pub const PROMPT_VERSION_COLUMNS: &str = "id, template_id, version_no, content, variables_json, \
    content_hash, change_note, is_default, created_at";
