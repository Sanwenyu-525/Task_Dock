//! 场景列表与保存/删除。

use super::*;

pub fn row_to_scene(row: &rusqlite::Row<'_>) -> rusqlite::Result<ComicScene> {
    let ref_image_path: String = row.get("ref_image_path")?;
    Ok(ComicScene {
        id: row.get("id")?,
        project_id: row.get("project_id")?,
        name: row.get("name")?,
        description: row.get("description")?,
        ref_image_exists: file_exists(&ref_image_path),
        ref_image_path,
        sort_order: row.get("sort_order")?,
        created_at: row.get("created_at")?,
        updated_at: row.get("updated_at")?,
    })
}

pub fn read_scene(conn: &Connection, id: &str) -> AppResult<ComicScene> {
    conn.query_row(
        "SELECT id, project_id, name, description, ref_image_path, sort_order,
                created_at, updated_at
         FROM comic_scenes WHERE id = ?1",
        params![id],
        row_to_scene,
    )
    .optional()?
    .ok_or_else(|| AppError::NotFound("场景不存在或已被删除".into()))
}

pub fn read_scene_in_project(
    conn: &Connection,
    project_id: &str,
    id: &str,
) -> AppResult<ComicScene> {
    conn.query_row(
        "SELECT id, project_id, name, description, ref_image_path, sort_order,
                created_at, updated_at
         FROM comic_scenes WHERE id = ?1 AND project_id = ?2",
        params![id, project_id],
        row_to_scene,
    )
    .optional()?
    .ok_or_else(|| AppError::NotFound("场景不存在或已被删除".into()))
}

pub fn comic_scene_list_impl(db: &Db, project_id: &str) -> AppResult<Vec<ComicScene>> {
    db.with_read(|conn| {
        ensure_comic_project(conn, project_id, false)?;
        read_scene_page(conn, project_id, MAX_LIST_ROWS as u32, 0)
    })
}

pub fn read_scene_page(
    conn: &Connection,
    project_id: &str,
    limit: u32,
    offset: u32,
) -> AppResult<Vec<ComicScene>> {
    let mut stmt = conn.prepare(
        "SELECT id, project_id, name, description, ref_image_path, sort_order,
                created_at, updated_at
         FROM comic_scenes WHERE project_id = ?1
         ORDER BY sort_order, created_at, id LIMIT ?2 OFFSET ?3",
    )?;
    let rows = stmt.query_map(params![project_id, limit, offset], row_to_scene)?;
    Ok(rows.collect::<rusqlite::Result<Vec<_>>>()?)
}

pub fn comic_scene_list_page_in_conn(
    conn: &Connection,
    project_id: &str,
    limit: u32,
    offset: u32,
) -> AppResult<(Vec<ComicScene>, u32)> {
    let total = conn.query_row(
        "SELECT COUNT(*) FROM comic_scenes WHERE project_id = ?1",
        [project_id],
        |row| row.get(0),
    )?;
    Ok((read_scene_page(conn, project_id, limit, offset)?, total))
}

pub fn comic_scene_save_impl(
    db: &Db,
    id: Option<String>,
    project_id: String,
    name: String,
    description: String,
    ref_image_path: Option<String>,
    sort_order: Option<i64>,
) -> AppResult<ComicScene> {
    let project_id = project_id.trim().to_string();
    if project_id.is_empty() {
        return Err(AppError::Validation("项目 ID 不能为空".into()));
    }
    let name = validate_text(&name, "场景名称", MAX_TITLE_CHARS, false)?;
    let description = validate_text(&description, "场景设定", MAX_LONG_TEXT_CHARS, true)?;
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
                    None => next_sort(conn, "comic_scenes", &project_id)?,
                };
                let id = uuid::Uuid::new_v4().to_string();
                conn.execute(
                    "INSERT INTO comic_scenes
                     (id, project_id, name, description, ref_image_path, sort_order,
                      created_at, updated_at)
                     VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?7)",
                    params![
                        id,
                        project_id,
                        name,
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
                        "SELECT project_id, sort_order FROM comic_scenes WHERE id = ?1",
                        params![id],
                        |row| Ok((row.get(0)?, row.get(1)?)),
                    )
                    .optional()?;
                let Some((owner, current_order)) = existing else {
                    return Err(AppError::NotFound("场景不存在或已被删除".into()));
                };
                if owner != project_id {
                    return Err(AppError::Validation("场景不属于当前项目".into()));
                }
                let order = match sort_order {
                    Some(value) => validate_sort_order(value)?,
                    None => current_order,
                };
                conn.execute(
                    "UPDATE comic_scenes
                     SET name = ?2, description = ?3, ref_image_path = ?4, sort_order = ?5,
                         updated_at = ?6
                     WHERE id = ?1 AND project_id = ?7",
                    params![
                        id,
                        name,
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
    db.with_read(|conn| read_scene(conn, &saved_id))
}

pub fn comic_scene_delete_impl(db: &Db, id: &str) -> AppResult<()> {
    db.with_conn(|conn| {
        let project_id = owner_project_id(conn, "comic_scenes", id)?;
        ensure_comic_project(conn, &project_id, true)?;
        conn.execute("DELETE FROM comic_scenes WHERE id = ?1", params![id])?;
        Ok(())
    })
}

// ── 素材与产物版本 ────────────────────────────────────────────────────
