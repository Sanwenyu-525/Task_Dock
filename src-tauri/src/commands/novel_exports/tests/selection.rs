use super::*;

#[test]
fn reverse_selection_preserves_original_order_titles_empty_chapters_and_only_selected_versions() {
    let (_dir, db, project) = fixture();
    let first =
        novel_volume_save_impl(&db, None, project.clone(), "第一卷".into(), Some(10)).unwrap();
    let last = novel_volume_save_impl(&db, None, project.clone(), "末卷".into(), Some(20)).unwrap();
    let unfiled = chapter(&db, &project, None, "未分卷原章名", -100, "尾声");
    let empty = chapter(&db, &project, Some(&last.id), "原空章名", 0, "");
    let excluded = chapter(&db, &project, Some(&first.id), "排除章", 0, "不应进入交付");
    let body = "  选章正文\r\n\r\n\t🙂\n";
    let selected = chapter(&db, &project, Some(&first.id), "原章名", 10, body);
    let ids = vec![unfiled.clone(), empty.clone(), selected.clone()];
    let export = create_export_scoped_impl(&db, &project, &actor(), Some(&ids)).unwrap();
    assert_eq!(export.record.scope_kind, "selection");
    assert_eq!(export.record.chapter_count, 3);
    assert_eq!(
        export
            .chapters
            .iter()
            .map(|c| c.chapter_id.as_str())
            .collect::<Vec<_>>(),
        vec![selected.as_str(), empty.as_str(), unfiled.as_str()]
    );
    assert_eq!(fs::read_to_string(&export.record.file_path).unwrap(),
        format!("雪原纪\n\n第一卷\n\n原章名\n\n{body}\n\n末卷\n\n原空章名\n\n\n\n未分卷原章名\n\n尾声\n\n"));
    assert_eq!(count(&db, "novel_manuscript_revisions"), 3);
    db.with_read(|conn| {
        let snapshots: i64 = conn.query_row(
            "SELECT COUNT(*) FROM novel_manuscript_revisions WHERE chapter_id=?1",
            [&excluded],
            |r| r.get(0),
        )?;
        assert_eq!(snapshots, 0);
        Ok(())
    })
    .unwrap();
    let history = get_export_impl(&db, &project, &export.record.id).unwrap();
    assert_eq!(history.record.scope_kind, "selection");
    assert_eq!(history.chapters, export.chapters);
    assert_eq!(
        list_exports_impl(&db, &project, None, None).unwrap().items[0].scope_kind,
        "selection"
    );
}

#[test]
fn invalid_selection_is_rejected_without_files_records_or_versions() {
    let (dir, db, project) = fixture();
    let selected = chapter(&db, &project, None, "首章", 0, "正文");
    let foreign = workspace_project_save_impl(
        &db,
        None,
        "别的作品".into(),
        "novel".into(),
        None,
        None,
        None,
    )
    .unwrap()
    .id;
    let foreign_chapter = chapter(&db, &foreign, None, "别章", 0, "私有正文");
    for ids in [
        vec![],
        vec![selected.clone(), selected.clone()],
        vec![String::new()],
        vec!["missing".into()],
        vec![selected.clone(), foreign_chapter],
    ] {
        assert!(create_export_scoped_impl(&db, &project, &actor(), Some(&ids)).is_err());
    }
    let oversized = (0..1400).map(|i| format!("{i:0200}")).collect::<Vec<_>>();
    assert!(normalize_chapter_ids(Some(&oversized)).is_err());
    assert_eq!(count(&db, "novel_exports"), 0);
    assert_eq!(count(&db, "novel_export_chapters"), 0);
    assert_eq!(count(&db, "novel_manuscript_revisions"), 0);
    assert!(!dir.0.join("novel-exports").exists());
}

#[test]
fn local_selection_replay_is_set_based_and_rejects_different_scope_even_after_source_deletion() {
    let (_dir, db, project) = fixture();
    let first = chapter(&db, &project, None, "首章", 0, "原正文");
    let last = chapter(&db, &project, None, "末章", 10, "原末章");
    let original_ids = vec![last.clone(), first.clone()];
    let run = |ids: Option<&[String]>| {
        let mut files = ExportFileGuard::default();
        let result = db.with_transaction(|conn| {
            create_export_scoped_in_conn(
                conn,
                db.path().unwrap(),
                &project,
                &actor(),
                Some("selection-replay"),
                ids,
                &mut files,
            )
        });
        if result.is_ok() {
            files.commit();
        }
        result
    };
    let original = run(Some(&original_ids)).unwrap();
    novel_chapter_save_content_impl(&db, &first, "后来重写".into()).unwrap();
    db.with_transaction(|conn| {
        conn.execute("DELETE FROM novel_chapters WHERE id=?1", [&last])?;
        Ok(())
    })
    .unwrap();
    let reverse = vec![first.clone(), last.clone()];
    let replay = run(Some(&reverse)).unwrap();
    assert_eq!(original.record.id, replay.record.id);
    assert_eq!(original.chapters, replay.chapters);
    assert!(matches!(run(None), Err(AppError::Conflict(_))));
    assert!(matches!(run(Some(&[first])), Err(AppError::Conflict(_))));
    assert_eq!(count(&db, "novel_exports"), 1);
    assert!(fs::read_to_string(&replay.record.file_path)
        .unwrap()
        .contains("原正文"));
    assert_eq!(
        create_export_impl(&db, &project, &actor())
            .unwrap()
            .record
            .scope_kind,
        "book"
    );
}

#[test]
fn explicit_selection_of_every_chapter_is_still_selection_and_obeys_write_permissions() {
    let (_dir, db, project) = fixture();
    let ids = vec![chapter(&db, &project, None, "首章", 0, "")];
    let export = create_export_scoped_impl(&db, &project, &actor(), Some(&ids)).unwrap();
    assert_eq!(export.record.scope_kind, "selection");
    let mut readonly = actor();
    readonly.read_only = true;
    assert!(create_export_scoped_impl(&db, &project, &readonly, Some(&ids)).is_err());
    workspace_project_set_status_impl(&db, &project, "archived".into()).unwrap();
    assert!(create_export_scoped_impl(&db, &project, &actor(), Some(&ids)).is_err());
    assert_eq!(count(&db, "novel_exports"), 1);
}

#[test]
fn selection_does_not_materialize_unselected_body() {
    let (_dir, db, project) = fixture();
    let ids = vec![chapter(&db, &project, None, "交付章", 0, "交付正文")];
    let excluded = chapter(&db, &project, None, "排除章", 10, "原正文");
    db.with_transaction(|conn| {
        // 非 UTF-8 正文若被先整书读入 String 会失败，选章应完全不读这一列。
        conn.execute(
            "UPDATE novel_chapters SET content=X'FF' WHERE id=?1",
            [&excluded],
        )?;
        Ok(())
    })
    .unwrap();
    let export = create_export_scoped_impl(&db, &project, &actor(), Some(&ids)).unwrap();
    assert_eq!(export.record.chapter_count, 1);
    assert_eq!(count(&db, "novel_manuscript_revisions"), 1);
    assert!(create_export_impl(&db, &project, &actor()).is_err());
    assert_eq!(count(&db, "novel_exports"), 1);
}

#[test]
fn book_request_cannot_be_reused_as_selection_of_all_chapters() {
    let (_dir, db, project) = fixture();
    let ids = vec![chapter(&db, &project, None, "首章", 0, "正文")];
    for selection in [None, Some(ids.as_slice())] {
        let mut files = ExportFileGuard::default();
        let result = db.with_transaction(|conn| {
            create_export_scoped_in_conn(
                conn,
                db.path().unwrap(),
                &project,
                &actor(),
                Some("book-request"),
                selection,
                &mut files,
            )
        });
        if selection.is_none() {
            assert_eq!(result.unwrap().record.scope_kind, "book");
            files.commit();
        } else {
            assert!(matches!(result, Err(AppError::Conflict(_))));
        }
    }
    assert_eq!(count(&db, "novel_exports"), 1);
}
