use super::*;

#[test]
fn adoption_binding_preserves_author_text_after_faction_rename_and_plain_save() {
    let (db, project, note, link) = fixture();
    let faction = novel_worldview_save_impl(
        &db,
        None,
        project.clone(),
        "faction".into(),
        "旧势力".into(),
        "".into(),
        vec![],
        None,
    )
    .unwrap();
    let mut research = draft();
    research.faction = "作者原称\n身份说明".into();
    research.faction_binding = Some(FactionBinding {
        entry_id: Some(faction.id.clone()),
    });
    let mut source = adoption(&note, &link);
    source.field = "faction".into();
    source.applied_text = "作者原称\n身份说明".into();
    let saved =
        save_character_with_adoptions_impl(&db, &project, None, 0, research, vec![source]).unwrap();
    novel_worldview_save_impl(
        &db,
        Some(faction.id.clone()),
        project.clone(),
        "faction".into(),
        "新势力".into(),
        "".into(),
        vec![],
        None,
    )
    .unwrap();
    let current = novel_character_get_impl(&db, &saved.id).unwrap();
    assert_eq!(current.faction, "作者原称\n身份说明");
    assert_eq!(current.faction_entry_name.as_deref(), Some("新势力"));
    let plain = novel_character_save_checked_impl(
        &db,
        Some(saved.id.clone()),
        project.clone(),
        saved.name,
        saved.aliases,
        saved.intro,
        saved.appearance,
        saved.background,
        saved.motivation,
        saved.faction,
        saved.status,
        saved.notes,
        saved.tags,
        None,
        Some(saved.revision),
    )
    .unwrap();
    assert_eq!(plain.faction_entry_id.as_deref(), Some(faction.id.as_str()));
    let history = history(&db, &project, Some(&plain.id));
    assert_eq!(history[0].applied_text, "作者原称\n身份说明");
    assert_eq!(notes::get(&db, &note.id).unwrap(), note);
}

#[test]
fn old_research_draft_omits_binding_in_serialized_fingerprint() {
    let value = serde_json::to_value(draft()).unwrap();
    assert!(value.get("factionBinding").is_none());
    let mut invalid = value.clone();
    invalid["factionBinding"] = serde_json::json!({});
    assert!(serde_json::from_value::<CharacterResearchDraft>(invalid).is_err());
    let legacy = serde_json::from_value::<CharacterResearchDraft>(value).unwrap();
    assert!(legacy.faction_binding.is_none());
}

#[test]
fn saves_real_fields_and_normalized_source_snapshots_atomically() {
    let (db, project, note, link) = fixture();
    let mut conclusion = adoption(&note, &link);
    conclusion.field = "notes".into();
    conclusion.source_excerpts.clear();
    conclusion.applied_text = "作者补充\r\n原文".into();
    let saved = save_character_with_adoptions_impl(
        &db,
        &project,
        None,
        0,
        draft(),
        vec![adoption(&note, &link), conclusion],
    )
    .unwrap();
    assert_eq!(saved.name, "林雷");
    assert_eq!(saved.intro, "第一段\n作者判断");
    assert_eq!(saved.appearance, "外貌\t性格");
    assert_eq!(saved.background, "成长\n经历");
    assert_eq!(saved.motivation, "目标\n动机");
    assert_eq!(saved.faction, "身份\n组织");
    assert_eq!(saved.revision, 1);
    let rows = history(&db, &project, Some(&saved.id));
    assert_eq!(rows.len(), 2);
    assert!(rows.iter().all(|row| row.character_id == saved.id
        && row.character_name == "林雷"
        && row.character_revision == 1
        && row.note_revision == 1
        && row.note_title == note.title
        && row.character_available
        && row.source_available));
    let row = rows.iter().find(|row| row.field == "intro").unwrap();
    assert_eq!(row.source_excerpts, ["第一段\n原文", "第三段"]);
    let value = serde_json::to_value(row).unwrap();
    for key in [
        "characterId",
        "characterName",
        "characterRevision",
        "characterAvailable",
        "linkId",
        "noteId",
        "noteRevision",
        "noteTitle",
        "sourceExcerpts",
        "appliedText",
        "createdAt",
        "sourceAvailable",
    ] {
        assert!(value.get(key).is_some(), "missing {key}");
    }
    assert_eq!(notes::get(&db, &note.id).unwrap(), note);
}

#[test]
fn ordinary_save_preserves_history_and_accepts_character_paragraphs() {
    let (db, project, note, link) = fixture();
    let saved = create(&db, &project, &note, &link);
    let plain = novel_character_save_checked_impl(
        &db,
        Some(saved.id.clone()),
        project.clone(),
        "人物改名".into(),
        String::new(),
        "普通\r\n保存".into(),
        "外貌\n性格".into(),
        "背景\n经历".into(),
        "目标\n动机".into(),
        "阵营\n组织".into(),
        "active".into(),
        "备注\t内容".into(),
        Vec::new(),
        None,
        Some(saved.revision),
    )
    .unwrap();
    assert_eq!(plain.revision, 2);
    assert_eq!(plain.intro, "普通\n保存");
    let rows = history(&db, &project, None);
    assert_eq!(rows.len(), 1);
    assert_eq!(rows[0].character_name, "林雷");
    assert_eq!(rows[0].character_revision, 1);
    assert_eq!(rows[0].applied_text, "作者判断");
    let next = update(&db, &plain, &note, &link);
    assert_eq!(next.revision, 3);
    assert_eq!(history(&db, &project, None).len(), 2);
}

#[test]
fn invalid_later_source_rolls_back_new_character_and_prior_record() {
    let (db, project, note, link) = fixture();
    let mut bad = adoption(&note, &link);
    bad.source_excerpts = vec!["原文不存在".into()];
    assert!(save_character_with_adoptions_impl(
        &db,
        &project,
        None,
        0,
        draft(),
        vec![adoption(&note, &link), bad],
    )
    .is_err());
    assert!(history(&db, &project, None).is_empty());
    db.with_read(|conn| {
        assert_eq!(
            conn.query_row(
                "SELECT COUNT(*) FROM novel_characters WHERE project_id=?1",
                [&project],
                |row| row.get::<_, i64>(0),
            )?,
            0
        );
        assert_eq!(conn.query_row(
            "SELECT COUNT(*) FROM agent_resource_revisions WHERE resource_kind='novel.character'",
            [], |row| row.get::<_, i64>(0),
        )?, 0);
        Ok(())
    })
    .unwrap();
}

#[test]
fn stale_character_or_note_revision_rolls_back_existing_character_and_history() {
    let (db, project, note, link) = fixture();
    let saved = create(&db, &project, &note, &link);
    let next = update(&db, &saved, &note, &link);
    let mut stale = draft();
    stale.name = "不应写入".into();
    assert!(matches!(
        save_character_with_adoptions_impl(
            &db,
            &project,
            Some(saved.id.clone()),
            saved.revision,
            stale,
            vec![adoption(&note, &link)],
        ),
        Err(AppError::Conflict(_))
    ));
    let changed = notes::update(
        &db,
        &note.id,
        UpdateNoteInput {
            title: "当前标题".into(),
            content: "新原文".into(),
            expected_revision: Some(note.revision),
            force: false,
        },
    )
    .unwrap();
    assert!(matches!(
        save_character_with_adoptions_impl(
            &db,
            &project,
            Some(next.id.clone()),
            next.revision,
            draft(),
            vec![adoption(&note, &link)],
        ),
        Err(AppError::Conflict(_))
    ));
    let actual = novel_character_get_impl(&db, &saved.id).unwrap();
    assert_eq!(actual.name, next.name);
    assert_eq!(actual.revision, next.revision);
    assert_eq!(history(&db, &project, None).len(), 2);
    let record = history(&db, &project, None).remove(0);
    db.with_read(|conn| {
        assert_eq!(
            read_character_adoption_note_in_conn(conn, &project, &record.id)?,
            changed
        );
        Ok(())
    })
    .unwrap();
}

#[test]
fn every_supported_field_can_record_author_conclusions_without_source_excerpts() {
    let (db, project, note, link) = fixture();
    let value = draft();
    let fields = [
        ("intro", "作者判断"),
        ("appearance", "外貌\t性格"),
        ("background", "成长\n经历"),
        ("motivation", "目标\n动机"),
        ("faction", "身份\n组织"),
        ("notes", "作者补充\n原文"),
    ];
    let adoptions = fields
        .into_iter()
        .map(|(field, text)| {
            let mut source = adoption(&note, &link);
            source.field = field.into();
            source.applied_text = text.into();
            source.source_excerpts.clear();
            source
        })
        .collect();
    let saved =
        save_character_with_adoptions_impl(&db, &project, None, 0, value, adoptions).unwrap();
    assert_eq!(history(&db, &project, Some(&saved.id)).len(), 6);
}

#[test]
fn connection_entry_records_the_calling_actor_source() {
    let (db, project, note, link) = fixture();
    let actor = Principal::local(Source::Cli);
    let saved = db
        .with_transaction(|conn| {
            save_character_with_adoptions_as_actor_in_conn(
                conn,
                &project,
                None,
                0,
                draft(),
                vec![adoption(&note, &link)],
                &actor,
            )
        })
        .unwrap();
    db.with_read(|conn| {
        let source: String = conn.query_row(
            "SELECT source FROM agent_resource_revisions WHERE resource_kind='novel.character' AND resource_id=?1",
            [&saved.id], |row| row.get(0),
        )?;
        assert_eq!(source, "cli");
        Ok(())
    }).unwrap();
}

#[test]
fn one_character_save_deduplicates_exact_normalized_evidence_without_merging_distinct_excerpts_or_versions() {
    let (db, project, note, link) = fixture();
    let original = adoption(&note, &link);
    let mut duplicate = original.clone();
    duplicate.source_excerpts = vec!["第一段\r\n原文".into(), "第三段".into()];
    let mut distinct = original.clone();
    distinct.source_excerpts = vec!["第三段".into()];
    let saved = save_character_with_adoptions_impl(&db, &project, None, 0, draft(),
        vec![original.clone(), duplicate.clone(), distinct.clone()]).unwrap();
    assert_eq!(saved.intro, "第一段\n作者判断");
    let rows = history(&db, &project, Some(&saved.id));
    assert_eq!(rows.len(), 2);
    assert!(rows.iter().all(|row| row.character_revision == 1));
    assert!(rows.iter().any(|row| row.source_excerpts == original.source_excerpts));
    assert!(rows.iter().any(|row| row.source_excerpts == distinct.source_excerpts));
    let next = save_character_with_adoptions_impl(&db, &project, Some(saved.id), 1, draft(), vec![original, duplicate]).unwrap();
    let rows = history(&db, &project, Some(&next.id));
    assert_eq!(rows.len(), 3);
    assert_eq!(rows.iter().filter(|row| row.character_revision == 2).count(), 1);
    assert_eq!(notes::get(&db, &note.id).unwrap(), note);
}