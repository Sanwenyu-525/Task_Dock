//! 漫剧测试分片 04/04。

use super::*;

fn seed_skill(
    db: &Db,
    dir: &std::path::Path,
    id: &str,
    name: &str,
    version: &str,
    body: &str,
    scope: &str,
    project_id: Option<&str>,
    enabled: bool,
    missing: bool,
) {
    std::fs::create_dir_all(dir).unwrap();
    let raw =
        format!("---\nname: {name}\ndescription: 测试 Skill\nversion: {version}\n---\n\n{body}");
    std::fs::write(dir.join("SKILL.md"), raw.as_bytes()).unwrap();
    std::fs::write(dir.join("notes.md"), "附属说明（本轮不装配进上下文）").unwrap();
    let hash = crate::capability::content_hash(raw.as_bytes());
    let now = now_iso();
    db.with_conn(|conn| {
        conn.execute(
            "INSERT INTO capability_skills
                 (id, name, description, source_kind, source_path, scope, project_id, enabled,
                  risk_level, risk_notes, version, format_ok, content, content_hash, missing,
                  last_seen_at, created_at, updated_at)
                 VALUES (?1, ?2, '测试 Skill', 'discovered', ?3, ?4, ?5, ?6, 'low', '[]',
                         ?7, 1, ?8, ?9, ?10, ?11, ?11, ?11)",
            params![
                id,
                name,
                dir.to_string_lossy().to_string(),
                scope,
                project_id,
                i64::from(enabled),
                version,
                body,
                hash,
                i64::from(missing),
                now
            ],
        )?;
        Ok(())
    })
    .unwrap();
}

/// 参考图只给可执行占位说明：本地绝对路径既不进提示词，也不需要外部模型「读文件」。
#[test]
fn comic_prompt_render_keeps_local_absolute_paths_out_of_prompt() {
    let db = Db::open_in_memory().unwrap();
    let project = create_comic_project(&db, "路径脱敏漫剧");
    let dir = temp_dir("ref-path");
    let character_ref = dir.join("角色参考.png");
    let scene_ref = dir.join("场景参考.png");
    std::fs::write(&character_ref, b"PNG").unwrap();
    std::fs::write(&scene_ref, b"PNG").unwrap();
    let character = comic_character_save_impl(
        &db,
        None,
        project.id.clone(),
        "林远".into(),
        "主角".into(),
        "18 岁，黑色短发".into(),
        Some(character_ref.to_string_lossy().into()),
        None,
    )
    .unwrap();
    let scene = comic_scene_save_impl(
        &db,
        None,
        project.id.clone(),
        "篮球场".into(),
        "室内体育馆".into(),
        Some(scene_ref.to_string_lossy().into()),
        None,
    )
    .unwrap();
    let episode = comic_episode_save_impl(
        &db,
        None,
        project.id.clone(),
        Some(1),
        "第一集".into(),
        "".into(),
        "剧本".into(),
        "draft".into(),
        0,
        Some(vec![character.id.clone()]),
        None,
    )
    .unwrap();
    let shot = comic_shot_save_impl(
        &db,
        None,
        project.id.clone(),
        episode.id.clone(),
        Some(1),
        "起跳投篮".into(),
        Some(vec![character.id.clone()]),
        Some(scene.id.clone()),
        "".into(),
        "".into(),
        "".into(),
        None,
        "todo".into(),
        None,
        "".into(),
        None,
    )
    .unwrap();
    let template = comic_prompt_template_save_impl(
        &db,
        None,
        project.id.clone(),
        "路径模板".into(),
        "storyboard".into(),
        "".into(),
    )
    .unwrap();
    let version = comic_prompt_version_create_impl(
        &db,
        &template.id,
        "{{characters.block}}\n\n{{scene.block}}\n\n画面：{{shot.description}}".into(),
        r#"["characters.block","scene.block","shot.description"]"#.into(),
        "v1".into(),
    )
    .unwrap();

    let preview =
        comic_prompt_render_impl(&db, &project.id, &version.id, &episode.id, Some(&shot.id))
            .unwrap();
    let dir_text = dir.to_string_lossy().to_string();
    assert!(
        !preview.rendered.contains(&dir_text),
        "提示词不能包含本机目录：{}",
        preview.rendered
    );
    assert!(!preview.rendered.contains("角色参考.png"));
    assert!(!preview.rendered.contains("场景参考.png"));
    assert_eq!(
        preview
            .rendered
            .matches("参考图：已在 Task Dock 关联，请在外部生成工具手动上传")
            .count(),
        2,
        "角色与场景都应使用同一句可执行占位说明"
    );
    // 结构化上下文仍保留真实路径供本机界面查看。
    assert_eq!(
        preview.context.characters[0].ref_image_path,
        character_ref.to_string_lossy().to_string()
    );
    assert_eq!(
        preview.context.scenes[0].ref_image_path,
        scene_ref.to_string_lossy().to_string()
    );
    // 其它变量不受影响。
    assert!(preview.rendered.contains("【角色】林远"));
    assert!(preview.rendered.contains("【场景】篮球场"));
    assert!(preview.rendered.contains("画面：起跳投篮"));
    let _ = std::fs::remove_dir_all(&dir);
}

#[test]
fn comic_skill_snapshots_are_immutable_and_reuse_same_content() {
    let db = Db::open_in_memory().unwrap();
    let project = create_comic_project(&db, "Skill 快照漫剧");
    let dir = temp_dir("skill-snapshot");
    let body = "这是 Skill 正文。\n包含中文与换行。";
    seed_skill(
        &db,
        &dir,
        "skill-1",
        "分镜助手",
        "1.0.0",
        body,
        "project",
        Some(&project.id),
        true,
        false,
    );

    let first = comic_skill_snapshot_capture_impl(&db, &project.id, "skill-1").unwrap();
    assert_eq!(first.skill_name, "分镜助手");
    assert_eq!(first.declared_version, "1.0.0");
    assert_eq!(first.content_snapshot, body, "快照必须是实际使用的正文");
    assert_eq!(
        first.content_hash,
        crate::capability::content_hash(body.as_bytes()),
        "快照 Hash 是实际内容版本"
    );
    assert!(first.file_count >= 2, "文件清单应包含 SKILL.md 与附件");
    assert!(first.files_manifest_json.contains("SKILL.md"));
    assert!(first.files_manifest_json.contains("sha256"));

    // 同内容重复捕获 → 复用同一条快照（幂等）。
    let again = comic_skill_snapshot_capture_impl(&db, &project.id, "skill-1").unwrap();
    assert_eq!(again.id, first.id);
    assert_eq!(
        comic_skill_snapshot_list_impl(&db, &project.id, None)
            .unwrap()
            .len(),
        1
    );

    // 只改 SKILL.md 声明版本（正文不变）→ 必须产生新快照，不能复用旧元数据。
    db.with_conn(|conn| {
        conn.execute(
            "UPDATE capability_skills SET version = '1.1.0' WHERE id = 'skill-1'",
            params![],
        )?;
        Ok(())
    })
    .unwrap();
    let version_changed = comic_skill_snapshot_capture_impl(&db, &project.id, "skill-1").unwrap();
    assert_ne!(version_changed.id, first.id, "声明版本变化必须产生新快照");
    assert_eq!(version_changed.declared_version, "1.1.0");
    assert_eq!(
        version_changed.content_hash, first.content_hash,
        "正文未变，内容 Hash 必须保持一致"
    );
    assert_eq!(
        version_changed.files_manifest_hash, first.files_manifest_hash,
        "附属文件未变，清单 Hash 必须一致"
    );
    assert_ne!(
        version_changed.snapshot_fingerprint, first.snapshot_fingerprint,
        "声明版本进入指纹，指纹必须变化"
    );
    let first_after_version = comic_skill_snapshot_get_impl(&db, &first.id).unwrap();
    assert_eq!(
        first_after_version.declared_version, "1.0.0",
        "历史快照元数据不可被改写"
    );
    assert_eq!(
        first_after_version.snapshot_fingerprint,
        first.snapshot_fingerprint
    );

    // 只改附属文件（正文与声明版本不变）→ 文件清单 Hash 与指纹都变化。
    std::fs::write(
        dir.join("notes.md"),
        "附属说明已更新（本轮仍不装配进上下文）",
    )
    .unwrap();
    let files_changed = comic_skill_snapshot_capture_impl(&db, &project.id, "skill-1").unwrap();
    assert_ne!(files_changed.id, version_changed.id);
    assert_eq!(files_changed.content_hash, first.content_hash);
    assert_eq!(files_changed.declared_version, "1.1.0");
    assert_ne!(
        files_changed.files_manifest_hash, first.files_manifest_hash,
        "附属文件变化必须体现在清单 Hash"
    );
    assert_ne!(
        files_changed.snapshot_fingerprint,
        version_changed.snapshot_fingerprint
    );
    assert!(files_changed.files_manifest_json.contains("notes.md"));
    // 完全相同的快照重复捕获仍然复用（四项都一致时幂等）。
    let same_again = comic_skill_snapshot_capture_impl(&db, &project.id, "skill-1").unwrap();
    assert_eq!(same_again.id, files_changed.id);
    let first_after_files = comic_skill_snapshot_get_impl(&db, &first.id).unwrap();
    assert_eq!(
        first_after_files.files_manifest_hash,
        first.files_manifest_hash
    );
    assert_eq!(
        first_after_files.files_manifest_json,
        first.files_manifest_json
    );

    // 内容变化 → 新快照；旧快照正文不变。
    let body2 = "这是更新后的 Skill 正文。\n新版本。";
    db.with_conn(|conn| {
        conn.execute(
            "UPDATE capability_skills SET content = ?1 WHERE id = 'skill-1'",
            params![body2],
        )?;
        Ok(())
    })
    .unwrap();
    let second = comic_skill_snapshot_capture_impl(&db, &project.id, "skill-1").unwrap();
    assert_ne!(second.id, first.id);
    assert_ne!(
        second.content_hash, first.content_hash,
        "正文变化必须产生新内容 Hash"
    );
    let first_after = comic_skill_snapshot_get_impl(&db, &first.id).unwrap();
    assert_eq!(first_after.content_snapshot, body, "历史快照不得被覆盖");
    assert_eq!(
        comic_skill_snapshot_list_impl(&db, &project.id, Some("skill-1"))
            .unwrap()
            .len(),
        4
    );

    // 原始 Skill 删除不影响历史快照（无级联外键）。
    db.with_conn(|conn| {
        conn.execute(
            "DELETE FROM capability_skills WHERE id = 'skill-1'",
            params![],
        )?;
        Ok(())
    })
    .unwrap();
    assert_eq!(
        comic_skill_snapshot_get_impl(&db, &first.id)
            .unwrap()
            .content_snapshot,
        body
    );
    assert_eq!(
        comic_skill_snapshot_list_impl(&db, &project.id, None)
            .unwrap()
            .len(),
        4
    );

    // 禁用 / 丢失 / 作用域不符都拒绝捕获。
    let dir_disabled = temp_dir("skill-disabled");
    seed_skill(
        &db,
        &dir_disabled,
        "skill-disabled",
        "禁用 Skill",
        "1.0.0",
        "禁用",
        "project",
        Some(&project.id),
        false,
        false,
    );
    assert!(comic_skill_snapshot_capture_impl(&db, &project.id, "skill-disabled").is_err());

    let dir_missing = temp_dir("skill-missing");
    seed_skill(
        &db,
        &dir_missing,
        "skill-missing",
        "丢失 Skill",
        "1.0.0",
        "丢失",
        "project",
        Some(&project.id),
        true,
        true,
    );
    assert!(comic_skill_snapshot_capture_impl(&db, &project.id, "skill-missing").is_err());

    let dir_other = temp_dir("skill-other-project");
    let other_project = create_comic_project(&db, "另一部 Skill 项目");
    seed_skill(
        &db,
        &dir_other,
        "skill-other",
        "他项目 Skill",
        "1.0.0",
        "他项目",
        "project",
        Some(&other_project.id),
        true,
        false,
    );
    assert!(comic_skill_snapshot_capture_impl(&db, &project.id, "skill-other").is_err());

    // 归档只读：捕获拒绝，读取允许。
    workspace_project_set_status_impl(&db, &project.id, "archived".into()).unwrap();
    assert!(comic_skill_snapshot_capture_impl(&db, &project.id, "skill-other").is_err());
    assert_eq!(
        comic_skill_snapshot_list_impl(&db, &project.id, None)
            .unwrap()
            .len(),
        4
    );
    let _ = std::fs::remove_dir_all(&dir);
    let _ = std::fs::remove_dir_all(&dir_disabled);
    let _ = std::fs::remove_dir_all(&dir_missing);
    let _ = std::fs::remove_dir_all(&dir_other);
}

#[test]
fn comic_generation_records_trace_prompt_and_skill_and_link_media() {
    let db = Db::open_in_memory().unwrap();
    let project = create_comic_project(&db, "生成追溯漫剧");
    let character = comic_character_save_impl(
        &db,
        None,
        project.id.clone(),
        "林远".into(),
        "主角".into(),
        "18 岁，黑色短发".into(),
        None,
        None,
    )
    .unwrap();
    let episode = comic_episode_save_impl(
        &db,
        None,
        project.id.clone(),
        None,
        "第一集".into(),
        "".into(),
        "".into(),
        "draft".into(),
        0,
        Some(vec![character.id.clone()]),
        None,
    )
    .unwrap();
    let shot = comic_shot_save_impl(
        &db,
        None,
        project.id.clone(),
        episode.id.clone(),
        None,
        "起跳投篮".into(),
        Some(vec![character.id.clone()]),
        None,
        "".into(),
        "".into(),
        "".into(),
        None,
        "todo".into(),
        None,
        "".into(),
        None,
    )
    .unwrap();
    let template = comic_prompt_template_save_impl(
        &db,
        None,
        project.id.clone(),
        "图片生成模板".into(),
        "image_generation".into(),
        "".into(),
    )
    .unwrap();
    let version = comic_prompt_version_create_impl(
        &db,
        &template.id,
        "{{characters.block}}\n{{shot.description}}".into(),
        r#"["characters.block","shot.description"]"#.into(),
        "v1".into(),
    )
    .unwrap();
    let skill_dir = temp_dir("gen-skill");
    seed_skill(
        &db,
        &skill_dir,
        "skill-gen",
        "生成助手",
        "2.0.0",
        "Skill 正文",
        "project",
        Some(&project.id),
        true,
        false,
    );
    let snapshot = comic_skill_snapshot_capture_impl(&db, &project.id, "skill-gen").unwrap();

    let fixture = temp_dir("gen-media");
    let input_path = write_v1_fixture(&fixture, "input.png", b"INPUT");
    let output_path = write_v1_fixture(&fixture, "output.png", b"OUTPUT");
    let input_media = comic_media_import_impl(
        &db,
        None,
        project.id.clone(),
        Some(shot.id.clone()),
        None,
        None,
        input_path.to_string_lossy().into(),
        "image".into(),
        Some("输入".into()),
        None,
    )
    .unwrap();

    let submitted_prompt =
        "【角色】林远\n起跳投篮（外部工具实际使用）\n参数：--ar 16:9，风格：电影感。";
    let run = comic_generation_record_create_impl(
        &db,
        ComicGenerationRecordInput {
            project_id: project.id.clone(),
            episode_id: episode.id.clone(),
            shot_id: Some(shot.id.clone()),
            prompt_version_id: version.id.clone(),
            rendered_prompt_snapshot: submitted_prompt.into(),
            skill_snapshot_id: Some(snapshot.id.clone()),
            model_provider: "Midjourney".into(),
            model_name: "v6".into(),
            model_version: "6.1".into(),
            parameters_json: Some(r#"{ "steps": 30, "ar": "16:9" }"#.into()),
            seed: "42".into(),
            input_media_ids: Some(vec![input_media.id.clone()]),
            external_job_id: "job-123".into(),
            note: "第一次外部生成".into(),
        },
    )
    .unwrap();
    assert!(run.rendered_prompt_snapshot.contains("【角色】林远"));
    assert!(run.rendered_prompt_snapshot.contains("起跳投篮"));
    // 登记内容 = 用户提交的实际文本（中文、换行、标点原样保留，不重渲染、不截断）。
    assert_eq!(run.rendered_prompt_snapshot, submitted_prompt);
    assert_eq!(run.prompt_content_hash_snapshot, version.content_hash);
    assert_eq!(run.skill_content_hash_snapshot, snapshot.content_hash);
    assert_eq!(run.skill_name.as_deref(), Some("生成助手"));
    assert_eq!(run.parameters_json, r#"{"ar":"16:9","steps":30}"#);
    assert_eq!(run.input_media_ids, vec![input_media.id.clone()]);
    assert_eq!(run.shot_no, Some(1));
    let context: serde_json::Value = serde_json::from_str(&run.context_snapshot_json).unwrap();
    assert_eq!(context["shotId"].as_str(), Some(shot.id.as_str()));
    assert_eq!(context["episodeId"].as_str(), Some(episode.id.as_str()));
    assert_eq!(context["characters"].as_array().unwrap().len(), 1);
    assert_eq!(context["truncated"].as_bool(), Some(false));

    // 空 / 纯空白 / 超长提示词必须明确拒绝，而不是静默写入空记录或截断。
    for bad_prompt in ["".to_string(), "   \n\t ".to_string()] {
        assert!(
            comic_generation_record_create_impl(
                &db,
                ComicGenerationRecordInput {
                    project_id: project.id.clone(),
                    episode_id: episode.id.clone(),
                    shot_id: Some(shot.id.clone()),
                    prompt_version_id: version.id.clone(),
                    rendered_prompt_snapshot: bad_prompt,
                    skill_snapshot_id: None,
                    model_provider: "".into(),
                    model_name: "".into(),
                    model_version: "".into(),
                    parameters_json: None,
                    seed: "".into(),
                    input_media_ids: None,
                    external_job_id: "".into(),
                    note: "".into(),
                },
            )
            .is_err(),
            "空提示词不能登记"
        );
    }
    let too_long = "字".repeat(MAX_PROMPT_BODY_CHARS + 1);
    assert!(
        comic_generation_record_create_impl(
            &db,
            ComicGenerationRecordInput {
                project_id: project.id.clone(),
                episode_id: episode.id.clone(),
                shot_id: Some(shot.id.clone()),
                prompt_version_id: version.id.clone(),
                rendered_prompt_snapshot: too_long,
                skill_snapshot_id: None,
                model_provider: "".into(),
                model_name: "".into(),
                model_version: "".into(),
                parameters_json: None,
                seed: "".into(),
                input_media_ids: None,
                external_job_id: "".into(),
                note: "".into(),
            },
        )
        .is_err(),
        "超长提示词必须拒绝而不是截断"
    );

    // 历史快照不可修改：数据库触发器直接挡住 UPDATE。
    let tampered = db.with_conn(|conn| {
        conn.execute(
            "UPDATE comic_generation_runs SET rendered_prompt_snapshot = '被篡改' WHERE id = ?1",
            params![run.id],
        )?;
        Ok(())
    });
    assert!(tampered.is_err(), "生成记录的提示词快照必须不可修改");

    // 修改剧本 / 新建提示词版本都不会污染已有生成记录。
    comic_episode_save_impl(
        &db,
        Some(episode.id.clone()),
        project.id.clone(),
        None,
        "第一集（改稿）".into(),
        "".into(),
        "改稿后的剧本".into(),
        "draft".into(),
        0,
        Some(vec![character.id.clone()]),
        None,
    )
    .unwrap();
    comic_prompt_version_create_impl(
        &db,
        &template.id,
        "{{characters.block}}\n{{shot.description}}\n新版补充".into(),
        "[]".into(),
        "v2".into(),
    )
    .unwrap();
    let stored = comic_generation_record_list_impl(&db, &project.id, None, None)
        .unwrap()
        .into_iter()
        .find(|item| item.id == run.id)
        .unwrap();
    assert_eq!(stored.rendered_prompt_snapshot, submitted_prompt);
    assert_eq!(stored.prompt_content_hash_snapshot, version.content_hash);

    // 列表按项目/剧集/镜头过滤。
    let by_project = comic_generation_record_list_impl(&db, &project.id, None, None).unwrap();
    assert_eq!(by_project.len(), 1);
    assert_eq!(
        comic_generation_record_list_impl(&db, &project.id, Some(&episode.id), Some(&shot.id))
            .unwrap()
            .len(),
        1
    );

    // 素材关联：同镜头允许一个记录对多个输出素材。
    let out1 = comic_media_import_with_run_impl(
        &db,
        None,
        project.id.clone(),
        Some(shot.id.clone()),
        None,
        None,
        output_path.to_string_lossy().into(),
        "image".into(),
        Some("输出 1".into()),
        None,
        Some(run.id.clone()),
    )
    .unwrap();
    let out2 = comic_media_import_with_run_impl(
        &db,
        None,
        project.id.clone(),
        Some(shot.id.clone()),
        None,
        None,
        output_path.to_string_lossy().into(),
        "image".into(),
        Some("输出 2".into()),
        None,
        Some(run.id.clone()),
    )
    .unwrap();
    assert_eq!(out1.generation_run_id, Some(run.id.clone()));
    assert!(out1
        .generation_label
        .as_deref()
        .unwrap()
        .contains("Midjourney"));
    let media = comic_media_list_impl(&db, &project.id, Some(shot.id.clone())).unwrap();
    assert!(
        media
            .iter()
            .filter(|item| item.generation_run_id == Some(run.id.clone()))
            .count()
            >= 2
    );
    // 反向追溯：记录能列出自己产出的素材。
    let run_with_outputs = comic_generation_record_list_impl(&db, &project.id, None, None).unwrap();
    let traced = run_with_outputs
        .iter()
        .find(|item| item.id == run.id)
        .unwrap();
    assert!(traced.output_media_ids.contains(&out1.id));
    assert!(traced.output_media_ids.contains(&out2.id));

    // 删除素材不删除生成历史。
    comic_media_delete_impl(&db, &out1.id).unwrap();
    assert_eq!(
        comic_generation_record_list_impl(&db, &project.id, None, None)
            .unwrap()
            .len(),
        1
    );
    comic_media_delete_impl(&db, &out2.id).unwrap();
    let run_after = comic_generation_record_list_impl(&db, &project.id, None, None).unwrap();
    assert_eq!(run_after.len(), 1);
    assert_eq!(
        run_after[0].rendered_prompt_snapshot,
        run.rendered_prompt_snapshot
    );

    // 整集级记录（shot_id 为空）：可关联本集任意镜头的产物，但不能跨集/跨项目。
    let shot2 = comic_shot_save_impl(
        &db,
        None,
        project.id.clone(),
        episode.id.clone(),
        Some(2),
        "补拍镜头".into(),
        None,
        None,
        "".into(),
        "".into(),
        "".into(),
        None,
        "todo".into(),
        None,
        "".into(),
        None,
    )
    .unwrap();
    let episode_run = comic_generation_record_create_impl(
        &db,
        ComicGenerationRecordInput {
            project_id: project.id.clone(),
            episode_id: episode.id.clone(),
            shot_id: None,
            prompt_version_id: version.id.clone(),
            rendered_prompt_snapshot: "整集提示词：全片统一画风".into(),
            skill_snapshot_id: Some(snapshot.id.clone()),
            model_provider: "外部工具".into(),
            model_name: "".into(),
            model_version: "".into(),
            parameters_json: None,
            seed: "".into(),
            input_media_ids: None,
            external_job_id: "job-episode".into(),
            note: "整集级生成".into(),
        },
    )
    .unwrap();
    assert!(episode_run.shot_id.is_none());
    assert_eq!(episode_run.shot_no, None);
    let ep_out_1 = comic_media_import_with_run_impl(
        &db,
        None,
        project.id.clone(),
        Some(shot.id.clone()),
        None,
        None,
        output_path.to_string_lossy().into(),
        "image".into(),
        Some("整集产物 1".into()),
        None,
        Some(episode_run.id.clone()),
    )
    .unwrap();
    let ep_out_2 = comic_media_import_with_run_impl(
        &db,
        None,
        project.id.clone(),
        Some(shot2.id.clone()),
        None,
        None,
        output_path.to_string_lossy().into(),
        "image".into(),
        Some("整集产物 2".into()),
        None,
        Some(episode_run.id.clone()),
    )
    .unwrap();
    assert_eq!(ep_out_1.generation_run_id, Some(episode_run.id.clone()));
    assert_eq!(ep_out_2.generation_run_id, Some(episode_run.id.clone()));
    let episode_run_traced = comic_generation_record_list_impl(&db, &project.id, None, None)
        .unwrap()
        .into_iter()
        .find(|item| item.id == episode_run.id)
        .unwrap();
    assert_eq!(
        episode_run_traced.output_media_ids.len(),
        2,
        "一个整集级记录可关联本集多个镜头的产物"
    );
    // 镜头级记录不能把产物挂到别的镜头。
    assert!(
        comic_media_import_with_run_impl(
            &db,
            None,
            project.id.clone(),
            Some(shot2.id.clone()),
            None,
            None,
            output_path.to_string_lossy().into(),
            "image".into(),
            Some("偷挂".into()),
            None,
            Some(run.id.clone()),
        )
        .is_err(),
        "镜头级记录只能关联自己镜头"
    );
    // 整集级记录不能跨集。
    let ep2 = comic_episode_save_impl(
        &db,
        None,
        project.id.clone(),
        Some(2),
        "第二集".into(),
        "".into(),
        "".into(),
        "draft".into(),
        0,
        None,
        None,
    )
    .unwrap();
    let ep2_shot = comic_shot_save_impl(
        &db,
        None,
        project.id.clone(),
        ep2.id.clone(),
        Some(1),
        "第二集镜头".into(),
        None,
        None,
        "".into(),
        "".into(),
        "".into(),
        None,
        "todo".into(),
        None,
        "".into(),
        None,
    )
    .unwrap();
    assert!(
        comic_media_import_with_run_impl(
            &db,
            None,
            project.id.clone(),
            Some(ep2_shot.id.clone()),
            None,
            None,
            output_path.to_string_lossy().into(),
            "image".into(),
            Some("跨集偷挂".into()),
            None,
            Some(episode_run.id.clone()),
        )
        .is_err(),
        "整集级记录不能关联其它剧集的镜头"
    );

    // 跨项目/跨剧集/跨项目素材全部拒绝。
    let other = create_comic_project(&db, "另一部漫剧");
    let other_ep = comic_episode_save_impl(
        &db,
        None,
        other.id.clone(),
        None,
        "他项目集".into(),
        "".into(),
        "".into(),
        "draft".into(),
        0,
        None,
        None,
    )
    .unwrap();
    let other_ep_shot = comic_shot_save_impl(
        &db,
        None,
        other.id.clone(),
        other_ep.id.clone(),
        Some(1),
        "他项目镜头".into(),
        None,
        None,
        "".into(),
        "".into(),
        "".into(),
        None,
        "todo".into(),
        None,
        "".into(),
        None,
    )
    .unwrap();
    let other_template = comic_prompt_template_save_impl(
        &db,
        None,
        other.id.clone(),
        "他项目模板".into(),
        "other".into(),
        "".into(),
    )
    .unwrap();
    let other_version = comic_prompt_version_create_impl(
        &db,
        &other_template.id,
        "{{project.name}}".into(),
        "[]".into(),
        "".into(),
    )
    .unwrap();
    assert!(
        comic_generation_record_create_impl(
            &db,
            ComicGenerationRecordInput {
                project_id: project.id.clone(),
                episode_id: episode.id.clone(),
                shot_id: Some(shot.id.clone()),
                prompt_version_id: other_version.id.clone(),
                rendered_prompt_snapshot: "他项目提示词".into(),
                skill_snapshot_id: None,
                model_provider: "".into(),
                model_name: "".into(),
                model_version: "".into(),
                parameters_json: None,
                seed: "".into(),
                input_media_ids: None,
                external_job_id: "".into(),
                note: "".into(),
            },
        )
        .is_err(),
        "跨项目提示词版本必须拒绝"
    );

    assert!(
        comic_generation_record_create_impl(
            &db,
            ComicGenerationRecordInput {
                project_id: project.id.clone(),
                episode_id: episode.id.clone(),
                shot_id: Some(shot.id.clone()),
                prompt_version_id: version.id.clone(),
                rendered_prompt_snapshot: "【角色】林远\n同一提示词重试".into(),
                skill_snapshot_id: Some(snapshot.id.clone()),
                model_provider: "".into(),
                model_name: "".into(),
                model_version: "".into(),
                parameters_json: None,
                seed: "".into(),
                input_media_ids: None,
                external_job_id: "".into(),
                note: "".into(),
            },
        )
        .is_ok(),
        "同项目重试必须成功"
    );
    assert!(
        comic_generation_record_create_impl(
            &db,
            ComicGenerationRecordInput {
                project_id: project.id.clone(),
                episode_id: other_ep.id.clone(),
                shot_id: Some(shot.id.clone()),
                prompt_version_id: version.id.clone(),
                rendered_prompt_snapshot: "跨集提示词".into(),
                skill_snapshot_id: None,
                model_provider: "".into(),
                model_name: "".into(),
                model_version: "".into(),
                parameters_json: None,
                seed: "".into(),
                input_media_ids: None,
                external_job_id: "".into(),
                note: "".into(),
            },
        )
        .is_err(),
        "镜头不属于所选剧集必须拒绝"
    );

    assert!(comic_media_import_with_run_impl(
        &db,
        None,
        project.id.clone(),
        Some(shot.id.clone()),
        None,
        None,
        output_path.to_string_lossy().into(),
        "image".into(),
        Some("偷渡".into()),
        None,
        Some("nonexistent-run".into()),
    )
    .is_err());
    assert!(
        comic_media_import_with_run_impl(
            &db,
            None,
            project.id.clone(),
            Some(other_ep_shot.id.clone()),
            None,
            None,
            output_path.to_string_lossy().into(),
            "image".into(),
            Some("跨项目偷挂".into()),
            None,
            Some(episode_run.id.clone()),
        )
        .is_err(),
        "整集级记录也不能关联其它项目的镜头"
    );

    // 被生成记录引用的提示词版本不能删除（RESTRICT）。
    let delete_result = db.with_conn(|conn| {
        conn.execute(
            "DELETE FROM comic_prompt_versions WHERE id = ?1",
            params![version.id],
        )?;
        Ok(())
    });
    assert!(delete_result.is_err(), "被生成记录引用的版本必须禁止删除");

    // 归档只读：登记拒绝，列表允许。
    workspace_project_set_status_impl(&db, &project.id, "archived".into()).unwrap();
    assert!(comic_generation_record_create_impl(
        &db,
        ComicGenerationRecordInput {
            project_id: project.id.clone(),
            episode_id: episode.id.clone(),
            shot_id: Some(shot.id.clone()),
            prompt_version_id: version.id.clone(),
            rendered_prompt_snapshot: "归档后不应写入".into(),
            skill_snapshot_id: None,
            model_provider: "".into(),
            model_name: "".into(),
            model_version: "".into(),
            parameters_json: None,
            seed: "".into(),
            input_media_ids: None,
            external_job_id: "".into(),
            note: "".into(),
        },
    )
    .is_err());
    assert!(
        !comic_generation_record_list_impl(&db, &project.id, None, None)
            .unwrap()
            .is_empty()
    );

    let _ = std::fs::remove_dir_all(&fixture);
    let _ = std::fs::remove_dir_all(&skill_dir);
}

#[test]
fn comic_v96_tables_roundtrip_in_full_and_quick_backup() {
    let db = Db::open_in_memory().unwrap();
    let fx = seed_fixture_data(&db);
    let character = fx.characters[0].clone();
    let episode = fx.episodes[0].clone();
    let shot = fx.shots[0].clone();

    save_override(
        &db,
        &fx.project.id,
        &episode.id,
        &character.id,
        "学生",
        "高中时期",
        "16 岁",
        "蓝白校服",
        "正常状态",
    );
    let template = comic_prompt_template_save_impl(
        &db,
        None,
        fx.project.id.clone(),
        "备份模板".into(),
        "storyboard".into(),
        "备份往返".into(),
    )
    .unwrap();
    let version = comic_prompt_version_create_impl(
        &db,
        &template.id,
        "{{episode.title}}\n{{characters.block}}".into(),
        r#"["episode.title"]"#.into(),
        "v1".into(),
    )
    .unwrap();
    let skill_dir = temp_dir("backup-skill");
    seed_skill(
        &db,
        &skill_dir,
        "skill-backup",
        "备份 Skill",
        "3.0.0",
        "快照正文",
        "project",
        Some(&fx.project.id),
        true,
        false,
    );
    let snapshot = comic_skill_snapshot_capture_impl(&db, &fx.project.id, "skill-backup").unwrap();

    let fixture_dir = temp_dir("backup-v96-media");
    let output_path = write_v1_fixture(&fixture_dir, "out.png", b"OUT");
    let run = comic_generation_record_create_impl(
        &db,
        ComicGenerationRecordInput {
            project_id: fx.project.id.clone(),
            episode_id: episode.id.clone(),
            shot_id: Some(shot.id.clone()),
            prompt_version_id: version.id.clone(),
            rendered_prompt_snapshot: "备份用例提示词：第一行\n第二行（含中文标点）。".into(),
            skill_snapshot_id: Some(snapshot.id.clone()),
            model_provider: "外部工具".into(),
            model_name: "model-x".into(),
            model_version: "1".into(),
            parameters_json: Some(r#"{"steps":20}"#.into()),
            seed: "7".into(),
            input_media_ids: None,
            external_job_id: "job-backup".into(),
            note: "备份用例".into(),
        },
    )
    .unwrap();
    let output = comic_media_import_with_run_impl(
        &db,
        None,
        fx.project.id.clone(),
        Some(shot.id.clone()),
        None,
        None,
        output_path.to_string_lossy().into(),
        "image".into(),
        Some("输出".into()),
        None,
        Some(run.id.clone()),
    )
    .unwrap();
    assert_eq!(output.generation_run_id, Some(run.id.clone()));

    for kind in [BackupKind::Full, BackupKind::Quick] {
        let dir = temp_dir("v96-roundtrip");
        let target = dir.join("backup.json");
        write_bundle(&db, BackupSources::default(), &target, kind).unwrap();
        let staging = dir.join("staging");
        let read = read_bundle(&target, &staging).unwrap();

        let dst = Db::open_in_memory().unwrap();
        let parsed = data::validate_bundle(&dst, &read.data, &read.rows_dir).unwrap();
        data::import_parsed_with(
            &dst,
            parsed,
            &ImportOptions {
                allow_extended: true,
                commit_marker: None,
            },
        )
        .unwrap();

        let overrides =
            comic_episode_character_override_list_impl(&dst, &fx.project.id, &episode.id).unwrap();
        assert_eq!(overrides.len(), 1, "{kind:?} 恢复后形象覆盖丢失");
        assert_eq!(overrides[0].costume_description, "蓝白校服");
        assert_eq!(overrides[0].character.name, "黑发少年");

        let versions = comic_prompt_version_list_impl(&dst, &template.id).unwrap();
        assert_eq!(versions.len(), 1, "{kind:?} 恢复后提示词版本丢失");
        assert_eq!(
            versions[0].content,
            "{{episode.title}}\n{{characters.block}}"
        );

        let snapshots = comic_skill_snapshot_list_impl(&dst, &fx.project.id, None).unwrap();
        assert_eq!(snapshots.len(), 1, "{kind:?} 恢复后 Skill 快照丢失");
        assert_eq!(snapshots[0].content_snapshot, "快照正文");
        assert_eq!(
            snapshots[0].snapshot_fingerprint, snapshot.snapshot_fingerprint,
            "{kind:?} 恢复后快照指纹必须一致"
        );
        assert_eq!(snapshots[0].declared_version, "3.0.0");
        assert_eq!(
            snapshots[0].files_manifest_hash, snapshot.files_manifest_hash,
            "{kind:?} 恢复后附属文件清单 Hash 必须一致"
        );

        let runs = comic_generation_record_list_impl(&dst, &fx.project.id, None, None).unwrap();
        assert_eq!(runs.len(), 1, "{kind:?} 恢复后生成记录丢失");
        assert_eq!(runs[0].skill_content_hash_snapshot, snapshot.content_hash);
        assert_eq!(
            runs[0].rendered_prompt_snapshot,
            run.rendered_prompt_snapshot
        );
        assert!(
            runs[0].output_media_ids.contains(&output.id),
            "{kind:?} 恢复后生成记录↔输出素材的反向追溯丢失"
        );

        let media = comic_media_list_impl(&dst, &fx.project.id, Some(shot.id.clone())).unwrap();
        let restored_output = media.iter().find(|item| item.id == output.id).unwrap();
        assert_eq!(
            restored_output.generation_run_id,
            Some(run.id.clone()),
            "{kind:?} 恢复后素材↔生成记录关联丢失"
        );
        let violations: i64 = dst
            .with_read(|conn| {
                Ok(
                    conn.query_row("SELECT COUNT(*) FROM pragma_foreign_key_check", [], |r| {
                        r.get(0)
                    })?,
                )
            })
            .unwrap();
        assert_eq!(violations, 0, "{kind:?} 恢复后外键必须完整");
        let _ = std::fs::remove_dir_all(&dir);
    }
    let _ = std::fs::remove_dir_all(&skill_dir);
    let _ = std::fs::remove_dir_all(&fixture_dir);
}
