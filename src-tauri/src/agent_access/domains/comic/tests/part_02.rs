//! 漫画 Agent 域单元测试分片 02/02。

use super::*;

#[test]
fn shot_update_is_scoped_patch_and_revision_guarded() {
    let db = Db::open_in_memory().unwrap();
    let p = local();
    let project = seed_project(&db, "ai_comic", "active", "");
    let other = seed_project(&db, "ai_comic", "active", "");
    seed_episode(&db, &project, "ep1", "");
    set_episode_roster(&db, "ep1", &["char1"]);
    seed_shot(&db, &project, "ep1", "shot1");
    seed_character(&db, &project, "char1", "");
    seed_scene(&db, &project, "scene1", "");
    seed_episode(&db, &other, "ep-other", "");
    seed_shot(&db, &other, "ep-other", "shot-other");
    seed_scene(&db, &other, "scene-other", "");

    let patch = ComicShotPatch {
        description: Some("少年起跳投篮".into()),
        character_ids: Some(vec!["char1".into()]),
        scene_id: Some("scene1".into()),
        dialogue: Some("这一球，进了。".into()),
        shot_size: Some("中景".into()),
        camera_move: Some("低机位跟拍".into()),
        duration_sec: Some(3.5),
        status: Some("doing".into()),
        note: Some("Agent 写入".into()),
    };
    let (shot, revision) =
        update_shot_with_guard(&db, &p, &project, "shot1", patch, 0, &NoGuard).unwrap();
    assert_eq!(revision, 1);
    assert_eq!(shot.description, "少年起跳投篮");
    assert_eq!(shot.character_ids, vec!["char1".to_string()]);
    assert_eq!(shot.scene_id.as_deref(), Some("scene1"));
    assert_eq!(shot.duration_sec, 3.5);
    assert_eq!(shot.status, "doing");
    assert_eq!(shot.note, "Agent 写入");

    // 旧 revision 不得覆盖新内容。
    let stale = ComicShotPatch {
        description: Some("旧客户端覆盖".into()),
        ..Default::default()
    };
    let err = update_shot_with_guard(&db, &p, &project, "shot1", stale, 0, &NoGuard).unwrap_err();
    assert!(matches!(err, AppError::Conflict(_)));

    // 空场景/角色数组可显式清空。
    let clear = ComicShotPatch {
        character_ids: Some(vec![]),
        scene_id: Some(String::new()),
        ..Default::default()
    };
    let (shot, revision) =
        update_shot_with_guard(&db, &p, &project, "shot1", clear, 1, &NoGuard).unwrap();
    assert_eq!(revision, 2);
    assert!(shot.character_ids.is_empty());
    assert!(shot.scene_id.is_none());

    // 非法状态、跨项目场景、空补丁均在业务层拒绝。
    let bad_status = ComicShotPatch {
        status: Some("adopted".into()),
        ..Default::default()
    };
    let err =
        update_shot_with_guard(&db, &p, &project, "shot1", bad_status, 2, &NoGuard).unwrap_err();
    assert!(matches!(err, AppError::Validation(_)));
    let negative_duration = ComicShotPatch {
        duration_sec: Some(-1.0),
        ..Default::default()
    };
    let err = update_shot_with_guard(&db, &p, &project, "shot1", negative_duration, 2, &NoGuard)
        .unwrap_err();
    assert!(matches!(err, AppError::Validation(_)));
    let bad_scene = ComicShotPatch {
        scene_id: Some("scene-other".into()),
        ..Default::default()
    };
    let err =
        update_shot_with_guard(&db, &p, &project, "shot1", bad_scene, 2, &NoGuard).unwrap_err();
    assert!(err.to_string().contains("资源不可访问"), "{err}");
    let err = update_shot_with_guard(
        &db,
        &p,
        &project,
        "shot1",
        ComicShotPatch::default(),
        2,
        &NoGuard,
    )
    .unwrap_err();
    assert!(matches!(err, AppError::Validation(_)));

    // 跨项目镜头统一隐藏；归档项目拒绝写入。
    let cross = ComicShotPatch {
        note: Some("x".into()),
        ..Default::default()
    };
    let err = update_shot_with_guard(&db, &p, &project, "shot-other", cross.clone(), 0, &NoGuard)
        .unwrap_err();
    let missing =
        update_shot_with_guard(&db, &p, &project, "shot-missing", cross, 0, &NoGuard).unwrap_err();
    assert_eq!(format!("{:?}", err), format!("{:?}", missing));

    db.with_conn(|conn| {
        conn.execute(
            "UPDATE workspace_projects SET status = 'archived' WHERE id = ?1",
            [&project],
        )?;
        Ok(())
    })
    .unwrap();
    let archived = ComicShotPatch {
        note: Some("归档后写入".into()),
        ..Default::default()
    };
    assert!(
        update_shot_with_guard(&db, &p, &project, "shot1", archived, 2, &NoGuard).is_err(),
        "归档项目必须只读"
    );
}

#[test]
fn media_paths_are_relativized_and_never_leak_absolute_root() {
    let db = Db::open_in_memory().unwrap();
    let p = local();
    let root = std::env::temp_dir().join("taskdock-domain-path-test");
    std::fs::create_dir_all(root.join("assets")).unwrap();
    let inside = root.join("assets").join("a.png");
    std::fs::write(&inside, b"x").unwrap();
    let outside = std::env::temp_dir().join("taskdock-outside-secret.png");
    std::fs::write(&outside, b"x").unwrap();

    let project = seed_project(&db, "ai_comic", "active", root.to_string_lossy().as_ref());
    seed_episode(&db, &project, "ep1", "");
    seed_shot(&db, &project, "ep1", "shot1");
    seed_media(
        &db,
        &project,
        "shot1",
        "in",
        inside.to_string_lossy().as_ref(),
    );
    seed_media(
        &db,
        &project,
        "shot1",
        "out",
        outside.to_string_lossy().as_ref(),
    );

    let (list, _) = list_media(&db, &p, &project, None, None, None).unwrap();
    let json = serde_json::to_value(&list).unwrap();
    let text = json.to_string();
    assert!(
        !text.contains(root.to_string_lossy().as_ref()),
        "不得泄露本机根目录"
    );
    assert!(
        !text.contains("taskdock-outside-secret"),
        "不得泄露越界路径"
    );
    let inside_dto = list.iter().find(|m| m.id == "in").unwrap();
    assert_eq!(
        inside_dto.file.relative_path.as_deref(),
        Some("assets/a.png")
    );
    assert!(inside_dto.file.exists);
    assert_eq!(inside_dto.file.file_type.as_deref(), Some("png"));
    let outside_dto = list.iter().find(|m| m.id == "out").unwrap();
    assert!(outside_dto.file.relative_path.is_none());
    assert!(!outside_dto.file.exists);
    let _ = std::fs::remove_dir_all(root);
    let _ = std::fs::remove_file(outside);
}

#[test]
fn comic_kind_is_enforced_for_all_operations() {
    let db = Db::open_in_memory().unwrap();
    let p = local();
    let novel = seed_project(&db, "novel", "active", "");
    assert!(list_episodes(&db, &p, &novel, None, None).is_err());
}

#[test]
fn file_references_reject_parent_components_before_probing() {
    let root = std::env::temp_dir().join("comic-ref-root");
    let outside = root.join("..").join("outside.png");
    let reference = safe_file_ref(&root.to_string_lossy(), &outside.to_string_lossy());
    assert!(reference.relative_path.is_none());
    assert!(!reference.exists);
    assert!(reference.file_type.is_none());
}

#[cfg(windows)]
#[test]
fn file_references_do_not_probe_through_windows_junctions() {
    use std::os::windows::process::CommandExt;

    let fixture =
        std::env::temp_dir().join(format!("taskdock-comic-path-{}", uuid::Uuid::new_v4()));
    let root = fixture.join("project");
    let outside = fixture.join("outside");
    let junction = root.join("linked-directory");
    std::fs::create_dir_all(&root).unwrap();
    std::fs::create_dir_all(&outside).unwrap();
    std::fs::write(outside.join("image.png"), b"fixture").unwrap();
    let output = std::process::Command::new("cmd.exe")
        .args(["/D", "/C", "mklink", "/J"])
        .arg(&junction)
        .arg(&outside)
        .creation_flags(0x0800_0000) // CREATE_NO_WINDOW
        .output()
        .unwrap();
    assert!(
        output.status.success(),
        "测试目录联接创建失败: {:?}",
        output.status
    );
    let path = junction.join("image.png");
    let reference = safe_file_ref(&root.to_string_lossy(), &path.to_string_lossy());
    std::fs::remove_dir(junction).unwrap();
    std::fs::remove_dir_all(fixture).unwrap();
    assert!(reference.relative_path.is_none());
    assert!(!reference.exists);
    assert!(reference.file_type.is_none());
}
