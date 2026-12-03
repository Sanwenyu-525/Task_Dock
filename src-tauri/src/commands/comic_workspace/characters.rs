//! 角色列表与保存/删除。

use super::*;

pub fn row_to_character(row: &rusqlite::Row<'_>) -> rusqlite::Result<ComicCharacter> {
    let ref_image_path: String = row.get("ref_image_path")?;
    Ok(ComicCharacter {
        id: row.get("id")?,
        project_id: row.get("project_id")?,
        name: row.get("name")?,
        role: row.get("role")?,
        description: row.get("description")?,
        ref_image_exists: file_exists(&ref_image_path),
        ref_image_path,
        sort_order: row.get("sort_order")?,
        created_at: row.get("created_at")?,
        updated_at: row.get("updated_at")?,
    })
}

pub fn read_character(conn: &Connection, id: &str) -> AppResult<ComicCharacter> {
    conn.query_row(
        "SELECT id, project_id, name, role, description, ref_image_path, sort_order,
                created_at, updated_at
         FROM comic_characters WHERE id = ?1",
        params![id],
        row_to_character,
    )
    .optional()?
    .ok_or_else(|| AppError::NotFound("角色不存在或已被删除".into()))
}

pub fn read_character_in_project(
    conn: &Connection,
    project_id: &str,
    id: &str,
) -> AppResult<ComicCharacter> {
    conn.query_row(
        "SELECT id, project_id, name, role, description, ref_image_path, sort_order,
                created_at, updated_at
         FROM comic_characters WHERE id = ?1 AND project_id = ?2",
        params![id, project_id],
        row_to_character,
    )
    .optional()?
    .ok_or_else(|| AppError::NotFound("角色不存在或已被删除".into()))
}

pub fn comic_character_list_impl(db: &Db, project_id: &str) -> AppResult<Vec<ComicCharacter>> {
    db.with_read(|conn| {
        ensure_comic_project(conn, project_id, false)?;
        read_character_page(conn, project_id, MAX_LIST_ROWS as u32, 0)
    })
}

pub fn read_character_page(
    conn: &Connection,
    project_id: &str,
    limit: u32,
    offset: u32,
) -> AppResult<Vec<ComicCharacter>> {
    let mut stmt = conn.prepare(
        "SELECT id, project_id, name, role, description, ref_image_path, sort_order,
                created_at, updated_at
         FROM comic_characters WHERE project_id = ?1
         ORDER BY sort_order, created_at, id LIMIT ?2 OFFSET ?3",
    )?;
    let rows = stmt.query_map(params![project_id, limit, offset], row_to_character)?;
    Ok(rows.collect::<rusqlite::Result<Vec<_>>>()?)
}

pub fn comic_character_list_page_in_conn(
    conn: &Connection,
    project_id: &str,
    limit: u32,
    offset: u32,
) -> AppResult<(Vec<ComicCharacter>, u32)> {
    let total = conn.query_row(
        "SELECT COUNT(*) FROM comic_characters WHERE project_id = ?1",
        [project_id],
        |row| row.get(0),
    )?;
    Ok((read_character_page(conn, project_id, limit, offset)?, total))
}

pub fn comic_character_save_impl(
    db: &Db,
    id: Option<String>,
    project_id: String,
    name: String,
    role: String,
    description: String,
    ref_image_path: Option<String>,
    sort_order: Option<i64>,
) -> AppResult<ComicCharacter> {
    let project_id = project_id.trim().to_string();
    if project_id.is_empty() {
        return Err(AppError::Validation("项目 ID 不能为空".into()));
    }
    let name = validate_text(&name, "角色名称", MAX_TITLE_CHARS, false)?;
    let role = validate_text(&role, "角色定位", MAX_LONG_TEXT_CHARS, true)?;
    let description = validate_text(&description, "角色设定", MAX_LONG_TEXT_CHARS, true)?;
    let ref_image_path =
        validate_ref_path(ref_image_path.as_deref().unwrap_or_default(), "参考图")?;
    let id = id.map(|s| s.trim().to_string()).filter(|s| !s.is_empty());

    let saved_id = db.with_conn(|conn| {
        ensure_comic_project(conn, &project_id, true)?;
        let now = now_iso();
        match id {
            None => {
                let order = match sort_order {
                    Some(value) => validate_sort_order(value)?,
                    None => next_sort(conn, "comic_characters", &project_id)?,
                };
                let id = uuid::Uuid::new_v4().to_string();
                conn.execute(
                    "INSERT INTO comic_characters
                     (id, project_id, name, role, description, ref_image_path, sort_order,
                      created_at, updated_at)
                     VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?8)",
                    params![
                        id,
                        project_id,
                        name,
                        role,
                        description,
                        ref_image_path,
                        order,
                        now
                    ],
                )?;
                Ok::<String, AppError>(id)
            }
            Some(id) => {
                let existing: Option<(String, i64)> = conn
                    .query_row(
                        "SELECT project_id, sort_order FROM comic_characters WHERE id = ?1",
                        params![id],
                        |row| Ok((row.get(0)?, row.get(1)?)),
                    )
                    .optional()?;
                let Some((owner, current_order)) = existing else {
                    return Err(AppError::NotFound("角色不存在或已被删除".into()));
                };
                if owner != project_id {
                    return Err(AppError::Validation("角色不属于当前项目".into()));
                }
                let order = match sort_order {
                    Some(value) => validate_sort_order(value)?,
                    None => current_order,
                };
                conn.execute(
                    "UPDATE comic_characters
                     SET name = ?2, role = ?3, description = ?4, ref_image_path = ?5,
                         sort_order = ?6, updated_at = ?7
                     WHERE id = ?1 AND project_id = ?8",
                    params![
                        id,
                        name,
                        role,
                        description,
                        ref_image_path,
                        order,
                        now,
                        project_id
                    ],
                )?;
                Ok::<String, AppError>(id)
            }
        }
    })?;
    db.with_read(|conn| read_character(conn, &saved_id))
}

pub fn comic_character_delete_impl(db: &Db, id: &str) -> AppResult<()> {
    db.with_transaction(|conn| {
        let project_id = owner_project_id(conn, "comic_characters", id)?;
        ensure_comic_project(conn, &project_id, true)?;
        // 删除全局角色的同事务清理（P0）：剧集出场名单、镜头角色列表、本集形象覆盖。
        // 不清理会留下无法解释的悬空 ID（前端只能降级展示，用户无法判断数据是否有效）。
        // 素材版本的 character_id 由外键置空。
        prune_character_refs(
            conn,
            "comic_episodes",
            "character_ids_json",
            &project_id,
            id,
        )?;
        prune_character_refs(conn, "comic_shots", "character_ids_json", &project_id, id)?;
        conn.execute(
            "DELETE FROM comic_episode_character_overrides WHERE character_id = ?1",
            params![id],
        )?;
        conn.execute(
            "DELETE FROM comic_characters WHERE id = ?1 AND project_id = ?2",
            params![id, project_id],
        )?;
        Ok(())
    })
}

/// 从 `table.column` 的 JSON ID 数组里移除指定角色；只有真正变化时才写回。
/// 表名/列名来自本文件内的字面量，不接受外部输入。
pub fn prune_character_refs(
    conn: &Connection,
    table: &str,
    json_column: &str,
    project_id: &str,
    character_id: &str,
) -> AppResult<()> {
    let sql = format!("SELECT id, {json_column} FROM {table} WHERE project_id = ?1");
    let mut stmt = conn.prepare(&sql)?;
    let rows = stmt.query_map(params![project_id], |row| {
        Ok((row.get::<_, String>(0)?, row.get::<_, String>(1)?))
    })?;
    let mut updates: Vec<(String, String)> = Vec::new();
    for row in rows {
        let (row_id, raw) = row?;
        let ids = parse_id_array(&raw);
        if !ids.iter().any(|existing| existing == character_id) {
            continue;
        }
        let filtered: Vec<String> = ids
            .into_iter()
            .filter(|existing| existing != character_id)
            .collect();
        updates.push((row_id, serialize_id_array(&filtered)?));
    }
    drop(stmt);
    for (row_id, json) in updates {
        let sql = format!("UPDATE {table} SET {json_column} = ?2 WHERE id = ?1");
        conn.execute(&sql, params![row_id, json])?;
    }
    Ok(())
}

// ── 每集角色形象覆盖（v96）────────────────────────────────────────────

pub const OVERRIDE_COLUMNS: &str = "id, project_id, episode_id, character_id, role_in_episode, \
    appearance_label, appearance_description, costume_description, hair_style_description, \
    state_description, visual_prompt_override, ref_image_path, created_at, updated_at";
