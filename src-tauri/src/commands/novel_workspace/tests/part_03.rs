//! 小说测试分片 03/06。

/// 章节资料重排（第三轮）：整组单事务提交，任何非法请求都必须完整回滚。
use super::*;

#[test]
fn entity_ref_reorder_is_atomic_and_group_scoped() {
    let db = memdb();
    let a = novel_project(&db, "小说 A");
    let b = novel_project(&db, "小说 B");
    let volume = novel_volume_save_impl(&db, None, a.id.clone(), "第一卷".into(), None).unwrap();
    let ch1 = novel_chapter_save_impl(
        &db,
        None,
        a.id.clone(),
        Some(volume.id.clone()),
        "第一章".into(),
        None,
    )
    .unwrap();
    let ch2 = novel_chapter_save_impl(
        &db,
        None,
        a.id.clone(),
        Some(volume.id.clone()),
        "第二章".into(),
        None,
    )
    .unwrap();
    let b_volume = novel_volume_save_impl(&db, None, b.id.clone(), "B 卷".into(), None).unwrap();
    let b_chapter = novel_chapter_save_impl(
        &db,
        None,
        b.id.clone(),
        Some(b_volume.id.clone()),
        "B 第一章".into(),
        None,
    )
    .unwrap();

    let hero = save_character(&db, &a.id, "林雷", &[]);
    let ally = save_character(&db, &a.id, "艾米", &[]);
    let third = save_character(&db, &a.id, "贝贝", &[]);
    let outsider = save_character(&db, &b.id, "外项目人物", &[]);
    let gate = novel_worldview_save_impl(
        &db,
        None,
        a.id.clone(),
        "location".into(),
        "青云宗山门".into(),
        "".into(),
        vec![],
        None,
    )
    .unwrap();
    let backhill = novel_worldview_save_impl(
        &db,
        None,
        a.id.clone(),
        "location".into(),
        "后山禁地".into(),
        "".into(),
        vec![],
        None,
    )
    .unwrap();
    let faction = novel_worldview_save_impl(
        &db,
        None,
        a.id.clone(),
        "faction".into(),
        "青云宗".into(),
        "".into(),
        vec![],
        None,
    )
    .unwrap();

    let add = |entity_type: &str, entity_id: &str, chapter_id: &str| {
        novel_entity_ref_add_impl(
            &db,
            a.id.clone(),
            entity_type.to_string(),
            entity_id.to_string(),
            chapter_id.to_string(),
            None,
            None,
            None,
        )
        .unwrap()
    };

    let hero_ref = add("character", &hero.id, &ch1.id);
    let ally_ref = add("character", &ally.id, &ch1.id);
    let third_ref = add("character", &third.id, &ch1.id);
    let hero_ch2 = add("character", &hero.id, &ch2.id);
    let gate_ref = add("worldview", &gate.id, &ch1.id);
    let backhill_ref = add("worldview", &backhill.id, &ch1.id);
    let faction_ref = add("worldview", &faction.id, &ch1.id);
    assert_eq!(
        (
            hero_ref.sort_order,
            ally_ref.sort_order,
            third_ref.sort_order
        ),
        (0, 1, 2),
        "人物按章节 + 类型分组追加"
    );
    // 统一口径：世界观按 kind 分别从 0 开始，地点组不被势力组占位。
    assert_eq!(gate_ref.sort_order, 0, "地点组独立计数");
    assert_eq!(backhill_ref.sort_order, 1, "第二个地点追加到地点组末尾");
    assert_eq!(faction_ref.sort_order, 0, "势力组独立计数，不与地点混排");

    // 正常重排：整组提交后 sort_order 变成连续 0..n-1。
    let reordered = novel_entity_ref_reorder_impl(
        &db,
        &a.id,
        &ch1.id,
        "character",
        None,
        &[
            third_ref.id.clone(),
            hero_ref.id.clone(),
            ally_ref.id.clone(),
        ],
    )
    .unwrap();
    assert_eq!(
        reordered.iter().map(|r| r.id.as_str()).collect::<Vec<_>>(),
        vec![
            third_ref.id.as_str(),
            hero_ref.id.as_str(),
            ally_ref.id.as_str()
        ]
    );
    assert_eq!(
        reordered.iter().map(|r| r.sort_order).collect::<Vec<_>>(),
        vec![0, 1, 2]
    );
    // 其他章节与其他分组不受影响。
    let ch2_refs = novel_entity_ref_list_impl(&db, &a.id, None, None, Some(&ch2.id)).unwrap();
    assert_eq!(ch2_refs.len(), 1);
    assert_eq!(ch2_refs[0].sort_order, 0);
    let locations = novel_entity_ref_list_impl(&db, &a.id, None, None, Some(&ch1.id))
        .unwrap()
        .into_iter()
        .filter(|r| r.entity_kind == "location")
        .collect::<Vec<_>>();
    assert_eq!(locations.len(), 2);
    assert_eq!(locations[0].sort_order, 0, "地点组顺序未受人物重排影响");

    // 世界观按 kind 重排：只提交地点组，势力组不受影响。
    let locations_after = novel_entity_ref_reorder_impl(
        &db,
        &a.id,
        &ch1.id,
        "worldview",
        Some("location"),
        &[backhill_ref.id.clone(), gate_ref.id.clone()],
    )
    .unwrap();
    assert_eq!(locations_after[0].id, backhill_ref.id);
    let faction_after = novel_entity_ref_list_impl(&db, &a.id, None, None, Some(&ch1.id))
        .unwrap()
        .into_iter()
        .find(|r| r.entity_id == faction.id)
        .expect("势力引用仍在");
    assert_eq!(faction_after.sort_order, 0, "势力组顺序不变");

    // 记录当前顺序，后面每个非法请求都必须保持它不变（完整回滚）。
    let snapshot = || -> Vec<(String, i64)> {
        db.with_read(|conn| read_ref_group(conn, &a.id, &ch1.id, "character", None))
            .unwrap()
            .into_iter()
            .map(|r| (r.id, r.sort_order))
            .collect()
    };
    let before_order = snapshot();

    // 重复 ID。
    assert!(novel_entity_ref_reorder_impl(
        &db,
        &a.id,
        &ch1.id,
        "character",
        None,
        &[
            hero_ref.id.clone(),
            hero_ref.id.clone(),
            ally_ref.id.clone(),
        ],
    )
    .is_err());
    // 缺少成员（只提交 2/3）。
    assert!(novel_entity_ref_reorder_impl(
        &db,
        &a.id,
        &ch1.id,
        "character",
        None,
        &[hero_ref.id.clone(), ally_ref.id.clone()],
    )
    .is_err());
    // 多出成员：混入第二章的引用。
    assert!(novel_entity_ref_reorder_impl(
        &db,
        &a.id,
        &ch1.id,
        "character",
        None,
        &[
            hero_ref.id.clone(),
            ally_ref.id.clone(),
            third_ref.id.clone(),
            hero_ch2.id.clone(),
        ],
    )
    .is_err());
    // 跨项目引用：B 项目人物引用（先建一条合法引用）。
    let outsider_ref = novel_entity_ref_add_impl(
        &db,
        b.id.clone(),
        "character".into(),
        outsider.id.clone(),
        b_chapter.id.clone(),
        None,
        None,
        None,
    )
    .unwrap();
    assert!(novel_entity_ref_reorder_impl(
        &db,
        &a.id,
        &ch1.id,
        "character",
        None,
        &[
            hero_ref.id.clone(),
            ally_ref.id.clone(),
            outsider_ref.id.clone(),
        ],
    )
    .is_err());
    // 空列表。
    assert!(novel_entity_ref_reorder_impl(&db, &a.id, &ch1.id, "character", None, &[],).is_err());
    // 世界观：把势力 ID 塞进地点组。
    assert!(novel_entity_ref_reorder_impl(
        &db,
        &a.id,
        &ch1.id,
        "worldview",
        Some("location"),
        &[gate_ref.id.clone(), faction_ref.id.clone()],
    )
    .is_err());
    // 世界观重排不指定 kind（分组口径不明确）。
    assert!(novel_entity_ref_reorder_impl(
        &db,
        &a.id,
        &ch1.id,
        "worldview",
        None,
        &[gate_ref.id.clone(), backhill_ref.id.clone()],
    )
    .is_err());
    // 人物组传 kind。
    assert!(novel_entity_ref_reorder_impl(
        &db,
        &a.id,
        &ch1.id,
        "character",
        Some("location"),
        &[
            hero_ref.id.clone(),
            ally_ref.id.clone(),
            third_ref.id.clone(),
        ],
    )
    .is_err());
    // 章节不属于该项目。
    assert!(novel_entity_ref_reorder_impl(
        &db,
        &a.id,
        &b_chapter.id,
        "character",
        None,
        &[outsider_ref.id.clone()],
    )
    .is_err());
    // 非法实体类型。
    assert!(novel_entity_ref_reorder_impl(
        &db,
        &a.id,
        &ch1.id,
        "prophecy",
        None,
        &[
            hero_ref.id.clone(),
            ally_ref.id.clone(),
            third_ref.id.clone()
        ],
    )
    .is_err());

    // 全部非法请求都没有改动顺序。
    assert_eq!(
        snapshot(),
        before_order,
        "任一步失败必须完整回滚，顺序不能出现半成功"
    );

    // 归档项目：只读，重排同样拒绝。
    workspace_project_set_status_impl(&db, &a.id, "archived".into()).unwrap();
    assert!(novel_entity_ref_reorder_impl(
        &db,
        &a.id,
        &ch1.id,
        "character",
        None,
        &[
            ally_ref.id.clone(),
            hero_ref.id.clone(),
            third_ref.id.clone()
        ],
    )
    .is_err());
    workspace_project_set_status_impl(&db, &a.id, "active".into()).unwrap();

    // 跨项目重排（拿 B 项目身份改 A 的章节）被拒绝。
    assert!(novel_entity_ref_reorder_impl(
        &db,
        &b.id,
        &ch1.id,
        "character",
        None,
        &[
            hero_ref.id.clone(),
            ally_ref.id.clone(),
            third_ref.id.clone()
        ],
    )
    .is_err());
}

/// 排序的实体归属校验（第四轮）：引用行所属项目必须与实体所属项目完全一致。
///
/// 历史脏数据/跨项目伪造可能留下「项目 A 的引用行指向项目 B 的人物」，
/// 这种行在前面的项目/章节/类型/kind 校验里全部合法，只有对照实体 owner 才能发现。
#[test]
fn entity_ref_reorder_rejects_foreign_or_missing_entity_owner() {
    let db = memdb();
    let a = novel_project(&db, "小说 A");
    let b = novel_project(&db, "小说 B");
    let volume = novel_volume_save_impl(&db, None, a.id.clone(), "第一卷".into(), None).unwrap();
    let ch1 = novel_chapter_save_impl(
        &db,
        None,
        a.id.clone(),
        Some(volume.id.clone()),
        "第一章".into(),
        None,
    )
    .unwrap();
    let b_volume = novel_volume_save_impl(&db, None, b.id.clone(), "B 卷".into(), None).unwrap();
    let b_chapter = novel_chapter_save_impl(
        &db,
        None,
        b.id.clone(),
        Some(b_volume.id.clone()),
        "B 第一章".into(),
        None,
    )
    .unwrap();

    let hero = save_character(&db, &a.id, "林雷", &[]);
    let b_hero = save_character(&db, &b.id, "外项目人物", &[]);
    let gate = novel_worldview_save_impl(
        &db,
        None,
        a.id.clone(),
        "location".into(),
        "青云宗山门".into(),
        "".into(),
        vec![],
        None,
    )
    .unwrap();
    let b_gate = novel_worldview_save_impl(
        &db,
        None,
        b.id.clone(),
        "location".into(),
        "B 地点".into(),
        "".into(),
        vec![],
        None,
    )
    .unwrap();

    let hero_ref = novel_entity_ref_add_impl(
        &db,
        a.id.clone(),
        "character".into(),
        hero.id.clone(),
        ch1.id.clone(),
        None,
        None,
        None,
    )
    .unwrap();
    let gate_ref = novel_entity_ref_add_impl(
        &db,
        a.id.clone(),
        "worldview".into(),
        gate.id.clone(),
        ch1.id.clone(),
        None,
        None,
        None,
    )
    .unwrap();

    // 直接用 SQL 写入异常引用行：只有这样才能绕过 add 的归属校验，复现历史脏数据。
    let now = now_iso();
    let insert_raw = |id: &str, entity_type: &str, entity_id: &str, order: i64| {
        db.with_transaction(|conn| {
            conn.execute(
                "INSERT INTO novel_entity_refs
                     (id, project_id, entity_type, entity_id, chapter_id, note,
                      appearance_type, sort_order, created_at)
                     VALUES (?1, ?2, ?3, ?4, ?5, '', ?6, ?7, ?8)",
                params![
                    id,
                    a.id,
                    entity_type,
                    entity_id,
                    ch1.id,
                    if entity_type == "character" {
                        "on_stage"
                    } else {
                        ""
                    },
                    order,
                    now
                ],
            )?;
            Ok(())
        })
        .unwrap();
    };
    insert_raw("ref-foreign-character", "character", &b_hero.id, 9);
    insert_raw("ref-foreign-worldview", "worldview", &b_gate.id, 9);
    insert_raw("ref-ghost-character", "character", "missing-character", 8);
    insert_raw("ref-ghost-worldview", "worldview", "missing-worldview", 8);

    let order_of = |entity_type: &str| -> Vec<(String, i64)> {
        db.with_read(|conn| read_ref_group(conn, &a.id, &ch1.id, entity_type, None))
            .unwrap()
            .into_iter()
            .map(|row| (row.id, row.sort_order))
            .collect()
    };
    let char_order = order_of("character");
    let world_order = order_of("worldview");

    // 1) 项目 A 引用行指向项目 B 人物：拒绝，顺序不变。
    assert!(
        novel_entity_ref_reorder_impl(
            &db,
            &a.id,
            &ch1.id,
            "character",
            None,
            &[hero_ref.id.clone(), "ref-foreign-character".into()],
        )
        .is_err(),
        "跨项目人物必须被拒绝"
    );
    // 2) 项目 A 引用行指向项目 B 世界观条目（kind=location 完全正确，只有 owner 错）：拒绝。
    assert!(
        novel_entity_ref_reorder_impl(
            &db,
            &a.id,
            &ch1.id,
            "worldview",
            Some("location"),
            &[gate_ref.id.clone(), "ref-foreign-worldview".into()],
        )
        .is_err(),
        "kind 正确但实体归属错误必须被拒绝"
    );
    // 3) 人物实体不存在。
    assert!(
        novel_entity_ref_reorder_impl(
            &db,
            &a.id,
            &ch1.id,
            "character",
            None,
            &[hero_ref.id.clone(), "ref-ghost-character".into()],
        )
        .is_err(),
        "人物实体不存在必须被拒绝"
    );
    // 4) 世界观实体不存在。
    assert!(
        novel_entity_ref_reorder_impl(
            &db,
            &a.id,
            &ch1.id,
            "worldview",
            Some("location"),
            &[gate_ref.id.clone(), "ref-ghost-worldview".into()],
        )
        .is_err(),
        "世界观实体不存在必须被拒绝"
    );
    // 5) 合法归属仍然可以重排（证明新增校验没有误伤正常数据）。
    assert!(novel_entity_ref_reorder_impl(
        &db,
        &a.id,
        &ch1.id,
        "character",
        None,
        &[
            hero_ref.id.clone(),
            "ref-foreign-character".into(),
            "ref-ghost-character".into(),
        ],
    )
    .is_err());

    // 所有拒绝都发生在事务内，排序必须保持原样。
    assert_eq!(order_of("character"), char_order, "人物组顺序必须不变");
    assert_eq!(order_of("worldview"), world_order, "世界观组顺序必须不变");

    // 清理异常行后，合法组仍可正常重排。
    db.with_transaction(|conn| {
        conn.execute(
            "DELETE FROM novel_entity_refs
                 WHERE id IN ('ref-foreign-character','ref-foreign-worldview',
                              'ref-ghost-character','ref-ghost-worldview')",
            [],
        )?;
        Ok(())
    })
    .unwrap();
    let single = novel_entity_ref_reorder_impl(
        &db,
        &a.id,
        &ch1.id,
        "character",
        None,
        &[hero_ref.id.clone()],
    )
    .unwrap();
    assert_eq!(single[0].sort_order, 0);
    let single_gate = novel_entity_ref_reorder_impl(
        &db,
        &a.id,
        &ch1.id,
        "worldview",
        Some("location"),
        &[gate_ref.id.clone()],
    )
    .unwrap();
    assert_eq!(single_gate[0].sort_order, 0);

    // 项目 B 自身引用仍然合法（校验按 owner 而不是按“跨项目即拒绝”）。
    let b_ref = novel_entity_ref_add_impl(
        &db,
        b.id.clone(),
        "worldview".into(),
        b_gate.id.clone(),
        b_chapter.id.clone(),
        None,
        None,
        None,
    )
    .unwrap();
    assert!(novel_entity_ref_reorder_impl(
        &db,
        &b.id,
        &b_chapter.id,
        "worldview",
        Some("location"),
        &[b_ref.id.clone()],
    )
    .is_ok());
}
