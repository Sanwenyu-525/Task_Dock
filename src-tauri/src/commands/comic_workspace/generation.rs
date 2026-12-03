//! 外部生成记录创建/列出与上下文快照。

use super::*;

pub fn row_to_generation_run(row: &rusqlite::Row<'_>) -> rusqlite::Result<ComicGenerationRun> {
    let media_ids_json: String = row.get("input_media_ids_json")?;
    let output_media_ids_json: String = row.get("output_media_ids_json")?;
    Ok(ComicGenerationRun {
        id: row.get("id")?,
        project_id: row.get("project_id")?,
        episode_id: row.get("episode_id")?,
        episode_title: row.get("episode_title")?,
        shot_id: row.get("shot_id")?,
        shot_no: row.get("shot_no")?,
        prompt_version_id: row.get("prompt_version_id")?,
        prompt_template_name: row.get("template_name")?,
        prompt_version_no: row.get("version_no")?,
        prompt_content_hash_snapshot: row.get("prompt_content_hash_snapshot")?,
        skill_snapshot_id: row.get("skill_snapshot_id")?,
        skill_name: row.get("skill_name")?,
        skill_declared_version: row.get("skill_declared_version")?,
        rendered_prompt_snapshot: row.get("rendered_prompt_snapshot")?,
        context_snapshot_json: row.get("context_snapshot_json")?,
        skill_content_hash_snapshot: row.get("skill_content_hash_snapshot")?,
        model_provider: row.get("model_provider")?,
        model_name: row.get("model_name")?,
        model_version: row.get("model_version")?,
        parameters_json: row.get("parameters_json")?,
        seed: row.get("seed")?,
        input_media_ids: parse_id_array(&media_ids_json),
        output_media_ids: parse_id_array(&output_media_ids_json),
        external_job_id: row.get("external_job_id")?,
        note: row.get("note")?,
        created_at: row.get("created_at")?,
    })
}

pub fn read_generation_run(conn: &Connection, id: &str) -> AppResult<ComicGenerationRun> {
    let sql = format!("SELECT {GENERATION_RUN_COLUMNS} {GENERATION_RUN_JOINS} WHERE r.id = ?1");
    conn.query_row(&sql, params![id], row_to_generation_run)
        .optional()?
        .ok_or_else(|| AppError::NotFound("生成记录不存在或已被删除".into()))
}

/// 生成记录附带的上下文摘要（v99）：只保存「当时用了哪些角色/场景/镜头」，
/// 不复制剧本正文等大字段。参考图路径属于本地库内数据，可供本机界面核对；
/// 它不会进入提示词正文（参考图在提示词里只用固定占位说明）。
pub fn build_comic_context_snapshot_json(context: &ComicPromptContext) -> String {
    let truncated = context.characters.len() > MAX_CONTEXT_SNAPSHOT_ITEMS
        || context.scenes.len() > MAX_CONTEXT_SNAPSHOT_ITEMS;
    let characters: Vec<serde_json::Value> = context
        .characters
        .iter()
        .take(MAX_CONTEXT_SNAPSHOT_ITEMS)
        .map(|character| {
            serde_json::json!({
                "id": character.id,
                "name": character.name,
                "role": character.role,
                "usingOverride": character.using_override,
                "visualPromptOverride": character.visual_prompt_override,
                "refImagePath": character.ref_image_path,
            })
        })
        .collect();
    let scenes: Vec<serde_json::Value> = context
        .scenes
        .iter()
        .take(MAX_CONTEXT_SNAPSHOT_ITEMS)
        .map(|scene| {
            serde_json::json!({
                "id": scene.id,
                "name": scene.name,
                "refImagePath": scene.ref_image_path,
            })
        })
        .collect();
    serde_json::json!({
        "projectId": context.project_id,
        "episodeId": context.episode_id,
        "shotId": context.shot_id,
        "characters": characters,
        "scenes": scenes,
        "shot": context.shot.as_ref().map(|shot| serde_json::json!({
            "id": shot.id,
            "shotNo": shot.shot_no,
        })),
        "variableKeys": context.variables.keys().collect::<Vec<_>>(),
        "truncated": truncated,
    })
    .to_string()
}

/// 登记一次真实发生的外部生成。
///
/// 追溯原则（v99）：提示词快照 = 用户提交的「外部工具实际收到的文本」，
/// 后端不再重新渲染并覆盖它；只校验归属（项目/剧集/镜头/版本）与长度，
/// 中文、换行、标点原样保存，超限直接报错而不是静默截断。
/// Skill 只保存内容 Hash 与快照外键，不复制正文。
pub fn comic_generation_record_create_impl(
    db: &Db,
    input: ComicGenerationRecordInput,
) -> AppResult<ComicGenerationRun> {
    db.with_transaction(|conn| comic_generation_record_create_in_conn(conn, input))
}

pub fn comic_generation_record_create_in_conn(
    conn: &Connection,
    input: ComicGenerationRecordInput,
) -> AppResult<ComicGenerationRun> {
    let project_id = input.project_id.trim().to_string();
    let episode_id = input.episode_id.trim().to_string();
    if project_id.is_empty() || episode_id.is_empty() {
        return Err(AppError::Validation("项目与剧集不能为空".into()));
    }
    let prompt_version_id = input.prompt_version_id.trim().to_string();
    if prompt_version_id.is_empty() {
        return Err(AppError::Validation(
            "必须选择本次生成使用的提示词版本（可追溯性要求）".into(),
        ));
    }
    let shot_id = input
        .shot_id
        .map(|value| value.trim().to_string())
        .filter(|value| !value.is_empty());
    let skill_snapshot_id = input
        .skill_snapshot_id
        .map(|value| value.trim().to_string())
        .filter(|value| !value.is_empty());
    let model_provider = validate_text(
        &input.model_provider,
        "模型提供商",
        MAX_MODEL_FIELD_CHARS,
        true,
    )?;
    let model_name = validate_text(&input.model_name, "模型名称", MAX_MODEL_FIELD_CHARS, true)?;
    let model_version = validate_text(
        &input.model_version,
        "模型版本",
        MAX_MODEL_FIELD_CHARS,
        true,
    )?;
    let seed = validate_text(&input.seed, "随机种子", MAX_SEED_CHARS, true)?;
    let external_job_id = validate_text(
        &input.external_job_id,
        "外部任务 ID",
        MAX_EXTERNAL_JOB_CHARS,
        true,
    )?;
    let note = validate_multiline_text(&input.note, "生成备注", MAX_GENERATION_NOTE_CHARS, true)?;
    let parameters_json = validate_parameters_json(input.parameters_json.as_deref())?;
    let input_media_ids = validate_id_list(input.input_media_ids, "输入素材", MAX_REF_COUNT)?;
    let rendered_prompt_snapshot =
        validate_prompt_body(&input.rendered_prompt_snapshot).map_err(|_| {
            AppError::Validation(
                "实际使用的提示词不能为空、不能超过长度上限，也不能含非法控制字符".into(),
            )
        })?;

    ensure_comic_project(conn, &project_id, true)?;
    ensure_episode_belongs(conn, &project_id, &episode_id)?;
    if let Some(shot_id) = shot_id.as_deref() {
        ensure_shot_belongs(conn, &project_id, shot_id)?;
        let shot_episode: String = conn.query_row(
            "SELECT episode_id FROM comic_shots WHERE id = ?1",
            params![shot_id],
            |row| row.get(0),
        )?;
        if shot_episode != episode_id {
            return Err(AppError::Validation("生成记录的镜头不属于所选剧集".into()));
        }
    }
    for media_id in &input_media_ids {
        let owner: Option<String> = conn
            .query_row(
                "SELECT project_id FROM comic_media_versions WHERE id = ?1",
                params![media_id],
                |row| row.get(0),
            )
            .optional()?;
        match owner {
            Some(owner) if owner == project_id => {}
            Some(_) => {
                return Err(AppError::Validation("输入素材不属于当前项目".into()));
            }
            None => return Err(AppError::Validation("输入素材不存在".into())),
        }
    }
    let version = read_prompt_version(conn, &prompt_version_id)?;
    let template = read_prompt_template(conn, &version.template_id)?;
    if template.project_id != project_id {
        return Err(AppError::Validation("提示词版本不属于当前项目".into()));
    }
    // 只为上下文摘要读取真实数据；提示词正文用用户提交的实际内容，绝不重新渲染覆盖。
    let context =
        build_comic_prompt_context_conn(conn, &project_id, &episode_id, shot_id.as_deref())?;
    let context_snapshot_json = build_comic_context_snapshot_json(&context);
    let prompt_content_hash_snapshot = version.content_hash.clone();
    let (skill_hash, snapshot_project) = match skill_snapshot_id.as_deref() {
        Some(snapshot_id) => {
            let snapshot = read_skill_snapshot(conn, snapshot_id)?;
            (snapshot.content_hash, Some(snapshot.project_id))
        }
        None => (String::new(), None),
    };
    if let Some(snapshot_project) = snapshot_project {
        if snapshot_project != project_id {
            return Err(AppError::Validation("Skill 快照不属于当前项目".into()));
        }
    }
    let id = uuid::Uuid::new_v4().to_string();
    conn.execute(
        "INSERT INTO comic_generation_runs
         (id, project_id, episode_id, shot_id, prompt_version_id,
          prompt_content_hash_snapshot, skill_snapshot_id, rendered_prompt_snapshot,
          context_snapshot_json, skill_content_hash_snapshot, model_provider,
          model_name, model_version, parameters_json, seed, input_media_ids_json,
          external_job_id, note, created_at)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14, ?15, ?16,
                 ?17, ?18, ?19)",
        params![
            id,
            project_id,
            episode_id,
            shot_id,
            prompt_version_id,
            prompt_content_hash_snapshot,
            skill_snapshot_id,
            rendered_prompt_snapshot,
            context_snapshot_json,
            skill_hash,
            model_provider,
            model_name,
            model_version,
            parameters_json,
            seed,
            serialize_id_array(&input_media_ids)?,
            external_job_id,
            note,
            now_iso()
        ],
    )?;
    read_generation_run(conn, &id)
}

pub fn comic_generation_record_list_impl(
    db: &Db,
    project_id: &str,
    episode_id: Option<&str>,
    shot_id: Option<&str>,
) -> AppResult<Vec<ComicGenerationRun>> {
    db.with_read(|conn| {
        let (items, _) = comic_generation_record_list_page_in_conn(
            conn,
            project_id,
            episode_id,
            shot_id,
            0,
            MAX_LIST_ROWS,
        )?;
        Ok(items)
    })
}

pub fn comic_generation_record_list_page_in_conn(
    conn: &Connection,
    project_id: &str,
    episode_id: Option<&str>,
    shot_id: Option<&str>,
    offset: i64,
    limit: i64,
) -> AppResult<(Vec<ComicGenerationRun>, i64)> {
    ensure_comic_project(conn, project_id, false)?;
    let episode_id = episode_id.map(str::trim).filter(|value| !value.is_empty());
    let shot_id = shot_id.map(str::trim).filter(|value| !value.is_empty());
    if let Some(episode_id) = episode_id {
        ensure_episode_belongs(conn, project_id, episode_id)?;
    }
    if let Some(shot_id) = shot_id {
        ensure_shot_belongs(conn, project_id, shot_id)?;
    }
    let total: i64 = conn.query_row(
        &format!(
            "SELECT COUNT(*) {GENERATION_RUN_JOINS}
             WHERE r.project_id = ?1 AND (?2 IS NULL OR r.episode_id = ?2)
               AND (?3 IS NULL OR r.shot_id = ?3)"
        ),
        params![project_id, episode_id, shot_id],
        |row| row.get(0),
    )?;
    let sql = format!(
        "SELECT {GENERATION_RUN_COLUMNS} {GENERATION_RUN_JOINS}
         WHERE r.project_id = ?1 AND (?2 IS NULL OR r.episode_id = ?2)
           AND (?3 IS NULL OR r.shot_id = ?3)
         ORDER BY r.created_at DESC, r.id DESC LIMIT ?4 OFFSET ?5"
    );
    let mut stmt = conn.prepare(&sql)?;
    let rows = stmt.query_map(
        params![project_id, episode_id, shot_id, limit, offset],
        row_to_generation_run,
    )?;
    let mut out = Vec::with_capacity(limit.clamp(0, 512) as usize);
    for row in rows {
        out.push(row.map_err(AppError::from)?);
    }
    Ok((out, total))
}
