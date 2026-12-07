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
