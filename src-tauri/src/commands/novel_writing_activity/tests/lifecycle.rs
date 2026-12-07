use super::*;

#[test]
fn chapter_delete_preserves_days_archive_is_read_only_and_project_delete_cascades() {
    let (db, project, chapter) = fixture();
    configure(&db, &project, true, "+00:00");
    chapters::novel_chapter_save_content_impl(&db, &chapter, "作者正文".into()).unwrap();
    let expected = snapshot(&db, &project).days;
    chapters::novel_chapter_delete_impl(&db, &chapter).unwrap();
    assert_eq!(snapshot(&db, &project).days, expected);
    chapters::workspace_project_set_status_impl(&db, &project, "archived".into()).unwrap();
    assert_eq!(snapshot(&db, &project).days, expected);
    assert!(db
        .with_transaction(|conn| settings_save_in_conn(conn, &project, false, "system"))
        .is_err());
    assert!(db
        .with_transaction(|conn| clear_in_conn(conn, &project, None))
        .is_err());
    chapters::workspace_project_delete_impl(&db, &project).unwrap();
    db.with_read(|conn| {
        for table in [
            "novel_writing_activity_settings",
            "novel_writing_activity_events",
        ] {
            let count: i64 = conn.query_row(
                &format!("SELECT COUNT(*) FROM {table} WHERE project_id=?1"),
                [&project],
                |row| row.get(0),
            )?;
            assert_eq!(count, 0);
        }
        Ok(())
    })
    .unwrap();
}

#[test]
fn clear_date_and_book_are_scoped_and_preview_detects_new_save_or_deleted_old_row() {
    let (db, project, chapter) = fixture();
    let other = chapters::workspace_project_save_impl(
        &db,
        None,
        "另一本".into(),
        "novel".into(),
        None,
        None,
        None,
    )
    .unwrap()
    .id;
    configure(&db, &project, true, "+00:00");
    record_at(&db, &project, &chapter, "2026-12-06T12:00:00Z", 0, 1);
    record_at(&db, &project, &chapter, "2026-12-07T12:00:00Z", 1, 2);
    let preview = || {
        db.with_read(|conn| clear_preview_in_conn(conn, &project, None))
            .unwrap()
    };
    let initial = preview();
    record_at(&db, &project, &chapter, "2026-12-07T12:01:00Z", 2, 2);
    let appended = preview();
    assert_ne!(initial.preview_hash, appended.preview_hash);
    let deleted = db
        .with_transaction(|conn| clear_in_conn(conn, &project, Some("2026-12-06")))
        .unwrap();
    assert_eq!(deleted.deleted, 1);
    assert_ne!(appended.preview_hash, preview().preview_hash);
    let other_preview = db
        .with_read(|conn| clear_preview_in_conn(conn, &other, None))
        .unwrap();
    let empty_date = db
        .with_read(|conn| clear_preview_in_conn(conn, &other, Some("2026-12-06")))
        .unwrap();
    assert_ne!(other_preview.preview_hash, empty_date.preview_hash);
    assert_eq!(
        db.with_transaction(|conn| clear_in_conn(conn, &other, None))
            .unwrap()
            .deleted,
        0
    );
    assert_eq!(event_count(&db, &project), 2);
    assert_eq!(
        db.with_transaction(|conn| clear_in_conn(conn, &project, None))
            .unwrap()
            .deleted,
        2
    );
    assert_eq!(event_count(&db, &project), 0);
    record_at(&db, &project, &chapter, "2026-12-07T12:02:00Z", 2, 3);
    assert_ne!(initial.preview_hash, preview().preview_hash);
    assert_eq!(snapshot(&db, &project).settings.timezone, "+00:00");
}

#[test]
fn restored_rows_with_same_count_and_max_require_new_confirmation() {
    let (db, project, chapter) = fixture();
    configure(&db, &project, true, "+00:00");
    record_at(&db, &project, &chapter, "2026-12-07T12:00:00Z", 0, 1);
    let before = db
        .with_read(|conn| clear_preview_in_conn(conn, &project, None))
        .unwrap();
    let old_max: i64 = db
        .with_read(|conn| {
            Ok(conn.query_row(
                "SELECT MAX(id) FROM novel_writing_activity_events",
                [],
                |row| row.get(0),
            )?)
        })
        .unwrap();
    db.with_transaction(|conn| {
        // 恢复按原 ID 插入行会绕过 UPDATE 禁止；计数与最大 ID 均保持不变。
        conn.execute(
            "DELETE FROM novel_writing_activity_events WHERE project_id=?1",
            [&project],
        )?;
        conn.execute(
            "INSERT INTO novel_writing_activity_events
             (id,project_id,chapter_id,occurred_at,local_date,timezone,utc_offset_seconds,
              start_word_count,end_word_count,net_word_delta)
             VALUES (?1,?2,?3,'2026-12-07T12:00:00Z','2026-12-07','+00:00',0,0,2,2)",
            params![old_max, project, chapter],
        )?;
        Ok(())
    })
    .unwrap();
    let after = db
        .with_read(|conn| clear_preview_in_conn(conn, &project, None))
        .unwrap();
    assert_eq!(before.count, after.count);
    db.with_read(|conn| {
        let new_max: i64 = conn.query_row(
            "SELECT MAX(id) FROM novel_writing_activity_events",
            [],
            |row| row.get(0),
        )?;
        assert_eq!(old_max, new_max);
        Ok(())
    })
    .unwrap();
    assert_ne!(before.preview_hash, after.preview_hash);
}

#[test]
fn invalid_scope_is_rejected_and_events_contain_no_manuscript_columns() {
    let (db, project, _) = fixture();
    let general = chapters::workspace_project_save_impl(
        &db,
        None,
        "通用".into(),
        "general".into(),
        None,
        None,
        None,
    )
    .unwrap()
    .id;
    db.with_read(|conn| {
        assert!(get_in_conn(conn, &general, None).is_err());
        assert!(get_in_conn(conn, "missing", None).is_err());
        assert!(clear_preview_in_conn(conn, &project, Some("2026-02-30")).is_err());
        let mut stmt = conn.prepare("PRAGMA table_info(novel_writing_activity_events)")?;
        let columns = stmt
            .query_map([], |row| row.get::<_, String>(1))?
            .collect::<Result<Vec<_>, _>>()?;
        assert!(!columns
            .iter()
            .any(|name| ["content", "note", "text", "body"].contains(&name.as_str())));
        Ok(())
    })
    .unwrap();
    assert!(db
        .with_transaction(|conn| settings_save_in_conn(conn, &project, true, "+99:99"))
        .is_err());
    assert_eq!(
        snapshot(&db, &project).settings,
        WritingActivitySettings::default()
    );
}
