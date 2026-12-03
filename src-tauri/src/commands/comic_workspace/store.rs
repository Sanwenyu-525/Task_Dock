//! 项目归属、排序号与行读取等共享仓储辅助。

use super::*;

pub fn file_exists(path: &str) -> bool {
    !path.is_empty() && Path::new(path).exists()
}

/// 漫剧专用门禁：只有 `kind = ai_comic` 的项目可读写；
/// `require_active` 为 true 时（所有写入）还要求 `status = active`；读取允许归档。
pub fn ensure_comic_project(
    conn: &Connection,
    project_id: &str,
    require_active: bool,
) -> AppResult<()> {
    let (kind, status): (String, String) = conn
        .query_row(
            "SELECT kind, status FROM workspace_projects WHERE id = ?1",
            params![project_id],
            |row| Ok((row.get(0)?, row.get(1)?)),
        )
        .optional()?
        .ok_or_else(|| AppError::NotFound(format!("工作空间项目不存在: {project_id}")))?;
    if kind != "ai_comic" {
        return Err(AppError::Validation(
            "该操作仅对 AI 漫剧项目开放".to_string(),
        ));
    }
    if require_active && status != "active" {
        return Err(AppError::Validation(
            "项目已归档，剧集/分镜/角色/素材只读；恢复为进行中后才能修改".to_string(),
        ));
    }
    Ok(())
}

pub fn owner_project_id(conn: &Connection, table: &str, id: &str) -> AppResult<String> {
    let sql = format!("SELECT project_id FROM {table} WHERE id = ?1");
    conn.query_row(&sql, params![id], |row| row.get(0))
        .optional()?
        .ok_or_else(|| AppError::NotFound("记录不存在或已被删除".into()))
}

pub fn ensure_episode_belongs(
    conn: &Connection,
    project_id: &str,
    episode_id: &str,
) -> AppResult<()> {
    let owner: Option<String> = conn
        .query_row(
            "SELECT project_id FROM comic_episodes WHERE id = ?1",
            params![episode_id],
            |r| r.get(0),
        )
        .optional()?;
    match owner {
        Some(owner) if owner == project_id => Ok(()),
        Some(_) => Err(AppError::Validation("剧集不属于当前项目".into())),
        None => Err(AppError::Validation("剧集不存在".into())),
    }
}

pub fn ensure_scene_belongs(conn: &Connection, project_id: &str, scene_id: &str) -> AppResult<()> {
    let owner: Option<String> = conn
        .query_row(
            "SELECT project_id FROM comic_scenes WHERE id = ?1",
            params![scene_id],
            |r| r.get(0),
        )
        .optional()?;
    match owner {
        Some(owner) if owner == project_id => Ok(()),
        Some(_) => Err(AppError::Validation("场景不属于当前项目".into())),
        None => Err(AppError::Validation("场景不存在".into())),
    }
}

pub fn ensure_characters_belong(
    conn: &Connection,
    project_id: &str,
    character_ids: &[String],
) -> AppResult<()> {
    for cid in character_ids {
        let owner: Option<String> = conn
            .query_row(
                "SELECT project_id FROM comic_characters WHERE id = ?1",
                params![cid],
                |r| r.get(0),
            )
            .optional()?;
        match owner {
            Some(owner) if owner == project_id => continue,
            Some(_) => return Err(AppError::Validation("关联角色不属于当前项目".into())),
            None => return Err(AppError::Validation("关联角色不存在".into())),
        }
    }
    Ok(())
}

pub fn next_sort(conn: &Connection, table: &str, project_id: &str) -> AppResult<i64> {
    let sql = format!("SELECT COALESCE(MAX(sort_order), -1) FROM {table} WHERE project_id = ?1");
    let max: i64 = conn.query_row(&sql, params![project_id], |r| r.get(0))?;
    Ok(max.saturating_add(1))
}

pub fn next_episode_no(conn: &Connection, project_id: &str) -> AppResult<i64> {
    let max: i64 = conn.query_row(
        "SELECT COALESCE(MAX(episode_no), 0) FROM comic_episodes WHERE project_id = ?1",
        params![project_id],
        |r| r.get(0),
    )?;
    Ok(max.saturating_add(1))
}

pub fn next_shot_no(conn: &Connection, episode_id: &str) -> AppResult<i64> {
    let max: i64 = conn.query_row(
        "SELECT COALESCE(MAX(shot_no), 0) FROM comic_shots WHERE episode_id = ?1",
        params![episode_id],
        |r| r.get(0),
    )?;
    Ok(max.saturating_add(1))
}

// ── 剧集 ──────────────────────────────────────────────────────────────

pub fn row_to_episode(
    conn: &Connection,
    row: &rusqlite::Row<'_>,
) -> rusqlite::Result<ComicEpisode> {
    let id: String = row.get("id")?;
    let character_ids_json: String = row.get("character_ids_json")?;
    let shot_count: i64 = conn
        .query_row(
            "SELECT COUNT(*) FROM comic_shots WHERE episode_id = ?1",
            params![id],
            |r| r.get(0),
        )
        .unwrap_or(0);
    Ok(ComicEpisode {
        id,
        project_id: row.get("project_id")?,
        episode_no: row.get("episode_no")?,
        title: row.get("title")?,
        synopsis: row.get("synopsis")?,
        script: row.get("script")?,
        status: row.get("status")?,
        progress: row.get("progress")?,
        character_ids: parse_id_array(&character_ids_json),
        shot_count,
        sort_order: row.get("sort_order")?,
        created_at: row.get("created_at")?,
        updated_at: row.get("updated_at")?,
    })
}

pub fn read_episode(conn: &Connection, id: &str) -> AppResult<ComicEpisode> {
    conn.query_row(
        "SELECT id, project_id, episode_no, title, synopsis, script, status, progress,
                character_ids_json, sort_order, created_at, updated_at
         FROM comic_episodes WHERE id = ?1",
        params![id],
        |row| row_to_episode(conn, row),
    )
    .optional()?
    .ok_or_else(|| AppError::NotFound("剧集不存在或已被删除".into()))
}
