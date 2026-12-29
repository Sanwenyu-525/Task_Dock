use super::*;

#[test]
fn text_changes_do_not_rebind_repeated_sentences_or_rewrite_record_title() {
    let (db, project, chapter, note, link) = fixture();
    let saved = record(&db, &project, &chapter, &note, &link);
    chapters::novel_chapter_save_content_impl(
        &db,
        &chapter,
        "新增\n序😀\n重复句\n重复句\n末".into(),
    )
    .unwrap();
    chapters::novel_chapter_save_impl(
        &db,
        Some(chapter.clone()),
        project.clone(),
        None,
        "当前章名".into(),
        None,
    )
    .unwrap();
    let rows = history(&db, &project, Some(&chapter));
    assert_eq!(rows.len(), 1);
    assert_eq!(rows[0].chapter_title, "最初章名");
    assert_eq!(rows[0].anchor, saved.anchor);
    assert!(rows[0].chapter_available && !rows[0].location_current);
}

#[test]
fn chapter_delete_preserves_project_history_and_current_source_read() {
    let (db, project, chapter, note, link) = fixture();
    let saved = record(&db, &project, &chapter, &note, &link);
    let impact = crate::commands::novel_delete_impact::novel_chapter_delete_impact_impl(
        &db, &project, &chapter,
    )
    .unwrap();
    assert_eq!(impact.weak_invalid.chapter_research, 1);
    chapters::novel_chapter_delete_impl(&db, &chapter).unwrap();
    let rows = history(&db, &project, Some(&chapter));
    assert_eq!(rows.len(), 1);
    assert!(!rows[0].chapter_available && !rows[0].location_current && rows[0].source_available);
    assert_eq!(history(&db, &project, None).len(), 1);
    db.with_read(|conn| {
        assert_eq!(
            read_chapter_research_note_in_conn(conn, &project, &saved.id)?,
            note
        );
        Ok(())
    })
    .unwrap();
}

#[test]
fn volume_delete_preserves_each_chapter_record_and_reports_lost_locations() {
    let (db, project, chapter, note, link) = fixture();
    let volume =
        chapters::novel_volume_save_impl(&db, None, project.clone(), "卷".into(), None).unwrap();
    chapters::novel_chapter_save_impl(
        &db,
        Some(chapter.clone()),
        project.clone(),
        Some(volume.id.clone()),
        "卷内章".into(),
        None,
    )
    .unwrap();
    record(&db, &project, &chapter, &note, &link);
    let second = chapters::novel_chapter_save_impl(
        &db,
        None,
        project.clone(),
        Some(volume.id.clone()),
        "另一章".into(),
        None,
    )
    .unwrap();
    chapters::novel_chapter_save_content_impl(&db, &second.id, BODY.into()).unwrap();
    record(&db, &project, &second.id, &note, &link);
    let impact = crate::commands::novel_delete_impact::novel_volume_delete_impact_impl(
        &db, &project, &volume.id,
    )
    .unwrap();
    assert_eq!(impact.weak_invalid.chapter_research, 2);
    chapters::novel_volume_delete_impl(&db, &volume.id).unwrap();
    let rows = history(&db, &project, None);
    assert_eq!(rows.len(), 2);
    assert!(rows
        .iter()
        .all(|row| !row.chapter_available && !row.location_current));
}

#[test]
fn note_update_unlink_relink_and_delete_preserve_original_snapshots() {
    let (db, project, chapter, note, link) = fixture();
    let saved = record(&db, &project, &chapter, &note, &link);
    let current = notes::update(
        &db,
        &note.id,
        UpdateNoteInput {
            title: "当前资料名".into(),
            content: "当前原文".into(),
            expected_revision: Some(note.revision),
            force: false,
        },
    )
    .unwrap();
    db.with_read(|conn| {
        assert_eq!(
            read_chapter_research_note_in_conn(conn, &project, &saved.id)?,
            current
        );
        Ok(())
    })
    .unwrap();
    db.with_transaction(|conn| {
        conn.execute("DELETE FROM workspace_resource_links WHERE id=?1", [&link])?;
        Ok(())
    })
    .unwrap();
    let replacement =
        workspace_resources::save_impl(&db, &project, "note", &note.id, "", "").unwrap();
    assert_ne!(replacement.id, link);
    assert!(!history(&db, &project, None)[0].source_available);
    db.with_read(|conn| {
        assert!(read_chapter_research_note_in_conn(conn, &project, &saved.id).is_err());
        Ok(())
    })
    .unwrap();
    notes::delete(&db, &note.id).unwrap();
    let rows = history(&db, &project, None);
    assert_eq!(rows[0].note_title, note.title);
    assert_eq!(rows[0].note_revision, note.revision);
    assert_eq!(rows[0].source_excerpts, saved.source_excerpts);
}

#[test]
fn project_and_chapter_pagination_apply_note_authorization_before_limiting() {
    let (db, project, chapter, note, link) = fixture();
    let saved = record(&db, &project, &chapter, &note, &link);
    record(&db, &project, &chapter, &note, &link);
    let other_note = notes::create(
        &db,
        CreateNoteInput {
            title: Some("不可读笔记".into()),
            content: Some(note.content.clone()),
            category_id: None,
        },
    )
    .unwrap();
    let other_link =
        workspace_resources::save_impl(&db, &project, "note", &other_note.id, "", "").unwrap();
    record(&db, &project, &chapter, &other_note, &other_link.id);
    let other_project = create_project(&db);
    assert!(history(&db, &other_project, Some(&chapter)).is_empty());
    db.with_read(|conn| {
        assert!(read_chapter_research_note_in_conn(conn, &other_project, &saved.id).is_err());
        let readable = serde_json::to_string(&vec![note.id.clone()])?;
        let rows = list_chapter_research_for_notes_in_conn(
            conn,
            &project,
            Some(&chapter),
            1,
            1,
            Some(&readable),
        )?;
        assert_eq!(rows.len(), 1);
        assert_eq!(rows[0].note_id, note.id);
        assert!(list_chapter_research_for_notes_in_conn(
            conn,
            &project,
            None,
            1,
            2,
            Some(&readable)
        )?
        .is_empty());
        assert!(
            list_chapter_research_for_notes_in_conn(conn, &project, None, 201, 0, Some("[]"))?
                .is_empty()
        );
        Ok(())
    })
    .unwrap();
    let page = chapter_research_list_impl(&db, &project, Some(&chapter), 1, 0).unwrap();
    assert!(page.has_more);
    assert!(
        !chapter_research_list_impl(&db, &project, None, 1, 2)
            .unwrap()
            .has_more
    );
}

#[test]
fn archived_project_is_read_only_and_project_is_the_only_cascade() {
    let (db, project, chapter, note, link) = fixture();
    let saved = record(&db, &project, &chapter, &note, &link);
    chapters::workspace_project_set_status_impl(&db, &project, "archived".into()).unwrap();
    assert_eq!(history(&db, &project, None).len(), 1);
    assert!(save_chapter_research_impl(
        &db,
        &project,
        &chapter,
        &saved.content_sha256,
        source(&note, &link),
        None,
    )
    .is_err());
    db.with_transaction(|conn| {
        let mut query = conn.prepare("PRAGMA foreign_key_list(novel_chapter_research)")?;
        let tables = query
            .query_map([], |row| row.get::<_, String>(2))?
            .collect::<rusqlite::Result<Vec<_>>>()?;
        assert_eq!(tables, ["workspace_projects"]);
        drop(query);
        assert!(conn
            .execute("UPDATE novel_chapter_research SET applied_text='改写'", [])
            .is_err());
        conn.execute("DELETE FROM workspace_projects WHERE id=?1", [&project])?;
        assert_eq!(
            conn.query_row("SELECT COUNT(*) FROM novel_chapter_research", [], |row| row
                .get::<_, i64>(0))?,
            0
        );
        Ok(())
    })
    .unwrap();
    assert_eq!(notes::get(&db, &note.id).unwrap(), note);
}

#[test]
fn merged_source_research_remains_history_but_cannot_be_registered_or_located_as_current(){
    use chapters::chapter_merge::{NovelChapterMergeInput,novel_chapter_merge_preview_impl,novel_chapter_merge_apply_impl};
    let (db,project,chapter,note,link)=fixture();
    let hash=chapters::content_sha256(BODY);
    let save=|request:&str|save_chapter_research_with_request_impl(
        &db,&project,&chapter,&hash,source(&note,&link),Some(selected_anchor()),Some(request),
    );
    let before=save("original-research").unwrap();
    let target=chapters::novel_chapter_save_impl(&db,None,project.clone(),None,"保留章".into(),None).unwrap().id;
    chapters::novel_chapter_save_content_impl(&db,&target,"目标章正文".into()).unwrap();
    let input=NovelChapterMergeInput{target_chapter_id:target.clone(),source_chapter_id:chapter.clone()};
    let preview=novel_chapter_merge_preview_impl(&db,&project,input.clone()).unwrap();
    novel_chapter_merge_apply_impl(&db,&project,input,&preview.preview_hash).unwrap();
    db.with_read(|conn|{
        assert_eq!(chapters::read_chapter_in_project(conn,&project,&chapter)?.content,BODY);
        assert_eq!(read_chapter_research_note_in_conn(conn,&project,&before.id)?,note);
        Ok(())
    }).unwrap();
    let rows=history(&db,&project,Some(&chapter));
    assert_eq!(rows.len(),1);
    assert_eq!(rows[0].id,before.id);
    assert_eq!(rows[0].chapter_id,chapter);
    assert_eq!(rows[0].chapter_title,before.chapter_title);
    assert_eq!(rows[0].anchor,before.anchor);
    assert!(!rows[0].chapter_available&&!rows[0].location_current&&rows[0].source_available);
    assert!(history(&db,&project,Some(&target)).is_empty(),"history must not be silently rebound");
    let replay=save("original-research").unwrap();
    assert_eq!(replay.id,before.id);
    assert!(!replay.chapter_available&&!replay.location_current);
    assert!(matches!(save("new-after-merge"),Err(AppError::Conflict(_))));
    assert!(save_chapter_research_impl(&db,&project,&chapter,&hash,source(&note,&link),None).is_err());
    assert_eq!(history(&db,&project,None).len(),1);
    let target_body=db.with_read(|conn|chapters::read_chapter_in_project(conn,&project,&target)).unwrap().content;
    let current=save_chapter_research_with_request_impl(&db,&project,&target,&chapters::content_sha256(&target_body),
        source(&note,&link),None,Some("new-target-research")).unwrap();
    assert!(current.chapter_available&&current.location_current);
    assert_ne!(current.id,before.id);
}

#[test]
fn chapter_research_validates_actual_volume_ownership_for_readback_and_new_writes(){
    let (db,project,chapter,note,link)=fixture();
    let own_volume=chapters::novel_volume_save_impl(&db,None,project.clone(),"本卷".into(),None).unwrap().id;
    let other=create_project(&db);
    let foreign_volume=chapters::novel_volume_save_impl(&db,None,other.clone(),"他书卷".into(),None).unwrap().id;
    db.with_transaction(|conn|{
        conn.execute("UPDATE novel_chapters SET volume_id=?1 WHERE id=?2",params![own_volume,chapter])?;Ok(())
    }).unwrap();
    let hash=chapters::content_sha256(BODY);
    let save=|request:&str|save_chapter_research_with_request_impl(&db,&project,&chapter,&hash,
        source(&note,&link),None,Some(request));
    let original=save("volume-provenance").unwrap();
    assert!(original.chapter_available&&history(&db,&project,None)[0].location_current);
    // Simulate a legacy misplaced raw row; the FK references a real volume but
    // does not encode its project. Never expose it as a current research target.
    db.with_transaction(|conn|{
        conn.execute("UPDATE novel_chapters SET volume_id=?1 WHERE id=?2",params![foreign_volume,chapter])?;Ok(())
    }).unwrap();
    let rows=history(&db,&project,None);
    assert_eq!(rows[0].id,original.id);
    assert!(!rows[0].chapter_available&&!rows[0].location_current);
    assert!(!save("volume-provenance").unwrap().chapter_available);
    assert!(save("invalid-volume-new").is_err());
    assert!(history(&db,&other,None).is_empty());
    assert_eq!(rows[0].chapter_id,chapter);
    db.with_transaction(|conn|{
        conn.execute("UPDATE novel_chapters SET volume_id=?1 WHERE id=?2",params![own_volume,chapter])?;Ok(())
    }).unwrap();
    assert!(save("volume-provenance").unwrap().location_current);
    assert!(save("valid-again-new").is_ok());
}
