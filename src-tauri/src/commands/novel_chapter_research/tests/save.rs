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

#[test]
fn local_ui_research_request_replays_exact_historical_record_without_new_writes(){
    let (db,project,chapter,note,link)=fixture();
    let original_hash=chapters::content_sha256(BODY);
    let save=|request:&str|save_chapter_research_with_request_impl(
        &db,&project,&chapter,&original_hash,source(&note,&link),Some(selected_anchor()),Some(request),
    );
    assert!(chapter_research_list_impl(&db,&project,None,20,0).unwrap().supports_request_id);
    let first=save("chapter-request-1").unwrap();
    let initial=serde_json::to_value(&first).unwrap();
    assert_eq!(serde_json::to_value(save("chapter-request-1").unwrap()).unwrap(),initial);
    let deliberate=save("chapter-request-2").unwrap();
    assert_ne!(deliberate.id,first.id,"identical content with a new explicit request is a new entry");
    let legacy=record(&db,&project,&chapter,&note,&link);
    assert_ne!(legacy.id,first.id);
    let mut changed=source(&note,&link);changed.applied_text.push_str("不同");
    assert!(matches!(save_chapter_research_with_request_impl(
        &db,&project,&chapter,&original_hash,changed,Some(selected_anchor()),Some("chapter-request-1"),
    ),Err(AppError::Conflict(reason)) if reason.contains("IDEMPOTENCY_KEY_REUSED")));
    assert!(matches!(save_chapter_research_with_request_impl(
        &db,&project,&chapter,&original_hash,source(&note,&link),None,Some("chapter-request-1"),
    ),Err(AppError::Conflict(reason)) if reason.contains("IDEMPOTENCY_KEY_REUSED")));
    let foreign=create_project(&db);
    assert!(save_chapter_research_with_request_impl(&db,&foreign,&chapter,&original_hash,
        source(&note,&link),Some(selected_anchor()),Some("chapter-request-1")).is_err());
    assert!(history(&db,&foreign,None).is_empty());

    chapters::novel_chapter_save_content_impl(&db,&chapter,"新版正文".into()).unwrap();
    db.with_transaction(|conn|{
        conn.execute("DELETE FROM workspace_resource_links WHERE id=?1",[&link])?;
        conn.execute("UPDATE workspace_projects SET status='archived' WHERE id=?1",[&project])?;
        Ok(())
    }).unwrap();
    let replay=save("chapter-request-1").unwrap();
    assert_eq!(replay.id,first.id);
    assert!(replay.chapter_available && !replay.location_current && !replay.source_available);
    let mut historical=serde_json::to_value(replay).unwrap();
    historical["locationCurrent"]=true.into();historical["sourceAvailable"]=true.into();
    assert_eq!(historical,initial);
    assert!(save("chapter-request-fresh").is_err(),"archive prohibits any new entry");
    assert_eq!(history(&db,&project,None).len(),3);
    db.with_read(|conn|{
        let records:i64=conn.query_row("SELECT COUNT(*) FROM novel_chapter_research WHERE project_id=?1 AND request_id IS NOT NULL",[&project],|r|r.get(0))?;
        let revisions:i64=conn.query_row("SELECT COUNT(*) FROM agent_resource_revisions WHERE resource_kind='novel.chapter_research'",[],|r|r.get(0))?;
        assert_eq!((records,revisions),(2,3));
        Ok(())
    }).unwrap();
}

#[test]
fn local_ui_research_failed_transaction_and_pending_restore_have_no_new_receipt(){
    let (db,project,chapter,note,link)=fixture();
    let hash=chapters::content_sha256(BODY);
    let save=||save_chapter_research_with_request_impl(
        &db,&project,&chapter,&hash,source(&note,&link),Some(selected_anchor()),Some("chapter-failed-request"),
    );
    db.set_setting(crate::commands::backup::RESTORE_COMMIT_KEY,serde_json::json!({"fixture":"pending"})).unwrap();
    assert!(save().is_err());
    assert!(history(&db,&project,None).is_empty());
    db.with_transaction(|conn|{
        conn.execute("DELETE FROM application_settings WHERE key=?1",[crate::commands::backup::RESTORE_COMMIT_KEY])?;
        conn.execute_batch("CREATE TRIGGER fail_chapter_request BEFORE INSERT ON agent_resource_revisions
            WHEN NEW.resource_kind='novel.chapter_research'
            BEGIN SELECT RAISE(ABORT,'fixture failure'); END;")?;Ok(())
    }).unwrap();
    assert!(save().is_err());
    assert!(history(&db,&project,None).is_empty(),"record and receipt must roll back together");
    db.with_transaction(|conn|{conn.execute_batch("DROP TRIGGER fail_chapter_request;")?;Ok(())}).unwrap();
    let recovered=save().unwrap();
    assert_eq!(save().unwrap().id,recovered.id);
    assert_eq!(history(&db,&project,None).len(),1);
}
