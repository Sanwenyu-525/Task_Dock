use super::*;

#[test]
fn deleting_character_preserves_snapshots_and_project_history() {
    let (db, project, note, link) = fixture();
    let saved = create(&db, &project, &note, &link);
    let before = db
        .with_read(|conn| {
            entity_delete_impact_in_conn(conn, &project, NovelEntityKind::Character, &saved.id)
        })
        .unwrap();
    assert_eq!(before["impact"]["characterAdoptionsPreserved"], 1);
    let next = update(&db, &saved, &note, &link);
    assert!(entity_delete_checked_impl(
        &db,
        NovelEntityKind::Character,
        &saved.id,
        Some(next.revision),
        before["previewHash"].as_str(),
    )
    .is_err());
    novel_character_delete_impl(&db, &saved.id).unwrap();
    let rows = history(&db, &project, Some(&saved.id));
    assert_eq!(rows.len(), 2);
    assert!(rows
        .iter()
        .all(|row| !row.character_available && row.source_available));
    assert_eq!(history(&db, &project, None).len(), 2);
    assert_eq!(notes::get(&db, &note.id).unwrap(), note);
}

#[test]
fn unlink_relink_and_note_deletion_keep_history_without_reauthorizing_original_link() {
    let (db, project, note, link) = fixture();
    let saved = create(&db, &project, &note, &link);
    let id = history(&db, &project, None).remove(0).id;
    let other = create_project(&db);
    db.with_transaction(|conn| {
        assert!(read_character_adoption_note_in_conn(conn, &other, &id).is_err());
        conn.execute("DELETE FROM workspace_resource_links WHERE id=?1", [&link])?;
        assert!(read_character_adoption_note_in_conn(conn, &project, &id).is_err());
        Ok(())
    })
    .unwrap();
    let new_link = workspace_resources::save_impl(&db, &project, "note", &note.id, "", "").unwrap();
    assert_ne!(new_link.id, link);
    assert!(!history(&db, &project, None)[0].source_available);
    db.with_read(|conn| {
        assert!(read_character_adoption_note_in_conn(conn, &project, &id).is_err());
        Ok(())
    })
    .unwrap();
    assert!(notes::delete(&db, &note.id).unwrap());
    let rows = history(&db, &project, Some(&saved.id));
    assert_eq!(rows.len(), 1);
    assert_eq!(rows[0].note_title, note.title);
    assert_eq!(rows[0].source_excerpts, ["第一段\n原文", "第三段"]);
}

#[test]
fn retained_link_and_deleted_note_make_current_note_unavailable() {
    let (db, project, note, link) = fixture();
    create(&db, &project, &note, &link);
    notes::delete(&db, &note.id).unwrap();
    let row = history(&db, &project, None).remove(0);
    assert!(!row.source_available);
    db.with_read(|conn| {
        assert!(read_character_adoption_note_in_conn(conn, &project, &row.id).is_err());
        Ok(())
    })
    .unwrap();
}

#[test]
fn pagination_filters_stable_character_id_and_allows_archived_reads() {
    let (db, project_id, note, link) = fixture();
    let first = create(&db, &project_id, &note, &link);
    let next = update(&db, &first, &note, &link);
    update(&db, &next, &note, &link);
    create(&db, &project_id, &note, &link);
    let all = history(&db, &project_id, Some(&first.id));
    assert_eq!(all.len(), 3);
    let page = character_adoptions_list_impl(&db, &project_id, Some(&first.id), 1, 1).unwrap();
    assert_eq!(page.items[0].id, all[1].id);
    assert!(page.has_more);
    let last = character_adoptions_list_impl(&db, &project_id, Some(&first.id), 1, 2).unwrap();
    assert!(!last.has_more);
    let other = create_project(&db);
    assert!(history(&db, &other, Some(&first.id)).is_empty());
    for (limit, offset) in [(0, 0), (201, 0), (1, -1), (1, 1_000_001)] {
        assert!(character_adoptions_list_impl(&db, &project_id, None, limit, offset).is_err());
    }
    project_workspace::workspace_project_set_status_impl(&db, &project_id, "archived".into())
        .unwrap();
    assert_eq!(history(&db, &project_id, None).len(), 4);
    assert!(save_character_with_adoptions_impl(
        &db,
        &project_id,
        Some(first.id),
        3,
        draft(),
        vec![adoption(&note, &link)],
    )
    .is_err());
}

#[test]
fn migration_history_is_immutable_only_project_cascades_and_backup_is_complete() {
    let (db, project, note, link) = fixture();
    create(&db, &project, &note, &link);
    db.with_transaction(|conn| {
        let mut stmt = conn.prepare("PRAGMA foreign_key_list(novel_character_adoptions)")?;
        let parents = stmt
            .query_map([], |row| row.get::<_, String>(2))?
            .collect::<rusqlite::Result<Vec<_>>>()?;
        assert_eq!(parents, ["workspace_projects"]);
        drop(stmt);
        assert!(conn
            .execute(
                "UPDATE novel_character_adoptions SET applied_text='改写'",
                []
            )
            .is_err());
        conn.execute("DELETE FROM workspace_projects WHERE id=?1", [&project])?;
        assert_eq!(
            conn.query_row(
                "SELECT COUNT(*) FROM novel_character_adoptions",
                [],
                |row| row.get::<_, i64>(0)
            )?,
            0
        );
        Ok(())
    })
    .unwrap();
    assert_eq!(notes::get(&db, &note.id).unwrap(), note);
    let rule = crate::commands::backup::table_rule("novel_character_adoptions").unwrap();
    assert_eq!(rule.class, "core");
    assert_eq!(rule.quick_policy, "all");
    assert_eq!(rule.depends_on, ["workspace_projects"]);
    assert!(rule.extended);
    assert!(crate::commands::backup::EXTENDED_TABLES.contains(&"novel_character_adoptions"));
}

#[test]
fn note_permission_filter_is_applied_before_history_pagination() {
    let (db, project, note, link) = fixture();
    let other_note = notes::create(
        &db,
        CreateNoteInput {
            title: Some("另一来源".into()),
            content: Some(note.content.clone()),
            category_id: None,
        },
    )
    .unwrap();
    let other_link =
        workspace_resources::save_impl(&db, &project, "note", &other_note.id, "", "").unwrap();
    save_character_with_adoptions_impl(
        &db,
        &project,
        None,
        0,
        draft(),
        vec![
            adoption(&note, &link),
            adoption(&other_note, &other_link.id),
        ],
    )
    .unwrap();
    db.with_read(|conn| {
        let readable = serde_json::to_string(&vec![note.id.clone()])?;
        let rows = list_character_adoptions_for_notes_in_conn(
            conn,
            &project,
            None,
            1,
            0,
            Some(&readable),
        )?;
        assert_eq!(rows.len(), 1);
        assert_eq!(rows[0].note_id, note.id);
        assert!(list_character_adoptions_for_notes_in_conn(
            conn,
            &project,
            None,
            1,
            1,
            Some(&readable),
        )?
        .is_empty());
        assert!(list_character_adoptions_for_notes_in_conn(
            conn,
            &project,
            None,
            201,
            0,
            Some("[]"),
        )?
        .is_empty());
        Ok(())
    })
    .unwrap();
}
