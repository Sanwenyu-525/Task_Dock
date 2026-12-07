use super::*;

#[test]
fn exact_project_character_original_link_note_and_target_text_are_required() {
    let (db, project_id, note, link) = fixture();
    let saved = create(&db, &project_id, &note, &link);
    let other_project = create_project(&db);
    let foreign = create(
        &db,
        &other_project,
        &note,
        &workspace_resources::save_impl(&db, &other_project, "note", &note.id, "", "")
            .unwrap()
            .id,
    );
    assert!(save_character_with_adoptions_impl(
        &db,
        &project_id,
        Some(foreign.id),
        foreign.revision,
        draft(),
        vec![adoption(&note, &link)],
    )
    .is_err());
    let mut wrong_link = adoption(&note, &link);
    wrong_link.link_id =
        workspace_resources::save_impl(&db, &other_project, "note", &note.id, "", "")
            .unwrap()
            .id;
    let other_note = notes::create(&db, CreateNoteInput::default()).unwrap();
    let mut wrong_note = adoption(&note, &link);
    wrong_note.note_id = other_note.id;
    let mut wrong_target = adoption(&note, &link);
    wrong_target.field = "background".into();
    let mut absent_excerpt = adoption(&note, &link);
    absent_excerpt.source_excerpts = vec!["第一段\n 原文".into()];
    for source in [wrong_link, wrong_note, wrong_target, absent_excerpt] {
        assert!(save_character_with_adoptions_impl(
            &db,
            &project_id,
            Some(saved.id.clone()),
            saved.revision,
            draft(),
            vec![source],
        )
        .is_err());
    }
    assert_eq!(
        novel_character_get_impl(&db, &saved.id).unwrap().revision,
        saved.revision
    );
    assert_eq!(history(&db, &project_id, None).len(), 1);
}

#[test]
fn bounds_and_unknown_fields_fail_before_any_character_is_created() {
    let (db, project, note, link) = fixture();
    let source = adoption(&note, &link);
    for sources in [Vec::new(), vec![source.clone(); 31]] {
        assert!(
            save_character_with_adoptions_impl(&db, &project, None, 0, draft(), sources).is_err()
        );
    }
    let mut many = source.clone();
    many.source_excerpts = vec!["原文".into(); 31];
    let mut long = source.clone();
    long.source_excerpts = vec!["字".repeat(20_001)];
    let mut blank = source.clone();
    blank.applied_text = " \r\n ".into();
    let mut nul = source.clone();
    nul.source_excerpts = vec!["原\0文".into()];
    let mut unsupported = source.clone();
    unsupported.field = "name".into();
    let mut large = source.clone();
    large.applied_text = "字".repeat(4001);
    let mut bad_revision = source.clone();
    bad_revision.note_revision = 0;
    for bad in [many, long, blank, nul, unsupported, large, bad_revision] {
        assert!(
            save_character_with_adoptions_impl(&db, &project, None, 0, draft(), vec![bad],)
                .is_err()
        );
    }
    for id in [
        Some("".into()),
        Some(" ".into()),
        Some(" missing ".into()),
        Some("missing".into()),
    ] {
        assert!(save_character_with_adoptions_impl(
            &db,
            &project,
            id,
            0,
            draft(),
            vec![source.clone()],
        )
        .is_err());
    }
    assert!(save_character_with_adoptions_impl(
        &db,
        &project,
        None,
        -1,
        draft(),
        vec![source.clone()],
    )
    .is_err());
    assert!(save_character_with_adoptions_impl(
        &db,
        &project,
        None,
        1,
        draft(),
        vec![source.clone()],
    )
    .is_err());
    assert!(
        serde_json::from_value::<CharacterAdoptionDraft>(serde_json::json!({
            "linkId":link,"noteId":note.id,"noteRevision":1,"field":"intro",
            "sourceExcerpts":[],"appliedText":"作者判断","unexpected":true,
        }))
        .is_err()
    );
    assert!(history(&db, &project, None).is_empty());
}

#[test]
fn multiline_fields_reject_controls_and_keep_single_line_identity_constraints() {
    let (db, project, note, link) = fixture();
    for (name, aliases, intro) in [
        ("人物\n姓名", "", "作者判断"),
        ("人物", "别\n名", "作者判断"),
        ("人物", "", "作者\0判断"),
        ("人物", "", "作者\u{0007}判断"),
    ] {
        let mut value = draft();
        value.name = name.into();
        value.aliases = aliases.into();
        value.intro = intro.into();
        assert!(save_character_with_adoptions_impl(
            &db,
            &project,
            None,
            0,
            value,
            vec![adoption(&note, &link)],
        )
        .is_err());
    }
    let mut bad = draft();
    bad.notes = "字".repeat(4001);
    assert!(save_character_with_adoptions_impl(
        &db,
        &project,
        None,
        0,
        bad,
        vec![adoption(&note, &link)],
    )
    .is_err());
    assert!(history(&db, &project, None).is_empty());
}
