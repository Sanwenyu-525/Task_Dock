use super::*;

#[test]
fn crud_returns_persisted_revision_hash_and_metadata_only_list() {
    let db = Db::open_in_memory().unwrap();
    let kb_id = base(&db, "personal", None);
    let page = create(&db, &kb_id, "first-page");
    assert_eq!(page.metadata.revision, 1);
    assert_eq!(
        page.metadata.content_hash,
        content_hash(page.content.as_bytes())
    );
    assert_eq!(page.metadata.created_at, page.metadata.updated_at);
    let first = get_page_impl(&db, &page.metadata.id, "global", None).unwrap();
    assert_eq!(first.content, page.content);
    let updated = update_page_impl(
        &db,
        &page.metadata.id,
        patch(1, "更新后的正文"),
        "global",
        None,
    )
    .unwrap();
    assert_eq!(updated.metadata.revision, 2);
    assert_eq!(
        updated.metadata.content_hash,
        content_hash("更新后的正文".as_bytes())
    );
    assert_eq!(updated.metadata.created_at, first.metadata.created_at);
    assert_ne!(updated.metadata.updated_at, first.metadata.updated_at);
    let list = list_pages_impl(&db, &kb_id, "global", None, 0, 50).unwrap();
    assert_eq!(list.total, 1);
    assert_eq!(list.pages[0].revision, 2);
    assert!(!serde_json::to_value(&list).unwrap()["pages"][0]
        .as_object()
        .unwrap()
        .contains_key("content"));
    let json = serde_json::to_value(&updated).unwrap();
    assert_eq!(json["kbId"], kb_id);
    assert_eq!(json["pageType"], "concept");
    assert!(json.get("metadata").is_none());
    let deleted = delete_page_impl(&db, &page.metadata.id, 2, "all", None).unwrap();
    assert!(deleted.deleted);
    assert_eq!(deleted.revision, 2);
    assert_eq!(deleted.page_id, page.metadata.id);
    assert_eq!(deleted.kb_id, kb_id);
    assert!(matches!(
        get_page_impl(&db, &deleted.page_id, "all", None),
        Err(AppError::NotFound(_))
    ));
    assert_eq!(
        list_pages_impl(&db, &kb_id, "all", None, 0, 50)
            .unwrap()
            .total,
        0
    );
}

#[test]
fn duplicate_slug_is_library_local_on_create_and_update() {
    let db = Db::open_in_memory().unwrap();
    let a = base(&db, "personal", None);
    let b = base(&db, "personal", None);
    let page_a = create(&db, &a, "shared-slug");
    let page_b = create(&db, &b, "shared-slug");
    assert!(matches!(
        create_page_impl(&db, input(&a, "shared-slug"), "all", None),
        Err(AppError::Conflict(_))
    ));
    let other = create(&db, &a, "different");
    let change_slug = WikiPagePatch {
        expected_revision: 1,
        slug: Some("shared-slug".into()),
        ..Default::default()
    };
    assert!(matches!(
        update_page_impl(&db, &other.metadata.id, change_slug, "all", None),
        Err(AppError::Conflict(_))
    ));
    assert_eq!(
        get_page_impl(&db, &other.metadata.id, "all", None)
            .unwrap()
            .metadata
            .revision,
        1
    );
    delete_page_impl(&db, &page_a.metadata.id, 1, "all", None).unwrap();
    assert_eq!(
        get_page_impl(&db, &page_b.metadata.id, "all", None)
            .unwrap()
            .metadata
            .revision,
        1
    );
    assert_eq!(
        list_pages_impl(&db, &b, "all", None, 0, 50).unwrap().total,
        1
    );
}

#[test]
fn stale_update_and_delete_leave_current_page_unchanged() {
    let db = Db::open_in_memory().unwrap();
    let kb_id = base(&db, "personal", None);
    let page = create(&db, &kb_id, "revision-test");
    let current =
        update_page_impl(&db, &page.metadata.id, patch(1, "当前正文"), "all", None).unwrap();
    assert!(matches!(
        update_page_impl(&db, &page.metadata.id, patch(1, "过期正文"), "all", None),
        Err(AppError::Conflict(_))
    ));
    assert!(matches!(
        delete_page_impl(&db, &page.metadata.id, 1, "all", None),
        Err(AppError::Conflict(_))
    ));
    let read = get_page_impl(&db, &page.metadata.id, "all", None).unwrap();
    assert_eq!(
        serde_json::to_value(read).unwrap(),
        serde_json::to_value(current).unwrap()
    );
}

#[test]
fn simultaneous_updates_of_one_revision_have_one_winner() {
    use std::sync::{Arc, Barrier};
    let db = Arc::new(Db::open_in_memory().unwrap());
    let kb_id = base(&db, "personal", None);
    let page = create(&db, &kb_id, "concurrent");
    let barrier = Arc::new(Barrier::new(2));
    let handles: Vec<_> = ["正文 A", "正文 B"]
        .into_iter()
        .map(|content| {
            let db = Arc::clone(&db);
            let barrier = Arc::clone(&barrier);
            let id = page.metadata.id.clone();
            std::thread::spawn(move || {
                barrier.wait();
                update_page_impl(&db, &id, patch(1, content), "all", None)
            })
        })
        .collect();
    let results: Vec<_> = handles
        .into_iter()
        .map(|handle| handle.join().unwrap())
        .collect();
    assert_eq!(results.iter().filter(|r| r.is_ok()).count(), 1);
    assert_eq!(
        results
            .iter()
            .filter(|r| matches!(r, Err(AppError::Conflict(_))))
            .count(),
        1
    );
    assert_eq!(
        get_page_impl(&db, &page.metadata.id, "all", None)
            .unwrap()
            .metadata
            .revision,
        2
    );
}

#[test]
fn repository_write_predicates_independently_reject_stale_revisions() {
    let db = Db::open_in_memory().unwrap();
    let kb_id = base(&db, "personal", None);
    let stale = create(&db, &kb_id, "sql-cas");
    update_page_impl(&db, &stale.metadata.id, patch(1, "当前版本"), "all", None).unwrap();
    db.with_transaction(|conn| {
        assert!(matches!(
            repository::update(conn, &stale, 1),
            Err(AppError::Conflict(_))
        ));
        assert!(matches!(
            repository::delete(conn, &stale.metadata.id, 1),
            Err(AppError::Conflict(_))
        ));
        Ok(())
    })
    .unwrap();
    let current = get_page_impl(&db, &stale.metadata.id, "all", None).unwrap();
    assert_eq!(current.metadata.revision, 2);
    assert_eq!(current.content, "当前版本");
}

#[test]
fn update_readback_failure_rolls_back_writes_and_parent_cascade() {
    let db = Db::open_in_memory().unwrap();
    let kb_id = base(&db, "personal", None);
    let page = create(&db, &kb_id, "rollback");
    let before = serde_json::to_value(&page).unwrap();
    db.with_conn(|conn| {
        conn.execute_batch(
            "CREATE TRIGGER remove_wiki_parent AFTER UPDATE ON knowledge_pages \
            BEGIN DELETE FROM knowledge_bases WHERE id=NEW.kb_id; END;",
        )?;
        Ok(())
    })
    .unwrap();
    assert!(matches!(
        update_page_impl(&db, &page.metadata.id, patch(1, "不应保存"), "all", None),
        Err(AppError::NotFound(_))
    ));
    let actual = get_page_impl(&db, &page.metadata.id, "all", None).unwrap();
    assert_eq!(serde_json::to_value(actual).unwrap(), before);
}

#[test]
fn delete_database_failure_preserves_page_and_original_document() {
    let db = Db::open_in_memory().unwrap();
    let kb_id = base(&db, "personal", None);
    let page = create(&db, &kb_id, "delete-failure");
    let (_, doc_id) = create_text_impl(&db, &kb_id, "原始文档", "原始正文").unwrap();
    db.with_conn(|conn| {
        conn.execute_batch(
            "CREATE TRIGGER refuse_wiki_delete AFTER DELETE ON knowledge_pages BEGIN \
            UPDATE knowledge_documents SET content='不应保存' WHERE kb_id=OLD.kb_id; \
            SELECT RAISE(ABORT,'refused'); END;",
        )?;
        Ok(())
    })
    .unwrap();
    assert!(matches!(
        delete_page_impl(&db, &page.metadata.id, 1, "all", None),
        Err(AppError::Db(_))
    ));
    assert!(get_page_impl(&db, &page.metadata.id, "all", None).is_ok());
    db.with_conn(|conn| {
        conn.execute_batch("DROP TRIGGER refuse_wiki_delete")?;
        Ok(())
    })
    .unwrap();
    delete_page_impl(&db, &page.metadata.id, 1, "all", None).unwrap();
    let original =
        crate::capability::knowledge::get_document_impl(&db, &doc_id.unwrap(), None).unwrap();
    assert_eq!(original.content, "原始正文");
    assert_eq!(original.document.title, "原始文档");
    assert_eq!(original.document.status, "indexed");
}

#[test]
fn pagination_is_bounded_and_empty_page_has_parent_check() {
    let db = Db::open_in_memory().unwrap();
    let kb_id = base(&db, "personal", None);
    let empty = list_pages_impl(&db, &kb_id, "all", None, 0, 0).unwrap();
    assert_eq!(empty.limit, 1);
    assert_eq!(empty.total, 0);
    for slug in ["first", "second", "third"] {
        create(&db, &kb_id, slug);
    }
    let first = list_pages_impl(&db, &kb_id, "all", None, 0, 2).unwrap();
    assert_eq!(first.pages.len(), 2);
    assert!(first.has_more);
    let last = list_pages_impl(&db, &kb_id, "all", None, 2, 999).unwrap();
    assert_eq!(last.pages.len(), 1);
    assert_eq!(last.limit, 100);
    assert!(!last.has_more);
    assert!(first.pages.iter().all(|p| p.id != last.pages[0].id));
    assert!(matches!(
        list_pages_impl(&db, "missing", "all", None, 0, 50),
        Err(AppError::NotFound(_))
    ));
}
