//! 素材版本导入/保存/采纳/删除与生成记录关联校验。

use super::*;

pub fn row_to_media(row: &rusqlite::Row<'_>) -> rusqlite::Result<ComicMediaVersion> {
    let file_path: String = row.get("file_path")?;
    let provider: Option<String> = row.get("gen_provider")?;
    let model: Option<String> = row.get("gen_model")?;
    let model_version: Option<String> = row.get("gen_version")?;
    let parts: Vec<&str> = [
        provider.as_deref(),
        model.as_deref(),
        model_version.as_deref(),
    ]
    .into_iter()
    .flatten()
    .filter(|value| !value.trim().is_empty())
    .collect();
    let generation_label = if parts.is_empty() {
        None
    } else {
        Some(parts.join(" · "))
    };
    Ok(ComicMediaVersion {
        id: row.get("id")?,
        project_id: row.get("project_id")?,
        shot_id: row.get("shot_id")?,
        character_id: row.get("character_id")?,
        scene_id: row.get("scene_id")?,
        file_exists: file_exists(&file_path),
        file_path,
        media_kind: row.get("media_kind")?,
        version_label: row.get("version_label")?,
        status: row.get("status")?,
        review_note: row.get("review_note")?,
        source: row.get("source")?,
        generation_run_id: row.get("generation_run_id")?,
        generation_label,
        created_at: row.get("created_at")?,
        updated_at: row.get("updated_at")?,
    })
}

pub const MEDIA_COLUMNS: &str = "m.id, m.project_id, m.shot_id, m.character_id, m.scene_id, \
    m.file_path, m.media_kind, m.version_label, m.status, m.review_note, m.source, \
    m.generation_run_id, m.created_at, m.updated_at, \
    g.model_provider AS gen_provider, g.model_name AS gen_model, g.model_version AS gen_version";

pub const MEDIA_JOINS: &str = "LEFT JOIN comic_generation_runs g ON g.id = m.generation_run_id";

pub fn read_media(conn: &Connection, id: &str) -> AppResult<ComicMediaVersion> {
    let sql =
        format!("SELECT {MEDIA_COLUMNS} FROM comic_media_versions m {MEDIA_JOINS} WHERE m.id = ?1");
    conn.query_row(&sql, params![id], row_to_media)
        .optional()?
        .ok_or_else(|| AppError::NotFound("素材版本不存在或已被删除".into()))
}

/// 项目作用域素材版本：不存在与跨项目返回**同一个** `NotFound`。
///
/// Agent 领域入口用它替代「先读素材再比对 project_id」，由领域层统一映射为
/// 「资源不可访问」，不泄露其他项目素材是否存在。
pub fn read_media_in_project(
    conn: &Connection,
    project_id: &str,
    id: &str,
) -> AppResult<ComicMediaVersion> {
    let sql = format!(
        "SELECT {MEDIA_COLUMNS} FROM comic_media_versions m {MEDIA_JOINS}
         WHERE m.id = ?1 AND m.project_id = ?2"
    );
    conn.query_row(&sql, params![id, project_id], row_to_media)
        .optional()?
        .ok_or_else(|| AppError::NotFound("素材版本不存在或已被删除".into()))
}

pub fn comic_media_list_impl(
    db: &Db,
    project_id: &str,
    shot_id: Option<String>,
) -> AppResult<Vec<ComicMediaVersion>> {
    db.with_read(|conn| {
        let (rows, _total) = comic_media_list_page_in_conn(
            conn,
            project_id,
            shot_id.as_deref(),
            MAX_LIST_ROWS as u32,
            0,
        )?;
        Ok(rows)
    })
}

/// 素材版本分页读取（Agent 领域入口共用；调用方持有读连接）。
///
/// `shot_id` 给定时必须先确认镜头属于当前项目，避免跨项目探测。
pub fn comic_media_list_page_in_conn(
    conn: &Connection,
    project_id: &str,
    shot_id: Option<&str>,
    limit: u32,
    offset: u32,
) -> AppResult<(Vec<ComicMediaVersion>, u32)> {
    ensure_comic_project(conn, project_id, false)?;
    if let Some(shot_id) = shot_id.filter(|s| !s.is_empty()) {
        let owner: Option<String> = conn
            .query_row(
                "SELECT project_id FROM comic_shots WHERE id = ?1",
                params![shot_id],
                |r| r.get(0),
            )
            .optional()?;
        match owner {
            Some(owner) if owner == project_id => {}
            Some(_) => return Err(AppError::Validation("镜头不属于当前项目".into())),
            None => return Err(AppError::NotFound("镜头不存在".into())),
        }
    }
    let total: i64 = conn.query_row(
        "SELECT COUNT(*) FROM comic_media_versions
         WHERE project_id = ?1 AND (?2 IS NULL OR shot_id = ?2)",
        params![project_id, shot_id],
        |r| r.get(0),
    )?;
    let sql = format!(
        "SELECT {MEDIA_COLUMNS} FROM comic_media_versions m {MEDIA_JOINS}
         WHERE m.project_id = ?1 AND (?2 IS NULL OR m.shot_id = ?2)
         ORDER BY m.created_at, m.id
         LIMIT ?3 OFFSET ?4"
    );
    let mut stmt = conn.prepare(&sql)?;
    let rows = stmt.query_map(
        params![project_id, shot_id, limit as i64, offset as i64],
        row_to_media,
    )?;
    let mut out = Vec::new();
    for row in rows {
        out.push(row.map_err(AppError::from)?);
    }
    Ok((out, total.max(0) as u32))
}

/// 导入本地素材：只登记绝对路径引用，不复制大文件；目标三选一（镜头/角色/场景）。
///
/// 保留原签名供既有调用方使用；需要关联外部生成记录时走
/// `comic_media_import_with_run_impl`（IPC 命令 `comic_media_import` 已暴露该可选参数）。
#[allow(clippy::too_many_arguments)]
pub fn comic_media_import_impl(
    db: &Db,
    id: Option<String>,
    project_id: String,
    shot_id: Option<String>,
    character_id: Option<String>,
    scene_id: Option<String>,
    file_path: String,
    media_kind: String,
    version_label: Option<String>,
    review_note: Option<String>,
) -> AppResult<ComicMediaVersion> {
    comic_media_import_with_run_impl(
        db,
        id,
        project_id,
        shot_id,
        character_id,
        scene_id,
        file_path,
        media_kind,
        version_label,
        review_note,
        None,
    )
}

/// 导入素材并可选关联生成记录：记录必须属于当前项目、同一镜头、同一剧集。
#[allow(clippy::too_many_arguments)]
pub fn comic_media_import_with_run_impl(
    db: &Db,
    id: Option<String>,
    project_id: String,
    shot_id: Option<String>,
    character_id: Option<String>,
    scene_id: Option<String>,
    file_path: String,
    media_kind: String,
    version_label: Option<String>,
    review_note: Option<String>,
    generation_run_id: Option<String>,
) -> AppResult<ComicMediaVersion> {
    let project_id = project_id.trim().to_string();
    if project_id.is_empty() {
        return Err(AppError::Validation("项目 ID 不能为空".into()));
    }
    let file_path = validate_ref_path(&file_path, "素材路径")?;
    if file_path.is_empty() {
        return Err(AppError::Validation("素材路径不能为空".into()));
    }
    let media_kind = validate_enum(&media_kind, "素材类型", MEDIA_KINDS)?;
    let version_label = validate_text(
        version_label.as_deref().unwrap_or_default(),
        "版本标注",
        MAX_TITLE_CHARS,
        true,
    )?;
    let review_note = validate_text(
        review_note.as_deref().unwrap_or_default(),
        "修改意见",
        MAX_LONG_TEXT_CHARS,
        true,
    )?;
    let shot_id = normalize_target(shot_id)?;
    let character_id = normalize_target(character_id)?;
    let scene_id = normalize_target(scene_id)?;
    let target_count =
        shot_id.is_some() as usize + character_id.is_some() as usize + scene_id.is_some() as usize;
    if target_count != 1 {
        return Err(AppError::Validation(
            "素材必须且只能关联到一个镜头、角色或场景".into(),
        ));
    }
    let generation_run_id = match generation_run_id {
        None => None,
        Some(value) => {
            let value = value.trim().to_string();
            if value.is_empty() {
                None
            } else if value.chars().count() > 64 || value.chars().any(|c| c.is_control()) {
                return Err(AppError::Validation("生成记录 ID 格式非法".into()));
            } else {
                Some(value)
            }
        }
    };

    let saved_id = db.with_conn(|conn| {
        ensure_comic_project(conn, &project_id, true)?;
        if let Some(shot_id) = shot_id.as_deref() {
            ensure_shot_belongs(conn, &project_id, shot_id)?;
        }
        if let Some(character_id) = character_id.as_deref() {
            ensure_character_belongs(conn, &project_id, character_id)?;
        }
        if let Some(scene_id) = scene_id.as_deref() {
            ensure_scene_belongs(conn, &project_id, scene_id)?;
        }
        if let Some(run_id) = generation_run_id.as_deref() {
            ensure_generation_run_links(conn, &project_id, run_id, shot_id.as_deref())?;
        }
        let now = now_iso();
        let id = id.map(|s| s.trim().to_string()).filter(|s| !s.is_empty());
        match id {
            None => {
                let id = uuid::Uuid::new_v4().to_string();
                conn.execute(
                    "INSERT INTO comic_media_versions
                     (id, project_id, shot_id, character_id, scene_id, file_path, media_kind,
                      version_label, status, review_note, source, generation_run_id,
                      created_at, updated_at)
                     VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, 'candidate', ?9, 'imported',
                              ?10, ?11, ?11)",
                    params![
                        id,
                        project_id,
                        shot_id,
                        character_id,
                        scene_id,
                        file_path,
                        media_kind,
                        version_label,
                        review_note,
                        generation_run_id,
                        now
                    ],
                )?;
                Ok::<String, AppError>(id)
            }
            Some(id) => {
                let existing: Option<(String, Option<String>)> = conn
                    .query_row(
                        "SELECT project_id, generation_run_id
                         FROM comic_media_versions WHERE id = ?1",
                        params![id],
                        |r| Ok((r.get(0)?, r.get(1)?)),
                    )
                    .optional()?;
                let Some((owner, current_run)) = existing else {
                    return Err(AppError::NotFound("素材版本不存在或已被删除".into()));
                };
                if owner != project_id {
                    return Err(AppError::Validation("素材版本不属于当前项目".into()));
                }
                // 更新关联目标时同样校验归属，禁止把版本指向其它项目的镜头/角色/场景。
                if let Some(shot_id) = shot_id.as_deref() {
                    ensure_shot_belongs(conn, &project_id, shot_id)?;
                }
                if let Some(character_id) = character_id.as_deref() {
                    ensure_character_belongs(conn, &project_id, character_id)?;
                }
                if let Some(scene_id) = scene_id.as_deref() {
                    ensure_scene_belongs(conn, &project_id, scene_id)?;
                }
                // 未显式提交时保留原关联；但换目标后原关联必须仍然自洽。
                let effective_run = generation_run_id.clone().or(current_run);
                if let Some(run_id) = effective_run.as_deref() {
                    ensure_generation_run_links(conn, &project_id, run_id, shot_id.as_deref())?;
                }
                conn.execute(
                    "UPDATE comic_media_versions
                     SET shot_id = ?2, character_id = ?3, scene_id = ?4, file_path = ?5,
                         media_kind = ?6, version_label = ?7, review_note = ?8,
                         generation_run_id = ?9, updated_at = ?10
                     WHERE id = ?1 AND project_id = ?11",
                    params![
                        id,
                        shot_id,
                        character_id,
                        scene_id,
                        file_path,
                        media_kind,
                        version_label,
                        review_note,
                        effective_run,
                        now,
                        project_id
                    ],
                )?;
                Ok::<String, AppError>(id)
            }
        }
    })?;
    db.with_read(|conn| read_media(conn, &saved_id))
}

pub fn normalize_target(raw: Option<String>) -> AppResult<Option<String>> {
    match raw {
        None => Ok(None),
        Some(value) => {
            let value = value.trim().to_string();
            if value.is_empty() {
                Ok(None)
            } else if value.chars().count() > 64 || value.chars().any(|c| c.is_control()) {
                Err(AppError::Validation("关联目标格式非法".into()))
            } else {
                Ok(Some(value))
            }
        }
    }
}

pub fn ensure_shot_belongs(conn: &Connection, project_id: &str, shot_id: &str) -> AppResult<()> {
    let owner: Option<String> = conn
        .query_row(
            "SELECT project_id FROM comic_shots WHERE id = ?1",
            params![shot_id],
            |r| r.get(0),
        )
        .optional()?;
    match owner {
        Some(owner) if owner == project_id => Ok(()),
        Some(_) => Err(AppError::Validation("镜头不属于当前项目".into())),
        None => Err(AppError::Validation("镜头不存在".into())),
    }
}

pub fn ensure_character_belongs(
    conn: &Connection,
    project_id: &str,
    character_id: &str,
) -> AppResult<()> {
    let owner: Option<String> = conn
        .query_row(
            "SELECT project_id FROM comic_characters WHERE id = ?1",
            params![character_id],
            |r| r.get(0),
        )
        .optional()?;
    match owner {
        Some(owner) if owner == project_id => Ok(()),
        Some(_) => Err(AppError::Validation("角色不属于当前项目".into())),
        None => Err(AppError::Validation("角色不存在".into())),
    }
}

/// 素材与生成记录的关联校验（v99）：
///
/// - 记录必须属于当前项目；
/// - 导入目标必须是镜头（角色/场景参考图不接受生成记录）；
/// - 镜头级记录：目标镜头必须与记录镜头一致；
/// - 整集级记录（`shot_id = NULL`）：目标镜头必须属于记录剧集，可关联本集任意镜头的产物；
/// - 任何情况下都不允许跨项目、跨剧集关联。
pub fn ensure_generation_run_links(
    conn: &Connection,
    project_id: &str,
    generation_run_id: &str,
    shot_id: Option<&str>,
) -> AppResult<()> {
    let row: Option<(String, String, Option<String>)> = conn
        .query_row(
            "SELECT project_id, episode_id, shot_id FROM comic_generation_runs WHERE id = ?1",
            params![generation_run_id],
            |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)),
        )
        .optional()?;
    let Some((owner, run_episode, run_shot)) = row else {
        return Err(AppError::NotFound("生成记录不存在或已被删除".into()));
    };
    if owner != project_id {
        return Err(AppError::Validation("生成记录不属于当前项目".into()));
    }
    let Some(target_shot) = shot_id else {
        return Err(AppError::Validation(
            "生成记录只能关联到镜头素材；当前导入目标不是镜头".into(),
        ));
    };
    // 一次查询同时确认镜头存在、属于当前项目，并拿到所属剧集。
    let target_episode: Option<String> = conn
        .query_row(
            "SELECT episode_id FROM comic_shots WHERE id = ?1 AND project_id = ?2",
            params![target_shot, project_id],
            |r| r.get(0),
        )
        .optional()?;
    let Some(target_episode) = target_episode else {
        return Err(AppError::Validation(
            "目标镜头不存在或不属于当前项目".into(),
        ));
    };
    match run_shot.as_deref() {
        Some(run_shot) if run_shot == target_shot => {}
        Some(_) => {
            return Err(AppError::Validation(
                "生成记录关联的镜头与素材目标镜头不一致".into(),
            ));
        }
        // 整集级记录：允许同集任意镜头，但跨集一律拒绝。
        None => {}
    }
    if target_episode != run_episode {
        return Err(AppError::Validation(
            "生成记录关联的剧集与镜头所属剧集不一致".into(),
        ));
    }
    Ok(())
}

/// 素材版本元信息编辑：版本标注 / 修改意见 / 候选-拒收状态。采用状态走 `adopt` 命令。
///
/// 校验统一在 `comic_media_save_in_conn` 内完成：IPC、Agent 领域、文件导入
/// 共用同一套规则，入口层不再各写一份。这里只负责事务边界与回读。
pub fn comic_media_save_impl(
    db: &Db,
    id: &str,
    version_label: Option<String>,
    status: Option<String>,
    review_note: Option<String>,
) -> AppResult<ComicMediaVersion> {
    db.with_transaction(|conn| {
        let previous_at: String = conn.query_row(
            "SELECT updated_at FROM comic_media_versions WHERE id = ?1",
            params![id],
            |row| row.get(0),
        )?;
        let (_project_id, saved_at) = comic_media_save_in_conn(
            conn,
            id,
            version_label.unwrap_or_default(),
            status,
            review_note.unwrap_or_default(),
        )?;
        // UI 写入与 Agent 领域核心共用业务校验，但只有 UI 包装层推进版本；
        // 领域核心在自己的事务里推进，避免重复 +1。
        crate::agent_access::domains::revision::note_ui_write(
            conn,
            "comic.media_version",
            id,
            &previous_at,
            &saved_at,
        )?;
        Ok(())
    })?;
    db.with_read(|conn| read_media(conn, id))
}

/// 素材版本元信息业务校验（所有入口唯一事实源）。
///
/// - `version_label` ≤ 240 字符，允许空串；
/// - `review_note` ≤ 4000 字符，允许空串；
/// - `status` 只允许 candidate / rejected；`adopted` 必须走独立 adopt 操作；
/// - 统一 trim 首尾空白并拒绝控制字符。
pub fn validate_media_meta(
    version_label: &str,
    status: Option<&str>,
    review_note: &str,
) -> AppResult<(String, Option<String>, String)> {
    let version_label = validate_text(version_label, "版本标注", MAX_TITLE_CHARS, true)?;
    let review_note = validate_text(review_note, "修改意见", MAX_LONG_TEXT_CHARS, true)?;
    let status = match status {
        None => None,
        Some(value) => {
            if value.trim() == "adopted" {
                return Err(AppError::Validation(
                    "素材状态 adopted 只能通过独立的 comic.media.adopt 操作设置（candidate | rejected）"
                        .into(),
                ));
            }
            Some(validate_enum(value, "素材状态", MEDIA_IMPORT_STATUSES)?)
        }
    };
    Ok((version_label, status, review_note))
}

/// 素材版本元信息写入的事务内实现（Agent 领域层复用）。
///
/// 校验也在这里完成，调用方不得在入口层重复实现规则或放宽上限。
/// 返回 `(project_id, saved_at)`，供领域层做归属校验与 revision 推进。
pub fn comic_media_save_in_conn(
    conn: &rusqlite::Connection,
    id: &str,
    version_label: String,
    status: Option<String>,
    review_note: String,
) -> AppResult<(String, String)> {
    let (version_label, status, review_note) =
        validate_media_meta(&version_label, status.as_deref(), &review_note)?;
    let project_id = owner_project_id(conn, "comic_media_versions", id)?;
    ensure_comic_project(conn, &project_id, true)?;
    let now = now_iso();
    match status {
        Some(status) => conn.execute(
            "UPDATE comic_media_versions
             SET version_label = ?2, status = ?3, review_note = ?4, updated_at = ?5
             WHERE id = ?1",
            params![id, version_label, status, review_note, now],
        )?,
        None => conn.execute(
            "UPDATE comic_media_versions
             SET version_label = ?2, review_note = ?3, updated_at = ?4
             WHERE id = ?1",
            params![id, version_label, review_note, now],
        )?,
    };
    Ok((project_id, now))
}

/// 标记采用：同一镜头下其余版本回到候选；未关联镜头的参考素材不能采用。
pub fn comic_media_adopt_impl(db: &Db, id: &str) -> AppResult<ComicMediaVersion> {
    db.with_transaction(|conn| {
        let previous_at: String = conn.query_row(
            "SELECT updated_at FROM comic_media_versions WHERE id = ?1",
            params![id],
            |row| row.get(0),
        )?;
        let (_project_id, _shot_id, saved_at, replaced) = comic_media_adopt_in_conn(conn, id)?;
        crate::agent_access::domains::revision::note_ui_write(
            conn,
            "comic.media_version",
            id,
            &previous_at,
            &saved_at,
        )?;
        // 被本次采用替代的旧版本也发生了变化（adopted → candidate）。
        for (old_id, old_updated_at) in replaced {
            crate::agent_access::domains::revision::note_ui_write(
                conn,
                "comic.media_version",
                &old_id,
                &old_updated_at,
                &saved_at,
            )?;
        }
        Ok(())
    })?;
    db.with_read(|conn| read_media(conn, id))
}

/// 采用素材版本的事务内实现（Agent 领域层复用）。
///
/// 返回 `(project_id, shot_id, saved_at, replaced)`：
/// `replaced` 是被本次操作从 adopted 降回 candidate 的旧版本及其**变更前**的
/// `updated_at`；领域层必须对这些资源**一并推进 revision**（文档 §7.4）。
pub fn comic_media_adopt_in_conn(
    conn: &rusqlite::Connection,
    id: &str,
) -> AppResult<(String, String, String, Vec<(String, String)>)> {
    let project_id = owner_project_id(conn, "comic_media_versions", id)?;
    ensure_comic_project(conn, &project_id, true)?;
    let shot_id: Option<String> = conn
        .query_row(
            "SELECT shot_id FROM comic_media_versions WHERE id = ?1",
            params![id],
            |r| r.get(0),
        )
        .optional()?
        .ok_or_else(|| AppError::NotFound("素材版本不存在或已被删除".into()))?;
    let Some(shot_id) = shot_id else {
        return Err(AppError::Validation(
            "未关联镜头的参考素材不能标记为采用版本".into(),
        ));
    };
    let replaced: Vec<(String, String)> = {
        let mut stmt = conn.prepare(
            "SELECT id, updated_at FROM comic_media_versions
             WHERE shot_id = ?1 AND status = 'adopted' AND id != ?2",
        )?;
        let rows = stmt.query_map(params![shot_id, id], |r| Ok((r.get(0)?, r.get(1)?)))?;
        rows.collect::<Result<Vec<(String, String)>, _>>()?
    };
    let now = now_iso();
    conn.execute(
        "UPDATE comic_media_versions
         SET status = 'candidate', updated_at = ?2
         WHERE shot_id = ?1 AND status = 'adopted' AND id != ?3",
        params![shot_id, now, id],
    )?;
    conn.execute(
        "UPDATE comic_media_versions
         SET status = 'adopted', updated_at = ?2 WHERE id = ?1",
        params![id, now],
    )?;
    Ok((project_id, shot_id, now, replaced))
}

pub fn comic_media_delete_impl(db: &Db, id: &str) -> AppResult<()> {
    db.with_conn(|conn| {
        let project_id = owner_project_id(conn, "comic_media_versions", id)?;
        ensure_comic_project(conn, &project_id, true)?;
        // 只删元数据行；登记引用的用户原文件保留在原位。
        conn.execute(
            "DELETE FROM comic_media_versions WHERE id = ?1",
            params![id],
        )?;
        Ok(())
    })
}
