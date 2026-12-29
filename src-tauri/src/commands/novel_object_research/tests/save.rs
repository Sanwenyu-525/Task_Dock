use super::*;

#[test]
fn three_kinds_including_location_preserve_exact_source_and_target_snapshots() {
    let (db, project, _chapter, note, link) = fixture();
    let titles = ["地点原名", "事件原题", "场景原题"];
    for (kind, title) in KINDS.into_iter().zip(titles) {
        let saved = record(&db, &project, kind, &note, &link);
        assert_eq!(saved.target_kind, kind);
        assert_eq!(saved.target_id, TARGET);
        assert_eq!(saved.target_title, title);
        assert!(saved.target_available && saved.source_available);
        assert_eq!(saved.source_excerpts, ["第一段\n第二段", "第三段"]);
        assert_eq!(saved.applied_text, "私密作者说明\n只保留在调研记录");
        let json = serde_json::to_value(saved).unwrap();
        assert_eq!(json.as_object().unwrap().len(), 13);
        for field in [
            "targetKind",
            "targetId",
            "targetTitle",
            "targetAvailable",
            "linkId",
            "noteId",
            "noteRevision",
            "noteTitle",
            "sourceExcerpts",
            "appliedText",
            "createdAt",
            "sourceAvailable",
        ] {
            assert!(json.get(field).is_some(), "missing {field}");
        }
    }
    assert_eq!(history(&db, &project, None, None).len(), 3);
    assert_eq!(notes::get(&db, &note.id).unwrap(), note);
}

#[test]
fn saving_research_does_not_write_objects_or_advance_existing_resource_versions() {
    let (db, project, _chapter, note, link) = fixture();
    fn versions(db: &Db) -> Vec<(String, String, i64, String)> {
        db.with_read(|conn| {
            let mut statement = conn.prepare(
                "SELECT resource_kind,resource_id,revision,source FROM agent_resource_revisions
                 WHERE resource_kind!='novel.object_research' ORDER BY resource_kind,resource_id",
            )?;
            let rows = statement.query_map([], |row| {
                Ok((row.get(0)?, row.get(1)?, row.get(2)?, row.get(3)?))
            })?;
            Ok(rows.collect::<rusqlite::Result<Vec<_>>>()?)
        })
        .unwrap()
    }
    let before = versions(&db);
    for kind in KINDS {
        record(&db, &project, kind, &note, &link);
    }
    assert_eq!(versions(&db), before);
    db.with_read(|conn| {
        for (table, title) in [
            ("novel_worldview_entries", "name"),
            ("novel_timeline_events", "title"),
            ("novel_scene_plans", "title"),
        ] {
            let (current, at): (String, String) = conn.query_row(
                &format!("SELECT {title},updated_at FROM {table} WHERE id=?1"),
                [TARGET],
                |row| Ok((row.get(0)?, row.get(1)?)),
            )?;
            assert!(current.ends_with("原名") || current.ends_with("原题"));
            assert_eq!(at, STAMP);
        }
        Ok(())
    })
    .unwrap();
}

#[test]
fn actor_version_belongs_to_new_record_and_old_v145_source_alias_is_compatible() {
    let (db, project, _chapter, note, link) = fixture();
    let old: crate::commands::novel_chapter_research::ChapterResearchSourceDraft =
        serde_json::from_value(serde_json::to_value(source(&note, &link)).unwrap()).unwrap();
    let draft: ObjectResearchSourceDraft = old;
    let actor = Principal::local(Source::Cli);
    let saved = db
        .with_transaction(|conn| {
            save_object_research_in_conn(conn, &project, "worldview", TARGET, draft, &actor)
        })
        .unwrap();
    db.with_read(|conn| {
        let (version, source): (i64,String) = conn.query_row(
            "SELECT revision,source FROM agent_resource_revisions WHERE resource_kind='novel.object_research' AND resource_id=?1",
            [&saved.id], |row| Ok((row.get(0)?,row.get(1)?)),
        )?;
        assert_eq!((version,source.as_str()), (1,"cli"));
        Ok(())
    }).unwrap();
}

#[test]
fn cross_project_kind_missing_target_and_stale_note_fail_without_records_or_versions() {
    let (db, project_id, _chapter, note, link) = fixture();
    let other = project(&db);
    for (project, kind, id) in [
        (other.as_str(), "worldview", TARGET),
        (project_id.as_str(), "character", TARGET),
        (project_id.as_str(), "scene", "missing"),
    ] {
        assert!(save_object_research_impl(&db, project, kind, id, source(&note, &link)).is_err());
    }
    let other_link = workspace_resources::save_impl(&db, &other, "note", &note.id, "", "").unwrap();
    let mut wrong_link = source(&note, &link);
    wrong_link.link_id = other_link.id;
    let mut wrong_note = source(&note, &link);
    wrong_note.note_id = "missing".into();
    let mut wrong_text = source(&note, &link);
    wrong_text.source_excerpts = vec!["第一段\n 第二段".into()];
    for source in [wrong_link, wrong_note, wrong_text] {
        assert!(save_object_research_impl(&db, &project_id, "worldview", TARGET, source).is_err());
    }
    let changed = notes::update(
        &db,
        &note.id,
        UpdateNoteInput {
            title: note.title.clone(),
            content: format!("{}\n补记当晚水位。", note.content),
            expected_revision: Some(note.revision),
            force: false,
        },
    )
    .unwrap();
    assert_eq!(changed.revision, note.revision + 1);
    assert!(
        save_object_research_impl(&db, &project_id, "worldview", TARGET, source(&note, &link))
            .is_err()
    );
    assert!(history(&db, &project_id, None, None).is_empty());
    db.with_read(|conn| {
        assert_eq!(conn.query_row(
            "SELECT COUNT(*) FROM agent_resource_revisions WHERE resource_kind='novel.object_research'",
            [],|row| row.get::<_,i64>(0),
        )?,0);
        Ok(())
    }).unwrap();
}

#[test]
fn shared_validation_preserves_limits_and_rejects_unknown_fields() {
    let (db, project, _chapter, note, link) = fixture();
    let mut blank = source(&note, &link);
    blank.applied_text = " \r\n ".into();
    let mut large = source(&note, &link);
    large.applied_text = "字".repeat(4001);
    let mut many = source(&note, &link);
    many.source_excerpts = vec!["原文".into(); 31];
    let mut long = source(&note, &link);
    long.source_excerpts = vec!["字".repeat(20_001)];
    let mut nul = source(&note, &link);
    nul.source_excerpts = vec!["原\0文".into()];
    let mut version = source(&note, &link);
    version.note_revision = 0;
    for source in [blank, large, many, long, nul, version] {
        assert!(save_object_research_impl(&db, &project, "worldview", TARGET, source).is_err());
    }
    assert!(serde_json::from_value::<ObjectResearchSourceDraft>(json!({
        "linkId":link,"noteId":note.id,"noteRevision":1,"sourceExcerpts":[],
        "appliedText":"说明","unexpected":true,
    }))
    .is_err());
    assert!(history(&db, &project, None, None).is_empty());
}

#[test]
fn local_ui_object_request_keeps_exact_identity_across_stale_source_and_target(){
    let (db,project_id,_chapter,note,link)=fixture();
    let save=|kind:&str,request:&str|save_object_research_with_request_impl(
        &db,&project_id,kind,TARGET,source(&note,&link),Some(request),
    );
    assert!(object_research_list_impl(&db,&project_id,None,None,20,0).unwrap().supports_request_id);
    let first=save("worldview","object-request-1").unwrap();
    let original=serde_json::to_value(&first).unwrap();
    assert_eq!(serde_json::to_value(save("worldview","object-request-1").unwrap()).unwrap(),original);
    assert_ne!(save("worldview","object-request-2").unwrap().id,first.id);
    assert!(matches!(save("scene","object-request-1"),Err(AppError::Conflict(reason)) if reason.contains("IDEMPOTENCY_KEY_REUSED")));
    let mut altered=source(&note,&link);altered.source_excerpts.clear();
    assert!(matches!(
        save_object_research_with_request_impl(&db,&project_id,"worldview",TARGET,altered,Some("object-request-1")),
        Err(AppError::Conflict(reason)) if reason.contains("IDEMPOTENCY_KEY_REUSED")
    ));
    let foreign=project(&db);
    assert!(save_object_research_with_request_impl(&db,&foreign,"worldview",TARGET,source(&note,&link),Some("object-request-1")).is_err());
    assert!(history(&db,&foreign,None,None).is_empty());
    db.with_transaction(|conn|{
        conn.execute("DELETE FROM novel_worldview_entries WHERE project_id=?1 AND id=?2",params![project_id,TARGET])?;
        conn.execute("DELETE FROM workspace_resource_links WHERE id=?1",[&link])?;
        conn.execute("UPDATE workspace_projects SET status='archived' WHERE id=?1",[&project_id])?;
        Ok(())
    }).unwrap();
    let replay=save("worldview","object-request-1").unwrap();
    assert_eq!(replay.id,first.id);
    assert!(!replay.target_available && !replay.source_available);
    let mut historical=serde_json::to_value(replay).unwrap();
    historical["targetAvailable"]=true.into();historical["sourceAvailable"]=true.into();
    assert_eq!(historical,original);
    assert!(save("worldview","object-request-new").is_err());
    assert_eq!(history(&db,&project_id,None,None).len(),2);
    db.with_read(|conn|{
        let count:i64=conn.query_row("SELECT COUNT(*) FROM agent_resource_revisions WHERE resource_kind='novel.object_research'",[],|r|r.get(0))?;
        assert_eq!(count,2);Ok(())
    }).unwrap();
}

#[test]
fn local_ui_object_request_invalid_or_failed_save_never_allocates_history(){
    let (db,project_id,_chapter,note,link)=fixture();
    let save=|request:&str|save_object_research_with_request_impl(
        &db,&project_id,"timeline_event",TARGET,source(&note,&link),Some(request),
    );
    assert!(save(" ").is_err());
    db.with_transaction(|conn|{
        conn.execute_batch("CREATE TRIGGER fail_object_request BEFORE INSERT ON agent_resource_revisions
            WHEN NEW.resource_kind='novel.object_research' BEGIN SELECT RAISE(ABORT,'fixture failure'); END;")?;Ok(())
    }).unwrap();
    assert!(save("object-failed-request").is_err());
    assert!(history(&db,&project_id,None,None).is_empty());
    db.with_transaction(|conn|{conn.execute_batch("DROP TRIGGER fail_object_request;")?;Ok(())}).unwrap();
    let saved=save("object-failed-request").unwrap();
    assert_eq!(save("object-failed-request").unwrap().id,saved.id);
    assert_eq!(history(&db,&project_id,None,None).len(),1);
    let legacy=record(&db,&project_id,"timeline_event",&note,&link);
    assert_ne!(legacy.id,saved.id);
    assert_eq!(history(&db,&project_id,None,None).len(),2);
}
