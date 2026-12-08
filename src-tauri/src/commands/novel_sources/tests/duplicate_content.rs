use super::*;
use crate::commands::project_workspace::{
    novel_chapter_get_impl, novel_chapter_save_impl, novel_volume_save_impl,
};

const MODES: [&str; 2] = ["new_chapters", "chapter_files"];

pub(super) fn request(db: &Db, project: &str, root: &str, mode: &str) -> NovelImportPreviewRequest {
    NovelImportPreviewRequest {
        selections: files::list_files_impl(db, project, Some(root), None, None, None, None)
            .unwrap()
            .items
            .into_iter()
            .rev()
            .map(|file| NovelImportSelection {
                file_id: file.id,
                section_keys: None,
            })
            .collect(),
        target_volume_id: None,
        mode: Some(mode.into()),
    }
}

pub(super) fn plan(db: &Db, project: &str, root: &str, mode: &str) -> NovelImportPlan {
    import::preview_import_impl(db, project, request(db, project, root, mode)).unwrap()
}

pub(super) fn provenance(db: &Db, chapter: &str) -> String {
    db.with_read(|conn| {
        let mut stmt = conn.prepare(
            "SELECT json_array(id,source_file_id,section_key,last_imported_source_hash,
                    last_synced_chapter_hash,sync_enabled,sync_block_reason)
             FROM novel_chapter_source_provenance WHERE chapter_id=?1 ORDER BY id",
        )?;
        let rows = stmt.query_map([chapter], |row| row.get::<_, String>(0))?;
        Ok(format!("{:?}", rows.collect::<Result<Vec<_>, _>>()?))
    })
    .unwrap()
}

#[test]
fn cross_root_renamed_duplicates_preserve_current_text_and_imported_original() {
    for mode in MODES {
        for edit_local in [false, true] {
            let db = memdb();
            let project = novel_project(&db);
            let dirs = [TempDir::new(), TempDir::new()];
            let text = "# 原文章名\n\n同一份完整原文。\n";
            let mut roots = vec![];
            for (index, dir) in dirs.iter().enumerate() {
                dir.write(&format!("第{}章.md", index + 1), text.as_bytes());
                let root = add_root(&db, &project, dir.path());
                run_scan(&db, &project, &root, "full");
                roots.push(root);
            }
            let first = plan(&db, &project, &roots[0], mode);
            let result = import::apply_import_impl(&db, &project, &first.plan_id).unwrap();
            let chapter = &result.chapters[0].chapter_id;
            novel_chapter_save_impl(
                &db,
                Some(chapter.clone()),
                project.clone(),
                None,
                "作者已改名".into(),
                None,
            )
            .unwrap();
            if edit_local {
                novel_chapter_save_content_impl(&db, chapter, "作者已经修订的正式稿".into())
                    .unwrap();
            }
            // 模拟 v116 之前的正文：哈希按既有契约惰性计算，不写回或漏判。
            db.with_transaction(|conn| {
                conn.execute(
                    "UPDATE novel_chapters SET content_sha256=NULL WHERE id=?1",
                    [chapter],
                )?;
                Ok(())
            })
            .unwrap();
            let before = novel_chapter_get_impl(&db, chapter).unwrap();
            let source_before = provenance(&db, chapter);
            let mut next = request(&db, &project, &roots[1], mode);
            next.target_volume_id = Some(
                novel_volume_save_impl(&db, None, project.clone(), "另一卷".into(), None)
                    .unwrap()
                    .id,
            );
            let duplicate = import::preview_import_impl(&db, &project, next).unwrap();
            assert_eq!(duplicate.summary.skip, 1);
            let item = &duplicate.items[0];
            assert_eq!(item.match_kind, "duplicate_content");
            assert_eq!(item.chapter_id.as_ref(), Some(chapter));
            assert_eq!(item.chapter_title.as_deref(), Some("作者已改名"));
            assert!(item.reason.as_deref().unwrap().contains(if edit_local {
                "已导入原稿"
            } else {
                "当前正文"
            }));
            let result = import::apply_import_impl(&db, &project, &duplicate.plan_id).unwrap();
            assert_eq!(
                (
                    result.created,
                    result.updated,
                    result.linked,
                    result.skipped
                ),
                (0, 0, 0, 1)
            );
            let after = novel_chapter_get_impl(&db, chapter).unwrap();
            assert_eq!(before.content, after.content);
            assert_eq!(before.summary.updated_at, after.summary.updated_at);
            assert_eq!(before.summary.content_sha256, after.summary.content_sha256);
            assert_eq!(source_before, provenance(&db, chapter));
            assert_eq!(novel_chapter_list_impl(&db, &project).unwrap().len(), 1);
        }
    }
}

#[test]
fn batch_keeps_first_original_in_numeric_order_and_skips_three_copies() {
    for mode in MODES {
        let db = memdb();
        let project = novel_project(&db);
        let dir = TempDir::new();
        for (name, text) in [
            ("第10章.md", "# 稿件甲\n\n完整原稿甲。\n"),
            ("第2章.md", "# 稿件甲\n\n完整原稿甲。\n"),
            ("第11章.md", "# 稿件甲\n\n完整原稿甲。\n"),
            ("第3章.md", "# 稿件乙\n\n完整原稿乙。\n"),
            ("第12章.md", "# 稿件乙\n\n完整原稿乙。\n"),
        ] {
            dir.write(name, text.as_bytes());
        }
        let root = add_root(&db, &project, dir.path());
        run_scan(&db, &project, &root, "full");
        let preview = plan(&db, &project, &root, mode);
        assert_eq!((preview.summary.create, preview.summary.skip), (2, 3));
        assert_eq!(
            preview
                .items
                .iter()
                .filter(|item| item.match_kind == "duplicate_source_content")
                .count(),
            3
        );
        for item in preview.items.iter().filter(|item| item.action == "skip") {
            assert!(item.chapter_id.is_none());
            assert!(item.chapter_title.is_some());
            assert!(item.reason.as_deref().unwrap().contains("本批次"));
        }
        if mode == "chapter_files" {
            assert_eq!(
                preview
                    .items
                    .iter()
                    .filter(|item| item.action == "create")
                    .map(|item| item.title.as_str())
                    .collect::<Vec<_>>(),
                ["第2章", "第3章"]
            );
        }
        let result = import::apply_import_impl(&db, &project, &preview.plan_id).unwrap();
        assert_eq!((result.created, result.skipped), (2, 3));
        assert_eq!(novel_chapter_list_impl(&db, &project).unwrap().len(), 2);
        assert_eq!(plan(&db, &project, &root, mode).summary.skip, 5);
    }
}

#[test]
fn duplicate_copy_before_original_does_not_claim_the_originals_update() {
    for mode in MODES {
        let db = memdb();
        let project = novel_project(&db);
        let dirs = [TempDir::new(), TempDir::new()];
        let original = "# 原标题\n\n最初原文。\n";
        let mut roots = vec![];
        for (index, dir) in dirs.iter().enumerate() {
            dir.write(&format!("第{}章.md", 1 - index), original.as_bytes());
            let root = add_root(&db, &project, dir.path());
            run_scan(&db, &project, &root, "full");
            roots.push(root);
        }
        let first = plan(&db, &project, &roots[0], mode);
        let imported = import::apply_import_impl(&db, &project, &first.plan_id).unwrap();
        let chapter = &imported.chapters[0].chapter_id;
        novel_chapter_save_impl(
            &db,
            Some(chapter.clone()),
            project.clone(),
            None,
            "正式章节已改名".into(),
            None,
        )
        .unwrap();
        dirs[0].write("第1章.md", "# 原标题\n\n原来源的新正文。\n".as_bytes());
        run_scan(&db, &project, &roots[0], "full");
        let mut combined = request(&db, &project, &roots[1], mode);
        combined
            .selections
            .extend(request(&db, &project, &roots[0], mode).selections);
        let preview = import::preview_import_impl(&db, &project, combined).unwrap();
        assert_eq!(
            (
                preview.summary.update,
                preview.summary.skip,
                preview.summary.create
            ),
            (1, 1, 0)
        );
        import::apply_import_impl(&db, &project, &preview.plan_id).unwrap();
        assert!(novel_chapter_get_impl(&db, chapter)
            .unwrap()
            .content
            .contains("原来源的新正文"));
    }
}

#[test]
fn stale_parallel_previews_cannot_create_identical_chapters_in_ipc_or_cli() {
    for mode in MODES {
        for cli in [false, true] {
            let db = memdb();
            let project = novel_project(&db);
            let dirs = [TempDir::new(), TempDir::new()];
            let mut requests = vec![];
            for (index, dir) in dirs.iter().enumerate() {
                dir.write(
                    &format!("第{}章.md", index + 1),
                    "# 并发原稿\n\n唯一正文。\n".as_bytes(),
                );
                let root = add_root(&db, &project, dir.path());
                run_scan(&db, &project, &root, "full");
                requests.push(request(&db, &project, &root, mode));
            }
            if cli {
                let plans: Vec<_> = requests
                    .iter()
                    .map(|request| {
                        import::preview_cli_import_impl(&db, &project, request.clone()).unwrap()
                    })
                    .collect();
                let prepared: Vec<_> = requests
                    .into_iter()
                    .zip(plans)
                    .map(|(request, plan)| {
                        import::prepare_checked_cli_import(
                            &db,
                            &project,
                            request,
                            &plan.plan_id,
                            &plan.plan_hash,
                        )
                        .unwrap()
                    })
                    .collect();
                db.with_transaction(|conn| prepared[0].apply_in_conn(conn, &project))
                    .unwrap();
                assert!(matches!(
                    db.with_transaction(|conn| prepared[1].apply_in_conn(conn, &project)),
                    Err(crate::error::AppError::Conflict(_))
                ));
            } else {
                let plans: Vec<_> = requests
                    .into_iter()
                    .map(|request| import::preview_import_impl(&db, &project, request).unwrap())
                    .collect();
                import::apply_import_impl(&db, &project, &plans[0].plan_id).unwrap();
                assert!(matches!(
                    import::apply_import_impl(&db, &project, &plans[1].plan_id),
                    Err(crate::error::AppError::Conflict(_))
                ));
            }
            assert_eq!(novel_chapter_list_impl(&db, &project).unwrap().len(), 1);
        }
    }
}

#[test]
fn same_title_same_text_without_a_source_keeps_safe_first_link() {
    for mode in MODES {
        let db = memdb();
        let project = novel_project(&db);
        let dir = TempDir::new();
        let text = "# 已有章节\n\n手写稿与原件相同。\n";
        dir.write("已有章节.md", text.as_bytes());
        let root = add_root(&db, &project, dir.path());
        run_scan(&db, &project, &root, "full");
        let initial = plan(&db, &project, &root, mode);
        let chapter = novel_chapter_save_impl(
            &db,
            None,
            project.clone(),
            None,
            initial.items[0].title.clone(),
            None,
        )
        .unwrap()
        .id;
        novel_chapter_save_content_impl(&db, &chapter, text.into()).unwrap();
        db.with_transaction(|conn| {
            conn.execute(
                "UPDATE novel_chapters SET content_sha256=NULL WHERE id=?1",
                [&chapter],
            )?;
            Ok(())
        })
        .unwrap();
        let linked = plan(&db, &project, &root, mode);
        assert_eq!(linked.summary.link, 1);
        assert_eq!(linked.items[0].match_kind, "existing_same");
        let result = import::apply_import_impl(&db, &project, &linked.plan_id).unwrap();
        assert_eq!((result.created, result.linked), (0, 1));
        assert_eq!(result.chapters[0].chapter_id, chapter);
    }
}

#[test]
fn empty_whole_files_are_not_deduplicated_by_content() {
    let db = memdb();
    let project = novel_project(&db);
    let dir = TempDir::new();
    dir.write("第一章.md", b"");
    dir.write("第二章.md", b"");
    let root = add_root(&db, &project, dir.path());
    run_scan(&db, &project, &root, "full");
    let preview = plan(&db, &project, &root, "chapter_files");
    assert_eq!(preview.summary.create, 2);
    import::apply_import_impl(&db, &project, &preview.plan_id).unwrap();
    assert_eq!(novel_chapter_list_impl(&db, &project).unwrap().len(), 2);
}

#[test]
fn renamed_copies_cannot_revive_frozen_merge_sources() {
    use crate::commands::project_workspace::chapter_merge::{
        novel_chapter_merge_apply_impl, novel_chapter_merge_preview_impl, NovelChapterMergeInput,
    };
    let db = memdb();
    let project = novel_project(&db);
    let original = TempDir::new();
    let first = "# 原稿甲\n\n完整甲。\n";
    let second = "# 原稿乙\n\n完整乙。\n";
    original.write("第1章.md", first.as_bytes());
    original.write("第2章.md", second.as_bytes());
    let root = add_root(&db, &project, original.path());
    run_scan(&db, &project, &root, "full");
    let preview = plan(&db, &project, &root, "chapter_files");
    let imported = import::apply_import_impl(&db, &project, &preview.plan_id).unwrap();
    let target = &imported.chapters[0].chapter_id;
    let source = &imported.chapters[1].chapter_id;
    let input = NovelChapterMergeInput {
        source_chapter_id: source.clone(),
        target_chapter_id: target.clone(),
    };
    let preview = novel_chapter_merge_preview_impl(&db, &project, input.clone()).unwrap();
    novel_chapter_merge_apply_impl(&db, &project, input, &preview.preview_hash).unwrap();
    let target_before = novel_chapter_get_impl(&db, target).unwrap();
    let source_before = novel_chapter_get_impl(&db, source).unwrap();
    let sources_before = [provenance(&db, target), provenance(&db, source)];
    let copies = TempDir::new();
    copies.write("第3章.md", first.as_bytes());
    copies.write("第4章.md", second.as_bytes());
    let copy_root = add_root(&db, &project, copies.path());
    run_scan(&db, &project, &copy_root, "full");
    for mode in MODES {
        let duplicate = plan(&db, &project, &copy_root, mode);
        assert_eq!(duplicate.summary.skip, 2);
        assert!(duplicate
            .items
            .iter()
            .all(|item| item.match_kind == "duplicate_content"));
        assert!(duplicate.items.iter().all(|item| item
            .reason
            .as_deref()
            .unwrap()
            .contains("合章冻结原稿")));
        import::apply_import_impl(&db, &project, &duplicate.plan_id).unwrap();
    }
    assert_eq!(novel_chapter_list_impl(&db, &project).unwrap().len(), 1);
    assert_eq!(
        novel_chapter_get_impl(&db, target).unwrap().content,
        target_before.content
    );
    assert_eq!(
        novel_chapter_get_impl(&db, source).unwrap().content,
        source_before.content
    );
    assert_eq!(
        [provenance(&db, target), provenance(&db, source)],
        sources_before
    );
}
