use super::*;
use crate::commands::project_workspace::novel_chapter_get_impl;

#[test]
fn split_import_identical_sections_in_one_file_cannot_replace_each_others_authority() {
    let db = memdb();
    let project = novel_project(&db);
    let dir = TempDir::new();
    let first_text = "# 第一章\n\n同文。\n";
    dir.write("book.md", first_text.repeat(2).as_bytes());
    let root = add_root(&db, &project, dir.path());
    run_scan(&db, &project, &root, "full");
    let file = first_file_id(&db, &project);
    let parsed = files::preview_file_impl(&db, &project, &file).unwrap();
    assert_eq!(parsed.sections.len(), 2);
    let first_key = &parsed.sections[0].key;
    let second_key = &parsed.sections[1].key;
    assert_ne!(first_key, second_key);
    assert_eq!(
        parsed.sections[0].content_hash,
        parsed.sections[1].content_hash
    );
    let plan = preview(&db, &project, vec![(&file, Some(vec![first_key]))]);
    let imported = import::apply_import_impl(&db, &project, &plan.plan_id).unwrap();
    let chapter = &imported.chapters[0].chapter_id;
    let before = novel_chapter_get_impl(&db, chapter).unwrap();

    let plan = preview(&db, &project, vec![(&file, Some(vec![second_key]))]);
    assert_eq!(plan.summary.skip, 1);
    assert_eq!(
        plan.summary.link + plan.summary.update + plan.summary.create,
        0
    );
    import::apply_import_impl(&db, &project, &plan.plan_id).unwrap();

    dir.write(
        "book.md",
        format!("{first_text}# 第一章\n\n第二段已改稿。\n").as_bytes(),
    );
    run_scan(&db, &project, &root, "full");
    let plan = preview(&db, &project, vec![(&file, Some(vec![second_key]))]);
    assert_eq!(plan.summary.skip, 1);
    assert_eq!(plan.summary.update + plan.summary.link, 0);
    import::apply_import_impl(&db, &project, &plan.plan_id).unwrap();

    let after = novel_chapter_get_impl(&db, chapter).unwrap();
    assert_eq!(after.content, before.content);
    assert_eq!(after.summary.updated_at, before.summary.updated_at);
    assert_eq!(after.summary.content_sha256, before.summary.content_sha256);
    let source: (String, String) = db.with_read(|conn| {
        Ok(conn.query_row(
            "SELECT source_file_id,section_key FROM novel_chapter_source_provenance WHERE chapter_id=?1",
            [chapter], |row| Ok((row.get(0)?, row.get(1)?)),
        )?)
    }).unwrap();
    assert_eq!(source, (file, first_key.clone()));
}
