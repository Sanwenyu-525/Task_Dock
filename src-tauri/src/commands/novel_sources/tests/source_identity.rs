use super::*;
use crate::commands::project_workspace::novel_chapter_get_impl;

fn scanned_file(db: &Arc<Db>, project: &str, root: &str) -> String {
    run_scan(db, project, root, "full");
    files::list_files_impl(db, project, Some(root), None, None, None, None)
        .unwrap()
        .items[0]
        .id
        .clone()
}

fn source_file(db: &Db, chapter: &str) -> Option<String> {
    db.with_read(|conn| {
        Ok(conn.query_row(
            "SELECT source_file_id FROM novel_chapter_source_provenance WHERE chapter_id=?1",
            [chapter],
            |row| row.get(0),
        )?)
    })
    .unwrap()
}

#[test]
fn split_import_does_not_update_a_different_roots_same_path_and_heading() {
    let db = memdb();
    let project = novel_project(&db);
    let first_dir = TempDir::new();
    let second_dir = TempDir::new();
    let first_text = "# 第一章\n\nA 独有正文。\n";
    first_dir.write("book.md", first_text.as_bytes());
    second_dir.write("book.md", "# 第一章\n\nB 独有正文。\n".as_bytes());
    let first_root = add_root(&db, &project, first_dir.path());
    let second_root = add_root(&db, &project, second_dir.path());
    let first_file = scanned_file(&db, &project, &first_root);
    let second_file = scanned_file(&db, &project, &second_root);
    let plan = preview(&db, &project, vec![(&first_file, None)]);
    let imported = import::apply_import_impl(&db, &project, &plan.plan_id).unwrap();
    let chapter_id = &imported.chapters[0].chapter_id;
    let before = novel_chapter_get_impl(&db, chapter_id).unwrap();

    let plan = preview(&db, &project, vec![(&second_file, None)]);
    assert_eq!(plan.summary.update, 0, "相对路径和标题不能证明来源身份相同");
    assert_eq!(plan.summary.skip, 1);
    assert_eq!(plan.items[0].match_kind, "existing_diff");
    let result = import::apply_import_impl(&db, &project, &plan.plan_id).unwrap();
    assert_eq!(
        result.updated + result.created + result.linked + result.conflicts,
        0
    );
    let after = novel_chapter_get_impl(&db, chapter_id).unwrap();
    assert_eq!(after.content, before.content);
    assert_eq!(after.summary.updated_at, before.summary.updated_at);
    assert_eq!(after.summary.content_sha256, before.summary.content_sha256);
    assert_eq!(
        source_file(&db, chapter_id).as_deref(),
        Some(first_file.as_str())
    );

    first_dir.write(
        "book.md",
        "# 第一章\n\nA 自己更新后的更长正文。\n".as_bytes(),
    );
    run_scan(&db, &project, &first_root, "full");
    let own_plan = preview(&db, &project, vec![(&first_file, None)]);
    assert_eq!(own_plan.summary.update, 1, "原来源仍能安全同步自己的章节");
    import::apply_import_impl(&db, &project, &own_plan.plan_id).unwrap();
    assert!(novel_chapter_get_impl(&db, chapter_id)
        .unwrap()
        .content
        .contains("A 自己更新"));
}

#[test]
fn split_import_identical_text_cannot_replace_another_live_sources_authority() {
    let db = memdb();
    let project = novel_project(&db);
    let first_dir = TempDir::new();
    let second_dir = TempDir::new();
    let text = "# 第一章\n\n两个目录当前恰好相同的正文。\n";
    first_dir.write("book.md", text.as_bytes());
    second_dir.write("book.md", text.as_bytes());
    let first_root = add_root(&db, &project, first_dir.path());
    let second_root = add_root(&db, &project, second_dir.path());
    let first_file = scanned_file(&db, &project, &first_root);
    let second_file = scanned_file(&db, &project, &second_root);
    let plan = preview(&db, &project, vec![(&first_file, None)]);
    let imported = import::apply_import_impl(&db, &project, &plan.plan_id).unwrap();
    let chapter = &imported.chapters[0].chapter_id;
    let before = novel_chapter_get_impl(&db, chapter).unwrap();

    let plan = preview(&db, &project, vec![(&second_file, None)]);
    assert_eq!(
        plan.summary.link + plan.summary.update + plan.summary.create,
        0
    );
    assert_eq!(plan.summary.skip, 1);
    import::apply_import_impl(&db, &project, &plan.plan_id).unwrap();
    assert_eq!(
        source_file(&db, chapter).as_deref(),
        Some(first_file.as_str())
    );

    second_dir.write("book.md", "# 第一章\n\nB 后续改稿不能更新 A。\n".as_bytes());
    run_scan(&db, &project, &second_root, "full");
    let plan = preview(&db, &project, vec![(&second_file, None)]);
    assert_eq!(plan.summary.skip, 1);
    assert_eq!(plan.summary.update + plan.summary.link, 0);
    import::apply_import_impl(&db, &project, &plan.plan_id).unwrap();
    let after = novel_chapter_get_impl(&db, chapter).unwrap();
    assert_eq!(after.content, before.content);
    assert_eq!(after.summary.updated_at, before.summary.updated_at);
    assert_eq!(
        source_file(&db, chapter).as_deref(),
        Some(first_file.as_str())
    );
}

#[test]
fn split_import_keeps_both_sources_when_relative_paths_and_section_keys_collide() {
    let db = memdb();
    let project = novel_project(&db);
    let first_dir = TempDir::new();
    let second_dir = TempDir::new();
    first_dir.write("book.md", "# 第一章\n\nA 正文。\n".as_bytes());
    second_dir.write("book.md", "# 第一章\n\nB 正文。\n".as_bytes());
    let first_root = add_root(&db, &project, first_dir.path());
    let second_root = add_root(&db, &project, second_dir.path());
    let first_file = scanned_file(&db, &project, &first_root);
    let second_file = scanned_file(&db, &project, &second_root);
    let plan = preview(&db, &project, vec![(&first_file, None)]);
    let first = import::apply_import_impl(&db, &project, &plan.plan_id).unwrap();
    let first_chapter = &first.chapters[0].chapter_id;
    db.with_transaction(|conn| {
        conn.execute(
            "UPDATE novel_chapters SET title='A 章改名' WHERE id=?1",
            [first_chapter],
        )?;
        Ok(())
    })
    .unwrap();
    let plan = preview(&db, &project, vec![(&second_file, None)]);
    assert_eq!(plan.summary.create, 1);
    let second = import::apply_import_impl(&db, &project, &plan.plan_id).unwrap();
    let second_chapter = &second.chapters[0].chapter_id;
    assert_ne!(first_chapter, second_chapter);

    for (dir, root, file, chapter, text) in [
        (
            &first_dir,
            &first_root,
            &first_file,
            first_chapter,
            "# 第一章\n\nA 更新正文。\n",
        ),
        (
            &second_dir,
            &second_root,
            &second_file,
            second_chapter,
            "# 第一章\n\nB 更新正文。\n",
        ),
    ] {
        dir.write("book.md", text.as_bytes());
        run_scan(&db, &project, root, "full");
        let plan = preview(&db, &project, vec![(file, None)]);
        assert_eq!(plan.summary.update, 1);
        assert_eq!(plan.items[0].chapter_id.as_deref(), Some(chapter.as_str()));
        import::apply_import_impl(&db, &project, &plan.plan_id).unwrap();
        assert_eq!(novel_chapter_get_impl(&db, chapter).unwrap().content, text);
        assert_eq!(source_file(&db, chapter).as_deref(), Some(file.as_str()));
    }

    novel_chapter_save_content_impl(&db, second_chapter, "B 本地修改".into()).unwrap();
    second_dir.write("book.md", "# 第一章\n\nB 来源再次更新。\n".as_bytes());
    run_scan(&db, &project, &second_root, "full");
    let plan = preview(&db, &project, vec![(&second_file, None)]);
    assert_eq!(plan.summary.conflict, 1);
    import::apply_import_impl(&db, &project, &plan.plan_id).unwrap();
    let conflict_chapter: String = db
        .with_read(|conn| {
            Ok(conn.query_row(
                "SELECT p.chapter_id FROM novel_import_conflicts c
             JOIN novel_chapter_source_provenance p ON p.id=c.provenance_id
             WHERE c.project_id=?1 AND c.source_file_id=?2",
                params![project, second_file],
                |row| row.get(0),
            )?)
        })
        .unwrap();
    assert_eq!(&conflict_chapter, second_chapter);
    assert_eq!(
        novel_chapter_get_impl(&db, second_chapter).unwrap().content,
        "B 本地修改"
    );
}

#[test]
fn split_import_relinks_restored_stale_or_null_identity_only_with_matching_content() {
    for clear_identity in [false, true] {
        let db = memdb();
        let project = novel_project(&db);
        let dir = TempDir::new();
        let text = "# 第一章\n\n恢复前正文。\n";
        dir.write("book.md", text.as_bytes());
        let root = add_root(&db, &project, dir.path());
        let old_file = scanned_file(&db, &project, &root);
        let plan = preview(&db, &project, vec![(&old_file, None)]);
        let result = import::apply_import_impl(&db, &project, &plan.plan_id).unwrap();
        let chapter = &result.chapters[0].chapter_id;
        db.with_transaction(|conn| {
            conn.execute(
                "UPDATE novel_chapters SET title='作者改过的章节名' WHERE id=?1",
                [chapter],
            )?;
            Ok(())
        })
        .unwrap();
        let before = novel_chapter_get_impl(&db, chapter).unwrap();
        root::delete_root_impl(&db, &project, &root).unwrap();
        if clear_identity {
            db.with_transaction(|conn| {
                conn.execute("UPDATE novel_chapter_source_provenance SET source_file_id=NULL WHERE chapter_id=?1", [chapter])?;
                Ok(())
            }).unwrap();
        }
        let root = add_root(&db, &project, dir.path());
        let file = scanned_file(&db, &project, &root);
        assert_ne!(old_file, file);
        let plan = preview(&db, &project, vec![(&file, None)]);
        assert_eq!(plan.summary.link, 1);
        assert_eq!(plan.summary.update + plan.summary.create, 0);
        let result = import::apply_import_impl(&db, &project, &plan.plan_id).unwrap();
        assert_eq!(result.linked, 1);
        let after = novel_chapter_get_impl(&db, chapter).unwrap();
        assert_eq!(after.content, before.content);
        assert_eq!(after.summary.title, before.summary.title);
        assert_eq!(after.summary.updated_at, before.summary.updated_at);
        assert_eq!(source_file(&db, chapter).as_deref(), Some(file.as_str()));

        dir.write(
            "book.md",
            "# 第一章\n\n重新关联后来源的更新正文。\n".as_bytes(),
        );
        run_scan(&db, &project, &root, "full");
        assert_eq!(
            preview(&db, &project, vec![(&file, None)]).summary.update,
            1
        );
    }
}

#[test]
fn split_import_does_not_guess_between_multiple_stale_source_identities() {
    let db = memdb();
    let project = novel_project(&db);
    let dirs = [TempDir::new(), TempDir::new(), TempDir::new()];
    let mut roots = Vec::new();
    let mut chapters = Vec::new();
    for (index, dir) in dirs[..2].iter().enumerate() {
        dir.write(
            "book.md",
            format!("# 第一章\n\n原稿 {index}。\n").as_bytes(),
        );
        let root = add_root(&db, &project, dir.path());
        let file = scanned_file(&db, &project, &root);
        let plan = preview(&db, &project, vec![(&file, None)]);
        let imported = import::apply_import_impl(&db, &project, &plan.plan_id).unwrap();
        let chapter = imported.chapters[0].chapter_id.clone();
        db.with_transaction(|conn| {
            conn.execute(
                "UPDATE novel_chapters SET title=?2 WHERE id=?1",
                params![chapter, format!("已改名 {index}")],
            )?;
            Ok(())
        })
        .unwrap();
        roots.push(root);
        chapters.push(chapter);
    }
    for root in roots {
        root::delete_root_impl(&db, &project, &root).unwrap();
    }
    dirs[2].write("book.md", "# 第一章\n\n原稿 0。\n".as_bytes());
    let root = add_root(&db, &project, dirs[2].path());
    let file = scanned_file(&db, &project, &root);
    let plan = preview(&db, &project, vec![(&file, None)]);
    assert_eq!(plan.summary.skip, 1);
    assert_eq!(
        plan.summary.link + plan.summary.create + plan.summary.update,
        0
    );
    import::apply_import_impl(&db, &project, &plan.plan_id).unwrap();
    assert_eq!(novel_chapter_list_impl(&db, &project).unwrap().len(), 2);
    for chapter in chapters {
        assert_ne!(source_file(&db, &chapter).as_deref(), Some(file.as_str()));
    }
}

#[test]
fn split_import_old_relink_preview_cannot_replace_a_newly_bound_source() {
    let db = memdb();
    let project = novel_project(&db);
    let old_dir = TempDir::new();
    let first_dir = TempDir::new();
    let second_dir = TempDir::new();
    let text = "# 第一章\n\n恢复后等待重新关联的正文。\n";
    for dir in [&old_dir, &first_dir, &second_dir] {
        dir.write("book.md", text.as_bytes());
    }
    let old_root = add_root(&db, &project, old_dir.path());
    let old_file = scanned_file(&db, &project, &old_root);
    let plan = preview(&db, &project, vec![(&old_file, None)]);
    let imported = import::apply_import_impl(&db, &project, &plan.plan_id).unwrap();
    let chapter = &imported.chapters[0].chapter_id;
    root::delete_root_impl(&db, &project, &old_root).unwrap();
    let first_root = add_root(&db, &project, first_dir.path());
    let second_root = add_root(&db, &project, second_dir.path());
    let first_file = scanned_file(&db, &project, &first_root);
    let second_file = scanned_file(&db, &project, &second_root);
    // 保留预览后的写入请求，避免进程共享缓存淘汰掩盖事务内复核。
    let request = NovelImportPreviewRequest {
        selections: vec![NovelImportSelection {
            file_id: first_file,
            section_keys: None,
        }],
        target_volume_id: None,
        mode: Some("new_chapters".into()),
    };
    let first_plan = import::preview_cli_import_impl(&db, &project, request.clone()).unwrap();
    assert_eq!(first_plan.summary.link, 1);
    let prepared = import::prepare_checked_cli_import(
        &db,
        &project,
        request,
        &first_plan.plan_id,
        &first_plan.plan_hash,
    )
    .unwrap();
    let second_plan = preview(&db, &project, vec![(&second_file, None)]);
    import::apply_import_impl(&db, &project, &second_plan.plan_id).unwrap();
    assert_eq!(
        source_file(&db, chapter).as_deref(),
        Some(second_file.as_str())
    );

    let result = db.with_transaction(|conn| prepared.apply_in_conn(conn, &project));
    let Err(crate::error::AppError::Conflict(message)) = result else {
        panic!("预览失效必须返回冲突：{result:?}");
    };
    assert!(message.starts_with("import_plan_stale"));
    assert_eq!(
        source_file(&db, chapter).as_deref(),
        Some(second_file.as_str())
    );
    assert_eq!(novel_chapter_get_impl(&db, chapter).unwrap().content, text);
}

#[test]
fn split_import_does_not_treat_restored_path_as_authority_for_changed_content() {
    let db = memdb();
    let project = novel_project(&db);
    let dir = TempDir::new();
    let text = "# 第一章\n\n必须保留的原正文。\n";
    dir.write("book.md", text.as_bytes());
    let root = add_root(&db, &project, dir.path());
    let file = scanned_file(&db, &project, &root);
    let plan = preview(&db, &project, vec![(&file, None)]);
    let result = import::apply_import_impl(&db, &project, &plan.plan_id).unwrap();
    let chapter = &result.chapters[0].chapter_id;
    db.with_transaction(|conn| {
        conn.execute(
            "UPDATE novel_chapters SET title='作者改过的章节名' WHERE id=?1",
            [chapter],
        )?;
        Ok(())
    })
    .unwrap();
    let before = novel_chapter_get_impl(&db, chapter).unwrap();
    root::delete_root_impl(&db, &project, &root).unwrap();
    dir.write(
        "book.md",
        "# 第一章\n\n路径相同但不能证明是旧来源的新内容。\n".as_bytes(),
    );
    let root = add_root(&db, &project, dir.path());
    let new_file = scanned_file(&db, &project, &root);
    let plan = preview(&db, &project, vec![(&new_file, None)]);
    assert_eq!(plan.summary.skip, 1);
    assert_eq!(
        plan.summary.update + plan.summary.link + plan.summary.create,
        0
    );
    import::apply_import_impl(&db, &project, &plan.plan_id).unwrap();
    let after = novel_chapter_get_impl(&db, chapter).unwrap();
    assert_eq!(after.content, before.content);
    assert_eq!(after.summary.updated_at, before.summary.updated_at);
    assert_eq!(source_file(&db, chapter).as_deref(), Some(file.as_str()));
    assert_eq!(novel_chapter_list_impl(&db, &project).unwrap().len(), 1);
}
