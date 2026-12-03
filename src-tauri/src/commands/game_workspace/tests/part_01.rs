//! 文件工作空间测试分片 01/02。

use super::*;

#[test]
fn relative_asset_registration_preserves_unknown_metadata_and_ui_edits_advance_revision() {
    let db = memdb();
    let root = temp_dir("relative-asset");
    std::fs::write(root.join("hero.glb"), "nonempty-file").unwrap();
    let project = make_game_project(&db, "相对资源", Some(&root));
    let saved = db
        .with_transaction(|conn| {
            game_asset_save_in_conn(
                conn,
                None,
                project.id.clone(),
                "model".into(),
                "角色".into(),
                "hero.glb".into(),
                None,
                None,
                GameAssetPathPolicy::ProjectRelativeReference,
            )
        })
        .unwrap();
    assert_eq!(
        (
            saved.size_bytes,
            saved.modified_at.as_str(),
            saved.path_exists
        ),
        (0, "", false)
    );
    let native = game_asset_list_impl(&db, &project.id).unwrap().remove(0);
    assert!(native.path_exists);
    assert_eq!(native.path, root.join("hero.glb").to_string_lossy());
    for name in ["桌面改名", "桌面再改名"] {
        game_asset_save_impl(
            &db,
            Some(saved.id.clone()),
            project.id.clone(),
            "model".into(),
            name.into(),
            native.path.clone(),
            None,
            None,
        )
        .unwrap();
    }
    db.with_read(|conn| {
            let row = game_asset_get_in_conn(conn, &project.id, &saved.id)?.unwrap();
            assert_eq!(row.path, "hero.glb");
            assert_eq!(row.name, "桌面再改名");
            assert_eq!(crate::agent_access::domains::revision::read_revision_snapshot(
                conn, "game.asset", &row.id, &row.updated_at)?.revision, 2);
            let source: String = conn.query_row("SELECT source FROM agent_resource_revisions WHERE resource_kind='game.asset' AND resource_id=?1", [&row.id], |r| r.get(0))?;
            assert_eq!(source, "ui");
            Ok(())
        }).unwrap();
    std::fs::remove_dir_all(&root).unwrap();
    assert!(!game_asset_list_impl(&db, &project.id).unwrap()[0].path_exists);
}

#[test]
fn relative_asset_reference_blocks_outside_link_in_native_open_state() {
    let db = memdb();
    let root = temp_dir("relative-link-root");
    let outside = temp_dir("relative-link-outside");
    let outside_file = outside.join("private.glb");
    std::fs::write(&outside_file, "private").unwrap();
    let link = root.join("linked-assets");
    #[cfg(windows)]
    {
        // 目录联接不要求文件符号链接权限。
        let result = std::process::Command::new("cmd.exe")
            .args(["/D", "/C", "mklink", "/J"])
            .arg(&link)
            .arg(&outside)
            .output()
            .expect("启动目录联接夹具");
        assert!(result.status.success(), "创建目录联接夹具失败: {result:?}");
    }
    #[cfg(unix)]
    std::os::unix::fs::symlink(&outside, &link).expect("创建目录链接夹具");
    assert!(link.join("private.glb").is_file(), "夹具须指向项目外的文件");
    let project = make_game_project(&db, "链接边界", Some(&root));
    db.with_transaction(|conn| {
        game_asset_save_in_conn(
            conn,
            None,
            project.id.clone(),
            "model".into(),
            "相对链接".into(),
            "linked-assets/private.glb".into(),
            None,
            None,
            GameAssetPathPolicy::ProjectRelativeReference,
        )
    })
    .unwrap();
    let native = game_asset_list_impl(&db, &project.id).unwrap().remove(0);
    assert!(!native.path_exists);
    assert_eq!(native.location, "outside");
    #[cfg(windows)]
    std::fs::remove_dir(link).unwrap();
    #[cfg(unix)]
    std::fs::remove_file(link).unwrap();
    std::fs::remove_dir_all(root).unwrap();
    std::fs::remove_dir_all(outside).unwrap();
}

#[test]
fn detect_recognizes_unity_unreal_godot_custom_unknown_by_real_features() {
    let db = memdb();
    let unity = temp_dir("unity");
    let unreal = temp_dir("unreal");
    let godot = temp_dir("godot");
    let custom = temp_dir("custom");
    let empty = temp_dir("empty");
    write_fixture(&unity, "unity");
    write_fixture(&unreal, "unreal");
    write_fixture(&godot, "godot");
    write_fixture(&custom, "custom");

    let project = make_game_project(&db, "识别项目", Some(&unity));
    let report = game_project_detect_impl(&db, &project.id).unwrap();
    assert_eq!(report.detection.engine, "unity");
    assert_eq!(report.detection.engine_version, "2022.3.10f1");
    assert!(report
        .detection
        .evidence
        .iter()
        .any(|e| e == "ProjectSettings/ProjectVersion.txt"));
    assert!(report.detection.root_exists);

    // 换成 unreal 根目录再扫。
    workspace_project_save_impl(
        &db,
        Some(project.id.clone()),
        "识别项目".into(),
        "game".into(),
        Some(unreal.to_string_lossy().into_owned()),
        None,
        None,
    )
    .unwrap();
    let report = game_project_detect_impl(&db, &project.id).unwrap();
    assert_eq!(report.detection.engine, "unreal");
    assert!(report
        .detection
        .evidence
        .iter()
        .any(|e| e.ends_with(".uproject")));

    workspace_project_save_impl(
        &db,
        Some(project.id.clone()),
        "识别项目".into(),
        "game".into(),
        Some(godot.to_string_lossy().into_owned()),
        None,
        None,
    )
    .unwrap();
    let report = game_project_detect_impl(&db, &project.id).unwrap();
    assert_eq!(report.detection.engine, "godot");

    workspace_project_save_impl(
        &db,
        Some(project.id.clone()),
        "识别项目".into(),
        "game".into(),
        Some(custom.to_string_lossy().into_owned()),
        None,
        None,
    )
    .unwrap();
    let report = game_project_detect_impl(&db, &project.id).unwrap();
    assert_eq!(report.detection.engine, "custom");

    workspace_project_save_impl(
        &db,
        Some(project.id.clone()),
        "识别项目".into(),
        "game".into(),
        Some(empty.to_string_lossy().into_owned()),
        None,
        None,
    )
    .unwrap();
    let report = game_project_detect_impl(&db, &project.id).unwrap();
    assert_eq!(report.detection.engine, "unknown");

    // 根目录不存在：未知，不猜测。
    let missing = temp_dir("missing").join("gone");
    workspace_project_save_impl(
        &db,
        Some(project.id.clone()),
        "识别项目".into(),
        "game".into(),
        Some(missing.to_string_lossy().into_owned()),
        None,
        None,
    )
    .unwrap();
    let report = game_project_detect_impl(&db, &project.id).unwrap();
    assert_eq!(report.detection.engine, "unknown");
    assert!(!report.detection.root_exists);

    std::fs::remove_dir_all(unity).ok();
    std::fs::remove_dir_all(unreal).ok();
    std::fs::remove_dir_all(godot).ok();
    std::fs::remove_dir_all(custom).ok();
    std::fs::remove_dir_all(empty).ok();
}

#[test]
fn detect_reports_conflicts_and_parses_unreal_association() {
    let db = memdb();

    // 三引擎标记同时命中：固定优先级胜出 Unity，其余特征必须进入 conflicts 告知。
    let conflict = temp_dir("conflict");
    std::fs::create_dir_all(conflict.join("ProjectSettings")).unwrap();
    std::fs::write(
        conflict.join("ProjectSettings").join("ProjectVersion.txt"),
        "m_EditorVersion: 2021.3.0f1\n",
    )
    .unwrap();
    std::fs::write(
        conflict.join("Duel.uproject"),
        "{\"EngineAssociation\": \"5.2\"}\n",
    )
    .unwrap();
    std::fs::write(
        conflict.join("project.godot"),
        "[application]\nconfig_version=5\n",
    )
    .unwrap();

    let project = make_game_project(&db, "冲突项目", Some(&conflict));
    let report = game_project_detect_impl(&db, &project.id).unwrap();
    assert_eq!(report.detection.engine, "unity");
    assert_eq!(report.detection.engine_version, "2021.3.0f1");
    assert!(report
        .detection
        .conflicts
        .iter()
        .any(|c| c.contains(".uproject")));
    assert!(report
        .detection
        .conflicts
        .iter()
        .any(|c| c.contains("project.godot")));

    // Unreal：EngineAssociation 解析为引擎版本。
    let unreal = temp_dir("unreal-ver");
    std::fs::create_dir_all(unreal.join("Content")).unwrap();
    std::fs::write(
        unreal.join("MyGame.uproject"),
        "{\"EngineAssociation\": \"5.3\"}\n",
    )
    .unwrap();
    workspace_project_save_impl(
        &db,
        Some(project.id.clone()),
        "冲突项目".into(),
        "game".into(),
        Some(unreal.to_string_lossy().into_owned()),
        None,
        None,
    )
    .unwrap();
    let report = game_project_detect_impl(&db, &project.id).unwrap();
    assert_eq!(report.detection.engine, "unreal");
    assert_eq!(report.detection.engine_version, "5.3");
    assert!(report.detection.conflicts.is_empty());

    std::fs::remove_dir_all(conflict).ok();
    std::fs::remove_dir_all(unreal).ok();
}

#[test]
fn weak_ref_missing_is_marked_instead_of_hidden() {
    let db = memdb();
    let dir = temp_dir("weakref");
    let project = make_game_project(&db, "弱引用项目", Some(&dir));
    let item = workspace_item_save_impl(
        &db,
        None,
        project.id.clone(),
        None,
        "机制".into(),
        None,
        None,
        None,
        None,
    )
    .unwrap();

    let asset = game_asset_save_impl(
        &db,
        None,
        project.id.clone(),
        "image".into(),
        "贴图".into(),
        dir.join("t.png").to_string_lossy().into_owned(),
        Some(item.id.clone()),
        None,
    )
    .unwrap();
    assert!(asset.item_exists);

    let build = game_build_save_impl(
        &db,
        None,
        project.id.clone(),
        "Win".into(),
        None,
        None,
        "planned".into(),
        None,
        None,
        None,
        None,
        Some(item.id.clone()),
        None,
    )
    .unwrap();
    assert!(build.item_exists);

    let test = game_test_save_impl(
        &db,
        None,
        project.id.clone(),
        Some(build.id.clone()),
        "回归".into(),
        None,
        "passed".into(),
        None,
        None,
        Some(0),
        Some(item.id.clone()),
        None,
    )
    .unwrap();
    assert!(test.build_exists);
    assert!(test.item_exists);

    // 删除事项与构建后，读侧必须如实标注失效，而不是静默隐藏徽章。
    game_build_delete_impl(&db, &build.id).unwrap();
    workspace_item_delete_impl(&db, &item.id).unwrap();

    let test_row = game_test_list_impl(&db, &project.id)
        .unwrap()
        .into_iter()
        .next()
        .expect("测试记录仍在");
    assert!(!test_row.build_exists);
    assert!(!test_row.item_exists);

    let asset_row = game_asset_list_impl(&db, &project.id)
        .unwrap()
        .into_iter()
        .next()
        .expect("资源登记仍在");
    assert!(!asset_row.item_exists);

    std::fs::remove_dir_all(dir).ok();
}

#[test]
fn facts_persist_auto_and_manual_with_evidence() {
    let db = memdb();
    let project = make_game_project(&db, "事实项目", None);

    let automatic = game_project_facts_save_impl(
        &db,
        project.id.clone(),
        "unity".into(),
        "auto".into(),
        Some("ProjectSettings/ProjectVersion.txt".into()),
        Some("6000.1".into()),
    )
    .unwrap();
    assert_eq!(automatic.engine, "unity");
    assert_eq!(automatic.detection_method, "auto");

    let saved = game_project_facts_save_impl(
        &db,
        project.id.clone(),
        "godot".into(),
        "manual".into(),
        Some("project.godot".into()),
        Some("4.3".into()),
    )
    .unwrap();
    assert_eq!(saved.id, automatic.id);
    assert_eq!(saved.engine, "godot");
    assert_eq!(saved.detection_method, "manual");

    let got = game_project_facts_get_impl(&db, &project.id)
        .unwrap()
        .facts
        .unwrap();
    assert_eq!(got.engine_version, "4.3");
    assert_eq!(got.evidence, "project.godot");

    // 非法引擎枚举必须拒绝。
    assert!(game_project_facts_save_impl(
        &db,
        project.id.clone(),
        "dos".into(),
        "auto".into(),
        None,
        None,
    )
    .is_err());
}

#[test]
fn facts_ui_write_rolls_back_when_revision_cannot_advance() {
    let db = memdb();
    let project = make_game_project(&db, "事实版本回滚", None);
    db.with_conn(|conn| {
        conn.execute_batch(
            "CREATE TRIGGER reject_game_facts_revision
                 BEFORE INSERT ON agent_resource_revisions
                 WHEN NEW.resource_kind='game.facts'
                 BEGIN SELECT RAISE(ABORT, 'reject game facts revision'); END;",
        )?;
        Ok(())
    })
    .unwrap();
    assert!(game_project_facts_save_impl(
        &db,
        project.id.clone(),
        "godot".into(),
        "auto".into(),
        Some("project.godot".into()),
        Some("4.3".into()),
    )
    .is_err());
    assert!(fact_get_impl(&db, &project.id).unwrap().is_none());
}

#[test]
fn assets_builds_tests_crud_and_project_isolation() {
    let db = memdb();
    let dir_a = temp_dir("proj-a");
    let dir_b = temp_dir("proj-b");
    let project_a = make_game_project(&db, "项目A", Some(&dir_a));
    let project_b = make_game_project(&db, "项目B", Some(&dir_b));

    let item_a = workspace_item_save_impl(
        &db,
        None,
        project_a.id.clone(),
        None,
        "关卡设计".into(),
        Some("level".into()),
        Some("doing".into()),
        None,
        None,
    )
    .unwrap();

    // 项目 A 登记一个根内资源。
    let tex = dir_a.join("player.png");
    std::fs::write(&tex, [1, 2, 3]).unwrap();
    let asset = game_asset_save_impl(
        &db,
        None,
        project_a.id.clone(),
        "image".into(),
        "玩家贴图".into(),
        tex.to_string_lossy().into_owned(),
        Some(item_a.id.clone()),
        None,
    )
    .unwrap();
    assert_eq!(asset.location, "inside");
    assert_eq!(asset.relative_path, "player.png");
    assert!(asset.path_exists);
    assert!(asset.size_bytes > 0);

    // 项目 B 看不到 A 的资源。
    let b_assets = game_asset_list_impl(&db, &project_b.id).unwrap();
    assert!(b_assets.is_empty());
    let a_assets = game_asset_list_impl(&db, &project_a.id).unwrap();
    assert_eq!(a_assets.len(), 1);

    // 跨项目绑定事项必须拒绝。
    let item_b = workspace_item_save_impl(
        &db,
        None,
        project_b.id.clone(),
        None,
        "B 事项".into(),
        None,
        None,
        None,
        None,
    )
    .unwrap();
    assert!(game_asset_save_impl(
        &db,
        None,
        project_a.id.clone(),
        "image".into(),
        "越界".into(),
        dir_a.join("x.png").to_string_lossy().into_owned(),
        Some(item_b.id.clone()),
        None,
    )
    .is_err());

    // 构建 + 测试记录。
    let build = game_build_save_impl(
        &db,
        None,
        project_a.id.clone(),
        "Windows".into(),
        Some("Godot".into()),
        Some("Release".into()),
        "success".into(),
        None,
        None,
        Some("编译通过".into()),
        None,
        Some(item_a.id.clone()),
        None,
    )
    .unwrap();
    assert_eq!(build.source, "manual");
    assert_eq!(build.status, "success");

    let test = game_test_save_impl(
        &db,
        None,
        project_a.id.clone(),
        Some(build.id.clone()),
        "主流程回归".into(),
        Some("关卡进入".into()),
        "passed".into(),
        None,
        Some("3 项通过".into()),
        Some(0),
        Some(item_a.id.clone()),
        None,
    )
    .unwrap();
    assert_eq!(test.build_id, Some(build.id.clone()));

    assert_eq!(game_build_list_impl(&db, &project_b.id).unwrap().len(), 0);
    assert_eq!(game_test_list_impl(&db, &project_b.id).unwrap().len(), 0);
    assert_eq!(game_build_list_impl(&db, &project_a.id).unwrap().len(), 1);
    assert_eq!(game_test_list_impl(&db, &project_a.id).unwrap().len(), 1);

    // 更新构建状态。
    let updated = game_build_save_impl(
        &db,
        Some(build.id.clone()),
        project_a.id.clone(),
        "Windows".into(),
        None,
        None,
        "failed".into(),
        None,
        None,
        Some("报错".into()),
        None,
        None,
        None,
    )
    .unwrap();
    assert_eq!(updated.status, "failed");

    std::fs::remove_dir_all(dir_a).ok();
    std::fs::remove_dir_all(dir_b).ok();
}

#[test]
fn missing_path_reports_lost_and_delete_does_not_touch_source_file() {
    let db = memdb();
    let dir = temp_dir("lost");
    let project = make_game_project(&db, "失效项目", Some(&dir));

    // 登记一个尚未存在的路径（计划中的资源）。
    let asset = game_asset_save_impl(
        &db,
        None,
        project.id.clone(),
        "model".into(),
        "待导入模型".into(),
        dir.join("pending.glb").to_string_lossy().into_owned(),
        None,
        None,
    )
    .unwrap();
    assert!(!asset.path_exists);

    // 真实文件登记后删除关联：原文件必须保留。
    let real = dir.join("scene.tscn");
    std::fs::write(&real, "scene").unwrap();
    let real_asset = game_asset_save_impl(
        &db,
        None,
        project.id.clone(),
        "scene".into(),
        "场景".into(),
        real.to_string_lossy().into_owned(),
        None,
        None,
    )
    .unwrap();
    assert!(real_asset.path_exists);
    game_asset_delete_impl(&db, &real_asset.id).unwrap();
    assert!(real.exists(), "删除资源登记不得删除外部原文件");

    // 根目录之外的路径标注 outside，不复制文件。
    let outside = temp_dir("outside");
    let out_file = outside.join("ref.wav");
    std::fs::write(&out_file, [9]).unwrap();
    let outside_asset = game_asset_save_impl(
        &db,
        None,
        project.id.clone(),
        "audio".into(),
        "外部音频".into(),
        out_file.to_string_lossy().into_owned(),
        None,
        None,
    )
    .unwrap();
    assert_eq!(outside_asset.location, "outside");
    assert!(outside_asset.relative_path.is_empty());

    std::fs::remove_dir_all(dir).ok();
    std::fs::remove_dir_all(outside).ok();
}
