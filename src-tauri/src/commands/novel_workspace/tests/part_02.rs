//! 小说测试分片 02/06。

/// v95：章节资料的出现类型、章节内排序与章节专属备注。
///
/// 覆盖：白名单、世界观引用拒绝出现类型、重复关联、跨项目实体/章节、
/// 备注/排序/类型更新、人物档案修改不影响章节备注、解绑不删实体、删章级联、归档只读。
use super::*;

#[test]
fn novel_chapter_refs_track_appearance_note_and_order() {
    use crate::commands::project_workspace::novel_chapter_delete_impl;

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
    let other_volume =
        novel_volume_save_impl(&db, None, b.id.clone(), "B 卷".into(), None).unwrap();
    let other_chapter = novel_chapter_save_impl(
        &db,
        None,
        b.id.clone(),
        Some(other_volume.id.clone()),
        "B 第一章".into(),
        None,
    )
    .unwrap();
    let hero = save_character(&db, &a.id, "林雷", &[]);
    let ally = save_character(&db, &a.id, "艾米", &[]);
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

    let hero_ch1 = novel_entity_ref_add_impl(
        &db,
        a.id.clone(),
        "character".into(),
        hero.id.clone(),
        ch1.id.clone(),
        Some("本章初登场".into()),
        Some("on_stage".into()),
        None,
    )
    .unwrap();
    assert_eq!(hero_ch1.volume_title, "第一卷");
    assert_eq!(hero_ch1.appearance_type, "on_stage");
    assert_eq!(hero_ch1.sort_order, 0);

    // 同章节同类资料默认追加到末尾；跨章节重新从 0 开始。
    let ally_ch1 = novel_entity_ref_add_impl(
        &db,
        a.id.clone(),
        "character".into(),
        ally.id.clone(),
        ch1.id.clone(),
        None,
        Some("mentioned".into()),
        None,
    )
    .unwrap();
    assert_eq!(ally_ch1.sort_order, 1);
    let hero_ch2 = novel_entity_ref_add_impl(
        &db,
        a.id.clone(),
        "character".into(),
        hero.id.clone(),
        ch2.id.clone(),
        None,
        None,
        None,
    )
    .unwrap();
    assert_eq!(hero_ch2.sort_order, 0, "章节内排序必须按章独立");
    assert_eq!(hero_ch2.appearance_type, "on_stage", "缺省为实际出场");

    let gate_ch1 = novel_entity_ref_add_impl(
        &db,
        a.id.clone(),
        "worldview".into(),
        gate.id.clone(),
        ch1.id.clone(),
        Some("山门初现".into()),
        None,
        None,
    )
    .unwrap();
    assert_eq!(gate_ch1.appearance_type, "", "世界观引用不使用人物出现类型");
    assert_eq!(gate_ch1.entity_kind, "location");
    let faction_ch1 = novel_entity_ref_add_impl(
        &db,
        a.id.clone(),
        "worldview".into(),
        faction.id.clone(),
        ch1.id.clone(),
        None,
        None,
        None,
    )
    .unwrap();
    assert_eq!(faction_ch1.entity_kind, "faction");

    // 非法出现类型拒绝（白名单）。
    assert!(novel_entity_ref_add_impl(
        &db,
        a.id.clone(),
        "character".into(),
        hero.id.clone(),
        other_chapter.id.clone(),
        None,
        Some("ghost".into()),
        None,
    )
    .is_err());
    // 世界观引用不接受人物出现类型。
    assert!(novel_entity_ref_add_impl(
        &db,
        a.id.clone(),
        "worldview".into(),
        faction.id.clone(),
        other_chapter.id.clone(),
        None,
        Some("on_stage".into()),
        None,
    )
    .is_err());
    // 重复关联 → Conflict（唯一约束 + 明确错误）。
    assert!(matches!(
        novel_entity_ref_add_impl(
            &db,
            a.id.clone(),
            "character".into(),
            hero.id.clone(),
            ch1.id.clone(),
            None,
            None,
            None,
        ),
        Err(AppError::Conflict(_))
    ));
    // 跨项目实体与跨项目章节一律拒绝。
    assert!(novel_entity_ref_add_impl(
        &db,
        a.id.clone(),
        "character".into(),
        outsider.id.clone(),
        ch1.id.clone(),
        None,
        None,
        None,
    )
    .is_err());
    assert!(novel_entity_ref_add_impl(
        &db,
        a.id.clone(),
        "character".into(),
        hero.id.clone(),
        other_chapter.id.clone(),
        None,
        None,
        None,
    )
    .is_err());

    // 章节筛选：只返回本章引用；组合筛选只返回命中的那一行。
    let ch1_refs = novel_entity_ref_list_impl(&db, &a.id, None, None, Some(&ch1.id)).unwrap();
    assert_eq!(ch1_refs.len(), 4);
    assert!(ch1_refs.iter().all(|r| r.chapter_id == ch1.id));
    let combo =
        novel_entity_ref_list_impl(&db, &a.id, Some("character"), Some(&hero.id), Some(&ch1.id))
            .unwrap();
    assert_eq!(combo.len(), 1);
    assert_eq!(combo[0].id, hero_ch1.id);
    // 他项目章节 ID 不是「空列表」，而是明确拒绝。
    assert!(novel_entity_ref_list_impl(&db, &a.id, None, None, Some(&other_chapter.id)).is_err());

    // 更新：备注 / 出现类型 / 排序；未提供的字段保持原值。
    let updated = novel_entity_ref_update_impl(
        &db,
        &hero_ch1.id,
        &a.id,
        Some("改为回忆".into()),
        Some("flashback".into()),
        Some(9),
    )
    .unwrap();
    assert_eq!(updated.note, "改为回忆");
    assert_eq!(updated.appearance_type, "flashback");
    assert_eq!(updated.sort_order, 9);
    let note_only = novel_entity_ref_update_impl(
        &db,
        &hero_ch1.id,
        &a.id,
        Some("再改一次".into()),
        None,
        None,
    )
    .unwrap();
    assert_eq!(note_only.appearance_type, "flashback");
    assert_eq!(note_only.sort_order, 9);
    assert!(novel_entity_ref_update_impl(
        &db,
        &hero_ch1.id,
        &a.id,
        None,
        Some("ghost".into()),
        None,
    )
    .is_err());
    assert!(
        novel_entity_ref_update_impl(&db, &hero_ch1.id, &b.id, None, None, Some(1)).is_err(),
        "跨项目更新必须拒绝"
    );
    assert!(novel_entity_ref_update_impl(
        &db,
        &gate_ch1.id,
        &a.id,
        None,
        Some("on_stage".into()),
        None,
    )
    .is_err());
    assert!(
        novel_entity_ref_update_impl(&db, &hero_ch1.id, &a.id, None, None, None).is_err(),
        "没有字段的更新应直接拒绝"
    );

    // 修改全局人物档案：章节备注与出现类型属于引用行，不受影响。
    novel_character_save_impl(
        &db,
        Some(hero.id.clone()),
        a.id.clone(),
        "林雷改名".into(),
        "新别名".into(),
        "新简介".into(),
        "新外貌".into(),
        "新背景".into(),
        "新动机".into(),
        "新阵营".into(),
        "dead".into(),
        "新备注".into(),
        vec!["主角".into()],
        None,
    )
    .unwrap();
    let after_profile =
        novel_entity_ref_list_impl(&db, &a.id, Some("character"), Some(&hero.id), None).unwrap();
    assert_eq!(after_profile.len(), 2);
    let ch1_row = after_profile
        .iter()
        .find(|r| r.chapter_id == ch1.id)
        .expect("第一章引用");
    assert_eq!(ch1_row.appearance_type, "flashback");
    assert_eq!(ch1_row.note, "再改一次");
    assert_eq!(ch1_row.entity_name, "林雷改名");

    // 解绑只删引用：人物与章节保留。
    novel_entity_ref_delete_impl(&db, &ally_ch1.id).unwrap();
    assert!(novel_character_get_impl(&db, &ally.id).is_ok());
    assert!(chapter_exists(&db, &ch1.id).unwrap());

    // 删除章节级联删除其引用，人物与设定保留。
    novel_chapter_delete_impl(&db, &ch2.id).unwrap();
    assert!(novel_entity_ref_list_impl(&db, &a.id, None, None, Some(&ch2.id)).is_err());
    assert!(novel_character_get_impl(&db, &hero.id).is_ok());
    assert!(novel_worldview_get_impl(&db, &gate.id).is_ok());

    // 归档后引用写入一律拒绝，读取仍允许。
    workspace_project_set_status_impl(&db, &a.id, "archived".into()).unwrap();
    assert!(novel_entity_ref_add_impl(
        &db,
        a.id.clone(),
        "character".into(),
        ally.id.clone(),
        ch1.id.clone(),
        None,
        None,
        None,
    )
    .is_err());
    assert!(novel_entity_ref_update_impl(
        &db,
        &hero_ch1.id,
        &a.id,
        Some("归档改备注".into()),
        None,
        None,
    )
    .is_err());
    assert!(novel_entity_ref_delete_impl(&db, &hero_ch1.id).is_err());
    assert!(novel_entity_ref_list_impl(&db, &a.id, None, None, Some(&ch1.id)).is_ok());
}
