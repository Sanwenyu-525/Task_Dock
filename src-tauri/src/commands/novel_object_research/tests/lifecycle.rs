use super::*;

#[test]
fn project_kind_and_kind_id_filters_keep_same_ids_distinct_and_filter_notes_before_paging() {
    let (db, project_id, _chapter, note, link) = fixture();
    for kind in KINDS {
        record(&db, &project_id, kind, &note, &link);
    }
    record(&db, &project_id, "worldview", &note, &link);
    let other_note = notes::create(
        &db,
        CreateNoteInput {
            title: Some("另一资料".into()),
            content: Some(note.content.clone()),
            category_id: None,
        },
    )
    .unwrap();
    let other_link =
        workspace_resources::save_impl(&db, &project_id, "note", &other_note.id, "", "").unwrap();
    record(&db, &project_id, "worldview", &other_note, &other_link.id);
    assert_eq!(history(&db, &project_id, None, None).len(), 5);
    assert_eq!(history(&db, &project_id, Some("scene"), None).len(), 1);
    assert_eq!(
        history(&db, &project_id, Some("worldview"), Some(TARGET)).len(),
        3
    );
    let other = project(&db);
    assert!(history(&db, &other, None, None).is_empty());
    db.with_read(|conn| {
        let readable = serde_json::to_string(&vec![note.id.clone()])?;
        let rows = list_object_research_for_notes_in_conn(
            conn,
            &project_id,
            Some("worldview"),
            Some(TARGET),
            1,
            1,
            Some(&readable),
        )?;
        assert_eq!(rows.len(), 1);
        assert_eq!(rows[0].note_id, note.id);
        assert!(list_object_research_for_notes_in_conn(
            conn,
            &project_id,
            Some("worldview"),
            None,
            1,
            2,
            Some(&readable)
        )?
        .is_empty());
        assert!(list_object_research_for_notes_in_conn(
            conn,
            &project_id,
            None,
            None,
            201,
            0,
            Some("[]")
        )?
        .is_empty());
        Ok(())
    })
    .unwrap();
    assert!(object_research_list_impl(&db, &project_id, None, Some(TARGET), 1, 0).is_err());
    assert!(object_research_list_impl(&db, &project_id, Some("character"), None, 1, 0).is_err());
    for (limit, offset) in [(0, 0), (201, 0), (1, -1), (1, 1_000_001)] {
        assert!(object_research_list_impl(&db, &project_id, None, None, limit, offset).is_err());
    }
    assert!(
        object_research_list_impl(&db, &project_id, None, None, 1, 0)
            .unwrap()
            .has_more
    );
}

#[test]
fn changed_titles_and_notes_do_not_rewrite_snapshots_and_original_link_remains_required() {
    let (db, project_id, _chapter, note, link) = fixture();
    let saved = record(&db, &project_id, "worldview", &note, &link);
    db.with_transaction(|conn| {
        conn.execute(
            "UPDATE novel_worldview_entries SET name='当前地点名' WHERE id=?1",
            [TARGET],
        )?;
        Ok(())
    })
    .unwrap();
    let current = notes::update(
        &db,
        &note.id,
        UpdateNoteInput {
            title: "当前资料名".into(),
            content: "当前原文".into(),
            expected_revision: Some(1),
            force: false,
        },
    )
    .unwrap();
    let other = project(&db);
    db.with_read(|conn| {
        assert_eq!(
            read_object_research_note_in_conn(conn, &project_id, &saved.id)?,
            current
        );
        assert!(read_object_research_note_in_conn(conn, &other, &saved.id).is_err());
        Ok(())
    })
    .unwrap();
    db.with_transaction(|conn| {
        conn.execute("DELETE FROM workspace_resource_links WHERE id=?1", [&link])?;
        Ok(())
    })
    .unwrap();
    let replacement =
        workspace_resources::save_impl(&db, &project_id, "note", &note.id, "", "").unwrap();
    assert_ne!(replacement.id, link);
    db.with_read(|conn| {
        assert!(read_object_research_note_in_conn(conn, &project_id, &saved.id).is_err());
        Ok(())
    })
    .unwrap();
    notes::delete(&db, &note.id).unwrap();
    let rows = history(&db, &project_id, None, None);
    assert_eq!(rows[0].target_title, saved.target_title);
    assert_eq!(rows[0].note_title, note.title);
    assert_eq!(rows[0].note_revision, 1);
    assert_eq!(rows[0].source_excerpts, saved.source_excerpts);
    assert!(rows[0].target_available && !rows[0].source_available);
}

#[test]
fn archived_reads_survive_and_only_project_deletion_cascades_history() {
    let (db, project, _chapter, note, link) = fixture();
    let saved = record(&db, &project, "worldview", &note, &link);
    chapters::workspace_project_set_status_impl(&db, &project, "archived".into()).unwrap();
    assert_eq!(history(&db, &project, None, None).len(), 1);
    assert!(
        save_object_research_impl(&db, &project, "worldview", TARGET, source(&note, &link))
            .is_err()
    );
    db.with_transaction(|conn| {
        assert_eq!(
            read_object_research_note_in_conn(conn, &project, &saved.id)?,
            note
        );
        let mut query = conn.prepare("PRAGMA foreign_key_list(novel_object_research)")?;
        let parents = query
            .query_map([], |row| row.get::<_, String>(2))?
            .collect::<rusqlite::Result<Vec<_>>>()?;
        assert_eq!(parents, ["workspace_projects"]);
        drop(query);
        assert!(conn
            .execute("UPDATE novel_object_research SET applied_text='改写'", [])
            .is_err());
        conn.execute("DELETE FROM workspace_projects WHERE id=?1", [&project])?;
        assert_eq!(
            conn.query_row("SELECT COUNT(*) FROM novel_object_research", [], |row| row
                .get::<_, i64>(
                0
            ))?,
            0
        );
        Ok(())
    })
    .unwrap();
    assert_eq!(notes::get(&db, &note.id).unwrap(), note);
}

#[test]
fn scene_research_follows_actual_active_scene_and_not_raw_retired_parent(){
    use chapters::chapter_merge::{NovelChapterMergeInput,novel_chapter_merge_preview_impl,novel_chapter_merge_apply_impl};
    let (db,project_id,chapter,note,link)=fixture();
    let save=|request:&str|save_object_research_with_request_impl(&db,&project_id,"scene",TARGET,source(&note,&link),Some(request));
    let initial=save("scene-original-request").unwrap();
    let target=chapters::novel_chapter_save_impl(&db,None,project_id.clone(),None,"保留章".into(),None).unwrap().id;
    chapters::novel_chapter_save_content_impl(&db,&target,"保留正文".into()).unwrap();
    chapters::novel_chapter_save_content_impl(&db,&chapter,"来源正文".into()).unwrap();
    let input=NovelChapterMergeInput{target_chapter_id:target.clone(),source_chapter_id:chapter.clone()};
    let preview=novel_chapter_merge_preview_impl(&db,&project_id,input.clone()).unwrap();
    novel_chapter_merge_apply_impl(&db,&project_id,input,&preview.preview_hash).unwrap();
    db.with_read(|conn|{
        let parent:String=conn.query_row("SELECT chapter_id FROM novel_scene_plans WHERE id=?1",[TARGET],|r|r.get(0))?;
        assert_eq!(parent,target);Ok(())
    }).unwrap();
    // Real merge moves the current scene itself; research still points to the
    // same exact stable scene identity. No research history is rewritten.
    assert!(history(&db,&project_id,Some("scene"),Some(TARGET))[0].target_available);
    assert_eq!(save("scene-original-request").unwrap().id,initial.id);
    assert!(save("scene-valid-after-merge").is_ok());
    // Simulate an old inconsistent scene parent whose historical chapter row
    // still exists and satisfies the raw foreign key, but is not in the catalog.
    db.with_transaction(|conn|{
        conn.execute("UPDATE novel_scene_plans SET chapter_id=?1 WHERE id=?2 AND project_id=?3",
            params![chapter,TARGET,project_id])?;Ok(())
    }).unwrap();
    let rows=history(&db,&project_id,Some("scene"),Some(TARGET));
    assert_eq!(rows.len(),2);
    assert!(rows.iter().all(|r|!r.target_available&&r.source_available&&r.target_id==TARGET));
    let replay=save("scene-original-request").unwrap();
    assert_eq!(replay.id,initial.id);
    assert_eq!(replay.target_title,initial.target_title);
    assert!(!replay.target_available);
    assert!(matches!(save("scene-new-on-retired-parent"),Err(AppError::Conflict(_))));
    assert!(save_object_research_impl(&db,&project_id,"scene",TARGET,source(&note,&link)).is_err());
    assert_eq!(history(&db,&project_id,Some("scene"),Some(TARGET)).len(),2);
    assert!(save_object_research_impl(&db,&project_id,"worldview",TARGET,source(&note,&link)).unwrap().target_available);
}

#[test]
fn scene_research_current_location_requires_same_project_volume_but_other_targets_work(){
    let (db,project_id,chapter,note,link)=fixture();
    let own=chapters::novel_volume_save_impl(&db,None,project_id.clone(),"本卷".into(),None).unwrap().id;
    let foreign=project(&db);
    let outside=chapters::novel_volume_save_impl(&db,None,foreign.clone(),"他卷".into(),None).unwrap().id;
    db.with_transaction(|conn|{
        conn.execute("UPDATE novel_chapters SET volume_id=?1 WHERE id=?2",params![own,chapter])?;Ok(())
    }).unwrap();
    let save=|request:&str|save_object_research_with_request_impl(&db,&project_id,"scene",TARGET,source(&note,&link),Some(request));
    let initial=save("scene-volume").unwrap();
    assert!(initial.target_available);
    db.with_transaction(|conn|{
        conn.execute("UPDATE novel_chapters SET volume_id=?1 WHERE id=?2",params![outside,chapter])?;Ok(())
    }).unwrap();
    assert!(!history(&db,&project_id,Some("scene"),Some(TARGET))[0].target_available);
    assert!(!save("scene-volume").unwrap().target_available);
    assert!(save("new-scene-with-foreign-volume").is_err());
    assert!(history(&db,&foreign,None,None).is_empty());
    assert!(record(&db,&project_id,"timeline_event",&note,&link).target_available);
    db.with_transaction(|conn|{
        conn.execute("UPDATE novel_chapters SET volume_id=?1 WHERE id=?2",params![own,chapter])?;Ok(())
    }).unwrap();
    assert!(save("scene-volume").unwrap().target_available);
    assert!(save("new-scene-after-volume-repair").is_ok());
}
