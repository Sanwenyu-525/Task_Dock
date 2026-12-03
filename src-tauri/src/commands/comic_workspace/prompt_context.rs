//! 提示词上下文构建与渲染。

use super::*;

/// 在连接上构建真实上下文（供预览与生成记录共用，避免两套拼装逻辑）。
pub fn build_comic_prompt_context_conn(
    conn: &Connection,
    project_id: &str,
    episode_id: &str,
    shot_id: Option<&str>,
) -> AppResult<ComicPromptContext> {
    let project_name: String = conn.query_row(
        "SELECT name FROM workspace_projects WHERE id = ?1",
        params![project_id],
        |row| row.get(0),
    )?;
    let episode = read_episode(conn, episode_id)?;
    if episode.project_id != project_id {
        return Err(AppError::Validation("剧集不属于当前项目".into()));
    }

    let shot = match shot_id.map(str::trim).filter(|value| !value.is_empty()) {
        None => None,
        Some(shot_id) => {
            let shot = read_shot(conn, shot_id)?;
            if shot.project_id != project_id {
                return Err(AppError::Validation("镜头不属于当前项目".into()));
            }
            if shot.episode_id != episode_id {
                return Err(AppError::Validation("镜头不属于当前剧集".into()));
            }
            Some(shot)
        }
    };

    // 角色：全局档案 + 本集覆盖合并；空覆盖不得清空基础值。
    let mut characters = Vec::new();
    for character_id in &episode.character_ids {
        let base = match read_character(conn, character_id) {
            Ok(character) => character,
            Err(AppError::NotFound(_)) => continue,
            Err(error) => return Err(error),
        };
        let override_row = read_override(conn, episode_id, character_id)?;
        let (
            role,
            appearance_label,
            appearance_description,
            costume,
            hair,
            state,
            visual,
            ref_image,
        ) = match &override_row {
            Some(row) => (
                if row.role_in_episode.trim().is_empty() {
                    base.role.clone()
                } else {
                    row.role_in_episode.clone()
                },
                row.appearance_label.clone(),
                row.appearance_description.clone(),
                row.costume_description.clone(),
                row.hair_style_description.clone(),
                row.state_description.clone(),
                row.visual_prompt_override.clone(),
                if row.ref_image_path.trim().is_empty() {
                    base.ref_image_path.clone()
                } else {
                    row.ref_image_path.clone()
                },
            ),
            None => (
                base.role.clone(),
                String::new(),
                String::new(),
                String::new(),
                String::new(),
                String::new(),
                String::new(),
                base.ref_image_path.clone(),
            ),
        };
        characters.push(ComicPromptContextCharacter {
            id: base.id.clone(),
            name: base.name.clone(),
            role,
            base_description: base.description.clone(),
            appearance_label,
            appearance_description,
            costume_description: costume,
            hair_style_description: hair,
            state_description: state,
            visual_prompt_override: visual,
            ref_image_path: ref_image,
            using_override: override_row.is_some(),
        });
    }

    let mut block_lines: Vec<String> = Vec::new();
    for character in &characters {
        let mut lines = vec![format!("【角色】{}", character.name)];
        if !character.role.trim().is_empty() {
            lines.push(format!("定位：{}", character.role.trim()));
        }
        if !character.base_description.trim().is_empty() {
            lines.push(format!("基础设定：{}", character.base_description.trim()));
        }
        if !character.appearance_label.trim().is_empty() {
            lines.push(format!("本集形象：{}", character.appearance_label.trim()));
        }
        if !character.appearance_description.trim().is_empty() {
            lines.push(format!(
                "本集外貌：{}",
                character.appearance_description.trim()
            ));
        }
        if !character.costume_description.trim().is_empty() {
            lines.push(format!(
                "本集服装：{}",
                character.costume_description.trim()
            ));
        }
        if !character.hair_style_description.trim().is_empty() {
            lines.push(format!(
                "本集发型：{}",
                character.hair_style_description.trim()
            ));
        }
        if !character.state_description.trim().is_empty() {
            lines.push(format!("本集状态：{}", character.state_description.trim()));
        }
        if !character.visual_prompt_override.trim().is_empty() {
            lines.push(format!(
                "本集视觉提示词补充：{}",
                character.visual_prompt_override.trim()
            ));
        }
        if !character.ref_image_path.trim().is_empty() {
            lines.push(REFERENCE_IMAGE_BLOCK_LINE.to_string());
        }
        block_lines.push(lines.join("\n"));
    }
    let characters_block = block_lines.join("\n\n");

    // 场景：有镜头时只装配该镜头场景；剧集级（无镜头）装配项目全部场景。
    let scenes = if let Some(shot) = shot.as_ref() {
        match shot.scene_id.as_deref() {
            Some(scene_id) => vec![read_scene(conn, scene_id)?],
            None => Vec::new(),
        }
    } else {
        comic_scene_list_conn(conn, project_id)?
    };
    let scene_block = scenes
        .iter()
        .map(|scene| {
            let mut lines = vec![format!("【场景】{}", scene.name)];
            if !scene.description.trim().is_empty() {
                lines.push(format!("设定：{}", scene.description.trim()));
            }
            if !scene.ref_image_path.trim().is_empty() {
                lines.push(REFERENCE_IMAGE_BLOCK_LINE.to_string());
            }
            lines.join("\n")
        })
        .collect::<Vec<_>>()
        .join("\n\n");

    let mut variables = BTreeMap::new();
    variables.insert("project.name".to_string(), project_name);
    variables.insert("episode.title".to_string(), episode.title.clone());
    variables.insert("episode.synopsis".to_string(), episode.synopsis.clone());
    variables.insert("episode.script".to_string(), episode.script.clone());
    variables.insert("characters.block".to_string(), characters_block);
    variables.insert("scene.block".to_string(), scene_block);
    variables.insert(
        "shot.description".to_string(),
        shot.as_ref()
            .map(|item| item.description.clone())
            .unwrap_or_default(),
    );
    variables.insert(
        "shot.dialogue".to_string(),
        shot.as_ref()
            .map(|item| item.dialogue.clone())
            .unwrap_or_default(),
    );
    variables.insert(
        "shot.shot_size".to_string(),
        shot.as_ref()
            .map(|item| item.shot_size.clone())
            .unwrap_or_default(),
    );
    variables.insert(
        "shot.camera_move".to_string(),
        shot.as_ref()
            .map(|item| item.camera_move.clone())
            .unwrap_or_default(),
    );

    Ok(ComicPromptContext {
        project_id: project_id.to_string(),
        episode_id: episode_id.to_string(),
        shot_id: shot.as_ref().map(|item| item.id.clone()),
        variables,
        characters,
        scenes: scenes
            .into_iter()
            .map(|scene| ComicPromptContextScene {
                id: scene.id,
                name: scene.name,
                description: scene.description,
                ref_image_path: scene.ref_image_path,
            })
            .collect(),
        shot: shot.map(|item| ComicPromptContextShot {
            id: item.id,
            shot_no: item.shot_no,
            description: item.description,
        }),
    })
}

pub fn comic_scene_list_conn(conn: &Connection, project_id: &str) -> AppResult<Vec<ComicScene>> {
    let mut stmt = conn.prepare(
        "SELECT id, project_id, name, description, ref_image_path, sort_order,
                created_at, updated_at
         FROM comic_scenes WHERE project_id = ?1
         ORDER BY sort_order, created_at, id LIMIT ?2",
    )?;
    let rows = stmt.query_map(params![project_id, MAX_LIST_ROWS], row_to_scene)?;
    let mut out = Vec::new();
    for row in rows {
        out.push(row.map_err(AppError::from)?);
    }
    Ok(out)
}

/// 同一模板的版本渲染：校验归属 → 构建上下文 → 必填检查 → 渲染。
pub fn render_prompt_version_conn(
    conn: &Connection,
    project_id: &str,
    version: &ComicPromptVersion,
    episode_id: &str,
    shot_id: Option<&str>,
) -> AppResult<ComicPromptPreview> {
    let template = read_prompt_template(conn, &version.template_id)?;
    if template.project_id != project_id {
        return Err(AppError::Validation("提示词版本不属于当前项目".into()));
    }
    let context = build_comic_prompt_context_conn(conn, project_id, episode_id, shot_id)?;
    let required = parse_prompt_variables(&version.variables_json)?;
    let allowed = comic_prompt_variable_set();
    // 只解析一次：必填校验与渲染共用同一份片段集合。
    let segments = parse_comic_prompt_template(&version.content, &allowed)?;
    let used_variables = prompt_segment_variables(&segments);
    for name in &required {
        // 只对「模板里真正用到的」必填变量做空值检查：声明了但没用到不影响渲染。
        if !used_variables.contains(name.as_str()) {
            continue;
        }
        let empty = context
            .variables
            .get(name)
            .map(|value| value.trim().is_empty())
            .unwrap_or(true);
        if empty {
            return Err(AppError::Validation(format!(
                "必填变量「{name}」在当前剧集/镜头没有内容，无法渲染"
            )));
        }
    }
    let rendered = render_comic_prompt_segments(&segments, &context.variables)?;
    Ok(ComicPromptPreview {
        prompt_version_id: version.id.clone(),
        template_id: template.id,
        template_name: template.name,
        version_no: version.version_no,
        content_hash: version.content_hash.clone(),
        required_variables: required,
        rendered,
        context,
    })
}

pub fn build_comic_prompt_context_impl(
    db: &Db,
    project_id: &str,
    episode_id: &str,
    shot_id: Option<&str>,
) -> AppResult<ComicPromptContext> {
    db.with_read(|conn| {
        ensure_comic_project(conn, project_id, false)?;
        ensure_episode_belongs(conn, project_id, episode_id)?;
        build_comic_prompt_context_conn(conn, project_id, episode_id, shot_id)
    })
}

/// 渲染预览是只读操作：不写库、不改版本、不产生生成记录。
pub fn comic_prompt_render_impl(
    db: &Db,
    project_id: &str,
    prompt_version_id: &str,
    episode_id: &str,
    shot_id: Option<&str>,
) -> AppResult<ComicPromptPreview> {
    let project_id = project_id.trim().to_string();
    if project_id.is_empty() {
        return Err(AppError::Validation("项目 ID 不能为空".into()));
    }
    db.with_read(|conn| {
        ensure_comic_project(conn, &project_id, false)?;
        ensure_episode_belongs(conn, &project_id, episode_id)?;
        let version = read_prompt_version(conn, prompt_version_id)?;
        render_prompt_version_conn(conn, &project_id, &version, episode_id, shot_id)
    })
}

// ── Skill 不可变内容快照（v96）────────────────────────────────────────
