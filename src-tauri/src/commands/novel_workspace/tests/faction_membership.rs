use super::*;

fn save(
    db: &Db,
    project: &str,
    previous: Option<&NovelCharacter>,
    text: &str,
    binding: Option<FactionBinding>,
) -> AppResult<NovelCharacter> {
    novel_character_save_with_faction_checked_impl(
        db,
        previous.map(|row| row.id.clone()),
        project.into(),
        "人物".into(),
        "".into(),
        "简介".into(),
        "".into(),
        "".into(),
        "".into(),
        text.into(),
        "active".into(),
        "备注".into(),
        vec![],
        None,
        previous.map(|row| row.revision),
        binding,
    )
}

fn bind(entry: &NovelWorldviewEntry) -> Option<FactionBinding> {
    Some(FactionBinding {
        entry_id: Some(entry.id.clone()),
    })
}

fn rename(db: &Db, entry: &NovelWorldviewEntry, name: &str) -> NovelWorldviewEntry {
    novel_worldview_save_impl(
        db,
        Some(entry.id.clone()),
        entry.project_id.clone(),
        "faction".into(),
        name.into(),
        "".into(),
        vec![],
        None,
    )
    .unwrap()
}

#[test]
fn binding_payload_requires_entry_id_and_distinguishes_clear() {
    for invalid in ["{}", "{\"entryId\":3}", "{\"entryId\":null,\"extra\":true}"] {
        assert!(serde_json::from_str::<FactionBinding>(invalid).is_err());
    }
    assert!(serde_json::from_str::<FactionBinding>("{\"entryId\":null}")
        .unwrap()
        .entry_id
        .is_none());
    assert_eq!(
        serde_json::from_str::<FactionBinding>("{\"entryId\":\"faction\"}")
            .unwrap()
            .entry_id
            .as_deref(),
        Some("faction")
    );
}

#[test]
fn new_legacy_text_only_binds_unique_same_project_factions() {
    let db = memdb();
    let project = novel_project(&db, "小说");
    let other = novel_project(&db, "其他小说");
    let faction = save_worldview(&db, &project.id, "faction", "青山盟");
    save_worldview(&db, &other.id, "faction", "青山盟");
    save_worldview(&db, &project.id, "location", "青山盟");
    let first = save(&db, &project.id, None, " 青山盟 ", None).unwrap();
    assert_eq!(first.faction_entry_id.as_deref(), Some(faction.id.as_str()));
    assert_eq!(first.faction_entry_name.as_deref(), Some("青山盟"));
    save_worldview(&db, &project.id, "faction", "青山盟");
    assert!(save(&db, &project.id, None, "青山盟", None)
        .unwrap()
        .faction_entry_id
        .is_none());
    assert!(save(&db, &project.id, None, "青山盟的盟主", None)
        .unwrap()
        .faction_entry_id
        .is_none());
}

#[test]
fn names_do_not_claim_unchanged_text_or_rebind_existing_members() {
    let db = memdb();
    let project = novel_project(&db, "小说");
    let unbound = save(&db, &project.id, None, "青山盟", None).unwrap();
    let faction = save_worldview(&db, &project.id, "faction", "青山盟");
    let unchanged = save(&db, &project.id, Some(&unbound), "青山盟", None).unwrap();
    assert!(
        unchanged.faction_entry_id.is_none(),
        "新建势力不能自动认领旧文本"
    );
    let bound = save(
        &db,
        &project.id,
        Some(&unchanged),
        "作者原称",
        bind(&faction),
    )
    .unwrap();
    rename(&db, &faction, "白水盟");
    save_worldview(&db, &project.id, "faction", "作者原称");
    let kept = save(&db, &project.id, Some(&bound), "作者原称", None).unwrap();
    assert_eq!(kept.faction, "作者原称");
    assert_eq!(kept.faction_entry_id, bound.faction_entry_id);
    assert_eq!(kept.faction_entry_name.as_deref(), Some("白水盟"));
    let cleared = save(
        &db,
        &project.id,
        Some(&kept),
        "作者原称",
        Some(FactionBinding { entry_id: None }),
    )
    .unwrap();
    assert!(cleared.faction_entry_id.is_none());
    let kept_clear = save(&db, &project.id, Some(&cleared), "作者原称", None).unwrap();
    assert!(
        kept_clear.faction_entry_id.is_none(),
        "明确解除不能被普通保存重新绑定"
    );
    let rewritten = save(&db, &project.id, Some(&kept_clear), "白水盟", None).unwrap();
    assert_eq!(
        rewritten.faction_entry_id.as_deref(),
        Some(faction.id.as_str())
    );
    assert!(save(&db, &project.id, Some(&rewritten), "江湖散人", None)
        .unwrap()
        .faction_entry_id
        .is_none());
}

#[test]
fn binding_rejects_other_projects_non_factions_and_blank_ids_without_mutation() {
    let db = memdb();
    let project = novel_project(&db, "小说");
    let other = novel_project(&db, "其他小说");
    let cross = save_worldview(&db, &other.id, "faction", "青山盟");
    let location = save_worldview(&db, &project.id, "location", "青山盟");
    let original = save(&db, &project.id, None, "阵营文字", None).unwrap();
    for id in [cross.id.as_str(), location.id.as_str(), "missing", " "] {
        assert!(save(
            &db,
            &project.id,
            Some(&original),
            "不应落库",
            Some(FactionBinding {
                entry_id: Some(id.into())
            })
        )
        .is_err());
    }
    let after = novel_character_get_impl(&db, &original.id).unwrap();
    assert_eq!(after.revision, original.revision);
    assert_eq!(after.faction, original.faction);
}

#[test]
fn membership_filter_paginates_stable_ids_and_never_projects_same_text() {
    let db = memdb();
    let project = novel_project(&db, "小说");
    let faction = save_worldview(&db, &project.id, "faction", "青山盟");
    let duplicate = save_worldview(&db, &project.id, "faction", "青山盟");
    for _ in 0..3 {
        save(&db, &project.id, None, "青山盟", bind(&faction)).unwrap();
    }
    save(&db, &project.id, None, "青山盟", bind(&duplicate)).unwrap();
    save(
        &db,
        &project.id,
        None,
        "青山盟",
        Some(FactionBinding { entry_id: None }),
    )
    .unwrap();
    rename(&db, &faction, "白水盟");
    let page = novel_character_list_with_faction_impl(
        &db,
        &project.id,
        None,
        None,
        None,
        (2, 0),
        Some(&faction.id),
    )
    .unwrap();
    assert_eq!(page.total, 3);
    assert_eq!(page.characters.len(), 2);
    assert!(page.truncated);
    assert!(page
        .characters
        .iter()
        .all(|row| row.faction_entry_name.as_deref() == Some("白水盟")));
    let last = novel_character_list_with_faction_impl(
        &db,
        &project.id,
        None,
        None,
        None,
        (2, 2),
        Some(&faction.id),
    )
    .unwrap();
    assert_eq!(last.total, 3);
    assert_eq!(last.characters.len(), 1);
    assert!(!last.truncated);
    let count_only = novel_character_list_with_faction_impl(
        &db,
        &project.id,
        None,
        None,
        None,
        (0, 0),
        Some(&duplicate.id),
    )
    .unwrap();
    assert_eq!(count_only.total, 1);
    assert!(count_only.characters.is_empty());
}

#[test]
fn faction_delete_previews_members_and_detaches_with_character_revision() {
    let db = memdb();
    let project = novel_project(&db, "小说");
    let faction = save_worldview(&db, &project.id, "faction", "青山盟");
    let member = save(&db, &project.id, None, "作者原称", bind(&faction)).unwrap();
    let preview = entity_delete_preview_impl(&db, &project.id, "worldview", &faction.id).unwrap();
    assert_eq!(preview["impact"]["factionMembersDetached"], 1);
    let refreshed = save(&db, &project.id, Some(&member), "作者原称", None).unwrap();
    assert_eq!(refreshed.faction_entry_id, member.faction_entry_id);
    assert!(
        entity_delete_checked_impl(
            &db,
            NovelEntityKind::Worldview,
            &faction.id,
            Some(faction.revision),
            preview["previewHash"].as_str(),
        )
        .is_err(),
        "只推进人物版本也必须使旧删除预览失效"
    );
    let preview = entity_delete_preview_impl(&db, &project.id, "worldview", &faction.id).unwrap();
    let changed = save(&db, &project.id, Some(&refreshed), "新原称", None).unwrap();
    assert!(changed.faction_entry_id.is_none());
    assert!(entity_delete_checked_impl(
        &db,
        NovelEntityKind::Worldview,
        &faction.id,
        Some(faction.revision),
        preview["previewHash"].as_str()
    )
    .is_err());
    let bound = save(&db, &project.id, Some(&changed), "新原称", bind(&faction)).unwrap();
    let fresh = entity_delete_preview_impl(&db, &project.id, "worldview", &faction.id).unwrap();
    entity_delete_checked_impl(
        &db,
        NovelEntityKind::Worldview,
        &faction.id,
        Some(faction.revision),
        fresh["previewHash"].as_str(),
    )
    .unwrap();
    let after = novel_character_get_impl(&db, &bound.id).unwrap();
    assert_eq!(after.faction, "新原称");
    assert_eq!(after.intro, bound.intro);
    assert_eq!(after.notes, bound.notes);
    assert!(after.faction_entry_id.is_none());
    assert!(after.faction_entry_name.is_none());
    assert!(after.revision > bound.revision);
    assert!(save(&db, &project.id, Some(&bound), "新原称", None).is_err());
}

#[test]
fn bound_faction_kind_change_and_raw_invalid_membership_are_rejected() {
    let db = memdb();
    let project = novel_project(&db, "小说");
    let other = novel_project(&db, "其他小说");
    let faction = save_worldview(&db, &project.id, "faction", "青山盟");
    let cross = save_worldview(&db, &other.id, "faction", "别盟");
    let location = save_worldview(&db, &project.id, "location", "城门");
    let member = save(&db, &project.id, None, "作者原称", bind(&faction)).unwrap();
    assert!(novel_worldview_save_impl(
        &db,
        Some(faction.id.clone()),
        project.id.clone(),
        "custom".into(),
        faction.name.clone(),
        "".into(),
        vec![],
        None
    )
    .is_err());
    db.with_conn(|conn| {
        for id in [&cross.id, &location.id] {
            assert!(conn
                .execute(
                    "UPDATE novel_characters SET faction_entry_id=?1 WHERE id=?2",
                    params![id, member.id]
                )
                .is_err());
        }
        assert!(conn
            .execute(
                "UPDATE novel_worldview_entries SET kind='custom' WHERE id=?1",
                [&faction.id]
            )
            .is_err());
        assert!(conn
            .execute(
                "UPDATE novel_worldview_entries SET project_id=?1 WHERE id=?2",
                params![other.id, faction.id]
            )
            .is_err());
        Ok(())
    })
    .unwrap();
    save(
        &db,
        &project.id,
        Some(&member),
        "作者原称",
        Some(FactionBinding { entry_id: None }),
    )
    .unwrap();
    novel_worldview_save_impl(
        &db,
        Some(faction.id),
        project.id,
        "custom".into(),
        "改为自定义".into(),
        "".into(),
        vec![],
        None,
    )
    .unwrap();
}
