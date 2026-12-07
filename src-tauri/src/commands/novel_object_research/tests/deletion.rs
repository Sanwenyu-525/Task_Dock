use super::*;

#[test]
fn three_direct_deletions_reject_old_fingerprint_without_exposing_source_and_preserve_history() {
    for kind in KINDS {
        let (db, project, _chapter, note, link) = fixture();
        let old = db.with_read(|conn| preview(conn, &project, kind)).unwrap();
        let saved = record(&db, &project, kind, &note, &link);
        let current = db.with_read(|conn| preview(conn, &project, kind)).unwrap();
        assert_eq!(current["impact"]["objectResearchPreserved"], 1);
        assert_ne!(old["previewHash"], current["previewHash"]);
        let visible = current.to_string();
        assert!(!visible.contains(&note.id));
        assert!(!visible.contains(&saved.id));
        assert!(!visible.contains("私密作者说明"));
        assert!(matches!(
            delete(&db, &project, kind, old["previewHash"].as_str()),
            Err(AppError::Conflict(_))
        ));
        delete(&db, &project, kind, current["previewHash"].as_str()).unwrap();
        let rows = history(&db, &project, Some(kind), Some(TARGET));
        assert_eq!(rows.len(), 1);
        assert!(!rows[0].target_available && rows[0].source_available);
        db.with_read(|conn| {
            assert_eq!(
                read_object_research_note_in_conn(conn, &project, &saved.id)?,
                note
            );
            Ok(())
        })
        .unwrap();
    }
}

#[test]
fn deletion_digest_covers_stored_fields_even_when_row_count_does_not_change() {
    let (db, project, _chapter, note, link) = fixture();
    let saved = record(&db, &project, "worldview", &note, &link);
    let before = db
        .with_read(|conn| {
            object_research_deletion_fingerprint_in_conn(conn, &project, "worldview", TARGET)
        })
        .unwrap();
    db.with_transaction(|conn| {
        conn.execute_batch("DROP TRIGGER novel_object_research_block_update")?;
        conn.execute(
            "UPDATE novel_object_research SET applied_text='另一判断' WHERE id=?1",
            [&saved.id],
        )?;
        Ok(())
    })
    .unwrap();
    let after = db
        .with_read(|conn| {
            object_research_deletion_fingerprint_in_conn(conn, &project, "worldview", TARGET)
        })
        .unwrap();
    assert_eq!(before.count, after.count);
    assert_ne!(before.sha256, after.sha256);
}

#[test]
fn chapter_and_volume_cascade_only_count_scene_records_and_keep_all_historical_kinds() {
    for volume_target in [false, true] {
        let (db, project, chapter, note, link) = fixture();
        for kind in KINDS {
            record(&db, &project, kind, &note, &link);
        }
        let volume =
            chapters::novel_volume_save_impl(&db, None, project.clone(), "卷".into(), None)
                .unwrap();
        chapters::novel_chapter_save_impl(
            &db,
            Some(chapter.clone()),
            project.clone(),
            Some(volume.id.clone()),
            "章".into(),
            None,
        )
        .unwrap();
        let impact = if volume_target {
            crate::commands::novel_delete_impact::novel_volume_delete_impact_impl(
                &db, &project, &volume.id,
            )
        } else {
            crate::commands::novel_delete_impact::novel_chapter_delete_impact_impl(
                &db, &project, &chapter,
            )
        }
        .unwrap();
        assert_eq!(impact.weak_invalid.object_research_preserved, 1);
        if volume_target {
            chapters::novel_volume_delete_impl(&db, &volume.id).unwrap();
        } else {
            chapters::novel_chapter_delete_impl(&db, &chapter).unwrap();
        }
        let rows = history(&db, &project, None, None);
        assert_eq!(rows.len(), 3);
        for row in rows {
            assert_eq!(row.target_available, row.target_kind != "scene");
        }
    }
}
