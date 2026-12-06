//! 剧集列表/读取/保存/删除/排序。

use super::*;

mod production;
pub use production::*;

pub fn comic_episode_list_impl(db: &Db, project_id: &str) -> AppResult<Vec<ComicEpisode>> {
    db.with_read(|conn| {
        let (rows, _total) =
            comic_episode_list_page_in_conn(conn, project_id, MAX_LIST_ROWS as u32, 0)?;
        Ok(rows)
    })
}

/// 剧集分页读取（Agent 领域入口共用；调用方持有读连接）。
/// 返回 `(当前页, 真实总数)`；行模型仍含 `script`，Agent DTO 负责裁掉正文。
pub fn comic_episode_list_page_in_conn(
    conn: &Connection,
    project_id: &str,
    limit: u32,
    offset: u32,
) -> AppResult<(Vec<ComicEpisode>, u32)> {
    ensure_comic_project(conn, project_id, false)?;
    let total: i64 = conn.query_row(
        "SELECT COUNT(*) FROM comic_episodes WHERE project_id = ?1",
        params![project_id],
        |r| r.get(0),
    )?;
    let mut stmt = conn.prepare(
        "SELECT id, project_id, episode_no, title, synopsis, script, status, progress,
                character_ids_json, sort_order, created_at, updated_at
         FROM comic_episodes WHERE project_id = ?1
         ORDER BY sort_order, created_at, id
         LIMIT ?2 OFFSET ?3",
    )?;
    let rows = stmt.query_map(params![project_id, limit as i64, offset as i64], |row| {
        row_to_episode(conn, row)
    })?;
    let mut out = Vec::new();
    for row in rows {
        out.push(row.map_err(AppError::from)?);
    }
    Ok((out, total.max(0) as u32))
}

pub fn comic_episode_get_impl(db: &Db, id: &str) -> AppResult<ComicEpisode> {
    db.with_read(|conn| {
        let project_id = owner_project_id(conn, "comic_episodes", id)?;
        ensure_comic_project(conn, &project_id, false)?;
        read_episode(conn, id)
    })
}

/// Agent 单集读取的项目作用域入口：跨项目与不存在统一为同一条不可访问错误。
pub fn read_episode_in_project(
    conn: &Connection,
    project_id: &str,
    episode_id: &str,
) -> AppResult<ComicEpisode> {
    ensure_comic_project(conn, project_id, false)?;
    let owner: Option<String> = conn
        .query_row(
            "SELECT project_id FROM comic_episodes WHERE id = ?1",
            params![episode_id],
            |row| row.get(0),
        )
        .optional()?;
    match owner {
        Some(owner) if owner == project_id => read_episode(conn, episode_id),
        _ => Err(AppError::NotFound("剧集不存在或已被删除".into())),
    }
}

#[allow(clippy::too_many_arguments)]
pub fn comic_episode_save_impl(
    db: &Db,
    id: Option<String>,
    project_id: String,
    episode_no: Option<i64>,
    title: String,
    synopsis: String,
    script: String,
    status: String,
    progress: i64,
    character_ids: Option<Vec<String>>,
    sort_order: Option<i64>,
) -> AppResult<ComicEpisode> {
    comic_episode_save_with_token_impl(
        db,
        id,
        project_id,
        episode_no,
        title,
        synopsis,
        script,
        status,
        progress,
        character_ids,
        sort_order,
        None,
    )
}

/// UI 剧集保存的带外部变更令牌版本。
///
/// `expected_updated_at` 为 `None` 时保持旧调用语义（兼容测试与内部调用）；
/// UI 更新必须传入打开编辑器时的 `updatedAt`，避免 Agent 写入后被旧页面静默覆盖。
#[allow(clippy::too_many_arguments)]
pub fn comic_episode_save_with_token_impl(
    db: &Db,
    id: Option<String>,
    project_id: String,
    episode_no: Option<i64>,
    title: String,
    synopsis: String,
    script: String,
    status: String,
    progress: i64,
    character_ids: Option<Vec<String>>,
    sort_order: Option<i64>,
    expected_updated_at: Option<String>,
) -> AppResult<ComicEpisode> {
    let project_id = project_id.trim().to_string();
    if project_id.is_empty() {
        return Err(AppError::Validation("项目 ID 不能为空".into()));
    }
    let expected_updated_at = expected_updated_at
        .map(|value| value.trim().to_string())
        .filter(|value| !value.is_empty());
    let is_new = id
        .as_deref()
        .map(str::trim)
        .map(|value| value.is_empty())
        .unwrap_or(true);
    if is_new && expected_updated_at.is_some() {
        return Err(AppError::Validation("新建剧集不能提供外部变更令牌".into()));
    }
    let title = validate_text(&title, "剧集标题", MAX_TITLE_CHARS, false)?;
    let synopsis = validate_text(&synopsis, "剧情简介", MAX_LONG_TEXT_CHARS, true)?;
    let script = validate_script_body(&script)?;
    let status = validate_enum(&status, "剧集状态", EPISODE_STATUSES)?;
    if !(0..=100).contains(&progress) {
        return Err(AppError::Validation("制作进度必须在 0–100 之间".into()));
    }
    let episode_no = episode_no.unwrap_or(0).max(0);
    let character_ids = validate_id_list(character_ids, "出场角色", MAX_REF_COUNT)?;
    let character_ids_json = serialize_id_array(&character_ids)?;
    let id = id.map(|s| s.trim().to_string()).filter(|s| !s.is_empty());

    let saved_id = db.with_transaction(|conn| {
        ensure_comic_project(conn, &project_id, true)?;
        ensure_characters_belong(conn, &project_id, &character_ids)?;
        let now = now_iso();
        match id {
            None => {
                let order = match sort_order {
                    Some(value) => validate_sort_order(value)?,
                    None => next_sort(conn, "comic_episodes", &project_id)?,
                };
                let no = if episode_no == 0 {
                    next_episode_no(conn, &project_id)?
                } else {
                    episode_no
                };
                let id = uuid::Uuid::new_v4().to_string();
                conn.execute(
                    "INSERT INTO comic_episodes
                     (id, project_id, episode_no, title, synopsis, script, status, progress,
                      character_ids_json, sort_order, created_at, updated_at)
                     VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?11)",
                    params![
                        id,
                        project_id,
                        no,
                        title,
                        synopsis,
                        script,
                        status,
                        progress,
                        character_ids_json,
                        order,
                        now
                    ],
                )?;
                // UI 新建即建立 revision=0 基线，后续 UI 修改由 note_ui_write 推进。
                let ui_principal =
                    crate::agent_access::Principal::local(crate::agent_access::Source::Ui);
                crate::agent_access::domains::revision::ensure_baseline(
                    conn,
                    "comic.episode",
                    &id,
                    &ui_principal,
                    &now,
                )?;
                Ok::<String, AppError>(id)
            }
            Some(id) => {
                let existing: Option<(String, i64, String, String)> = conn
                    .query_row(
                        "SELECT project_id, sort_order, character_ids_json, updated_at
                         FROM comic_episodes WHERE id = ?1",
                        params![id],
                        |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?, row.get(3)?)),
                    )
                    .optional()?;
                let Some((owner, current_order, current_characters, current_updated_at)) = existing
                else {
                    return Err(AppError::NotFound("剧集不存在或已被删除".into()));
                };
                if owner != project_id {
                    return Err(AppError::Validation("剧集不属于当前项目".into()));
                }
                if let Some(expected) = expected_updated_at.as_deref() {
                    if expected != current_updated_at {
                        return Err(AppError::Conflict(
                            "剧集已在其他窗口或 Agent 修改，请重新载入后再保存".into(),
                        ));
                    }
                }
                // P0：仍有镜头引用时不允许把角色移出本集名单（否则镜头会出现不可解释的
                // 「角色不在本集」状态）。形象覆盖保留不删：重新加入本集时用户的自定义还在。
                let previous_ids = parse_id_array(&current_characters);
                for removed in previous_ids
                    .iter()
                    .filter(|cid| !character_ids.contains(cid))
                {
                    let referencing = count_shots_referencing(conn, &id, removed)?;
                    if referencing > 0 {
                        let name = character_name(conn, removed)?;
                        return Err(AppError::Validation(format!(
                            "角色「{name}」仍被本集 {referencing} 个镜头引用，不能移出本集；\
                             请先在「分镜」模块修改这些镜头的出场角色"
                        )));
                    }
                }
                let order = match sort_order {
                    Some(value) => validate_sort_order(value)?,
                    None => current_order,
                };
                let no = if episode_no == 0 {
                    conn.query_row(
                        "SELECT episode_no FROM comic_episodes WHERE id = ?1",
                        params![id],
                        |r| r.get(0),
                    )?
                } else {
                    episode_no
                };
                conn.execute(
                    "UPDATE comic_episodes
                     SET episode_no = ?2, title = ?3, synopsis = ?4, script = ?5,
                         status = ?6, progress = ?7, character_ids_json = ?8,
                         sort_order = ?9, updated_at = ?10
                     WHERE id = ?1 AND project_id = ?11",
                    params![
                        id,
                        no,
                        title,
                        synopsis,
                        script,
                        status,
                        progress,
                        character_ids_json,
                        order,
                        now,
                        project_id
                    ],
                )?;
                // UI 修改与业务行同事务推进版本；否则 Agent 基于旧 revision 写入时
                // 无法发现 UI 已经改过。
                crate::agent_access::domains::revision::note_ui_write(
                    conn,
                    "comic.episode",
                    &id,
                    &current_updated_at,
                    &now,
                )?;
                Ok::<String, AppError>(id)
            }
        }
    })?;
    db.with_read(|conn| read_episode(conn, &saved_id))
}

/// Agent 剧本全文替换：只改正文与 `updated_at`，不改剧集元数据。
///
/// 该函数不判断 Agent 的 240 KiB 上限或项目状态；调用方必须在事务内
/// 先做版本/作用域检查，再调用本函数。返回实际的 `updated_at`，
/// 供 revision 推进使用。
pub fn comic_episode_script_update_in_conn(
    conn: &Connection,
    project_id: &str,
    episode_id: &str,
    script: &str,
) -> AppResult<String> {
    let script = validate_script_body(script)?;
    let updated_at = now_iso();
    let changed = conn.execute(
        "UPDATE comic_episodes
         SET script = ?3, updated_at = ?4
         WHERE id = ?1 AND project_id = ?2",
        params![episode_id, project_id, script, updated_at],
    )?;
    if changed == 0 {
        return Err(AppError::NotFound("剧集不存在".into()));
    }
    Ok(updated_at)
}

pub fn comic_episode_delete_impl(db: &Db, id: &str) -> AppResult<()> {
    db.with_conn(|conn| {
        let project_id = owner_project_id(conn, "comic_episodes", id)?;
        ensure_comic_project(conn, &project_id, true)?;
        // 镜头与镜头下素材版本由外键级联删除；用户素材原文件不动。
        conn.execute("DELETE FROM comic_episodes WHERE id = ?1", params![id])?;
        Ok(())
    })
}

/// 剧集排序：按传入 ID 顺序重写 sort_order；ID 必须全部属于本项目。
pub fn comic_episode_reorder_impl(
    db: &Db,
    project_id: &str,
    episode_ids: Vec<String>,
) -> AppResult<Vec<ComicEpisode>> {
    let project_id = project_id.trim().to_string();
    if project_id.is_empty() {
        return Err(AppError::Validation("项目 ID 不能为空".into()));
    }
    db.with_transaction(|conn| {
        ensure_comic_project(conn, &project_id, true)?;
        for (index, episode_id) in episode_ids.iter().enumerate() {
            let existing: Option<(String, String)> = conn
                .query_row(
                    "SELECT project_id, updated_at FROM comic_episodes WHERE id = ?1",
                    params![episode_id],
                    |r| Ok((r.get(0)?, r.get(1)?)),
                )
                .optional()?;
            match existing {
                Some((owner, current_updated_at)) if owner == project_id => {
                    let now = now_iso();
                    conn.execute(
                        "UPDATE comic_episodes SET sort_order = ?2, updated_at = ?3 WHERE id = ?1",
                        params![episode_id, index as i64, now],
                    )?;
                    // 排序也改变剧集行的 updated_at；与 UI 保存一致推进版本，
                    // 避免 Agent 读到的 revision 把多次排序折叠成一次。
                    crate::agent_access::domains::revision::note_ui_write(
                        conn,
                        "comic.episode",
                        episode_id,
                        &current_updated_at,
                        &now,
                    )?;
                }
                Some(_) => return Err(AppError::Validation("剧集不属于当前项目".into())),
                None => return Err(AppError::NotFound("剧集不存在或已被删除".into())),
            }
        }
        Ok(())
    })?;
    comic_episode_list_impl(db, &project_id)
}

// ── 分镜 ──────────────────────────────────────────────────────────────
