//! 漫剧测试分片 03/04。

use super::*;

#[test]
fn comic_episode_character_overrides_are_isolated_and_global_stays_intact() {
    let db = Db::open_in_memory().unwrap();
    let project = create_comic_project(&db, "形象覆盖漫剧");
    let c1 = comic_character_save_impl(
        &db,
        None,
        project.id.clone(),
        "林远".into(),
        "主角".into(),
        "18 岁，黑色短发，运动型身材".into(),
        None,
        None,
    )
    .unwrap();
    let c2 = comic_character_save_impl(
        &db,
        None,
        project.id.clone(),
        "配角".into(),
        "队友".into(),
        "基础设定".into(),
        None,
        None,
    )
    .unwrap();
    let ep1 = comic_episode_save_impl(
        &db,
        None,
        project.id.clone(),
        Some(1),
        "第一集".into(),
        "".into(),
        "".into(),
        "draft".into(),
        0,
        Some(vec![c1.id.clone(), c2.id.clone()]),
        None,
    )
    .unwrap();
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
        Some(vec![c1.id.clone()]),
        None,
    )
    .unwrap();

    // 同一角色在两集拥有不同形象。
    save_override(
        &db,
        &project.id,
        &ep1.id,
        &c1.id,
        "学生",
        "高中时期",
        "16 岁，短发",
        "蓝白校服",
        "正常状态",
    );
    save_override(
        &db,
        &project.id,
        &ep2.id,
        &c1.id,
        "成年",
        "成年时期",
        "26 岁，短发",
        "深色夹克",
        "成熟状态",
    );
    save_override(
        &db,
        &project.id,
        &ep1.id,
        &c2.id,
        "",
        "队友形象",
        "",
        "训练服",
        "",
    );

    let ep1_overrides =
        comic_episode_character_override_list_impl(&db, &project.id, &ep1.id).unwrap();
    let ep2_overrides =
        comic_episode_character_override_list_impl(&db, &project.id, &ep2.id).unwrap();
    assert_eq!(ep1_overrides.len(), 2);
    assert_eq!(ep2_overrides.len(), 1, "第二集只返回本集出场角色的覆盖");
    let first = ep1_overrides
        .iter()
        .find(|item| item.character_id == c1.id)
        .unwrap();
    let second = ep2_overrides
        .iter()
        .find(|item| item.character_id == c1.id)
        .unwrap();
    assert_eq!(first.appearance_label, "高中时期");
    assert_eq!(first.costume_description, "蓝白校服");
    assert_eq!(second.appearance_label, "成年时期");
    assert_eq!(second.costume_description, "深色夹克");
    // 覆盖记录必须同时带基础角色档案（前端合并的事实来源）。
    assert_eq!(first.character.description, "18 岁，黑色短发，运动型身材");

    // 修改第二集不影响第一集。
    save_override(
        &db,
        &project.id,
        &ep2.id,
        &c1.id,
        "成年",
        "成年时期（修订）",
        "27 岁",
        "风衣",
        "受伤",
    );
    let first_again =
        comic_episode_character_override_list_impl(&db, &project.id, &ep1.id).unwrap();
    assert_eq!(
        first_again
            .iter()
            .find(|item| item.character_id == c1.id)
            .unwrap()
            .appearance_label,
        "高中时期"
    );

    // 全局角色档案完全未被覆盖污染。
    let global = comic_character_list_impl(&db, &project.id).unwrap();
    let global_c1 = global.iter().find(|item| item.id == c1.id).unwrap();
    assert_eq!(global_c1.description, "18 岁，黑色短发，运动型身材");
    assert_eq!(global_c1.role, "主角");
    assert!(global_c1.ref_image_path.is_empty());

    // 覆盖未填字段不应写回全局（空字符串也只是本集空值）。
    let blank = save_override(&db, &project.id, &ep1.id, &c2.id, "", "", "", "", "");
    assert!(blank.appearance_description.is_empty());
    let global_c2 = global.iter().find(|item| item.id == c2.id).unwrap();
    assert_eq!(global_c2.description, "基础设定");

    // 删除覆盖 = 恢复全局；不影响其它剧集覆盖。
    comic_episode_character_override_delete_impl(&db, &project.id, &ep1.id, &c1.id).unwrap();
    let after_reset =
        comic_episode_character_override_list_impl(&db, &project.id, &ep1.id).unwrap();
    assert!(after_reset.iter().all(|item| item.character_id != c1.id));
    let ep2_after = comic_episode_character_override_list_impl(&db, &project.id, &ep2.id).unwrap();
    assert_eq!(ep2_after.len(), 1, "删除第一集覆盖不得影响第二集");
    // 全局角色仍然存在。
    assert_eq!(
        comic_character_list_impl(&db, &project.id).unwrap().len(),
        2
    );

    // 非本集角色不能写覆盖。
    assert!(
        comic_episode_character_override_save_impl(
            &db,
            &project.id,
            &ep2.id,
            &c2.id,
            "".into(),
            "偷渡".into(),
            "".into(),
            "".into(),
            "".into(),
            "".into(),
            "".into(),
            "".into(),
        )
        .is_err(),
        "不在本集名单的角色不能保存形象覆盖"
    );

    // 控制字符/超长文本被拒绝。
    assert!(comic_episode_character_override_save_impl(
        &db,
        &project.id,
        &ep1.id,
        &c1.id,
        "".into(),
        "标题\u{0007}".into(),
        "".into(),
        "".into(),
        "".into(),
        "".into(),
        "".into(),
        "".into(),
    )
    .is_err());

    // 跨项目读取拒绝。
    let other = create_comic_project(&db, "另一部");
    assert!(comic_episode_character_override_list_impl(&db, &other.id, &ep1.id).is_err());

    // 归档只读：读取允许，写入/删除拒绝。
    workspace_project_set_status_impl(&db, &project.id, "archived".into()).unwrap();
    assert_eq!(
        comic_episode_character_override_list_impl(&db, &project.id, &ep1.id)
            .unwrap()
            .len(),
        1
    );
    assert!(comic_episode_character_override_save_impl(
        &db,
        &project.id,
        &ep1.id,
        &c1.id,
        "".into(),
        "归档偷渡".into(),
        "".into(),
        "".into(),
        "".into(),
        "".into(),
        "".into(),
        "".into(),
    )
    .is_err());
    assert!(
        comic_episode_character_override_delete_impl(&db, &project.id, &ep1.id, &c2.id).is_err()
    );
}

#[test]
fn comic_shots_only_accept_episode_roster_and_removal_is_guarded() {
    let db = Db::open_in_memory().unwrap();
    let project = create_comic_project(&db, "分镜角色约束");
    let c1 = comic_character_save_impl(
        &db,
        None,
        project.id.clone(),
        "本集角色".into(),
        "".into(),
        "".into(),
        None,
        None,
    )
    .unwrap();
    let c2 = comic_character_save_impl(
        &db,
        None,
        project.id.clone(),
        "他集角色".into(),
        "".into(),
        "".into(),
        None,
        None,
    )
    .unwrap();
    let ep = comic_episode_save_impl(
        &db,
        None,
        project.id.clone(),
        None,
        "第一集".into(),
        "".into(),
        "".into(),
        "draft".into(),
        0,
        Some(vec![c1.id.clone()]),
        None,
    )
    .unwrap();

    // 后端拒绝不在本集名单的角色（不能只靠前端过滤）。
    let rejected = comic_shot_save_impl(
        &db,
        None,
        project.id.clone(),
        ep.id.clone(),
        None,
        "跨集镜头".into(),
        Some(vec![c2.id.clone()]),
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
    .unwrap_err();
    assert!(
        format!("{rejected}").contains("不在本集出场名单"),
        "错误必须说明角色不在本集名单: {rejected}"
    );

    // 本集角色可以保存。
    let shot = comic_shot_save_impl(
        &db,
        None,
        project.id.clone(),
        ep.id.clone(),
        None,
        "正常镜头".into(),
        Some(vec![c1.id.clone()]),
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

    // 仍有镜头引用时，不允许把角色移出本集名单。
    let blocked = comic_episode_save_impl(
        &db,
        Some(ep.id.clone()),
        project.id.clone(),
        None,
        "第一集".into(),
        "".into(),
        "".into(),
        "draft".into(),
        0,
        Some(vec![]),
        None,
    )
    .unwrap_err();
    assert!(format!("{blocked}").contains("仍被本集"), "{blocked}");

    // 先删镜头，再移出角色即可。
    comic_shot_delete_impl(&db, &shot.id).unwrap();
    let updated = comic_episode_save_impl(
        &db,
        Some(ep.id.clone()),
        project.id.clone(),
        None,
        "第一集".into(),
        "".into(),
        "".into(),
        "draft".into(),
        0,
        Some(vec![]),
        None,
    )
    .unwrap();
    assert!(updated.character_ids.is_empty());

    // 删除全局角色：同一事务清理剧集名单、镜头角色与覆盖，不留悬空 ID。
    // 形象覆盖只接受当前出场角色，因此先把角色重新加入本集名单再保存覆盖。
    comic_episode_save_impl(
        &db,
        Some(ep.id.clone()),
        project.id.clone(),
        None,
        "第一集".into(),
        "".into(),
        "".into(),
        "draft".into(),
        0,
        Some(vec![c1.id.clone()]),
        None,
    )
    .unwrap();
    save_override(
        &db,
        &project.id,
        &ep.id,
        &c1.id,
        "学生",
        "高中",
        "",
        "校服",
        "",
    );
    comic_shot_save_impl(
        &db,
        None,
        project.id.clone(),
        ep.id.clone(),
        None,
        "引用镜头".into(),
        Some(vec![c1.id.clone()]),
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
    comic_character_delete_impl(&db, &c1.id).unwrap();

    let episode_after = comic_episode_get_impl(&db, &ep.id).unwrap();
    assert!(episode_after.character_ids.is_empty(), "剧集名单必须清理");
    let shots_after = comic_shot_list_impl(&db, &project.id, Some(ep.id.clone())).unwrap();
    assert!(shots_after.iter().all(|item| item.character_ids.is_empty()));
    assert_eq!(
        comic_episode_character_override_list_impl(&db, &project.id, &ep.id)
            .unwrap()
            .len(),
        0,
        "角色删除后本集形象覆盖必须清理"
    );
    let violations: i64 = db
        .with_read(|conn| {
            Ok(
                conn.query_row("SELECT COUNT(*) FROM pragma_foreign_key_check", [], |r| {
                    r.get(0)
                })?,
            )
        })
        .unwrap();
    assert_eq!(violations, 0);
}

#[test]
fn comic_v96_migration_backfills_legacy_shot_characters_into_episode_roster() {
    let conn = Connection::open_in_memory().unwrap();
    conn.pragma_update(None, "foreign_keys", "ON").unwrap();
    let idx = crate::db::MIGRATIONS
        .iter()
        .position(|(version, _)| *version == 96)
        .expect("v96 必须已注册");
    crate::db::apply_migrations(&conn, 0, &crate::db::MIGRATIONS[..idx]).unwrap();

    // 历史数据：剧集名单为空，但镜头已经引用角色（含一个已不存在的角色 ID）。
    conn.execute(
            "INSERT INTO workspace_projects
             (id, name, kind, status, root_path, dev_project_id, note, created_at, updated_at)
             VALUES ('p-legacy','老库漫剧','ai_comic','active','',NULL,'','2026-01-01T00:00:00Z','2026-01-01T00:00:00Z')",
            [],
        )
        .unwrap();
    for (id, name) in [("c1", "角色一"), ("c2", "角色二")] {
        conn.execute(
                "INSERT INTO comic_characters
                 (id, project_id, name, role, description, ref_image_path, sort_order, created_at, updated_at)
                 VALUES (?1,'p-legacy',?2,'','','',0,'2026-01-01T00:00:00Z','2026-01-01T00:00:00Z')",
                params![id, name],
            )
            .unwrap();
    }
    conn.execute(
        "INSERT INTO comic_episodes
             (id, project_id, episode_no, title, synopsis, script, status, progress,
              character_ids_json, sort_order, created_at, updated_at)
             VALUES ('e1','p-legacy',1,'第一集','','','draft',0,'[]',0,
                     '2026-01-01T00:00:00Z','2026-01-01T00:00:00Z')",
        [],
    )
    .unwrap();
    conn.execute(
        "INSERT INTO comic_episodes
             (id, project_id, episode_no, title, synopsis, script, status, progress,
              character_ids_json, sort_order, created_at, updated_at)
             VALUES ('e2','p-legacy',2,'第二集','','','draft',0,'[\"c2\"]',1,
                     '2026-01-01T00:00:00Z','2026-01-01T00:00:00Z')",
        [],
    )
    .unwrap();
    for (id, episode, chars) in [
        ("s1", "e1", "[\"c1\",\"ghost\"]"),
        ("s2", "e1", "[\"c2\"]"),
        ("s3", "e1", "[\"c1\"]"),
    ] {
        conn.execute(
            "INSERT INTO comic_shots
                 (id, project_id, episode_id, shot_no, description, character_ids_json,
                  scene_id, dialogue, shot_size, camera_move, duration_sec, status,
                  asset_refs_json, note, sort_order, created_at, updated_at)
                 VALUES (?1,'p-legacy',?2,1,'',?3,NULL,'','','',0,'todo','[]','',0,
                         '2026-01-01T00:00:00Z','2026-01-01T00:00:00Z')",
            params![id, episode, chars],
        )
        .unwrap();
    }

    // 应用剩余迁移（含 v96）：回填必须发生，且只保留真实角色。
    let current = crate::db::MIGRATIONS[idx - 1].0;
    crate::db::apply_migrations(&conn, current, &crate::db::MIGRATIONS[idx..]).unwrap();
    let raw_e1: String = conn
        .query_row(
            "SELECT character_ids_json FROM comic_episodes WHERE id='e1'",
            [],
            |row| row.get(0),
        )
        .unwrap();
    let ids_e1 = parse_id_array(&raw_e1);
    assert_eq!(ids_e1.len(), 2, "去重后应有两个角色: {raw_e1}");
    assert!(ids_e1.contains(&"c1".to_string()));
    assert!(ids_e1.contains(&"c2".to_string()));
    assert!(
        !ids_e1.contains(&"ghost".to_string()),
        "不存在的角色必须被过滤"
    );
    let raw_e2: String = conn
        .query_row(
            "SELECT character_ids_json FROM comic_episodes WHERE id='e2'",
            [],
            |row| row.get(0),
        )
        .unwrap();
    assert_eq!(parse_id_array(&raw_e2), vec!["c2".to_string()]);

    // 新表与唯一约束存在；被生成记录引用的版本无法删除（RESTRICT）。
    let count: i64 = conn
        .query_row(
            "SELECT COUNT(*) FROM sqlite_master WHERE type='table' AND name IN
                 ('comic_episode_character_overrides','comic_prompt_templates',
                  'comic_prompt_versions','comic_skill_snapshots','comic_generation_runs')",
            [],
            |row| row.get(0),
        )
        .unwrap();
    assert_eq!(count, 5, "v96 五张新表必须创建");
    let media_cols: i64 = conn
        .query_row(
            "SELECT COUNT(*) FROM pragma_table_info('comic_media_versions')
                 WHERE name='generation_run_id'",
            [],
            |row| row.get(0),
        )
        .unwrap();
    assert_eq!(media_cols, 1, "素材版本必须新增 generation_run_id 列");
}

// ── v96 测试：提示词版本 / 渲染 / Skill 快照 / 生成记录 ───────────────

#[test]
fn comic_prompt_versions_are_immutable_default_is_unique_and_render_uses_real_context() {
    let db = Db::open_in_memory().unwrap();
    let project = create_comic_project(&db, "提示词漫剧");
    let character = comic_character_save_impl(
        &db,
        None,
        project.id.clone(),
        "林远".into(),
        "主角".into(),
        "18 岁，黑色短发，运动型身材".into(),
        None,
        None,
    )
    .unwrap();
    let ep1 = comic_episode_save_impl(
        &db,
        None,
        project.id.clone(),
        Some(1),
        "第一集".into(),
        "开场简介".into(),
        "第一场剧本。\n第二行。".into(),
        "scripting".into(),
        10,
        Some(vec![character.id.clone()]),
        None,
    )
    .unwrap();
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
        Some(vec![character.id.clone()]),
        None,
    )
    .unwrap();
    let scene = comic_scene_save_impl(
        &db,
        None,
        project.id.clone(),
        "篮球场".into(),
        "室内体育馆".into(),
        None,
        None,
    )
    .unwrap();
    let shot = comic_shot_save_impl(
        &db,
        None,
        project.id.clone(),
        ep1.id.clone(),
        Some(1),
        "少年起跳投篮".into(),
        Some(vec![character.id.clone()]),
        Some(scene.id.clone()),
        "传球！".into(),
        "中景".into(),
        "推镜".into(),
        Some(2.0),
        "todo".into(),
        None,
        "".into(),
        None,
    )
    .unwrap();
    save_override_with_visual(
        &db,
        &project.id,
        &ep1.id,
        &character.id,
        "学生",
        "高中时期",
        "",
        "蓝白校服",
        "左脸有一道浅疤，右手缠着白色绷带",
        "右手受伤",
    );

    let template = comic_prompt_template_save_impl(
        &db,
        None,
        project.id.clone(),
        "角色参考模板".into(),
        "character_reference".into(),
        "用于角色定妆".into(),
    )
    .unwrap();
    // 模板同名拒绝（同项目唯一）。
    assert!(comic_prompt_template_save_impl(
        &db,
        None,
        project.id.clone(),
        "角色参考模板".into(),
        "other".into(),
        "".into(),
    )
    .is_err());

    let v1_content = "项目：{{project.name}}\n剧集：{{episode.title}}\n\n{{characters.block}}\n\n场景：{{scene.block}}\n画面：{{shot.description}}";
    let v1 = comic_prompt_version_create_impl(
        &db,
        &template.id,
        v1_content.into(),
        r#"["project.name","characters.block"]"#.into(),
        "初始版本".into(),
    )
    .unwrap();
    assert_eq!(v1.version_no, 1);
    assert!(v1.is_default);
    assert_eq!(v1.content, v1_content, "正文必须原样保存（含换行）");
    assert_eq!(
        v1.content_hash,
        crate::capability::content_hash(v1_content.as_bytes()),
        "内容 Hash 必须是 SHA-256"
    );
    assert_eq!(
        template.version_count, 0,
        "模板列表是快照，创建版本后应重新读取"
    );

    let v2_content = format!("{v1_content}\n补充：保持人物一致。");
    let v2 = comic_prompt_version_create_impl(
        &db,
        &template.id,
        v2_content.clone(),
        "[]".into(),
        "补充一致性要求".into(),
    )
    .unwrap();
    assert_eq!(v2.version_no, 2);
    assert!(v2.is_default);

    // 旧版本正文绝不变化。
    let versions = comic_prompt_version_list_impl(&db, &template.id).unwrap();
    assert_eq!(versions.len(), 2);
    assert_eq!(versions[0].version_no, 2, "版本历史按版本号倒序");
    let v1_after = versions.iter().find(|item| item.id == v1.id).unwrap();
    assert_eq!(v1_after.content, v1_content);
    assert!(!v1_after.is_default);
    assert_eq!(
        versions.iter().filter(|item| item.is_default).count(),
        1,
        "同一模板只能有一个默认版本"
    );

    // 切换默认版本：事务内保证唯一。
    let switched = comic_prompt_version_set_default_impl(&db, &template.id, &v1.id).unwrap();
    assert!(switched.is_default);
    let versions = comic_prompt_version_list_impl(&db, &template.id).unwrap();
    assert_eq!(versions.iter().filter(|item| item.is_default).count(), 1);
    assert_eq!(
        versions.iter().find(|item| item.is_default).unwrap().id,
        v1.id
    );

    // 非法输入：未知占位符 / 未闭合 / 非法变量声明 / 未知必填变量。
    assert!(comic_prompt_version_create_impl(
        &db,
        &template.id,
        "{{hack.code}}".into(),
        "[]".into(),
        "".into(),
    )
    .is_err());
    assert!(comic_prompt_version_create_impl(
        &db,
        &template.id,
        "{{project.name".into(),
        "[]".into(),
        "".into(),
    )
    .is_err());
    assert!(comic_prompt_version_create_impl(
        &db,
        &template.id,
        "{{project.name}}".into(),
        "{not-json}".into(),
        "".into(),
    )
    .is_err());
    assert!(comic_prompt_version_create_impl(
        &db,
        &template.id,
        "{{project.name}}".into(),
        r#"["unknown.var"]"#.into(),
        "".into(),
    )
    .is_err());

    // 渲染使用真实数据：全局基础设定 + 本集服装 + 场景 + 镜头，且保留中文/换行。
    let preview =
        comic_prompt_render_impl(&db, &project.id, &v1.id, &ep1.id, Some(&shot.id)).unwrap();
    assert_eq!(preview.template_name, "角色参考模板");
    assert_eq!(preview.version_no, 1);
    assert!(preview.rendered.contains("项目：提示词漫剧"));
    assert!(preview.rendered.contains("剧集：第一集"));
    assert!(preview.rendered.contains("【角色】林远"));
    assert!(preview
        .rendered
        .contains("基础设定：18 岁，黑色短发，运动型身材"));
    assert!(preview.rendered.contains("本集服装：蓝白校服"));
    assert!(preview.rendered.contains("本集状态：右手受伤"));
    assert!(
        preview
            .rendered
            .contains("本集视觉提示词补充：左脸有一道浅疤，右手缠着白色绷带"),
        "本集视觉提示词补充必须进入第一集角色块"
    );
    assert!(preview.rendered.contains("【场景】篮球场"));
    assert!(preview.rendered.contains("画面：少年起跳投篮"));
    assert!(preview.rendered.contains('\n'));
    assert!(!preview.rendered.contains("{{"));
    assert_eq!(preview.context.characters.len(), 1);
    assert!(preview.context.characters[0].using_override);
    assert_eq!(
        preview.context.characters[0].visual_prompt_override,
        "左脸有一道浅疤，右手缠着白色绷带"
    );
    assert_eq!(preview.context.scenes.len(), 1);
    assert_eq!(preview.context.shot.as_ref().unwrap().shot_no, 1);

    // 第二集没有形象覆盖：不能出现第一集的补充，也不能被写回全局档案。
    let ep2_preview = comic_prompt_render_impl(&db, &project.id, &v1.id, &ep2.id, None).unwrap();
    assert!(
        !ep2_preview.rendered.contains("浅疤") && !ep2_preview.rendered.contains("绷带"),
        "第一集的视觉补充绝不能泄漏到第二集"
    );
    assert!(!ep2_preview.context.characters[0].using_override);
    assert!(ep2_preview.context.characters[0]
        .visual_prompt_override
        .is_empty());
    let characters = comic_character_list_impl(&db, &project.id).unwrap();
    let global = characters
        .iter()
        .find(|item| item.id == character.id)
        .unwrap();
    assert_eq!(global.description, "18 岁，黑色短发，运动型身材");
    assert!(
        !global.description.contains("浅疤"),
        "本集补充不得污染全局角色档案"
    );

    // 剧集级预览：没有镜头时 shot 变量为空、场景装配项目全部场景。
    let episode_preview =
        comic_prompt_render_impl(&db, &project.id, &v2.id, &ep1.id, None).unwrap();
    assert!(episode_preview.context.shot.is_none());
    assert_eq!(
        episode_preview
            .context
            .variables
            .get("shot.description")
            .map(String::as_str),
        Some("")
    );

    // 镜头必须属于所选剧集。
    assert!(comic_prompt_render_impl(&db, &project.id, &v1.id, &ep2.id, Some(&shot.id),).is_err());

    // 必填变量在本集/镜头没有内容时明确报错。
    let required = comic_prompt_version_create_impl(
        &db,
        &template.id,
        "台词：{{shot.dialogue}}".into(),
        r#"["shot.dialogue"]"#.into(),
        "台词模板".into(),
    )
    .unwrap();
    let empty_shot = comic_shot_save_impl(
        &db,
        None,
        project.id.clone(),
        ep1.id.clone(),
        None,
        "无台词镜头".into(),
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
    let err = comic_prompt_render_impl(
        &db,
        &project.id,
        &required.id,
        &ep1.id,
        Some(&empty_shot.id),
    )
    .unwrap_err();
    assert!(format!("{err}").contains("必填变量"), "{err}");

    // 带空格的合法占位符（v99）：{{ shot.dialogue }} 解析后变量名会 trim，
    // 必填校验必须跟随解析结果，不能因为原始字符串匹配不到而放行空内容。
    let spaced = comic_prompt_version_create_impl(
        &db,
        &template.id,
        "台词：{{ shot.dialogue }}".into(),
        r#"["shot.dialogue"]"#.into(),
        "空格占位符".into(),
    )
    .unwrap();
    let spaced_err =
        comic_prompt_render_impl(&db, &project.id, &spaced.id, &ep1.id, Some(&empty_shot.id))
            .unwrap_err();
    assert!(
        format!("{spaced_err}").contains("必填变量"),
        "带空格占位符的必填变量不能绕过校验：{spaced_err}"
    );
    let spaced_ok =
        comic_prompt_render_impl(&db, &project.id, &spaced.id, &ep1.id, Some(&shot.id)).unwrap();
    assert_eq!(spaced_ok.rendered, "台词：传球！");
    // 非必填变量为空允许渲染（既有语义）：camera_move 为空且未声明必填。
    let optional = comic_prompt_version_create_impl(
        &db,
        &template.id,
        "运镜：{{ shot.camera_move }}".into(),
        "[]".into(),
        "非必填".into(),
    )
    .unwrap();
    let optional_preview = comic_prompt_render_impl(
        &db,
        &project.id,
        &optional.id,
        &ep1.id,
        Some(&empty_shot.id),
    )
    .unwrap();
    assert_eq!(optional_preview.rendered, "运镜：");

    // 纯函数级安全边界：不执行代码、缺变量报错、普通文本不转义。
    let allowed = comic_prompt_variable_set();
    let mut vars = BTreeMap::new();
    assert!(render_comic_prompt_template("{{project.name}}", &vars, &allowed).is_err());
    vars.insert("project.name".into(), "示例项目".into());
    assert_eq!(
        render_comic_prompt_template("项目 {{project.name}}\n第二行", &vars, &allowed).unwrap(),
        "项目 示例项目\n第二行"
    );
    assert!(render_comic_prompt_template("{{process.exit()}}", &vars, &allowed).is_err());
    assert!(render_comic_prompt_template("{{project.name", &vars, &allowed).is_err());
    assert_eq!(
        render_comic_prompt_template("普通中文 <保留> & 符号", &vars, &allowed).unwrap(),
        "普通中文 <保留> & 符号",
        "不做 HTML 转义"
    );

    // 归档：只读预览允许，创建版本/切默认拒绝。
    workspace_project_set_status_impl(&db, &project.id, "archived".into()).unwrap();
    assert!(comic_prompt_version_create_impl(
        &db,
        &template.id,
        "归档偷渡".into(),
        "[]".into(),
        "".into(),
    )
    .is_err());
    assert!(comic_prompt_version_set_default_impl(&db, &template.id, &v2.id).is_err());
    assert!(comic_prompt_render_impl(&db, &project.id, &v1.id, &ep1.id, Some(&shot.id)).is_ok());
}
