use super::*;

#[test]
fn actual_changes_include_equal_length_and_negative_deltas_without_repeated_events() {
    let (db, project, chapter) = fixture();
    assert_eq!(
        snapshot(&db, &project).settings,
        WritingActivitySettings::default()
    );
    assert_eq!(event_count(&db, &project), 0);
    for body in ["甲乙 😀\n", "丙丁 😀\n", "丙", "丙"] {
        chapters::novel_chapter_save_content_checked_impl(&db, &chapter, body.into(), None)
            .unwrap();
    }
    assert_eq!(event_count(&db, &project), 3);
    let days = snapshot(&db, &project).days;
    assert_eq!(days.len(), 1);
    assert_eq!(days[0].net_words, 1);
    assert_eq!(days[0].save_count, 3);
    db.with_read(|conn| {
        let mut stmt = conn.prepare(
            "SELECT start_word_count,end_word_count,net_word_delta FROM novel_writing_activity_events ORDER BY id",
        )?;
        let changes = stmt.query_map([], |row| Ok((row.get::<_, i64>(0)?, row.get::<_, i64>(1)?, row.get::<_, i64>(2)?)))?
            .collect::<Result<Vec<_>, _>>()?;
        assert_eq!(changes, vec![(0, 3, 3), (3, 3, 0), (3, 1, -2)]);
        Ok(())
    }).unwrap();
}

#[test]
fn disabled_interval_is_not_backfilled_and_reenabled_save_uses_current_text() {
    let (db, project, chapter) = fixture();
    configure(&db, &project, false, "system");
    chapters::novel_chapter_save_content_impl(&db, &chapter, "关闭期间".into()).unwrap();
    assert_eq!(event_count(&db, &project), 0);
    configure(&db, &project, true, "system");
    chapters::novel_chapter_save_content_impl(&db, &chapter, "关闭期间新增".into()).unwrap();
    assert_eq!(snapshot(&db, &project).days[0].net_words, 2);
}

#[test]
fn legacy_missing_hash_recomputes_baseline_without_backfilling_activity() {
    let (db, project, chapter) = fixture();
    db.with_transaction(|conn| {
        chapters::novel_chapter_save_content_in_conn(conn, &chapter, "甲乙".into())?;
        conn.execute(
            "UPDATE novel_chapters SET content_sha256=NULL,word_count=999 WHERE id=?1",
            [&chapter],
        )?;
        Ok(())
    })
    .unwrap();
    chapters::novel_chapter_save_content_checked_impl(
        &db,
        &chapter,
        "甲乙".into(),
        Some(chapters::content_sha256("甲乙")),
    )
    .unwrap();
    assert_eq!(event_count(&db, &project), 0);
    assert_eq!(
        chapters::novel_chapter_get_impl(&db, &chapter)
            .unwrap()
            .summary
            .word_count,
        2
    );
    db.with_transaction(|conn| {
        conn.execute(
            "UPDATE novel_chapters SET content_sha256=NULL,word_count=999 WHERE id=?1",
            [&chapter],
        )?;
        Ok(())
    })
    .unwrap();
    chapters::novel_chapter_save_content_checked_impl(
        &db,
        &chapter,
        "丙".into(),
        Some(chapters::content_sha256("甲乙")),
    )
    .unwrap();
    assert_eq!(event_count(&db, &project), 1);
    assert_eq!(snapshot(&db, &project).days[0].net_words, -1);
}

#[test]
fn conflict_invalid_body_and_missing_chapter_leave_no_activity() {
    let (db, project, chapter) = fixture();
    chapters::novel_chapter_save_content_impl(&db, &chapter, "初稿".into()).unwrap();
    let old = chapters::novel_chapter_get_impl(&db, &chapter).unwrap();
    assert!(chapters::novel_chapter_save_content_checked_impl(
        &db,
        &chapter,
        "冲突稿".into(),
        Some("0".repeat(64)),
    )
    .is_err());
    assert!(chapters::novel_chapter_save_content_impl(&db, &chapter, "非法\0正文".into()).is_err());
    assert!(chapters::novel_chapter_save_content_impl(&db, "missing", "正文".into()).is_err());
    let current = chapters::novel_chapter_get_impl(&db, &chapter).unwrap();
    assert_eq!(old.content, current.content);
    assert_eq!(old.summary.updated_at, current.summary.updated_at);
    assert_eq!(event_count(&db, &project), 1);
}

#[test]
fn activity_insert_failure_rolls_back_body_and_resource_revision() {
    let (db, project, chapter) = fixture();
    chapters::novel_chapter_save_content_impl(&db, &chapter, "初稿".into()).unwrap();
    let old = chapters::novel_chapter_get_impl(&db, &chapter).unwrap();
    let revision = |conn: &Connection| {
        crate::agent_access::domains::revision::read_revision_snapshot(
            conn,
            "novel.chapter",
            &chapter,
            &old.summary.updated_at,
        )
    };
    let old_revision = db.with_read(revision).unwrap().revision;
    db.with_transaction(|conn| {
        conn.execute_batch(
            "CREATE TRIGGER reject_activity BEFORE INSERT ON novel_writing_activity_events
             BEGIN SELECT RAISE(ABORT,'test activity failure'); END;",
        )?;
        Ok(())
    })
    .unwrap();
    assert!(
        chapters::novel_chapter_save_content_impl(&db, &chapter, "未提交的新稿".into()).is_err()
    );
    let current = chapters::novel_chapter_get_impl(&db, &chapter).unwrap();
    assert_eq!(old.content, current.content);
    assert_eq!(old.summary.content_sha256, current.summary.content_sha256);
    assert_eq!(old.summary.updated_at, current.summary.updated_at);
    assert_eq!(old_revision, db.with_read(revision).unwrap().revision);
    assert_eq!(event_count(&db, &project), 1);
}

#[test]
fn agent_core_and_manuscript_restore_do_not_count_as_desktop_writing() {
    use crate::commands::novel_revisions as revisions;
    let (db, project, chapter) = fixture();
    db.with_transaction(|conn| {
        chapters::novel_chapter_save_content_in_conn(conn, &chapter, "外部 Agent 初稿".into())?;
        Ok(())
    })
    .unwrap();
    let revision = revisions::revision_create_impl(
        &db,
        &project,
        &chapter,
        revisions::NovelManuscriptRevisionDraft {
            source: "manual".into(),
            note: String::new(),
        },
    )
    .unwrap();
    db.with_transaction(|conn| {
        chapters::novel_chapter_save_content_in_conn(conn, &chapter, "外部 Agent 新稿".into())?;
        Ok(())
    })
    .unwrap();
    revisions::revision_restore_impl(
        &db,
        &project,
        &revision.id,
        &chapters::content_sha256("外部 Agent 新稿"),
    )
    .unwrap();
    assert_eq!(event_count(&db, &project), 0);
}

#[test]
fn query_failure_is_an_error_instead_of_zero_output() {
    let (db, project, _) = fixture();
    db.with_transaction(|conn| {
        conn.execute_batch("DROP TABLE novel_writing_activity_events")?;
        Ok(())
    })
    .unwrap();
    assert!(db
        .with_read(|conn| get_in_conn(conn, &project, None))
        .is_err());
}
