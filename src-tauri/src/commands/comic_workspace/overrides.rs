//! 每集角色形象覆盖。

use super::*;

pub fn read_override(
    conn: &Connection,
    episode_id: &str,
    character_id: &str,
) -> AppResult<Option<ComicEpisodeCharacterOverride>> {
    let sql = format!(
        "SELECT {OVERRIDE_COLUMNS} FROM comic_episode_character_overrides
         WHERE episode_id = ?1 AND character_id = ?2"
    );
    let row = conn
        .query_row(&sql, params![episode_id, character_id], |row| {
            let ref_image_path: String = row.get("ref_image_path")?;
            Ok((
                row.get::<_, String>("id")?,
                row.get::<_, String>("project_id")?,
                row.get::<_, String>("episode_id")?,
                row.get::<_, String>("character_id")?,
                row.get::<_, String>("role_in_episode")?,
                row.get::<_, String>("appearance_label")?,
                row.get::<_, String>("appearance_description")?,
                row.get::<_, String>("costume_description")?,
                row.get::<_, String>("hair_style_description")?,
                row.get::<_, String>("state_description")?,
                row.get::<_, String>("visual_prompt_override")?,
                ref_image_path,
                row.get::<_, String>("created_at")?,
                row.get::<_, String>("updated_at")?,
            ))
        })
        .optional()?;
    let Some((
        id,
        project_id,
        episode_id,
        character_id,
        role_in_episode,
        appearance_label,
        appearance_description,
        costume_description,
        hair_style_description,
        state_description,
        visual_prompt_override,
        ref_image_path,
        created_at,
        updated_at,
    )) = row
    else {
        return Ok(None);
    };
    Ok(Some(ComicEpisodeCharacterOverride {
        id,
        project_id,
        episode_id,
        character_id: character_id.clone(),
        role_in_episode,
        appearance_label,
        appearance_description,
        costume_description,
        hair_style_description,
        state_description,
        visual_prompt_override,
        ref_image_exists: file_exists(&ref_image_path),
        ref_image_path,
        character: read_character(conn, &character_id)?,
        created_at,
        updated_at,
    }))
}

/// 只返回「当前剧集有效出场角色」的覆盖记录；移出本集的角色即使保留覆盖行也不返回，
/// 避免前端把非出场角色当成可编辑对象。
pub fn comic_episode_character_override_list_impl(
    db: &Db,
    project_id: &str,
    episode_id: &str,
) -> AppResult<Vec<ComicEpisodeCharacterOverride>> {
    db.with_read(|conn| {
        ensure_comic_project(conn, project_id, false)?;
        ensure_episode_belongs(conn, project_id, episode_id)?;
        let raw: String = conn.query_row(
            "SELECT character_ids_json FROM comic_episodes WHERE id = ?1",
            params![episode_id],
            |row| row.get(0),
        )?;
        let mut out = Vec::new();
        for character_id in parse_id_array(&raw) {
            if let Some(record) = read_override(conn, episode_id, &character_id)? {
                out.push(record);
            }
        }
        Ok(out)
    })
}

/// 保存本集形象覆盖：事务内按 `(episode_id, character_id)` Upsert，只动覆盖表，
/// 绝不修改全局 `comic_characters`，也不影响其它剧集。
#[allow(clippy::too_many_arguments)]
pub fn comic_episode_character_override_save_impl(
    db: &Db,
    project_id: &str,
    episode_id: &str,
    character_id: &str,
    role_in_episode: String,
    appearance_label: String,
    appearance_description: String,
    costume_description: String,
    hair_style_description: String,
    state_description: String,
    visual_prompt_override: String,
    ref_image_path: String,
) -> AppResult<ComicEpisodeCharacterOverride> {
    let project_id = project_id.trim().to_string();
    let episode_id = episode_id.trim().to_string();
    let character_id = character_id.trim().to_string();
    if project_id.is_empty() || episode_id.is_empty() || character_id.is_empty() {
        return Err(AppError::Validation("项目、剧集与角色不能为空".into()));
    }
    let role_in_episode = validate_text(&role_in_episode, "本集定位", MAX_LONG_TEXT_CHARS, true)?;
    let appearance_label = validate_text(&appearance_label, "本集形象名称", MAX_TITLE_CHARS, true)?;
    let appearance_description = validate_multiline_text(
        &appearance_description,
        "本集外貌",
        MAX_LONG_TEXT_CHARS,
        true,
    )?;
    let costume_description =
        validate_multiline_text(&costume_description, "本集服装", MAX_LONG_TEXT_CHARS, true)?;
    let hair_style_description = validate_multiline_text(
        &hair_style_description,
        "本集发型",
        MAX_LONG_TEXT_CHARS,
        true,
    )?;
    let state_description =
        validate_multiline_text(&state_description, "本集状态", MAX_LONG_TEXT_CHARS, true)?;
    let visual_prompt_override = validate_multiline_text(
        &visual_prompt_override,
        "本集形象提示词",
        MAX_OVERRIDE_PROMPT_CHARS,
        true,
    )?;
    let ref_image_path = validate_ref_path(&ref_image_path, "本集参考图")?;

    db.with_transaction(|conn| {
        ensure_comic_project(conn, &project_id, true)?;
        ensure_episode_belongs(conn, &project_id, &episode_id)?;
        ensure_character_belongs(conn, &project_id, &character_id)?;
        let raw: String = conn.query_row(
            "SELECT character_ids_json FROM comic_episodes WHERE id = ?1",
            params![episode_id],
            |row| row.get(0),
        )?;
        if !parse_id_array(&raw).iter().any(|id| id == &character_id) {
            let name = character_name(conn, &character_id)?;
            return Err(AppError::Validation(format!(
                "角色「{name}」不在本集出场名单，请先在剧集中加入该角色再编辑本集形象"
            )));
        }
        let now = now_iso();
        conn.execute(
            "INSERT INTO comic_episode_character_overrides
             (id, project_id, episode_id, character_id, role_in_episode, appearance_label,
              appearance_description, costume_description, hair_style_description,
              state_description, visual_prompt_override, ref_image_path, created_at, updated_at)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?13)
             ON CONFLICT(episode_id, character_id) DO UPDATE SET
               role_in_episode = excluded.role_in_episode,
               appearance_label = excluded.appearance_label,
               appearance_description = excluded.appearance_description,
               costume_description = excluded.costume_description,
               hair_style_description = excluded.hair_style_description,
               state_description = excluded.state_description,
               visual_prompt_override = excluded.visual_prompt_override,
               ref_image_path = excluded.ref_image_path,
               updated_at = excluded.updated_at",
            params![
                uuid::Uuid::new_v4().to_string(),
                project_id,
                episode_id,
                character_id,
                role_in_episode,
                appearance_label,
                appearance_description,
                costume_description,
                hair_style_description,
                state_description,
                visual_prompt_override,
                ref_image_path,
                now
            ],
        )?;
        read_override(conn, &episode_id, &character_id)?
            .ok_or_else(|| AppError::NotFound("本集形象覆盖保存后未找到记录".into()))
    })
}

/// 删除本集覆盖 = 恢复全局档案；全局角色与其它剧集覆盖不受影响（幂等）。
pub fn comic_episode_character_override_delete_impl(
    db: &Db,
    project_id: &str,
    episode_id: &str,
    character_id: &str,
) -> AppResult<()> {
    let project_id = project_id.trim().to_string();
    let episode_id = episode_id.trim().to_string();
    let character_id = character_id.trim().to_string();
    if project_id.is_empty() || episode_id.is_empty() || character_id.is_empty() {
        return Err(AppError::Validation("项目、剧集与角色不能为空".into()));
    }
    db.with_conn(|conn| {
        ensure_comic_project(conn, &project_id, true)?;
        ensure_episode_belongs(conn, &project_id, &episode_id)?;
        ensure_character_belongs(conn, &project_id, &character_id)?;
        conn.execute(
            "DELETE FROM comic_episode_character_overrides
             WHERE episode_id = ?1 AND character_id = ?2",
            params![episode_id, character_id],
        )?;
        Ok(())
    })
}

// ── 场景 ──────────────────────────────────────────────────────────────
