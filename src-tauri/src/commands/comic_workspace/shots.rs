//! 分镜列表/读取/补丁保存/删除/排序。

use super::*;

pub fn row_to_shot(row: &rusqlite::Row<'_>) -> rusqlite::Result<ComicShot> {
    let character_ids_json: String = row.get("character_ids_json")?;
    let asset_refs_json: String = row.get("asset_refs_json")?;
    Ok(ComicShot {
        id: row.get("id")?,
        project_id: row.get("project_id")?,
        episode_id: row.get("episode_id")?,
        shot_no: row.get("shot_no")?,
        description: row.get("description")?,
        character_ids: parse_id_array(&character_ids_json),
        scene_id: row.get("scene_id")?,
        dialogue: row.get("dialogue")?,
        shot_size: row.get("shot_size")?,
        camera_move: row.get("camera_move")?,
        duration_sec: row.get("duration_sec")?,
        status: row.get("status")?,
        asset_refs: parse_id_array(&asset_refs_json),
        note: row.get("note")?,
        sort_order: row.get("sort_order")?,
        created_at: row.get("created_at")?,
        updated_at: row.get("updated_at")?,
    })
}

pub fn read_shot(conn: &Connection, id: &str) -> AppResult<ComicShot> {
    conn.query_row(
        "SELECT id, project_id, episode_id, shot_no, description, character_ids_json,
                scene_id, dialogue, shot_size, camera_move, duration_sec, status,
                asset_refs_json, note, sort_order, created_at, updated_at
         FROM comic_shots WHERE id = ?1",
        params![id],
        row_to_shot,
    )
    .optional()?
    .ok_or_else(|| AppError::NotFound("镜头不存在或已被删除".into()))
}

pub fn comic_shot_list_impl(
    db: &Db,
    project_id: &str,
    episode_id: Option<String>,
) -> AppResult<Vec<ComicShot>> {
    db.with_read(|conn| {
        let (rows, _total) = comic_shot_list_page_in_conn(
            conn,
            project_id,
            episode_id.as_deref(),
            MAX_LIST_ROWS as u32,
            0,
        )?;
        Ok(rows)
    })
}

/// 分镜分页读取（Agent 领域入口共用；调用方持有读连接）。
pub fn comic_shot_list_page_in_conn(
    conn: &Connection,
    project_id: &str,
    episode_id: Option<&str>,
    limit: u32,
    offset: u32,
) -> AppResult<(Vec<ComicShot>, u32)> {
    ensure_comic_project(conn, project_id, false)?;
    if let Some(episode_id) = episode_id.filter(|s| !s.is_empty()) {
        ensure_episode_belongs(conn, project_id, episode_id)?;
    }
    let total: i64 = conn.query_row(
        "SELECT COUNT(*) FROM comic_shots
         WHERE project_id = ?1 AND (?2 IS NULL OR episode_id = ?2)",
        params![project_id, episode_id],
        |r| r.get(0),
    )?;
    let mut stmt = conn.prepare(
        "SELECT id, project_id, episode_id, shot_no, description, character_ids_json,
                scene_id, dialogue, shot_size, camera_move, duration_sec, status,
                asset_refs_json, note, sort_order, created_at, updated_at
         FROM comic_shots
         WHERE project_id = ?1 AND (?2 IS NULL OR episode_id = ?2)
         ORDER BY episode_id, sort_order, created_at, id
         LIMIT ?3 OFFSET ?4",
    )?;
    let rows = stmt.query_map(
        params![project_id, episode_id, limit as i64, offset as i64],
        row_to_shot,
    )?;
    let mut out = Vec::new();
    for row in rows {
        out.push(row.map_err(AppError::from)?);
    }
    Ok((out, total.max(0) as u32))
}

pub fn comic_shot_get_impl(db: &Db, id: &str) -> AppResult<ComicShot> {
    db.with_read(|conn| {
        let project_id = owner_project_id(conn, "comic_shots", id)?;
        ensure_comic_project(conn, &project_id, false)?;
        read_shot(conn, id)
    })
}

/// Agent 分镜局部更新参数：`None` 表示保持原值，`Some` 表示本次显式提交。
///
/// `scene_id = Some("")` 表示解除场景关联；`character_ids = Some([])` 表示清空
/// 出场角色。`episode_id` / `shot_no` / `sort_order` / 历史 `asset_refs_json`
/// 不在可写范围内：剧集归属与排序由 UI 的独立操作维护，正式素材关联走
/// `comic_media_versions.shot_id`。
#[derive(Clone, Debug, Default)]
pub struct ComicShotPatch {
    pub description: Option<String>,
    pub character_ids: Option<Vec<String>>,
    pub scene_id: Option<String>,
    pub dialogue: Option<String>,
    pub shot_size: Option<String>,
    pub camera_move: Option<String>,
    pub duration_sec: Option<f64>,
    pub status: Option<String>,
    pub note: Option<String>,
}

impl ComicShotPatch {
    pub(crate) fn is_empty(&self) -> bool {
        self.description.is_none()
            && self.character_ids.is_none()
            && self.scene_id.is_none()
            && self.dialogue.is_none()
            && self.shot_size.is_none()
            && self.camera_move.is_none()
            && self.duration_sec.is_none()
            && self.status.is_none()
            && self.note.is_none()
    }
}

/// 项目作用域读取单条分镜；不存在与跨项目统一返回 NotFound，避免探测归属。
pub fn read_shot_in_project(
    conn: &Connection,
    project_id: &str,
    shot_id: &str,
) -> AppResult<ComicShot> {
    ensure_comic_project(conn, project_id, false)?;
    let owner: Option<String> = conn
        .query_row(
            "SELECT project_id FROM comic_shots WHERE id = ?1",
            params![shot_id],
            |row| row.get(0),
        )
        .optional()?;
    match owner {
        Some(owner) if owner == project_id => read_shot(conn, shot_id),
        _ => Err(AppError::NotFound("镜头不存在或已被删除".into())),
    }
}

/// 分镜局部写入的业务校验与 SQL 更新（Agent / UI 共用）。
///
/// 只更新可写字段，`episode_id`、`shot_no`、`sort_order` 与历史素材引用保持原值；
/// 写入门禁、角色本集名单和场景归属校验与 UI 保存一致。返回 `(saved_at, updated)`。
pub fn comic_shot_update_in_conn(
    conn: &Connection,
    project_id: &str,
    shot_id: &str,
    patch: &ComicShotPatch,
) -> AppResult<(String, ComicShot)> {
    ensure_comic_project(conn, project_id, true)?;
    if patch.is_empty() {
        return Err(AppError::Validation(
            "至少提交一个可修改字段（description/characterIds/sceneId/dialogue/shotSize/cameraMove/durationSec/status/note）".into(),
        ));
    }
    let before = read_shot_in_project(conn, project_id, shot_id)?;

    let mut description = before.description.clone();
    if let Some(value) = patch.description.as_deref() {
        description = validate_text(value, "镜头描述", MAX_LONG_TEXT_CHARS, true)?;
    }
    let mut dialogue = before.dialogue.clone();
    if let Some(value) = patch.dialogue.as_deref() {
        dialogue = validate_text(value, "台词", MAX_LONG_TEXT_CHARS, true)?;
    }
    let mut shot_size = before.shot_size.clone();
    if let Some(value) = patch.shot_size.as_deref() {
        shot_size = validate_text(value, "景别", MAX_TITLE_CHARS, true)?;
    }
    let mut camera_move = before.camera_move.clone();
    if let Some(value) = patch.camera_move.as_deref() {
        camera_move = validate_text(value, "运镜说明", MAX_LONG_TEXT_CHARS, true)?;
    }
    let mut note = before.note.clone();
    if let Some(value) = patch.note.as_deref() {
        note = validate_text(value, "备注", MAX_LONG_TEXT_CHARS, true)?;
    }
    let mut status = before.status.clone();
    if let Some(value) = patch.status.as_deref() {
        status = validate_enum(value, "镜头状态", SHOT_STATUSES)?;
    }
    let mut duration_sec = before.duration_sec;
    if let Some(value) = patch.duration_sec {
        if !value.is_finite() || value < 0.0 {
            return Err(AppError::Validation("预计时长必须是非负有限数字".into()));
        }
        duration_sec = value;
    }

    let mut character_ids = before.character_ids.clone();
    if let Some(value) = patch.character_ids.as_ref() {
        character_ids = validate_id_list(Some(value.clone()), "出场角色", MAX_REF_COUNT)?;
        // 只在显式修改角色时校验本集名单；未修改的历史镜头不因剧集名单后续
        // 收缩而被 Agent 写入误伤。
        ensure_episode_characters_belong(conn, project_id, &before.episode_id, &character_ids)?;
    }

    let mut scene_id = before.scene_id.clone();
    if let Some(value) = patch.scene_id.as_deref() {
        let value = value.trim();
        scene_id = if value.is_empty() {
            None
        } else {
            ensure_scene_belongs(conn, project_id, value)?;
            Some(value.to_string())
        };
    }

    let character_ids_json = serialize_id_array(&character_ids)?;
    let saved_at = now_iso();
    conn.execute(
        "UPDATE comic_shots
         SET description = ?2, character_ids_json = ?3, scene_id = ?4, dialogue = ?5,
             shot_size = ?6, camera_move = ?7, duration_sec = ?8, status = ?9,
             note = ?10, updated_at = ?11
         WHERE id = ?1 AND project_id = ?12",
        params![
            shot_id,
            description,
            character_ids_json,
            scene_id,
            dialogue,
            shot_size,
            camera_move,
            duration_sec,
            status,
            note,
            saved_at,
            project_id
        ],
    )?;
    let updated = read_shot(conn, shot_id)?;
    Ok((saved_at, updated))
}

#[allow(clippy::too_many_arguments)]
pub fn comic_shot_save_impl(
    db: &Db,
    id: Option<String>,
    project_id: String,
    episode_id: String,
    shot_no: Option<i64>,
    description: String,
    character_ids: Option<Vec<String>>,
    scene_id: Option<String>,
    dialogue: String,
    shot_size: String,
    camera_move: String,
    duration_sec: Option<f64>,
    status: String,
    asset_refs: Option<Vec<String>>,
    note: String,
    sort_order: Option<i64>,
) -> AppResult<ComicShot> {
    let project_id = project_id.trim().to_string();
    if project_id.is_empty() {
        return Err(AppError::Validation("项目 ID 不能为空".into()));
    }
    let episode_id = episode_id.trim().to_string();
    if episode_id.is_empty() {
        return Err(AppError::Validation("镜头必须归属剧集".into()));
    }
    let description = validate_text(&description, "镜头描述", MAX_LONG_TEXT_CHARS, true)?;
    let dialogue = validate_text(&dialogue, "台词", MAX_LONG_TEXT_CHARS, true)?;
    let shot_size = validate_text(&shot_size, "景别", MAX_TITLE_CHARS, true)?;
    let camera_move = validate_text(&camera_move, "运镜说明", MAX_LONG_TEXT_CHARS, true)?;
    let note = validate_text(&note, "备注", MAX_LONG_TEXT_CHARS, true)?;
    let status = validate_enum(&status, "镜头状态", SHOT_STATUSES)?;
    let duration_sec = duration_sec.unwrap_or(0.0).max(0.0);
    if !duration_sec.is_finite() {
        return Err(AppError::Validation("预计时长非法".into()));
    }
    let character_ids = validate_id_list(character_ids, "出场角色", MAX_REF_COUNT)?;
    // `asset_refs_json` 是历史遗留列（实际存的是文件绝对路径，不是素材版本 ID）。
    // 正式关联已统一为 `comic_media_versions.shot_id`：新前端不再提交该字段，
    // 因此 `None` 必须「保持原值」，不能写成空数组清空历史引用。
    let asset_refs = validate_legacy_asset_refs(asset_refs)?;
    let scene_id = match scene_id {
        None => None,
        Some(raw) => {
            let raw = raw.trim().to_string();
            if raw.is_empty() {
                None
            } else {
                Some(raw)
            }
        }
    };
    let character_ids_json = serialize_id_array(&character_ids)?;
    let id = id.map(|s| s.trim().to_string()).filter(|s| !s.is_empty());

    let saved_id = db.with_transaction(|conn| {
        ensure_comic_project(conn, &project_id, true)?;
        // P0：分镜只能引用「本集出场名单」内的角色；跨集/未登记角色一律拒绝。
        // 历史数据已在 v96 迁移中按「剧集名单 ∪ 本集镜头角色」回填，不会被新校验卡住。
        ensure_episode_characters_belong(conn, &project_id, &episode_id, &character_ids)?;
        if let Some(scene_id) = scene_id.as_deref() {
            ensure_scene_belongs(conn, &project_id, scene_id)?;
        }
        let now = now_iso();
        match id {
            None => {
                let order = match sort_order {
                    Some(value) => validate_sort_order(value)?,
                    None => next_sort(conn, "comic_shots", &project_id)?,
                };
                let no = match shot_no {
                    Some(value) if value > 0 => value,
                    _ => next_shot_no(conn, &episode_id)?,
                };
                // 新建镜头没有历史引用：未提交时按空数组落库。
                let asset_refs_json = match &asset_refs {
                    Some(refs) => serialize_id_array(refs)?,
                    None => "[]".to_string(),
                };
                let id = uuid::Uuid::new_v4().to_string();
                conn.execute(
                    "INSERT INTO comic_shots
                     (id, project_id, episode_id, shot_no, description, character_ids_json,
                      scene_id, dialogue, shot_size, camera_move, duration_sec, status,
                      asset_refs_json, note, sort_order, created_at, updated_at)
                     VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14,
                              ?15, ?16, ?16)",
                    params![
                        id,
                        project_id,
                        episode_id,
                        no,
                        description,
                        character_ids_json,
                        scene_id,
                        dialogue,
                        shot_size,
                        camera_move,
                        duration_sec,
                        status,
                        asset_refs_json,
                        note,
                        order,
                        now
                    ],
                )?;
                // UI 新建即建立 revision=0 基线：Agent 首次读取能看到稳定版本，
                // 后续 UI 修改由 note_ui_write 推进，避免 Agent 静默覆盖。
                let ui_principal =
                    crate::agent_access::Principal::local(crate::agent_access::Source::Ui);
                crate::agent_access::domains::revision::ensure_baseline(
                    conn,
                    "comic.shot",
                    &id,
                    &ui_principal,
                    &now,
                )?;
                Ok::<String, AppError>(id)
            }
            Some(id) => {
                let existing: Option<(String, i64, String, String)> = conn
                    .query_row(
                        "SELECT project_id, sort_order, asset_refs_json, updated_at
                         FROM comic_shots WHERE id = ?1",
                        params![id],
                        |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?, row.get(3)?)),
                    )
                    .optional()?;
                let Some((owner, current_order, current_asset_refs, current_updated_at)) = existing
                else {
                    return Err(AppError::NotFound("镜头不存在或已被删除".into()));
                };
                if owner != project_id {
                    return Err(AppError::Validation("镜头不属于当前项目".into()));
                }
                // 未提交素材引用时沿用原值（历史路径引用只读保留，绝不清空）。
                let asset_refs_json = match &asset_refs {
                    Some(refs) => serialize_id_array(refs)?,
                    None => current_asset_refs,
                };
                let order = match sort_order {
                    Some(value) => validate_sort_order(value)?,
                    None => current_order,
                };
                let no = match shot_no.filter(|v| *v > 0) {
                    Some(value) => value,
                    None => conn.query_row(
                        "SELECT shot_no FROM comic_shots WHERE id = ?1",
                        params![id],
                        |r| r.get(0),
                    )?,
                };
                conn.execute(
                    "UPDATE comic_shots
                     SET episode_id = ?2, shot_no = ?3, description = ?4,
                         character_ids_json = ?5, scene_id = ?6, dialogue = ?7,
                         shot_size = ?8, camera_move = ?9, duration_sec = ?10, status = ?11,
                         asset_refs_json = ?12, note = ?13, sort_order = ?14, updated_at = ?15
                     WHERE id = ?1 AND project_id = ?16",
                    params![
                        id,
                        episode_id,
                        no,
                        description,
                        character_ids_json,
                        scene_id,
                        dialogue,
                        shot_size,
                        camera_move,
                        duration_sec,
                        status,
                        asset_refs_json,
                        note,
                        order,
                        now,
                        project_id
                    ],
                )?;
                // UI 修改与业务行同事务推进版本；否则 Agent 基于旧 revision 写入时
                // 无法发现 UI 已经改过。
                crate::agent_access::domains::revision::note_ui_write(
                    conn,
                    "comic.shot",
                    &id,
                    &current_updated_at,
                    &now,
                )?;
                Ok::<String, AppError>(id)
            }
        }
    })?;
    db.with_read(|conn| read_shot(conn, &saved_id))
}

pub fn comic_shot_delete_impl(db: &Db, id: &str) -> AppResult<()> {
    db.with_conn(|conn| {
        let project_id = owner_project_id(conn, "comic_shots", id)?;
        ensure_comic_project(conn, &project_id, true)?;
        // 素材版本由外键级联删除元数据行；用户素材原文件不动。
        conn.execute("DELETE FROM comic_shots WHERE id = ?1", params![id])?;
        Ok(())
    })
}

/// 镜头排序：限定在同一剧集内，按传入 ID 顺序重写 sort_order。
pub fn comic_shot_reorder_impl(
    db: &Db,
    project_id: &str,
    episode_id: &str,
    shot_ids: Vec<String>,
) -> AppResult<Vec<ComicShot>> {
    let project_id = project_id.trim().to_string();
    let episode_id = episode_id.trim().to_string();
    if project_id.is_empty() || episode_id.is_empty() {
        return Err(AppError::Validation("项目与剧集不能为空".into()));
    }
    db.with_transaction(|conn| {
        ensure_comic_project(conn, &project_id, true)?;
        ensure_episode_belongs(conn, &project_id, &episode_id)?;
        for (index, shot_id) in shot_ids.iter().enumerate() {
            let row: Option<(String, String)> = conn
                .query_row(
                    "SELECT project_id, episode_id FROM comic_shots WHERE id = ?1",
                    params![shot_id],
                    |r| Ok((r.get(0)?, r.get(1)?)),
                )
                .optional()?;
            match row {
                Some((owner, ep)) if owner == project_id && ep == episode_id => {}
                Some(_) => return Err(AppError::Validation("镜头不属于当前剧集".into())),
                None => return Err(AppError::NotFound("镜头不存在或已被删除".into())),
            }
            conn.execute(
                "UPDATE comic_shots SET sort_order = ?2, updated_at = ?3 WHERE id = ?1",
                params![shot_id, index as i64, now_iso()],
            )?;
        }
        Ok(())
    })?;
    comic_shot_list_impl(db, &project_id, Some(episode_id.to_string()))
}

// ── 角色 ──────────────────────────────────────────────────────────────
