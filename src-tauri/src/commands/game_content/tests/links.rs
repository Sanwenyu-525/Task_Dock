use super::*;

#[test]
fn content_links_bind_items_and_assets_idempotently() {
    let db = memdb();
    let project = make_project(&db, "关联项目", "game");
    let object =
        game_content_save_impl(&db, save_input(&project.id, "mechanic", "闪避机制")).unwrap();
    let item = make_item(&db, &project.id, "程序：闪避判定");
    let path = std::env::temp_dir().join(format!("task-dock-w1-{}.png", uuid::Uuid::new_v4()));
    std::fs::write(&path, b"w1-link-fixture").unwrap();
    let asset = make_asset(&db, &project.id, &path);

    let item_link = game_content_link_create_impl(
        &db,
        link_input(&project.id, &object.id, "item", &item.id, Some("程序")),
    )
    .unwrap();
    assert_eq!(item_link.target_kind, "item");
    assert_eq!(item_link.target_title, "程序：闪避判定");
    assert_eq!(item_link.target_status, "todo");
    assert_eq!(item_link.role, "程序");

    // 相同对象+目标重复提交：返回已有行，不新增第二条，也不覆盖原角色。
    let duplicate = game_content_link_create_impl(
        &db,
        link_input(&project.id, &object.id, "item", &item.id, Some("动画")),
    )
    .unwrap();
    assert_eq!(duplicate.id, item_link.id);
    assert_eq!(duplicate.role, "程序");

    let asset_link = game_content_link_create_impl(
        &db,
        link_input(&project.id, &object.id, "asset", &asset.id, Some("参考")),
    )
    .unwrap();
    assert_eq!(asset_link.target_title, "关联截图");
    assert_eq!(asset_link.target_status, "available");
    assert_eq!(asset_link.target_path, path.to_string_lossy());

    let all = game_content_link_list_impl(&db, &project.id, &object.id, None, None).unwrap();
    assert_eq!(all.total, 2);
    assert_eq!(all.links.len(), 2);

    let page = game_content_link_list_impl(&db, &project.id, &object.id, Some(1), Some(1)).unwrap();
    assert_eq!(page.total, 2);
    assert_eq!(page.links.len(), 1);

    std::fs::remove_file(&path).ok();
}

#[test]
fn content_link_rejects_cross_project_archived_and_missing_targets() {
    let db = memdb();
    let project_a = make_project(&db, "关联 A", "game");
    let project_b = make_project(&db, "关联 B", "game");
    let object_a =
        game_content_save_impl(&db, save_input(&project_a.id, "system", "战斗系统")).unwrap();
    let item_b = make_item(&db, &project_b.id, "B 项目事项");
    let path =
        std::env::temp_dir().join(format!("task-dock-w1-cross-{}.png", uuid::Uuid::new_v4()));
    let asset_b = make_asset(&db, &project_b.id, &path);

    for (kind, target) in [("item", item_b.id.as_str()), ("asset", asset_b.id.as_str())] {
        let cross = game_content_link_create_impl(
            &db,
            link_input(&project_a.id, &object_a.id, kind, target, None),
        );
        assert!(
            matches!(cross, Err(AppError::Validation(_))),
            "{kind} 跨项目关联必须拒绝"
        );
    }

    let missing = game_content_link_create_impl(
        &db,
        link_input(&project_a.id, &object_a.id, "item", "missing-item", None),
    );
    assert!(matches!(missing, Err(AppError::NotFound(_))));

    // 对象归档后，即使项目仍为 active 也不能新增关联。
    let object_b =
        game_content_save_impl(&db, save_input(&project_b.id, "level", "归档关卡")).unwrap();
    game_content_set_lifecycle_impl(&db, &object_b.id, true, 1).unwrap();
    let archived_object_link = game_content_link_create_impl(
        &db,
        link_input(&project_b.id, &object_b.id, "item", &item_b.id, None),
    );
    assert!(matches!(archived_object_link, Err(AppError::Validation(_))));

    // 归档项目只读，但已有对象仍可读取（空关联列表）。
    workspace_project_set_status_impl(&db, &project_b.id, "archived".into()).unwrap();
    let archived_project_link = game_content_link_create_impl(
        &db,
        link_input(&project_b.id, &object_b.id, "item", &item_b.id, None),
    );
    assert!(matches!(
        archived_project_link,
        Err(AppError::Validation(_))
    ));
    let read = game_content_link_list_impl(&db, &project_b.id, &object_b.id, None, None).unwrap();
    assert_eq!(read.total, 0);

    std::fs::remove_file(&path).ok();
}

#[test]
fn content_link_unlink_keeps_entities_and_external_file() {
    let db = memdb();
    let project = make_project(&db, "解除关联项目", "game");
    let object = game_content_save_impl(&db, save_input(&project.id, "level", "灰盒关卡")).unwrap();
    let item = make_item(&db, &project.id, "关卡搭建");
    let path =
        std::env::temp_dir().join(format!("task-dock-w1-unlink-{}.png", uuid::Uuid::new_v4()));
    std::fs::write(&path, b"keep-me").unwrap();
    let asset = make_asset(&db, &project.id, &path);

    let item_link = game_content_link_create_impl(
        &db,
        link_input(&project.id, &object.id, "item", &item.id, None),
    )
    .unwrap();
    let asset_link = game_content_link_create_impl(
        &db,
        link_input(&project.id, &object.id, "asset", &asset.id, None),
    )
    .unwrap();

    game_content_link_delete_impl(&db, &item_link.id).unwrap();
    game_content_link_delete_impl(&db, &asset_link.id).unwrap();

    // 解除关联不删除事项、资源登记或外部文件；对象本身仍存在。
    assert_eq!(workspace_item_list_impl(&db, &project.id).unwrap().len(), 1);
    assert_eq!(game_asset_list_impl(&db, &project.id).unwrap().len(), 1);
    assert!(path.exists(), "解除关联不得删除外部文件");
    assert!(game_content_get_impl(&db, &object.id).is_ok());
    let remaining = game_content_link_list_impl(&db, &project.id, &object.id, None, None).unwrap();
    assert_eq!(remaining.total, 0);

    // 删除事项/资源登记只级联删关联，不级联删内容对象。
    game_content_link_create_impl(
        &db,
        link_input(&project.id, &object.id, "item", &item.id, None),
    )
    .unwrap();
    crate::commands::project_workspace::workspace_item_delete_impl(&db, &item.id).unwrap();
    let after_item_delete =
        game_content_link_list_impl(&db, &project.id, &object.id, None, None).unwrap();
    assert_eq!(after_item_delete.total, 0);
    assert!(game_content_get_impl(&db, &object.id).is_ok());

    std::fs::remove_file(&path).ok();
}
