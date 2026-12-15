use super::*;

#[test]
fn frozen_merge_source_rejects_clear_and_preserves_its_recovery_content() {
    let db = Db::open_in_memory().unwrap();
    let (project, source) = seed(&db, "合章来源草稿");
    let target =
        workspace::novel_chapter_save_impl(&db, None, project.clone(), None, "目标章".into(), None)
            .unwrap()
            .id;
    workspace::novel_chapter_save_content_impl(&db, &target, "目标正式稿".into()).unwrap();
    let input = draft(&project, &source);
    save(&db, &input).unwrap();
    let merge = workspace::chapter_merge::NovelChapterMergeInput {
        target_chapter_id: target,
        source_chapter_id: source.clone(),
    };
    let preview =
        workspace::chapter_merge::novel_chapter_merge_preview_impl(&db, &project, merge.clone())
            .unwrap();
    workspace::chapter_merge::novel_chapter_merge_apply_impl(
        &db,
        &project,
        merge,
        &preview.preview_hash,
    )
    .unwrap();
    db.with_transaction(|conn| {
        assert!(matches!(
            store::clear_in_conn(conn, &project, &source, &input.id, 1),
            Err(AppError::NotFound(_))
        ));
        assert_eq!(
            store::get_in_conn(conn, &project, &source, &input.id, 1)?.content,
            input.content
        );
        assert_eq!(store::list_in_conn(conn, &project, &source)?.len(), 1);
        Ok(())
    })
    .unwrap();
}

#[test]
fn another_process_registry_cannot_reclaim_a_live_editor_sequence_watermark() {
    let db = Db::open_in_memory().unwrap();
    let (project, chapter) = seed(&db, "不同进程水位");
    let input = draft(&project, &chapter);
    save(&db, &input).unwrap();
    let mut writer = sessions::Sessions::default();
    writer
        .register("window", "writer-realm", &project, &chapter, &input.id)
        .unwrap();
    let other_process = sessions::Sessions::default();
    db.with_transaction(|conn| {
        store::clear_in_conn(conn, &project, &chapter, &input.id, 1)?;
        store::prune_cleared_in_conn(conn, &other_process.reclaimable_ids())?;
        assert_eq!(
            conn.query_row(
                "SELECT COUNT(*) FROM novel_manuscript_recovery_drafts WHERE id=?1",
                [&input.id],
                |row| row.get::<_, i64>(0)
            )?,
            1
        );
        assert!(matches!(
            store::write_in_conn(conn, &input),
            Err(AppError::Conflict(_))
        ));
        Ok(())
    })
    .unwrap();
    writer.release("window", "writer-realm", &project, &chapter, &input.id);
    db.with_transaction(|conn| store::prune_cleared_in_conn(conn, &writer.reclaimable_ids()))
        .unwrap();
    writer.reclaimed(&writer.reclaimable_ids());
    assert!(writer.reclaimable_ids().is_empty());
}

#[test]
fn retiring_a_realm_or_window_marks_only_its_known_editor_ids_for_reclamation() {
    let mut owners = sessions::Sessions::default();
    owners.register("one", "realm1", "p", "c", "first").unwrap();
    owners
        .register("two", "realm2", "p", "c", "second")
        .unwrap();
    owners.register("one", "realm3", "p", "c", "third").unwrap();
    assert_eq!(owners.reclaimable_ids(), vec!["first"]);
    owners.prune_windows(|label| label == "one");
    let mut released = owners.reclaimable_ids();
    released.sort();
    assert_eq!(released, vec!["first", "second"]);
    assert!(owners.active("third"));
    owners.release("one", "realm1", "p", "c", "third");
    assert!(owners.active("third"));
    assert!(!owners.reclaimable_ids().contains(&"third".to_string()));
}
