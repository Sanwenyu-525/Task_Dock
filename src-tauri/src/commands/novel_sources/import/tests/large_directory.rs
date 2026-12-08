use super::*;

#[test]
fn import_creates_chapter_5001_and_updates_its_source_in_an_existing_long_manuscript() {
    let fixture = Fixture::new();
    fixture.db.with_transaction(|conn| {
        conn.execute(
            "WITH RECURSIVE seq(n) AS (SELECT 1 UNION ALL SELECT n+1 FROM seq WHERE n<5000)
             INSERT INTO novel_chapters
             (id,project_id,title,content,word_count,sort_order,created_at,updated_at,content_sha256)
             SELECT 'existing-'||n,?1,'已有章'||n,'',0,n,'same','same',?2 FROM seq",
            params![fixture.project, content_sha256("")],
        )?;
        Ok(())
    }).unwrap();
    let plan = preview_import_impl(&fixture.db, &fixture.project, fixture.request.clone()).unwrap();
    assert_eq!(plan.summary.create, 1);
    let imported = apply_import_impl(&fixture.db, &fixture.project, &plan.plan_id).unwrap();
    assert_eq!(imported.created, 1);
    assert_eq!(fixture.chapter_count(), 5001);
    let chapter = &imported.chapters[0].chapter_id;
    let updated_text = "第一章 雪夜\n\n第二份源文件正文。\n";
    fs::write(fixture.source_dir.join("chapter.txt"), updated_text).unwrap();
    fixture
        .db
        .with_transaction(|conn| {
            conn.execute(
                "UPDATE novel_source_files SET content_hash=?2,size_bytes=?3 WHERE id=?1",
                params![
                    fixture.request.selections[0].file_id,
                    content_sha256(updated_text),
                    updated_text.len()
                ],
            )?;
            Ok(())
        })
        .unwrap();
    let update = fixture.preview();
    assert_eq!(update.summary.create, 0);
    assert_eq!(update.summary.update, 1);
    let prepared = fixture.prepare(&update).unwrap();
    let result = fixture
        .db
        .with_transaction(|conn| prepared.apply_in_conn(conn, &fixture.project))
        .unwrap();
    assert_eq!(result.updated, 1);
    assert_eq!(fixture.chapter_count(), 5001);
    assert_eq!(result.chapters[0].chapter_id, *chapter);
    assert_eq!(
        crate::commands::project_workspace::novel_chapter_get_impl(&fixture.db, chapter)
            .unwrap()
            .content,
        updated_text
    );
}
