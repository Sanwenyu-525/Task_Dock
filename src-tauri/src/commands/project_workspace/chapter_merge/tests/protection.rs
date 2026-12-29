use super::*;

#[test]
fn protects_retired_rows_all_source_versions_participant_deletion_and_source_sync() {
    let (db, project, input) = fixture("目标", "来源旧稿");
    seed_provenance(&db, &project, &input);
    let old = manuscript::revision_create_impl(
        &db,
        &project,
        &input.source_chapter_id,
        manuscript::NovelManuscriptRevisionDraft {
            source: "manual".into(),
            note: "更早历史".into(),
        },
    )
    .unwrap();
    novel_chapter_save_content_impl(&db, &input.source_chapter_id, "来源新稿".into()).unwrap();
    apply(&db, &project, &input);
    let records = novel_chapter_merge_list_impl(&db, &project, &input.target_chapter_id).unwrap();
    for (sql, id) in [
        (
            "UPDATE novel_chapters SET title='覆盖' WHERE id=?1",
            input.source_chapter_id.as_str(),
        ),
        (
            "DELETE FROM novel_chapters WHERE id=?1",
            input.source_chapter_id.as_str(),
        ),
        (
            "DELETE FROM novel_chapters WHERE id=?1",
            input.target_chapter_id.as_str(),
        ),
        (
            "DELETE FROM novel_manuscript_revisions WHERE id=?1",
            old.id.as_str(),
        ),
        (
            "DELETE FROM novel_manuscript_revisions WHERE id=?1",
            records[0].target_before_revision_id.as_str(),
        ),
        (
            "UPDATE novel_chapter_source_provenance SET sync_enabled=1 WHERE id=?1",
            "ps",
        ),
        (
            "DELETE FROM novel_chapter_source_provenance WHERE id=?1",
            "pt",
        ),
    ] {
        assert!(
            db.with_transaction(|conn| {
                conn.execute(sql, [id])?;
                Ok(())
            })
            .is_err(),
            "{sql}"
        );
    }
    assert_eq!(
        manuscript::revision_get_impl(&db, &project, &old.id)
            .unwrap()
            .content,
        "来源旧稿"
    );
    assert_eq!(count(&db, "novel_chapter_merges"), 1);
}

#[test]
fn participant_volume_deletion_is_blocked_but_whole_project_deletion_cascades() {
    let (db, project, input) = fixture("目标", "来源");
    let volume = novel_volume_save_impl(&db, None, project.clone(), "保全卷".into(), None).unwrap();
    db.with_transaction(|conn| {
        conn.execute(
            "UPDATE novel_chapters SET volume_id=?1 WHERE id=?2",
            params![volume.id, input.source_chapter_id],
        )?;
        Ok(())
    })
    .unwrap();
    seed_provenance(&db, &project, &input);
    apply(&db, &project, &input);
    assert!(db
        .with_transaction(|conn| {
            conn.execute("DELETE FROM novel_volumes WHERE id=?1", [&volume.id])?;
            Ok(())
        })
        .is_err());
    db.with_transaction(|conn| {
        conn.execute("DELETE FROM workspace_projects WHERE id=?1", [&project])?;
        Ok(())
    })
    .unwrap();
    for table in [
        "novel_chapters",
        "novel_manuscript_revisions",
        "novel_chapter_merges",
        "novel_chapter_source_provenance",
    ] {
        assert_eq!(count(&db, table), 0, "{table}");
    }
}

#[test]
fn reverse_dependency_backup_clear_and_restore_preserve_ledger_and_guards() {
    let (db, project, input) = fixture("目标", "来源");
    seed_provenance(&db, &project, &input);
    apply(&db, &project, &input);
    let before = novel_chapter_merge_list_impl(&db, &project, &input.target_chapter_id).unwrap();
    db.with_transaction(|conn| {
        conn.execute_batch(
            "CREATE TEMP TABLE merge_backup AS SELECT * FROM novel_chapter_merges;
            CREATE TEMP TABLE revision_backup AS SELECT * FROM novel_manuscript_revisions;
            CREATE TEMP TABLE provenance_backup AS SELECT * FROM novel_chapter_source_provenance;
            DELETE FROM novel_chapter_merges;
            DELETE FROM novel_chapter_source_provenance;
            DELETE FROM novel_manuscript_revisions;
            INSERT INTO novel_manuscript_revisions SELECT * FROM revision_backup;
            INSERT INTO novel_chapter_source_provenance SELECT * FROM provenance_backup;
            INSERT INTO novel_chapter_merges SELECT * FROM merge_backup;",
        )?;
        let violations: bool = conn.prepare("PRAGMA foreign_key_check")?.exists([])?;
        assert!(!violations);
        Ok(())
    })
    .unwrap();
    assert_eq!(
        json!(before),
        json!(novel_chapter_merge_list_impl(&db, &project, &input.target_chapter_id).unwrap())
    );
    assert!(db
        .with_transaction(|conn| {
            conn.execute(
                "UPDATE novel_chapters SET content='覆盖' WHERE id=?1",
                [&input.source_chapter_id],
            )?;
            Ok(())
        })
        .is_err());
}

#[test]
fn merge_snapshot_preview_and_write_agree_without_blocking_unrelated_history() {
    let (db, project, input) = fixture("earlier target", "earlier source");
    let save = |chapter: &str| {
        manuscript::revision_create_impl(
            &db,
            &project,
            chapter,
            manuscript::NovelManuscriptRevisionDraft {
                source: "manual".into(),
                note: String::new(),
            },
        )
        .unwrap()
        .id
    };
    let old_source = save(&input.source_chapter_id);
    let unrelated = save(&input.target_chapter_id);
    novel_chapter_save_content_impl(&db, &input.target_chapter_id, "target".into()).unwrap();
    novel_chapter_save_content_impl(&db, &input.source_chapter_id, "source".into()).unwrap();
    apply(&db, &project, &input);
    let ledger = novel_chapter_merge_list_impl(&db, &project, &input.target_chapter_id).unwrap();
    let record = &ledger[0];
    // The merged result must still be protected when it is no longer the latest snapshot.
    novel_chapter_save_content_impl(&db, &input.target_chapter_id, "after merge".into()).unwrap();
    save(&input.target_chapter_id);
    let preview =
        |id: &str, action| manuscript::revision_read_impl(&db, &project, id, Some(action)).unwrap();
    for (id, retired) in [
        (&old_source, true),
        (&record.source_before_revision_id, true),
        (&record.target_before_revision_id, false),
        (&record.target_after_revision_id, false),
    ] {
        let deletion = preview(id, manuscript::ManuscriptAction::Delete);
        assert_eq!(deletion["impact"]["mergeHistoryProtected"], true);
        assert_eq!(deletion["impact"]["canDelete"], false);
        let err = manuscript::revision_delete_impl(&db, &project, id).unwrap_err();
        assert!(matches!(err, AppError::Validation(_)));
        let restore = preview(id, manuscript::ManuscriptAction::Restore);
        assert_eq!(restore["impact"]["retiredChapter"], retired);
        assert_eq!(restore["impact"]["canRestore"], !retired);
    }
    let allowed = preview(&unrelated, manuscript::ManuscriptAction::Delete);
    assert_eq!(allowed["impact"]["mergeHistoryProtected"], false);
    assert_eq!(allowed["impact"]["canDelete"], true);
    manuscript::revision_delete_impl(&db, &project, &unrelated).unwrap();
    assert_eq!(count(&db, "novel_chapter_merges"), 1);
}

#[test]
fn sequential_merges_reuse_immutable_matching_revisions_and_existing_sync_block() {
    let (db, project, input) = fixture("目标", "来源");
    seed_provenance(&db, &project, &input);
    let target_before = manuscript::revision_create_impl(
        &db,
        &project,
        &input.target_chapter_id,
        manuscript::NovelManuscriptRevisionDraft {
            source: "manual".into(),
            note: "现有稿".into(),
        },
    )
    .unwrap();
    apply(&db, &project, &input);
    let third =
        novel_chapter_save_impl(&db, None, project.clone(), None, "第三章".into(), None).unwrap();
    novel_chapter_save_content_impl(&db, &third.id, "第三原文".into()).unwrap();
    apply(
        &db,
        &project,
        &NovelChapterMergeInput {
            source_chapter_id: third.id,
            ..input.clone()
        },
    );
    let records = novel_chapter_merge_list_impl(&db, &project, &input.target_chapter_id).unwrap();
    assert_eq!(records.len(), 2);
    assert!(records
        .iter()
        .any(|r| r.target_before_revision_id == target_before.id));
    assert_eq!(count(&db, "novel_manuscript_revisions"), 5);
    assert_eq!(
        novel_chapter_get_impl(&db, &input.target_chapter_id)
            .unwrap()
            .content,
        "目标\n\n来源\n\n第三原文"
    );
}
