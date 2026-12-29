use super::*;
use crate::commands::project_workspace as workspace;

mod durability;
mod guards;
mod clear_saved;

fn seed(db: &Db, name: &str) -> (String, String) {
    let project = workspace::workspace_project_save_impl(
        db,
        None,
        name.into(),
        "novel".into(),
        None,
        None,
        None,
    )
    .unwrap();
    let chapter = workspace::novel_chapter_save_impl(
        db,
        None,
        project.id.clone(),
        None,
        "第一章".into(),
        None,
    )
    .unwrap();
    workspace::novel_chapter_save_content_impl(db, &chapter.id, "已保存正文".into()).unwrap();
    (project.id, chapter.id)
}

fn draft(project: &str, chapter: &str) -> RecoveryWrite {
    RecoveryWrite {
        project_id: project.into(),
        chapter_id: chapter.into(),
        id: uuid::Uuid::new_v4().to_string(),
        sequence: 1,
        base_sha256: workspace::content_sha256("已保存正文"),
        content: "  未保存🌊\n".into(),
        selection_start: 2,
        selection_end: 7,
        scroll_top: 42.5,
    }
}

fn save(db: &Db, input: &RecoveryWrite) -> AppResult<RecoveryMeta> {
    db.with_transaction(|conn| store::write_in_conn(conn, input))
}

#[test]
fn checkpoints_are_independent_of_body_version_snapshots_and_writing_activity() {
    let db = Db::open_in_memory().unwrap();
    let (project, chapter) = seed(&db, "检查点独立");
    let before = workspace::novel_chapter_get_impl(&db, &chapter).unwrap();
    let baseline = db
        .with_read(|conn| {
            Ok((
                crate::agent_access::domains::revision::read_revision_snapshot(
                    conn,
                    "novel.chapter",
                    &chapter,
                    &before.summary.updated_at,
                )?
                .revision,
                conn.query_row(
                    "SELECT COUNT(*) FROM novel_writing_activity_events",
                    [],
                    |row| row.get::<_, i64>(0),
                )?,
            ))
        })
        .unwrap();
    let input = draft(&project, &chapter);
    let meta = save(&db, &input).unwrap();
    assert_eq!(
        meta.content_sha256,
        workspace::content_sha256(&input.content)
    );
    assert!(!serde_json::to_value(&meta)
        .unwrap()
        .as_object()
        .unwrap()
        .contains_key("content"));
    let current = workspace::novel_chapter_get_impl(&db, &chapter).unwrap();
    assert_eq!(current.content, before.content);
    assert_eq!(current.summary.updated_at, before.summary.updated_at);
    assert_eq!(current.summary.word_count, before.summary.word_count);
    db.with_read(|conn| {
        assert_eq!(
            crate::agent_access::domains::revision::read_revision_snapshot(
                conn,
                "novel.chapter",
                &chapter,
                &current.summary.updated_at
            )?
            .revision,
            baseline.0
        );
        assert_eq!(
            conn.query_row(
                "SELECT COUNT(*) FROM novel_writing_activity_events",
                [],
                |row| row.get::<_, i64>(0)
            )?,
            baseline.1
        );
        assert_eq!(
            conn.query_row(
                "SELECT COUNT(*) FROM novel_manuscript_revisions",
                [],
                |row| row.get::<_, i64>(0)
            )?,
            0
        );
        let restored = store::get_in_conn(conn, &project, &chapter, &input.id, 1)?;
        assert_eq!(restored.content, input.content);
        assert_eq!(
            (
                restored.meta.selection_start,
                restored.meta.selection_end,
                restored.meta.scroll_top
            ),
            (2, 7, 42.5)
        );
        Ok(())
    })
    .unwrap();
}

#[test]
fn sequence_replay_stale_clear_and_tombstones_never_overwrite_newer_drafts() {
    let db = Db::open_in_memory().unwrap();
    let (project, chapter) = seed(&db, "序号保护");
    let mut input = draft(&project, &chapter);
    let first = save(&db, &input).unwrap();
    assert_eq!(save(&db, &input).unwrap().updated_at, first.updated_at);
    input.content.push('新');
    assert!(matches!(save(&db, &input), Err(AppError::Conflict(_))));
    input.sequence = 2;
    save(&db, &input).unwrap();
    db.with_transaction(|conn| {
        assert!(matches!(
            store::clear_in_conn(conn, &project, &chapter, &input.id, 1),
            Err(AppError::Conflict(_))
        ));
        assert!(matches!(
            store::get_in_conn(conn, &project, &chapter, &input.id, 1),
            Err(AppError::Conflict(_))
        ));
        store::clear_in_conn(conn, &project, &chapter, &input.id, 2)?;
        store::clear_in_conn(conn, &project, &chapter, &input.id, 2)?;
        assert!(store::list_in_conn(conn, &project, &chapter)?.is_empty());
        assert_eq!(
            conn.query_row(
                "SELECT length(content) FROM novel_manuscript_recovery_drafts WHERE id=?1",
                [&input.id],
                |row| row.get::<_, i64>(0)
            )?,
            0
        );
        Ok(())
    })
    .unwrap();
    assert!(matches!(save(&db, &input), Err(AppError::Conflict(_))));
    input.sequence = 1;
    assert!(matches!(save(&db, &input), Err(AppError::Conflict(_))));
    input.sequence = 3;
    save(&db, &input).unwrap();
}

#[test]
fn project_chapter_scope_archiving_and_external_body_updates_are_respected() {
    let db = Db::open_in_memory().unwrap();
    let (project, chapter) = seed(&db, "归属门禁");
    let (other, _) = seed(&db, "另一项目");
    let input = draft(&project, &chapter);
    save(&db, &input).unwrap();
    db.with_read(|conn| {
        assert!(matches!(
            store::get_in_conn(conn, &other, &chapter, &input.id, 1),
            Err(AppError::NotFound(_))
        ));
        Ok(())
    })
    .unwrap();
    workspace::novel_chapter_save_content_impl(&db, &chapter, "CLI之后的新正文".into()).unwrap();
    let mut next = input;
    next.sequence = 2;
    save(&db, &next).unwrap(); // 保留旧基线草稿；不自动覆盖 CLI。
    assert_eq!(
        workspace::novel_chapter_get_impl(&db, &chapter)
            .unwrap()
            .content,
        "CLI之后的新正文"
    );
    db.with_transaction(|conn| {
        conn.execute(
            "UPDATE workspace_projects SET status='archived' WHERE id=?1",
            [&project],
        )?;
        assert_eq!(store::list_in_conn(conn, &project, &chapter)?.len(), 1);
        assert_eq!(
            store::get_in_conn(conn, &project, &chapter, &next.id, 2)?.content,
            next.content
        );
        assert!(matches!(
            store::clear_in_conn(conn, &project, &chapter, &next.id, 2),
            Err(AppError::Validation(_))
        ));
        Ok(())
    })
    .unwrap();
    assert!(matches!(save(&db, &next), Err(AppError::Validation(_))));
}

#[test]
fn validation_covers_unicode_bytes_offsets_hash_sequence_and_nonfinite_scroll() {
    let db = Db::open_in_memory().unwrap();
    let (project, chapter) = seed(&db, "输入边界");
    let mut input = draft(&project, &chapter);
    input.content = "🌊".repeat(workspace::MAX_CHAPTER_CONTENT_BYTES / 4 + 1);
    assert!(matches!(save(&db, &input), Err(AppError::Validation(_))));
    input.content = "\0".into();
    assert!(matches!(save(&db, &input), Err(AppError::Validation(_))));
    input.content = "🌊".into();
    input.selection_start = 0;
    input.selection_end = 3;
    assert!(matches!(save(&db, &input), Err(AppError::Validation(_))));
    input.selection_end = 2;
    input.scroll_top = f64::NAN;
    assert!(matches!(save(&db, &input), Err(AppError::Validation(_))));
    input.scroll_top = 0.0;
    input.base_sha256 = "bad".into();
    assert!(matches!(save(&db, &input), Err(AppError::Validation(_))));
    input.base_sha256 = "a".repeat(64);
    input.sequence = 0;
    assert!(matches!(save(&db, &input), Err(AppError::Validation(_))));
    input.sequence = 9_007_199_254_740_992;
    assert!(matches!(save(&db, &input), Err(AppError::Validation(_))));
    input.sequence = 1;
    save(&db, &input).unwrap();
}

#[test]
fn concurrent_editors_keep_distinct_content_and_clearing_one_preserves_the_other() {
    let db = Db::open_in_memory().unwrap();
    let (project, chapter) = seed(&db, "多编辑器");
    let first = draft(&project, &chapter);
    let mut second = draft(&project, &chapter);
    second.content.push('乙');
    save(&db, &first).unwrap();
    save(&db, &second).unwrap();
    db.with_transaction(|conn| {
        store::clear_in_conn(conn, &project, &chapter, &first.id, 1)?;
        let items = store::list_in_conn(conn, &project, &chapter)?;
        assert_eq!(items.len(), 1);
        assert_eq!(items[0].id, second.id);
        assert_eq!(
            store::get_in_conn(conn, &project, &chapter, &second.id, 1)?.content,
            second.content
        );
        Ok(())
    })
    .unwrap();
}

#[test]
fn project_and_chapter_deletion_cascade_recovery_rows_and_corrupt_body_is_not_returned() {
    let db = Db::open_in_memory().unwrap();
    let (project, chapter) = seed(&db, "级联清理");
    let input = draft(&project, &chapter);
    save(&db, &input).unwrap();
    db.with_transaction(|conn| {
        conn.execute(
            "UPDATE novel_manuscript_recovery_drafts SET content='损坏' WHERE id=?1",
            [&input.id],
        )?;
        assert!(matches!(
            store::get_in_conn(conn, &project, &chapter, &input.id, 1),
            Err(AppError::Validation(_))
        ));
        conn.execute("DELETE FROM novel_chapters WHERE id=?1", [&chapter])?;
        assert_eq!(
            conn.query_row(
                "SELECT COUNT(*) FROM novel_manuscript_recovery_drafts",
                [],
                |row| row.get::<_, i64>(0)
            )?,
            0
        );
        Ok(())
    })
    .unwrap();
    let next =
        workspace::novel_chapter_save_impl(&db, None, project.clone(), None, "第二章".into(), None)
            .unwrap();
    save(&db, &draft(&project, &next.id)).unwrap();
    db.with_transaction(|conn| {
        conn.execute("DELETE FROM workspace_projects WHERE id=?1", [&project])?;
        assert_eq!(
            conn.query_row(
                "SELECT COUNT(*) FROM novel_manuscript_recovery_drafts",
                [],
                |row| row.get::<_, i64>(0)
            )?,
            0
        );
        Ok(())
    })
    .unwrap();
}

#[test]
fn cleared_highwaters_are_reclaimed_only_after_the_editor_is_inactive() {
    let db = Db::open_in_memory().unwrap();
    let (project, chapter) = seed(&db, "水位回收");
    let input = draft(&project, &chapter);
    save(&db, &input).unwrap();
    db.with_transaction(|conn| {
        store::clear_in_conn(conn, &project, &chapter, &input.id, 1)?;
        store::prune_cleared_in_conn(conn, &[])?;
        assert_eq!(
            conn.query_row(
                "SELECT COUNT(*) FROM novel_manuscript_recovery_drafts",
                [],
                |row| row.get::<_, i64>(0)
            )?,
            1
        );
        store::prune_cleared_in_conn(conn, std::slice::from_ref(&input.id))?;
        assert_eq!(
            conn.query_row(
                "SELECT COUNT(*) FROM novel_manuscript_recovery_drafts",
                [],
                |row| row.get::<_, i64>(0)
            )?,
            0
        );
        Ok(())
    })
    .unwrap();
}

#[test]
fn sessions_handle_multimount_remount_old_releases_and_foreign_ownership() {
    let mut owners = sessions::Sessions::default();
    owners.register("one", "view1", "p", "c", "first").unwrap();
    owners.register("one", "view1", "p", "c", "second").unwrap();
    assert!(owners.active("first") && owners.active("second"));
    assert!(owners.register("two", "view2", "p", "c", "first").is_err());
    owners.release("one", "view1", "p", "c", "first");
    assert!(!owners.active("first") && owners.active("second"));
    owners.register("one", "view1", "p", "c", "first").unwrap();
    owners.register("one", "view3", "p", "c", "third").unwrap();
    assert!(!owners.active("first") && !owners.active("second"));
    owners.release("one", "view1", "p", "c", "third");
    assert!(owners.active("third"));
    assert!(owners.register("one", "view1", "p", "c", "first").is_err());
    owners.prune_windows(|_| false);
    assert!(owners.active_ids().is_empty());
}
