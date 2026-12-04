//! 小说测试分片 01/06。

use super::*;

#[test]
fn character_save_read_update_and_project_isolation() {
    let db = memdb();
    let a = novel_project(&db, "小说 A");
    let b = novel_project(&db, "小说 B");

    let hero = save_character(&db, &a.id, "林雷", &["主角", "少年"]);
    assert_eq!(hero.name, "林雷");
    assert_eq!(hero.tags, vec!["主角", "少年"]);
    assert_eq!(hero.status, "active");

    // 读出一致。
    let got = novel_character_get_impl(&db, &hero.id).unwrap();
    assert_eq!(got.intro, "简介");
    assert_eq!(got.faction, "阵营");

    // 更新：改名与标签。
    let updated = novel_character_save_impl(
        &db,
        Some(hero.id.clone()),
        a.id.clone(),
        "林雷·巴鲁克".into(),
        "".into(),
        "简介更新".into(),
        "".into(),
        "".into(),
        "".into(),
        "".into(),
        "missing".into(),
        "".into(),
        vec!["主角".to_string()],
        None,
    )
    .unwrap();
    assert_eq!(updated.name, "林雷·巴鲁克");
    assert_eq!(updated.status, "missing");
    assert_eq!(updated.tags, vec!["主角"]);

    // 项目隔离：B 项目列表看不到 A 的人物。
    let list_b = novel_character_list_vec_impl(&db, &b.id, None).unwrap();
    assert!(list_b.is_empty());
    let list_a = novel_character_list_vec_impl(&db, &a.id, None).unwrap();
    assert_eq!(list_a.len(), 1);

    // 跨项目写入被拒绝。
    let cross = novel_character_save_impl(
        &db,
        Some(hero.id.clone()),
        b.id.clone(),
        "串项目".into(),
        "".into(),
        "".into(),
        "".into(),
        "".into(),
        "".into(),
        "".into(),
        "active".into(),
        "".into(),
        vec![],
        None,
    );
    assert!(cross.is_err());
}

#[test]
fn list_is_limited_and_server_search_filters() {
    let db = memdb();
    let a = novel_project(&db, "小说 A");

    for i in 0..505 {
        save_character(&db, &a.id, &format!("角色{i}"), &[]);
    }
    save_character(&db, &a.id, "林雷·主角", &["主角"]);

    // 列表限量 200，避免把整本书读进内存。
    let all = novel_character_list_vec_impl(&db, &a.id, None).unwrap();
    assert_eq!(all.len(), DEFAULT_LIST_LIMIT as usize);

    // 服务端按姓名检索：500+ 条量级下仍能命中目标条目。
    let found = novel_character_list_vec_impl(&db, &a.id, Some("林雷")).unwrap();
    assert_eq!(found.len(), 1);
    assert_eq!(found[0].name, "林雷·主角");

    // 标签关键词同样可检索。
    let by_tag = novel_character_list_vec_impl(&db, &a.id, Some("主角")).unwrap();
    assert_eq!(by_tag.len(), 1);
}

#[test]
fn relation_paging_preserves_legacy_wire_shape_and_stable_complete_coverage() {
    let db = memdb();
    let a = novel_project(&db, "小说 A");
    let b = novel_project(&db, "小说 B");
    let hub = save_character(&db, &a.id, "甲", &[]);
    let x = save_character(&db, &a.id, "乙", &[]);
    let y = save_character(&db, &a.id, "丙", &[]);
    let other1 = save_character(&db, &b.id, "丁", &[]);
    let other2 = save_character(&db, &b.id, "戊", &[]);
    let save = |project: &str, from: &str, to: &str| {
        novel_character_relation_save_impl(
            &db,
            None,
            project.into(),
            from.into(),
            to.into(),
            "friend".into(),
            "".into(),
        )
        .unwrap()
    };
    save(&a.id, &hub.id, &x.id);
    save(&a.id, &y.id, &hub.id);
    save(&a.id, &x.id, &y.id);
    save(&b.id, &other1.id, &other2.id);
    // Force exact timestamp ties to prove that ID breaks ties across separate pages.
    db.with_transaction(|conn| {
        conn.execute(
            "UPDATE novel_character_relations SET created_at='2000-01-01'",
            [],
        )?;
        Ok(())
    })
    .unwrap();

    let legacy = novel_character_relation_list_response(&db, &a.id, None, None, None).unwrap();
    let legacy_ids = legacy
        .relations
        .iter()
        .map(|r| r.id.clone())
        .collect::<Vec<_>>();
    assert_eq!(legacy_ids.len(), 3);
    let mut sorted_ids = legacy_ids.clone();
    sorted_ids.sort();
    assert_eq!(legacy_ids, sorted_ids);
    let json = serde_json::to_value(&legacy).unwrap();
    assert_eq!(
        json.as_object().unwrap().keys().collect::<Vec<_>>(),
        vec!["relations"]
    );

    let first = novel_character_relation_list_response(&db, &a.id, None, Some(2), None).unwrap();
    let second =
        novel_character_relation_list_response(&db, &a.id, None, Some(2), Some(2)).unwrap();
    let mut paged_ids = first
        .relations
        .iter()
        .chain(&second.relations)
        .map(|r| r.id.clone())
        .collect::<Vec<_>>();
    assert_eq!(paged_ids, legacy_ids);
    paged_ids.sort();
    paged_ids.dedup();
    assert_eq!(paged_ids.len(), 3);
    assert_eq!(
        first.page,
        Some(NovelRelationPage {
            limit: 2,
            offset: 0,
            total: 3,
            has_more: true
        })
    );
    assert_eq!(
        second.page,
        Some(NovelRelationPage {
            limit: 2,
            offset: 2,
            total: 3,
            has_more: false
        })
    );
    let json = serde_json::to_value(&first).unwrap();
    assert_eq!(json["hasMore"], true);
    assert_eq!(json["total"], 3);
    assert!(json.get("page").is_none());

    let filtered =
        novel_character_relation_list_response(&db, &a.id, Some(&hub.id), Some(20), None).unwrap();
    assert_eq!(filtered.page.unwrap().total, 2);
    assert!(filtered
        .relations
        .iter()
        .any(|r| r.from_character_id == hub.id));
    assert!(filtered
        .relations
        .iter()
        .any(|r| r.to_character_id == hub.id));
    let foreign =
        novel_character_relation_list_response(&db, &b.id, Some(&hub.id), Some(20), None).unwrap();
    assert!(foreign.relations.is_empty());
    assert_eq!(foreign.page.unwrap().total, 0);

    workspace_project_set_status_impl(&db, &a.id, "archived".into()).unwrap();
    let count = novel_character_relation_list_response(&db, &a.id, None, Some(0), None).unwrap();
    assert!(count.relations.is_empty());
    assert_eq!(
        count.page,
        Some(NovelRelationPage {
            limit: 0,
            offset: 0,
            total: 3,
            has_more: false
        })
    );
    let offset_only =
        novel_character_relation_list_response(&db, &a.id, None, None, Some(99)).unwrap();
    assert!(offset_only.relations.is_empty());
    assert_eq!(
        offset_only.page,
        Some(NovelRelationPage {
            limit: DEFAULT_LIST_LIMIT,
            offset: 99,
            total: 3,
            has_more: false
        })
    );
    let clamped =
        novel_character_relation_list_response(&db, &a.id, None, Some(u32::MAX), None).unwrap();
    assert_eq!(clamped.page.unwrap().limit, MAX_LIST_LIMIT);
}

#[test]
fn relations_bidirectional_and_unbind_keeps_characters() {
    let db = memdb();
    let a = novel_project(&db, "小说 A");
    let x = save_character(&db, &a.id, "甲", &[]);
    let y = save_character(&db, &a.id, "乙", &[]);

    let rel = novel_character_relation_save_impl(
        &db,
        None,
        a.id.clone(),
        x.id.clone(),
        y.id.clone(),
        "friend".into(),
        "挚友".into(),
    )
    .unwrap();
    assert_eq!(rel.from_name, "甲");
    assert_eq!(rel.to_name, "乙");

    // 双向可查：从乙的角度也能看到这条关系。
    let rels_of_x = novel_character_relation_list_impl(&db, &a.id, Some(&x.id)).unwrap();
    let rels_of_y = novel_character_relation_list_impl(&db, &a.id, Some(&y.id)).unwrap();
    assert_eq!(rels_of_x.len(), 1);
    assert_eq!(rels_of_y.len(), 1);

    // 解绑关系：两个人物都还在。
    novel_character_relation_delete_impl(&db, &rel.id).unwrap();
    assert!(novel_character_get_impl(&db, &x.id).is_ok());
    assert!(novel_character_get_impl(&db, &y.id).is_ok());
    assert!(novel_character_relation_list_impl(&db, &a.id, None)
        .unwrap()
        .is_empty());

    // 自己关联自己被拒绝；非法关系类型被拒绝。
    assert!(novel_character_relation_save_impl(
        &db,
        None,
        a.id.clone(),
        x.id.clone(),
        x.id.clone(),
        "friend".into(),
        "".into(),
    )
    .is_err());
    assert!(novel_character_relation_save_impl(
        &db,
        None,
        a.id.clone(),
        x.id.clone(),
        y.id.clone(),
        "rivals".into(),
        "".into(),
    )
    .is_err());
}

#[test]
fn relation_update_retains_ownership_and_rejects_cross_project() {
    let db = memdb();
    let a = novel_project(&db, "小说 A");
    let x = save_character(&db, &a.id, "甲", &[]);
    let y = save_character(&db, &a.id, "乙", &[]);
    let z = save_character(&db, &a.id, "丙", &[]);

    let rel = novel_character_relation_save_impl(
        &db,
        None,
        a.id.clone(),
        x.id.clone(),
        y.id.clone(),
        "friend".into(),
        "挚友".into(),
    )
    .unwrap();

    // 修改关系：换另一端人物、换类型与描述，应在同项目内生效。
    let updated = novel_character_relation_save_impl(
        &db,
        Some(rel.id.clone()),
        a.id.clone(),
        x.id.clone(),
        z.id.clone(),
        "enemy".into(),
        "宿敌".into(),
    )
    .unwrap();
    assert_eq!(updated.to_character_id, z.id);
    assert_eq!(updated.relation_type, "enemy");
    assert_eq!(updated.description, "宿敌");

    // 旧的乙侧关系已解除，甲→丙可双向查到。
    assert!(novel_character_relation_list_impl(&db, &a.id, Some(&y.id))
        .unwrap()
        .is_empty());
    let rels_of_z = novel_character_relation_list_impl(&db, &a.id, Some(&z.id)).unwrap();
    assert_eq!(rels_of_z.len(), 1);

    // 跨项目改挂：关系归属与人物归属复核拒绝，原关系保持不变。
    let b = novel_project(&db, "小说 B");
    let w = save_character(&db, &b.id, "丁", &[]);
    assert!(novel_character_relation_save_impl(
        &db,
        Some(rel.id.clone()),
        b.id.clone(),
        x.id.clone(),
        w.id.clone(),
        "enemy".into(),
        "".into(),
    )
    .is_err());
    let unchanged = novel_character_relation_list_impl(&db, &a.id, None).unwrap();
    assert_eq!(unchanged.len(), 1);
    assert_eq!(unchanged[0].to_character_id, z.id);

    // 不存在的关系 ID 返回错误。
    assert!(novel_character_relation_save_impl(
        &db,
        Some("no-such-relation".into()),
        a.id.clone(),
        x.id.clone(),
        z.id.clone(),
        "enemy".into(),
        "".into(),
    )
    .is_err());
}

#[test]
fn worldview_crud_kind_filter_and_tags() {
    let db = memdb();
    let a = novel_project(&db, "小说 A");

    let kingdom = novel_worldview_save_impl(
        &db,
        None,
        a.id.clone(),
        "faction".into(),
        "艾尔王国".into(),
        "大陆北部强权".into(),
        vec!["人类".into()],
        None,
    )
    .unwrap();
    let sword = novel_worldview_save_impl(
        &db,
        None,
        a.id.clone(),
        "item".into(),
        "灰烬之剑".into(),
        "传世利器".into(),
        vec!["武器".into(), "传说".into()],
        None,
    )
    .unwrap();

    let all = novel_worldview_list_vec_impl(&db, &a.id, None, None).unwrap();
    assert_eq!(all.len(), 2);
    let factions = novel_worldview_list_vec_impl(&db, &a.id, Some("faction"), None).unwrap();
    assert_eq!(factions.len(), 1);
    assert_eq!(factions[0].id, kingdom.id);
    let items = novel_worldview_list_vec_impl(&db, &a.id, Some("item"), None).unwrap();
    assert_eq!(items.len(), 1);
    assert_eq!(items[0].tags, vec!["武器", "传说"]);

    // 非法类型拒绝。
    assert!(novel_worldview_list_vec_impl(&db, &a.id, Some("planet"), None).is_err());

    // 更新描述。
    let updated = novel_worldview_save_impl(
        &db,
        Some(sword.id.clone()),
        a.id.clone(),
        "item".into(),
        "灰烬之剑·改".into(),
        "重铸后".into(),
        vec!["武器".into()],
        None,
    )
    .unwrap();
    assert_eq!(updated.name, "灰烬之剑·改");
    assert_eq!(updated.tags, vec!["武器"]);
}

#[test]
fn refs_link_chapter_unbind_keeps_entity_and_chapter() {
    let db = memdb();
    let a = novel_project(&db, "小说 A");
    let volume = novel_volume_save_impl(&db, None, a.id.clone(), "第一卷".into(), None).unwrap();
    let chapter = novel_chapter_save_impl(
        &db,
        None,
        a.id.clone(),
        Some(volume.id.clone()),
        "第一章".into(),
        None,
    )
    .unwrap();
    let hero = save_character(&db, &a.id, "林雷", &[]);
    let kingdom = novel_worldview_save_impl(
        &db,
        None,
        a.id.clone(),
        "faction".into(),
        "艾尔王国".into(),
        "".into(),
        vec![],
        None,
    )
    .unwrap();

    let char_ref = novel_entity_ref_add_impl(
        &db,
        a.id.clone(),
        "character".into(),
        hero.id.clone(),
        chapter.id.clone(),
        Some("首次登场".into()),
        Some("on_stage".into()),
        None,
    )
    .unwrap();
    let world_ref = novel_entity_ref_add_impl(
        &db,
        a.id.clone(),
        "worldview".into(),
        kingdom.id.clone(),
        chapter.id.clone(),
        None,
        None,
        None,
    )
    .unwrap();

    // 按实体查询：人物的章节引用。
    let hero_refs =
        novel_entity_ref_list_impl(&db, &a.id, Some("character"), Some(&hero.id), None).unwrap();
    assert_eq!(hero_refs.len(), 1);
    assert_eq!(hero_refs[0].chapter_title, "第一章");
    assert_eq!(hero_refs[0].volume_title, "第一卷");
    assert_eq!(hero_refs[0].entity_name, "林雷");
    assert_eq!(hero_refs[0].appearance_type, "on_stage");

    let all_refs = novel_entity_ref_list_impl(&db, &a.id, None, None, None).unwrap();
    assert_eq!(all_refs.len(), 2);
    // 世界观引用不参与人物出现类型。
    let world_row = all_refs
        .iter()
        .find(|r| r.entity_type == "worldview")
        .expect("世界观引用");
    assert_eq!(world_row.appearance_type, "");
    assert_eq!(world_row.entity_kind, "faction");

    // 解绑引用：人物、设定、章节全部保留。
    novel_entity_ref_delete_impl(&db, &char_ref.id).unwrap();
    assert!(novel_character_get_impl(&db, &hero.id).is_ok());
    assert!(chapter_exists(&db, &chapter.id).unwrap());
    assert!(
        novel_entity_ref_list_impl(&db, &a.id, Some("character"), Some(&hero.id), None)
            .unwrap()
            .is_empty()
    );

    // 解绑后同一实体同一章节可重新关联（不残留唯一约束幽灵）。
    let readd = novel_entity_ref_add_impl(
        &db,
        a.id.clone(),
        "character".into(),
        hero.id.clone(),
        chapter.id.clone(),
        None,
        None,
        None,
    )
    .unwrap();
    assert_eq!(readd.chapter_id, chapter.id);
    assert_eq!(readd.appearance_type, "on_stage");

    // 删除设定会清理其引用，但章节保留。
    novel_worldview_delete_impl(&db, &kingdom.id).unwrap();
    assert!(
        novel_entity_ref_list_impl(&db, &a.id, Some("worldview"), Some(&kingdom.id), None)
            .unwrap()
            .is_empty()
    );
    assert!(chapter_exists(&db, &chapter.id).unwrap());
    let _ = world_ref;
}

#[test]
fn archived_project_is_readonly_and_wrong_kind_rejected() {
    let db = memdb();
    let a = novel_project(&db, "小说 A");
    let other = other_project(&db, "游戏项目", "game");

    let hero = save_character(&db, &a.id, "林雷", &[]);
    let kingdom = novel_worldview_save_impl(
        &db,
        None,
        a.id.clone(),
        "faction".into(),
        "艾尔王国".into(),
        "".into(),
        vec![],
        None,
    )
    .unwrap();

    // 非小说类型项目写入被门禁拒绝。
    assert!(novel_character_save_impl(
        &db,
        None,
        other.id.clone(),
        "串类型".into(),
        "".into(),
        "".into(),
        "".into(),
        "".into(),
        "".into(),
        "".into(),
        "active".into(),
        "".into(),
        vec![],
        None,
    )
    .is_err());

    workspace_project_set_status_impl(&db, &a.id, "archived".into()).unwrap();

    // 归档后读取仍允许。
    assert!(novel_character_list_vec_impl(&db, &a.id, None).is_ok());
    assert!(novel_worldview_list_vec_impl(&db, &a.id, None, None).is_ok());
    assert!(novel_entity_ref_list_impl(&db, &a.id, None, None, None).is_ok());

    // 归档后所有写入拒绝。
    assert!(novel_character_save_impl(
        &db,
        Some(hero.id.clone()),
        a.id.clone(),
        "改名".into(),
        "".into(),
        "".into(),
        "".into(),
        "".into(),
        "".into(),
        "".into(),
        "active".into(),
        "".into(),
        vec![],
        None,
    )
    .is_err());
    assert!(novel_character_delete_impl(&db, &hero.id).is_err());
    assert!(novel_worldview_save_impl(
        &db,
        Some(kingdom.id.clone()),
        a.id.clone(),
        "faction".into(),
        "改名".into(),
        "".into(),
        vec![],
        None,
    )
    .is_err());
    assert!(novel_worldview_delete_impl(&db, &kingdom.id).is_err());
    assert!(novel_entity_ref_add_impl(
        &db,
        a.id.clone(),
        "character".into(),
        hero.id.clone(),
        "missing-chapter".into(),
        None,
        None,
        None,
    )
    .is_err());
}

#[test]
fn novel_b2_tables_roundtrip_in_full_and_quick_backup() {
    use crate::commands::backup::{read_bundle, write_bundle, BackupKind, BackupSources};
    use crate::commands::data::{import_parsed_with, validate_bundle, ImportOptions};

    let db = memdb();
    let a = novel_project(&db, "小说备份");
    let volume = novel_volume_save_impl(&db, None, a.id.clone(), "第一卷".into(), None).unwrap();
    let chapter = novel_chapter_save_impl(
        &db,
        None,
        a.id.clone(),
        Some(volume.id.clone()),
        "第一章".into(),
        None,
    )
    .unwrap();
    let hero = save_character(&db, &a.id, "林雷", &["主角"]);
    let ally = save_character(&db, &a.id, "艾米", &[]);
    let rel = novel_character_relation_save_impl(
        &db,
        None,
        a.id.clone(),
        hero.id.clone(),
        ally.id.clone(),
        "friend".into(),
        "挚友".into(),
    )
    .unwrap();
    let kingdom = novel_worldview_save_impl(
        &db,
        None,
        a.id.clone(),
        "faction".into(),
        "艾尔王国".into(),
        "北部强权".into(),
        vec!["人类".into()],
        None,
    )
    .unwrap();
    let _ref = novel_entity_ref_add_impl(
        &db,
        a.id.clone(),
        "character".into(),
        hero.id.clone(),
        chapter.id.clone(),
        Some("登场".into()),
        Some("mentioned".into()),
        Some(4),
    )
    .unwrap();
    // v97 新增：全书目标字数必须随 Full / Quick 备份完整往返。
    novel_project_goal_save_impl(&db, &a.id, 1_200_000).unwrap();

    let dir = std::env::temp_dir().join(format!(
        "td-novel-b2-backup-{}",
        uuid::Uuid::new_v4().simple()
    ));
    std::fs::create_dir_all(&dir).unwrap();

    for kind in [BackupKind::Full, BackupKind::Quick] {
        let target = dir.join(format!("{}.json", kind.as_str()));
        write_bundle(&db, BackupSources::default(), &target, kind).unwrap();
        let staging = dir.join(format!("staging-{}", kind.as_str()));
        std::fs::create_dir_all(&staging).unwrap();
        let read = read_bundle(&target, &staging).unwrap();

        let dst = memdb();
        let parsed = validate_bundle(&dst, &read.data, &read.rows_dir).unwrap();
        import_parsed_with(
            &dst,
            parsed,
            &ImportOptions {
                allow_extended: true,
                commit_marker: None,
            },
        )
        .unwrap();

        let restored_project = workspace_project_list_impl(&dst, None).unwrap();
        assert_eq!(restored_project.len(), 1);
        let pid = restored_project[0].id.clone();

        let characters = novel_character_list_vec_impl(&dst, &pid, None).unwrap();
        assert_eq!(characters.len(), 2, "{:?} 恢复后人物丢失", kind);
        let restored_hero = characters.iter().find(|c| c.name == "林雷").unwrap();
        assert_eq!(restored_hero.tags, vec!["主角"]);
        assert_eq!(restored_hero.background, "背景");

        let relations = novel_character_relation_list_impl(&dst, &pid, None).unwrap();
        assert_eq!(relations.len(), 1, "{:?} 恢复后关系丢失", kind);
        assert_eq!(relations[0].description, "挚友");
        let _ = rel.id;

        let entries = novel_worldview_list_vec_impl(&dst, &pid, None, None).unwrap();
        assert_eq!(entries.len(), 1, "{:?} 恢复后设定丢失", kind);
        assert_eq!(entries[0].name, "艾尔王国");
        assert_eq!(entries[0].description, "北部强权");
        let _ = kingdom.id;

        let refs = novel_entity_ref_list_impl(&dst, &pid, None, None, None).unwrap();
        assert_eq!(refs.len(), 1, "{:?} 恢复后章节引用丢失", kind);
        assert_eq!(refs[0].chapter_title, "第一章");
        assert_eq!(refs[0].volume_title, "第一卷", "{:?} 卷名未还原", kind);
        // v95 新列必须随 Full / Quick 备份完整往返（SELECT * 导出，列名恢复）。
        assert_eq!(
            refs[0].appearance_type, "mentioned",
            "{:?} 恢复后出现类型丢失",
            kind
        );
        assert_eq!(refs[0].sort_order, 4, "{:?} 恢复后章节内排序丢失", kind);
        assert_eq!(refs[0].note, "登场", "{:?} 恢复后章节备注丢失", kind);

        let stats = novel_overview_stats_impl(&dst, &pid).unwrap();
        assert_eq!(
            stats.target_words,
            Some(1_200_000),
            "{:?} 恢复后全书目标字数丢失",
            kind
        );
    }

    std::fs::remove_dir_all(&dir).ok();
}
