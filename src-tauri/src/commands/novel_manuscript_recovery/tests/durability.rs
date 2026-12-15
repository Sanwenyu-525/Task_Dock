use super::*;

#[test]
fn acknowledged_checkpoint_survives_database_close_and_reopen() {
    let root = std::env::temp_dir().join(format!("td-novel-recovery-{}", uuid::Uuid::new_v4()));
    std::fs::create_dir(&root).unwrap();
    let path = root.join("recovery-test.db");
    let db = Db::open(&path).unwrap();
    let (project, chapter) = seed(&db, "重开恢复");
    let input = draft(&project, &chapter);
    save(&db, &input).unwrap();
    drop(db);
    let reopened = Db::open(&path).unwrap();
    reopened
        .with_read(|conn| {
            let list = store::list_in_conn(conn, &project, &chapter)?;
            assert_eq!(list.len(), 1);
            assert!(!list[0].owner_active);
            let detail = store::get_in_conn(conn, &project, &chapter, &input.id, 1)?;
            assert_eq!(detail.content, input.content);
            assert_eq!(detail.meta.base_sha256, input.base_sha256);
            Ok(())
        })
        .unwrap();
    assert_eq!(
        workspace::novel_chapter_get_impl(&reopened, &chapter)
            .unwrap()
            .content,
        "已保存正文"
    );
    drop(reopened);
    std::fs::remove_dir_all(root).unwrap();
}

#[test]
fn intentional_empty_body_and_whitespace_are_checkpoints_until_explicit_clear() {
    let db = Db::open_in_memory().unwrap();
    let (project, chapter) = seed(&db, "空正文也恢复");
    let mut input = draft(&project, &chapter);
    input.content.clear();
    input.selection_start = 0;
    input.selection_end = 0;
    save(&db, &input).unwrap();
    db.with_read(|conn| {
        assert_eq!(store::list_in_conn(conn, &project, &chapter)?.len(), 1);
        assert_eq!(
            store::get_in_conn(conn, &project, &chapter, &input.id, 1)?.content,
            ""
        );
        Ok(())
    })
    .unwrap();
    input.sequence = 2;
    input.content = " \n\t  ".into();
    save(&db, &input).unwrap();
    db.with_read(|conn| {
        assert_eq!(
            store::get_in_conn(conn, &project, &chapter, &input.id, 2)?.content,
            input.content
        );
        Ok(())
    })
    .unwrap();
}

#[test]
fn capacity_refuses_new_drafts_without_pruning_author_content() {
    let db = Db::open_in_memory().unwrap();
    let (project, chapter) = seed(&db, "恢复容量");
    let mut first = None;
    for _ in 0..20 {
        let input = draft(&project, &chapter);
        save(&db, &input).unwrap();
        first.get_or_insert(input);
    }
    let overflow = draft(&project, &chapter);
    assert!(matches!(save(&db, &overflow), Err(AppError::Overloaded(_))));
    let first = first.unwrap();
    db.with_transaction(|conn| {
        assert_eq!(store::list_in_conn(conn, &project, &chapter)?.len(), 20);
        assert_eq!(
            store::get_in_conn(conn, &project, &chapter, &first.id, 1)?.content,
            first.content
        );
        store::clear_in_conn(conn, &project, &chapter, &first.id, 1)
    })
    .unwrap();
    save(&db, &overflow).unwrap();
}
