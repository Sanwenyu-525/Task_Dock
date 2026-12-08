use super::duplicate_content::{plan, provenance, request};
use super::*;
use crate::commands::project_workspace::{novel_chapter_get_impl, novel_chapter_save_impl};

#[test]
fn copies_before_an_authoritative_update_cannot_create_a_chapter_or_batch_alias() {
    for mode in ["new_chapters", "chapter_files"] {
        let db = memdb();
        let project = novel_project(&db);
        let original = TempDir::new();
        original.write("第9章.md", "# 原标题\n\n旧正文。\n".as_bytes());
        let root = add_root(&db, &project, original.path());
        run_scan(&db, &project, &root, "full");
        let first = plan(&db, &project, &root, mode);
        let original_file = first.items[0].file_id.clone();
        let result = import::apply_import_impl(&db, &project, &first.plan_id).unwrap();
        let chapter = &result.chapters[0].chapter_id;
        novel_chapter_save_impl(
            &db,
            Some(chapter.clone()),
            project.clone(),
            None,
            "作者的正式章名".into(),
            None,
        )
        .unwrap();
        let before = novel_chapter_get_impl(&db, chapter).unwrap();
        let sources_before = provenance(&db, chapter);

        let updated = "# 原标题\n\n本次来源新增的完整正文。\n";
        original.write("第9章.md", updated.as_bytes());
        run_scan(&db, &project, &root, "full");
        let copies = TempDir::new();
        copies.write("第1章.md", updated.as_bytes());
        copies.write("第2章.md", updated.as_bytes());
        let copy_root = add_root(&db, &project, copies.path());
        run_scan(&db, &project, &copy_root, "full");
        let mut combined = request(&db, &project, &copy_root, mode);
        combined
            .selections
            .extend(request(&db, &project, &root, mode).selections);
        let preview = import::preview_import_impl(&db, &project, combined).unwrap();
        assert_eq!(
            (
                preview.summary.create,
                preview.summary.update,
                preview.summary.skip
            ),
            (0, 1, 2)
        );
        assert_eq!(
            preview.items.last().unwrap().action,
            "update",
            "副本必须先于原来源更新项"
        );
        assert!(preview.items[0].source_hash != before.summary.content_sha256.clone().unwrap());
        for item in &preview.items[..2] {
            assert_ne!(item.file_id, original_file);
            assert_eq!(item.action, "skip");
            assert_eq!(item.match_kind, "duplicate_content");
            assert_eq!(item.chapter_id.as_ref(), Some(chapter));
            assert_eq!(item.chapter_title.as_deref(), Some("作者的正式章名"));
            assert!(item.reason.as_deref().unwrap().contains("新正文"));
        }
        assert_eq!(
            novel_chapter_get_impl(&db, chapter).unwrap().content,
            before.content
        );
        assert_eq!(provenance(&db, chapter), sources_before, "预览不能写入");
        let applied = import::apply_import_impl(&db, &project, &preview.plan_id).unwrap();
        assert_eq!(
            (
                applied.created,
                applied.updated,
                applied.linked,
                applied.skipped
            ),
            (0, 1, 0, 2)
        );
        assert_eq!(
            novel_chapter_get_impl(&db, chapter).unwrap().content,
            updated
        );
        assert_eq!(novel_chapter_list_impl(&db, &project).unwrap().len(), 1);
        let source: String = db
            .with_read(|conn| {
                Ok(conn.query_row(
            "SELECT source_file_id FROM novel_chapter_source_provenance WHERE chapter_id=?1",
            [chapter], |row| row.get(0))?)
            })
            .unwrap();
        assert_eq!(source, original_file);
    }
}

#[test]
fn a_current_manuscript_match_takes_priority_over_an_earlier_imported_original() {
    for mode in ["new_chapters", "chapter_files"] {
        let db = memdb();
        let project = novel_project(&db);
        let dir = TempDir::new();
        let text = "# 原标题\n\n此前导入、现由另一正式章节采用。\n";
        dir.write("第1章.md", text.as_bytes());
        let root = add_root(&db, &project, dir.path());
        run_scan(&db, &project, &root, "full");
        let first = plan(&db, &project, &root, mode);
        let imported = import::apply_import_impl(&db, &project, &first.plan_id).unwrap();
        let old = &imported.chapters[0].chapter_id;
        novel_chapter_save_impl(
            &db,
            Some(old.clone()),
            project.clone(),
            None,
            "历史原稿所属章".into(),
            None,
        )
        .unwrap();
        novel_chapter_save_content_impl(&db, old, "已经修改的正文".into()).unwrap();
        let current =
            novel_chapter_save_impl(&db, None, project.clone(), None, "当前正式章".into(), None)
                .unwrap()
                .id;
        novel_chapter_save_content_impl(&db, &current, text.into()).unwrap();
        let copy = TempDir::new();
        copy.write("第2章.md", text.as_bytes());
        let copy_root = add_root(&db, &project, copy.path());
        run_scan(&db, &project, &copy_root, "full");
        let duplicate = plan(&db, &project, &copy_root, mode);
        assert_eq!(
            duplicate.items[0].chapter_id.as_deref(),
            Some(current.as_str())
        );
        assert!(duplicate.items[0]
            .reason
            .as_deref()
            .unwrap()
            .contains("当前正文"));
    }
}
