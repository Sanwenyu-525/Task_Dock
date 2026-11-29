use super::*;

#[test]
fn implementation_refs_reuse_asset_links_and_keep_file_truth() {
    let db = memdb();
    let project = make_project(&db, "实现引用项目", "game");
    let object =
        game_content_save_impl(&db, save_input(&project.id, "system", "战斗系统")).unwrap();
    let dir = temp_dir("impl");
    let path = dir.join("PlayerController.cs");
    std::fs::write(&path, "class PlayerController {}").unwrap();
    let asset = game_asset_save_impl(
        &db,
        None,
        project.id.clone(),
        "other".into(),
        "PlayerController.cs".into(),
        path.to_string_lossy().into_owned(),
        None,
        None,
    )
    .unwrap();

    let input = GameContentImplementationInput {
        project_id: project.id.clone(),
        object_id: object.id.clone(),
        kind: "source".into(),
        asset_id: asset.id.clone(),
        role: Some("玩家移动状态机".into()),
    };
    let reference = game_content_implementation_create_impl(&db, input.clone()).unwrap();
    assert_eq!(reference.kind, "source");
    assert_eq!(reference.role, "玩家移动状态机");
    assert_eq!(reference.provider, "game_asset");
    assert_eq!(reference.target_status, "available");
    assert_eq!(reference.design_version_id, None);

    // 同一对象/资源/类型重复提交幂等，不产生第二行。
    let duplicate = game_content_implementation_create_impl(&db, input).unwrap();
    assert_eq!(duplicate.id, reference.id);

    let implementation =
        game_content_implementation_list_impl(&db, &project.id, &object.id, None, None).unwrap();
    assert_eq!(implementation.total, 1);
    // W1 普通关联列表不再暴露 W3 保留前缀行，两个区各自计数。
    let regular = game_content_link_list_impl(&db, &project.id, &object.id, None, None).unwrap();
    assert_eq!(regular.total, 0);

    // 普通关联不能伪造保留前缀，也不能再占用同一资源。
    let reserved = game_content_link_create_impl(
        &db,
        GameContentLinkInput {
            project_id: project.id.clone(),
            object_id: object.id.clone(),
            target_kind: "asset".into(),
            target_id: asset.id.clone(),
            role: Some("impl:source".into()),
            note: None,
        },
    );
    assert!(matches!(reserved, Err(AppError::Validation(_))));
    let occupied = game_content_link_create_impl(
        &db,
        GameContentLinkInput {
            project_id: project.id.clone(),
            object_id: object.id.clone(),
            target_kind: "asset".into(),
            target_id: asset.id.clone(),
            role: Some("参考".into()),
            note: None,
        },
    );
    assert!(matches!(occupied, Err(AppError::Validation(_))));

    // 移除引用只删关联行；资源登记与外部文件保留。
    game_content_implementation_delete_impl(&db, &reference.id).unwrap();
    assert_eq!(
        game_content_implementation_list_impl(&db, &project.id, &object.id, None, None)
            .unwrap()
            .total,
        0
    );
    assert_eq!(game_asset_list_impl(&db, &project.id).unwrap().len(), 1);
    assert!(path.exists(), "移除实现引用不得删除外部文件");
    std::fs::remove_dir_all(dir).ok();
}

#[test]
fn implementation_refs_reject_cross_project_archived_and_invalid_targets() {
    let db = memdb();
    let project = make_project(&db, "实现引用边界", "game");
    let other_project = make_project(&db, "另一个游戏", "game");
    let object =
        game_content_save_impl(&db, save_input(&project.id, "system", "战斗系统")).unwrap();
    let dir = temp_dir("impl-edge");
    let path = dir.join("config.json");
    std::fs::write(&path, "{}").unwrap();
    let asset = game_asset_save_impl(
        &db,
        None,
        project.id.clone(),
        "config".into(),
        "balance.json".into(),
        path.to_string_lossy().into_owned(),
        None,
        None,
    )
    .unwrap();
    let reference = game_content_implementation_create_impl(
        &db,
        GameContentImplementationInput {
            project_id: project.id.clone(),
            object_id: object.id.clone(),
            kind: "config".into(),
            asset_id: asset.id.clone(),
            role: None,
        },
    )
    .unwrap();

    let invalid_kind = game_content_implementation_create_impl(
        &db,
        GameContentImplementationInput {
            project_id: project.id.clone(),
            object_id: object.id.clone(),
            kind: "binary".into(),
            asset_id: asset.id.clone(),
            role: None,
        },
    );
    assert!(matches!(invalid_kind, Err(AppError::Validation(_))));

    let cross_path = dir.join("other.json");
    std::fs::write(&cross_path, "{}").unwrap();
    let cross_asset = game_asset_save_impl(
        &db,
        None,
        other_project.id.clone(),
        "config".into(),
        "other.json".into(),
        cross_path.to_string_lossy().into_owned(),
        None,
        None,
    )
    .unwrap();
    let cross = game_content_implementation_create_impl(
        &db,
        GameContentImplementationInput {
            project_id: project.id.clone(),
            object_id: object.id.clone(),
            kind: "config".into(),
            asset_id: cross_asset.id,
            role: None,
        },
    );
    assert!(matches!(cross, Err(AppError::Validation(_))));

    // 目标文件被移动后，解析只报告 missing，不改引用事实。
    std::fs::remove_file(&path).unwrap();
    let missing = game_content_implementation_resolve_impl(&db, &reference.id).unwrap();
    assert_eq!(missing.target_status, "missing");

    // 归档对象不可新增/移除实现引用。
    game_content_set_lifecycle_impl(&db, &object.id, true, 1).unwrap();
    let archived_create = game_content_implementation_create_impl(
        &db,
        GameContentImplementationInput {
            project_id: project.id.clone(),
            object_id: object.id.clone(),
            kind: "config".into(),
            asset_id: asset.id.clone(),
            role: None,
        },
    );
    assert!(matches!(archived_create, Err(AppError::Validation(_))));
    let archived_delete = game_content_implementation_delete_impl(&db, &reference.id);
    assert!(matches!(archived_delete, Err(AppError::Validation(_))));

    game_content_set_lifecycle_impl(&db, &object.id, false, 2).unwrap();
    workspace_project_set_status_impl(&db, &project.id, "archived".into()).unwrap();
    let archived_project = game_content_implementation_create_impl(
        &db,
        GameContentImplementationInput {
            project_id: project.id.clone(),
            object_id: object.id.clone(),
            kind: "config".into(),
            asset_id: asset.id.clone(),
            role: None,
        },
    );
    assert!(matches!(archived_project, Err(AppError::Validation(_))));
    std::fs::remove_dir_all(dir).ok();
}
