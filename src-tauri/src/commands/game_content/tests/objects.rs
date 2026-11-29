use super::*;

#[test]
fn content_objects_crud_fields_and_project_isolation() {
    let db = memdb();
    let project_a = make_project(&db, "游戏 A", "game");
    let project_b = make_project(&db, "游戏 B", "game");

    let system = game_content_save_impl(
        &db,
        GameContentSaveInput {
            summary: Some("战斗与成长".into()),
            fields: GameContentFieldsInput {
                goal: Some("提供有节奏的近战体验".into()),
                rules: Some("命中/受击/硬直".into()),
                ..Default::default()
            },
            ..save_input(&project_a.id, "system", "战斗系统")
        },
    )
    .unwrap();
    assert_eq!(system.revision, 1);
    assert_eq!(system.fields.goal, "提供有节奏的近战体验");

    let mechanic = game_content_save_impl(
        &db,
        GameContentSaveInput {
            parent_object_id: Some(system.id.clone()),
            fields: GameContentFieldsInput {
                purpose: Some("提供位移规避".into()),
                parameters: Some("冷却 0.4 s".into()),
                ..Default::default()
            },
            ..save_input(&project_a.id, "mechanic", "闪避机制")
        },
    )
    .unwrap();

    let list_a = game_content_list_impl(&db, &project_a.id, None, None, None, None).unwrap();
    assert_eq!(list_a.total, 2);
    let list_b = game_content_list_impl(&db, &project_b.id, None, None, None, None).unwrap();
    assert_eq!(list_b.total, 0);

    let detail = game_content_get_impl(&db, &system.id).unwrap();
    assert_eq!(detail.children.len(), 1);
    assert_eq!(detail.children[0].name, "闪避机制");
    assert!(detail.relations.is_empty());

    let mech_detail = game_content_get_impl(&db, &mechanic.id).unwrap();
    assert_eq!(mech_detail.object.fields.purpose, "提供位移规避");

    // 搜索与类型过滤只在 project 作用域内生效。
    let filtered = game_content_list_impl(
        &db,
        &project_a.id,
        Some("mechanic".into()),
        Some("闪避".into()),
        None,
        None,
    )
    .unwrap();
    assert_eq!(filtered.total, 1);
}

#[test]
fn content_save_requires_revision_and_rejects_stale_write() {
    let db = memdb();
    let project = make_project(&db, "版本项目", "game");
    let object = game_content_save_impl(&db, save_input(&project.id, "level", "冰封遗迹")).unwrap();

    let updated = game_content_save_impl(
        &db,
        GameContentSaveInput {
            id: Some(object.id.clone()),
            expected_revision: Some(1),
            summary: Some("第一版".into()),
            ..save_input(&project.id, "level", "冰封遗迹")
        },
    )
    .unwrap();
    assert_eq!(updated.revision, 2);

    let stale = game_content_save_impl(
        &db,
        GameContentSaveInput {
            id: Some(object.id.clone()),
            expected_revision: Some(1),
            summary: Some("过期写入".into()),
            ..save_input(&project.id, "level", "冰封遗迹")
        },
    );
    assert!(matches!(stale, Err(AppError::Conflict(_))));

    let missing_expected = game_content_save_impl(
        &db,
        GameContentSaveInput {
            id: Some(object.id.clone()),
            expected_revision: None,
            ..save_input(&project.id, "level", "冰封遗迹")
        },
    );
    assert!(matches!(missing_expected, Err(AppError::Validation(_))));

    // 类型不可原地修改。
    let type_switch = game_content_save_impl(
        &db,
        GameContentSaveInput {
            id: Some(object.id),
            expected_revision: Some(2),
            ..save_input(&project.id, "mechanic", "冰封遗迹")
        },
    );
    assert!(matches!(type_switch, Err(AppError::Validation(_))));
}

#[test]
fn statuses_and_mechanic_parameters_validate_and_roundtrip() {
    let db = memdb();
    let project = make_project(&db, "三态参数项目", "game");
    let mechanic = game_content_save_impl(
        &db,
        GameContentSaveInput {
            design_status: Some("approved".into()),
            implementation_status: Some("in_progress".into()),
            verification_status: Some("failed".into()),
            parameter_rows: Some(vec![
                parameter_input("cooldown", "闪避冷却", "seconds", "秒", "8", "2", "20"),
                parameter_input("iframes", "无敌帧", "frames", "帧", "12", "0", "60"),
            ]),
            ..save_input(&project.id, "mechanic", "闪避机制")
        },
    )
    .unwrap();
    assert_eq!(mechanic.design_status, "approved");
    assert_eq!(mechanic.implementation_status, "in_progress");
    assert_eq!(mechanic.verification_status, "failed");

    let detail = game_content_get_impl(&db, &mechanic.id).unwrap();
    assert_eq!(detail.parameters.len(), 2);
    assert_eq!(detail.parameters[0].key, "cooldown");
    assert_eq!(detail.parameters[0].unit, "s");
    assert_eq!(detail.parameters[1].unit, "frame");
    let cooldown_id = detail.parameters[0].id.clone();

    // 缺省三态时保留原值；参数按 key 原位更新，未被提交的行删除。
    let updated = game_content_save_impl(
        &db,
        GameContentSaveInput {
            id: Some(mechanic.id.clone()),
            expected_revision: Some(1),
            summary: Some("参数表第二版".into()),
            parameter_rows: Some(vec![parameter_input(
                "cooldown",
                "闪避冷却",
                "seconds",
                "s",
                "6",
                "2",
                "20",
            )]),
            ..save_input(&project.id, "mechanic", "闪避机制")
        },
    )
    .unwrap();
    assert_eq!(updated.design_status, "approved");
    assert_eq!(updated.implementation_status, "in_progress");
    assert_eq!(updated.verification_status, "failed");
    let detail = game_content_get_impl(&db, &mechanic.id).unwrap();
    assert_eq!(detail.parameters.len(), 1);
    assert_eq!(detail.parameters[0].id, cooldown_id);
    assert_eq!(detail.parameters[0].default_value, "6");

    // 单位、范围、重复 key、非机制参数都必须拒绝。
    let bad_unit = game_content_save_impl(
        &db,
        GameContentSaveInput {
            parameter_rows: Some(vec![parameter_input(
                "cooldown", "冷却", "seconds", "ms", "8", "2", "20",
            )]),
            ..save_input(&project.id, "mechanic", "单位错误机制")
        },
    );
    assert!(matches!(bad_unit, Err(AppError::Validation(_))));

    let bad_range = game_content_save_impl(
        &db,
        GameContentSaveInput {
            parameter_rows: Some(vec![parameter_input(
                "cooldown", "冷却", "seconds", "s", "30", "2", "20",
            )]),
            ..save_input(&project.id, "mechanic", "范围错误机制")
        },
    );
    assert!(matches!(bad_range, Err(AppError::Validation(_))));

    let duplicate = game_content_save_impl(
        &db,
        GameContentSaveInput {
            parameter_rows: Some(vec![
                parameter_input("cooldown", "冷却", "seconds", "s", "8", "2", "20"),
                parameter_input("cooldown", "冷却 2", "seconds", "s", "9", "2", "20"),
            ]),
            ..save_input(&project.id, "mechanic", "重复参数机制")
        },
    );
    assert!(matches!(duplicate, Err(AppError::Validation(_))));

    let wrong_type = game_content_save_impl(
        &db,
        GameContentSaveInput {
            parameter_rows: Some(vec![parameter_input(
                "cooldown", "冷却", "seconds", "s", "8", "2", "20",
            )]),
            ..save_input(&project.id, "system", "带参数系统")
        },
    );
    assert!(matches!(wrong_type, Err(AppError::Validation(_))));
}

#[test]
fn parent_combo_self_reference_and_archived_readonly() {
    let db = memdb();
    let project = make_project(&db, "父子项目", "game");
    let system =
        game_content_save_impl(&db, save_input(&project.id, "system", "成长系统")).unwrap();
    let mechanic = game_content_save_impl(
        &db,
        GameContentSaveInput {
            parent_object_id: Some(system.id.clone()),
            ..save_input(&project.id, "mechanic", "经验值机制")
        },
    )
    .unwrap();

    // 机制不能反过来包含系统。
    let bad_parent = game_content_save_impl(
        &db,
        GameContentSaveInput {
            parent_object_id: Some(mechanic.id.clone()),
            ..save_input(&project.id, "system", "反向系统")
        },
    );
    assert!(matches!(bad_parent, Err(AppError::Validation(_))));

    // 不能以自身为父级。
    let self_parent = game_content_save_impl(
        &db,
        GameContentSaveInput {
            id: Some(mechanic.id.clone()),
            expected_revision: Some(1),
            parent_object_id: Some(mechanic.id.clone()),
            ..save_input(&project.id, "mechanic", "经验值机制")
        },
    );
    assert!(matches!(self_parent, Err(AppError::Validation(_))));

    // 归档对象不可编辑。
    game_content_set_lifecycle_impl(&db, &mechanic.id, true, 1).unwrap();
    let archived_edit = game_content_save_impl(
        &db,
        GameContentSaveInput {
            id: Some(mechanic.id.clone()),
            expected_revision: Some(2),
            ..save_input(&project.id, "mechanic", "经验值机制")
        },
    );
    assert!(matches!(archived_edit, Err(AppError::Validation(_))));

    // 恢复后再写入成功。
    let restored = game_content_set_lifecycle_impl(&db, &mechanic.id, false, 2).unwrap();
    assert_eq!(restored.lifecycle_status, "draft");
    assert_eq!(restored.revision, 3);
    let editable = game_content_save_impl(
        &db,
        GameContentSaveInput {
            id: Some(mechanic.id),
            expected_revision: Some(3),
            summary: Some("恢复后可编辑".into()),
            ..save_input(&project.id, "mechanic", "经验值机制")
        },
    )
    .unwrap();
    assert_eq!(editable.revision, 4);
}

#[test]
fn relations_whitelist_cycle_duplicate_and_cross_project() {
    let db = memdb();
    let project_a = make_project(&db, "关系 A", "game");
    let project_b = make_project(&db, "关系 B", "game");
    let system =
        game_content_save_impl(&db, save_input(&project_a.id, "system", "战斗系统")).unwrap();
    let mechanic =
        game_content_save_impl(&db, save_input(&project_a.id, "mechanic", "闪避机制")).unwrap();
    let level =
        game_content_save_impl(&db, save_input(&project_a.id, "level", "地下遗迹")).unwrap();

    let used = game_content_relation_create_impl(
        &db,
        relation_input(&project_a.id, &system.id, &mechanic.id, "uses_mechanic"),
    )
    .unwrap();
    assert_eq!(used.relation_type, "uses_mechanic");

    let duplicate = game_content_relation_create_impl(
        &db,
        relation_input(&project_a.id, &system.id, &mechanic.id, "uses_mechanic"),
    );
    assert!(matches!(duplicate, Err(AppError::Conflict(_))));

    // 机制不能「使用机制」指向自己之外的对象。
    let wrong_pair = game_content_relation_create_impl(
        &db,
        relation_input(&project_a.id, &mechanic.id, &system.id, "uses_mechanic"),
    );
    assert!(matches!(wrong_pair, Err(AppError::Validation(_))));

    // depends_on 允许跨类型，但不允许成环。
    game_content_relation_create_impl(
        &db,
        relation_input(&project_a.id, &level.id, &system.id, "depends_on"),
    )
    .unwrap();
    let cycle = game_content_relation_create_impl(
        &db,
        relation_input(&project_a.id, &system.id, &level.id, "depends_on"),
    );
    assert!(matches!(cycle, Err(AppError::Validation(_))));

    // 跨项目对象不能建立关系。
    let foreign =
        game_content_save_impl(&db, save_input(&project_b.id, "mechanic", "别人的机制")).unwrap();
    let cross = game_content_relation_create_impl(
        &db,
        relation_input(&project_a.id, &system.id, &foreign.id, "uses_mechanic"),
    );
    assert!(matches!(cross, Err(AppError::NotFound(_))));

    // 解除关系不删除对象。
    let relations = game_content_relation_list_impl(&db, &project_a.id, None).unwrap();
    assert_eq!(relations.len(), 2);
    for edge in &relations {
        game_content_relation_delete_impl(&db, &edge.id).unwrap();
    }
    let remaining = game_content_get_impl(&db, &system.id).unwrap();
    assert!(remaining.relations.is_empty());
    assert!(game_content_get_impl(&db, &mechanic.id).is_ok());
}

#[test]
fn non_game_and_archived_projects_reject_writes_but_allow_reads() {
    let db = memdb();
    let dev = make_project(&db, "开发项目", "development");
    let dev_write = game_content_save_impl(&db, save_input(&dev.id, "system", "不该存在"));
    assert!(matches!(dev_write, Err(AppError::Validation(_))));

    let game = make_project(&db, "归档项目", "game");
    let object = game_content_save_impl(&db, save_input(&game.id, "system", "已有系统")).unwrap();
    workspace_project_set_status_impl(&db, &game.id, "archived".into()).unwrap();

    let archived_write = game_content_save_impl(&db, save_input(&game.id, "system", "归档后新增"));
    assert!(matches!(archived_write, Err(AppError::Validation(_))));

    let archived_relation = game_content_relation_create_impl(
        &db,
        relation_input(&game.id, &object.id, &object.id, "depends_on"),
    );
    assert!(matches!(archived_relation, Err(AppError::Validation(_))));

    // 读取仍可用，且能读到自己已有对象。
    let list = game_content_list_impl(&db, &game.id, None, None, None, None).unwrap();
    assert_eq!(list.total, 1);
    assert!(game_content_get_impl(&db, &object.id).is_ok());
}
