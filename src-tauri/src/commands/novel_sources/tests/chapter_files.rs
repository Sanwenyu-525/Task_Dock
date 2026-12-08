use super::*;
use crate::commands::project_workspace::{novel_chapter_get_impl, novel_volume_save_impl};

#[test]
fn merged_chapter_source_files_are_never_reimported_after_scan_or_root_replacement() {
    use crate::commands::project_workspace::chapter_merge::{
        novel_chapter_merge_apply_impl, novel_chapter_merge_preview_impl, NovelChapterMergeInput,
    };

    let db = memdb();
    let project = novel_project(&db);
    let volume = named_volume(&db, &project, "第一卷");
    let folder = TempDir::new();
    folder.write("01 起航.md", b"# Start\nOriginal");
    folder.write("02 远岸.md", b"# Port\nSource");
    let root = add_root(&db, &project, folder.path());
    run_scan(&db, &project, &root, "full");
    let plan = file_plan(&db, &project, &root, &volume);
    let imported = import::apply_import_impl(&db, &project, &plan.plan_id).unwrap();
    let target = &imported.chapters[0].chapter_id;
    let source = &imported.chapters[1].chapter_id;
    let input = NovelChapterMergeInput {
        source_chapter_id: source.clone(),
        target_chapter_id: target.clone(),
    };
    let proposal = novel_chapter_merge_preview_impl(&db, &project, input.clone()).unwrap();
    novel_chapter_merge_apply_impl(&db, &project, input, &proposal.preview_hash).unwrap();
    assert_eq!(novel_chapter_list_impl(&db, &project).unwrap().len(), 1);

    folder.write("02 远岸.md", b"# Port\nEdited outside the book");
    run_scan(&db, &project, &root, "incremental");
    let plan = file_plan(&db, &project, &root, &volume);
    assert_eq!(plan.summary.skip, 2);
    assert!(plan.items.iter().all(|item| item.reason.as_deref().unwrap_or_default().contains("合章")));
    let split = preview(&db, &project, plan.files.iter().map(|file| (file.file_id.as_str(), None)).collect());
    assert!(split.items.iter().all(|item| item.action == "skip"));
    assert!(!split.items.is_empty());

    fs::rename(folder.path().join("02 远岸.md"), folder.path().join("02 远岸改名.md")).unwrap();
    let scan = run_scan(&db, &project, &root, "incremental");
    assert_eq!(scan.status, "succeeded");
    assert_eq!(file_plan(&db, &project, &root, &volume).summary.skip, 2);

    // 备份只保留创作溯源，重设资料根需要重新建立本机文件身份。
    db.with_transaction(|conn| {
        conn.execute("DELETE FROM novel_source_root_settings WHERE id=?1", [&root])?;
        Ok(())
    }).unwrap();
    let restored_root = add_root(&db, &project, folder.path());
    assert_ne!(restored_root, root);
    run_scan(&db, &project, &restored_root, "full");
    let plan = file_plan(&db, &project, &restored_root, &volume);
    assert_eq!(plan.summary.skip, 2);
    let repeated = import::apply_import_impl(&db, &project, &plan.plan_id).unwrap();
    assert_eq!((repeated.created, repeated.updated, repeated.linked), (0, 0, 0));
    assert_eq!(novel_chapter_get_impl(&db, target).unwrap().content, "# Start\nOriginal\n\n# Port\nSource");
    assert_eq!(novel_chapter_get_impl(&db, source).unwrap().content, "# Port\nSource");
}

fn named_volume(db: &Db, project_id: &str, title: &str) -> String {
    novel_volume_save_impl(db, None, project_id.into(), title.into(), None)
        .unwrap()
        .id
}

fn file_plan(db: &Db, project_id: &str, root_id: &str, volume_id: &str) -> NovelImportPlan {
    let selections = files::list_files_impl(db, project_id, Some(root_id), None, None, None, None)
        .unwrap()
        .items
        .into_iter()
        .filter(|file| {
            matches!(
                file.parse_status.as_str(),
                "pending" | "parsed" | "duplicate"
            )
        })
        .rev()
        .map(|file| NovelImportSelection {
            file_id: file.id,
            section_keys: None,
        })
        .collect();
    import::preview_import_impl(
        db,
        project_id,
        NovelImportPreviewRequest {
            selections,
            target_volume_id: Some(volume_id.into()),
            mode: Some(super::super::chapter_files::MODE.into()),
        },
    )
    .unwrap()
}

#[test]
fn files_with_shared_document_heading_keep_full_text_and_numeric_order() {
    let db = memdb();
    let project = novel_project(&db);
    let volume = named_volume(&db, &project, "第一卷");
    let folder = TempDir::new();
    let titles = [
        "第一卷第2章 雨夜",
        "第一卷第十章 暗河",
        "第一卷第十一章 岩洞",
    ];
    let bodies = titles.map(|title| {
        format!("# 共用书名\r\n\r\n## 卷名\r\n### 章标题\r\n\r\n{title}独有正文🙂\r\n")
    });
    for (title, body) in titles.into_iter().zip(&bodies).rev() {
        folder.write(&format!("{title}.md"), body.as_bytes());
    }
    let root = add_root(&db, &project, folder.path());
    let scan = run_scan(&db, &project, &root, "full");
    assert_eq!(scan.files_duplicate, 0);
    let plan = file_plan(&db, &project, &root, &volume);
    assert_eq!(plan.summary.create, 3);
    assert_eq!(
        plan.items
            .iter()
            .map(|item| item.title.as_str())
            .collect::<Vec<_>>(),
        titles
    );
    let imported = import::apply_import_impl(&db, &project, &plan.plan_id).unwrap();
    assert_eq!(imported.created, 3);
    let chapters = novel_chapter_list_impl(&db, &project).unwrap();
    assert_eq!(
        chapters
            .iter()
            .map(|chapter| chapter.title.as_str())
            .collect::<Vec<_>>(),
        titles
    );
    for (chapter, body) in chapters.into_iter().zip(bodies) {
        assert_eq!(chapter.volume_id.as_deref(), Some(volume.as_str()));
        assert_eq!(
            novel_chapter_get_impl(&db, &chapter.id).unwrap().content,
            body
        );
    }
    assert_eq!(file_plan(&db, &project, &root, &volume).summary.skip, 3);
}

#[test]
fn same_names_in_other_volumes_and_source_roots_do_not_cross_link() {
    let db = memdb();
    let project = novel_project(&db);
    let first_volume = named_volume(&db, &project, "第一卷");
    let second_volume = named_volume(&db, &project, "第二卷");
    let first_dir = TempDir::new();
    let second_dir = TempDir::new();
    let name = "第一章.md";
    first_dir.write(name, b"one");
    second_dir.write(name, b"two");
    let first_root = add_root(&db, &project, first_dir.path());
    let second_root = add_root(&db, &project, second_dir.path());
    let mut chapter_ids = vec![];
    for (root, volume) in [(&first_root, &first_volume), (&second_root, &second_volume)] {
        run_scan(&db, &project, root, "full");
        let plan = file_plan(&db, &project, root, volume);
        let imported = import::apply_import_impl(&db, &project, &plan.plan_id).unwrap();
        assert_eq!(imported.created, 1);
        chapter_ids.push(imported.chapters[0].chapter_id.clone());
    }
    fs::rename(
        first_dir.path().join(name),
        first_dir.path().join("改名.md"),
    )
    .unwrap();
    run_scan(&db, &project, &first_root, "incremental");
    assert_eq!(
        file_plan(&db, &project, &first_root, &first_volume)
            .summary
            .skip,
        1
    );
    assert_eq!(
        file_plan(&db, &project, &second_root, &second_volume)
            .summary
            .skip,
        1
    );
    let paths = db
        .with_read(|conn| {
            let mut paths = Vec::new();
            for id in &chapter_ids {
                paths.push(conn.query_row(
                    "SELECT relative_path FROM novel_chapter_source_provenance WHERE chapter_id=?1",
                    [id],
                    |row| row.get::<_, String>(0),
                )?);
            }
            Ok(paths)
        })
        .unwrap();
    assert_eq!(paths, ["改名.md", name]);
}

#[test]
fn whole_file_conflict_can_replace_the_current_text_after_explicit_confirmation() {
    let db = memdb();
    let project = novel_project(&db);
    let volume = named_volume(&db, &project, "第一卷");
    let folder = TempDir::new();
    let name = "第1章.md";
    folder.write(name, b"# Book\n\noriginal\n");
    let root = add_root(&db, &project, folder.path());
    run_scan(&db, &project, &root, "full");
    let plan = file_plan(&db, &project, &root, &volume);
    let saved = import::apply_import_impl(&db, &project, &plan.plan_id).unwrap();
    let chapter_id = &saved.chapters[0].chapter_id;
    novel_chapter_save_content_impl(&db, chapter_id, "local edit".into()).unwrap();
    let source = "# Book\n\n## Volume\n\nupdated source\n";
    folder.write(name, source.as_bytes());
    run_scan(&db, &project, &root, "incremental");
    let plan = file_plan(&db, &project, &root, &volume);
    assert_eq!(plan.summary.conflict, 1);
    import::apply_import_impl(&db, &project, &plan.plan_id).unwrap();
    assert_eq!(
        novel_chapter_get_impl(&db, chapter_id).unwrap().content,
        "local edit"
    );
    let conflicts = conflict::list_conflicts_impl(&db, &project, Some("open"), None).unwrap();
    conflict::resolve_conflict_impl(&db, &project, &conflicts.items[0].id, "use_source").unwrap();
    assert_eq!(
        novel_chapter_get_impl(&db, chapter_id).unwrap().content,
        source
    );
}
