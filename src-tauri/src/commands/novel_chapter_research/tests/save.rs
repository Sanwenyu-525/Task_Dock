use super::*;

#[test]
fn stores_exact_utf16_anchor_and_original_snapshot_without_touching_chapter() {
    let (db, project, chapter, note, link) = fixture();
    let before = db
        .with_read(|conn| chapters::read_chapter(conn, &chapter))
        .unwrap();
    let revision = chapter_revision(&db, &chapter);
    let saved = record(&db, &project, &chapter, &note, &link);
    assert_eq!(saved.chapter_title, "最初章名");
    assert_eq!(saved.anchor, Some(selected_anchor()));
    assert_eq!(saved.content_sha256, chapters::content_sha256(BODY));
    assert_eq!(saved.note_revision, 1);
    assert_eq!(saved.note_title, note.title);
    assert!(saved.chapter_available && saved.location_current && saved.source_available);
    assert_eq!(saved.source_excerpts, ["来源第一段\n来源第二段"]);
    let after = db
        .with_read(|conn| chapters::read_chapter(conn, &chapter))
        .unwrap();
    assert_eq!(before.content, after.content);
    assert_eq!(before.summary.updated_at, after.summary.updated_at);
    assert_eq!(before.summary.content_sha256, after.summary.content_sha256);
    assert_eq!(revision, chapter_revision(&db, &chapter));
    assert_eq!(notes::get(&db, &note.id).unwrap(), note);
    let json = serde_json::to_value(saved).unwrap();
    assert_eq!(json.as_object().unwrap().len(), 15);
    for key in [
        "chapterId",
        "chapterTitle",
        "chapterAvailable",
        "locationCurrent",
        "contentSha256",
        "anchor",
        "linkId",
        "noteId",
        "noteRevision",
        "noteTitle",
        "sourceExcerpts",
        "appliedText",
        "createdAt",
        "sourceAvailable",
    ] {
        assert!(json.get(key).is_some(), "missing {key}");
    }
}

#[test]
fn whole_chapter_record_and_empty_saved_body_need_no_anchor_or_matching_author_note() {
    let (db, project, chapter, note, link) = fixture();
    chapters::novel_chapter_save_content_impl(&db, &chapter, String::new()).unwrap();
    let mut draft = source(&note, &link);
    draft.source_excerpts.clear();
    let saved = save_chapter_research_impl(
        &db,
        &project,
        &chapter,
        &chapters::content_sha256(""),
        draft,
        None,
    )
    .unwrap();
    assert!(saved.anchor.is_none());
    assert!(saved.location_current);
    assert_eq!(history(&db, &project, None).len(), 1);
}

#[test]
fn stale_saved_body_and_stale_note_are_atomic_failures() {
    let (db, project, chapter, note, link) = fixture();
    record(&db, &project, &chapter, &note, &link);
    let old = chapters::content_sha256(BODY);
    chapters::novel_chapter_save_content_impl(&db, &chapter, "新版正文".into()).unwrap();
    assert!(matches!(
        save_chapter_research_impl(&db, &project, &chapter, &old, source(&note, &link), None,),
        Err(AppError::Conflict(_))
    ));
    notes::update(
        &db,
        &note.id,
        UpdateNoteInput {
            title: "新版资料".into(),
            content: note.content.clone(),
            expected_revision: Some(1),
            force: false,
        },
    )
    .unwrap();
    assert!(matches!(
        save_chapter_research_impl(
            &db,
            &project,
            &chapter,
            &chapters::content_sha256("新版正文"),
            source(&note, &link),
            None,
        ),
        Err(AppError::Conflict(_))
    ));
    assert_eq!(history(&db, &project, None).len(), 1);
    db.with_read(|conn| {
        assert_eq!(conn.query_row(
            "SELECT COUNT(*) FROM agent_resource_revisions WHERE resource_kind='novel.chapter_research'",
            [], |row| row.get::<_, i64>(0),
        )?, 1);
        Ok(())
    }).unwrap();
}

#[test]
fn fresh_hash_is_computed_from_stored_bytes_instead_of_trusting_hash_cache() {
    let (db, project, chapter, note, link) = fixture();
    let saved = record(&db, &project, &chapter, &note, &link);
    db.with_transaction(|conn| {
        conn.execute(
            "UPDATE novel_chapters SET content='缓存未变但正文变了' WHERE id=?1",
            [&chapter],
        )?;
        Ok(())
    })
    .unwrap();
    assert!(save_chapter_research_impl(
        &db,
        &project,
        &chapter,
        &saved.content_sha256,
        source(&note, &link),
        None,
    )
    .is_err());
    let rows = history(&db, &project, None);
    assert!(rows[0].chapter_available);
    assert!(!rows[0].location_current);
    assert_eq!(rows[0].anchor, saved.anchor);
}

#[test]
fn caller_actor_is_recorded_only_on_new_research_resource() {
    let (db, project, chapter, note, link) = fixture();
    let before = chapter_revision(&db, &chapter);
    let actor = Principal::local(Source::Cli);
    let saved = db
        .with_transaction(|conn| {
            save_chapter_research_in_conn(
                conn,
                &project,
                &chapter,
                &chapters::content_sha256(BODY),
                source(&note, &link),
                None,
                &actor,
            )
        })
        .unwrap();
    assert_eq!(chapter_revision(&db, &chapter), before);
    db.with_read(|conn| {
        let (revision, source): (i64, String) = conn.query_row(
            "SELECT revision,source FROM agent_resource_revisions WHERE resource_kind='novel.chapter_research' AND resource_id=?1",
            [&saved.id], |row| Ok((row.get(0)?, row.get(1)?)),
        )?;
        assert_eq!((revision, source.as_str()), (1, "cli"));
        Ok(())
    }).unwrap();
}
