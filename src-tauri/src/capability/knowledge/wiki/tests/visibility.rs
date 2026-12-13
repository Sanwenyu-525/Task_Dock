use super::*;

#[test]
fn explicit_scope_is_required_and_project_never_falls_back_to_all() {
    let db = Db::open_in_memory().unwrap();
    let kb_id = base(&db, "personal", None);
    let page = create(&db, &kb_id, "scope-required");
    let long_project_id = "p".repeat(129);
    for (scope, project) in [
        ("", None),
        ("  ", None),
        ("project", None),
        ("project", Some("  ")),
        ("project", Some(long_project_id.as_str())),
        ("all", Some("p1")),
        ("global", Some("p1")),
        ("unknown", None),
    ] {
        assert!(matches!(
            list_pages_impl(&db, &kb_id, scope, project, 0, 50),
            Err(AppError::Validation(_))
        ));
        assert!(matches!(
            get_page_impl(&db, &page.metadata.id, scope, project),
            Err(AppError::Validation(_))
        ));
        assert!(matches!(
            create_page_impl(&db, input(&kb_id, "blocked"), scope, project),
            Err(AppError::Validation(_))
        ));
        assert!(matches!(
            update_page_impl(&db, &page.metadata.id, patch(1, "blocked"), scope, project),
            Err(AppError::Validation(_))
        ));
        assert!(matches!(
            delete_page_impl(&db, &page.metadata.id, 1, scope, project),
            Err(AppError::Validation(_))
        ));
    }
}

#[test]
fn global_project_legacy_and_unowned_follow_existing_library_visibility() {
    let db = Db::open_in_memory().unwrap();
    projects(&db);
    let global = base(&db, "personal", None);
    let own = base(&db, "project", Some("p1"));
    let legacy = base(&db, "workspace", Some("p1"));
    let other = base(&db, "project", Some("p2"));
    let unowned = base(&db, "project", Some("p1"));
    // 新建入口不允许无主项目库；这里模拟项目解绑后的历史库。
    db.with_conn(|conn| {
        conn.execute(
            "UPDATE knowledge_bases SET project_id=NULL WHERE id=?1",
            [&unowned],
        )?;
        Ok(())
    })
    .unwrap();
    let pages: Vec<_> = [&global, &own, &legacy, &other, &unowned]
        .into_iter()
        .map(|kb| create(&db, kb, "same-slug"))
        .collect();
    for (index, expected) in [(0, false), (1, true), (2, true), (3, false), (4, false)] {
        assert_eq!(
            get_page_impl(&db, &pages[index].metadata.id, "project", Some("p1")).is_ok(),
            expected
        );
        assert_eq!(
            list_pages_impl(
                &db,
                &pages[index].metadata.kb_id,
                "project",
                Some("p1"),
                0,
                50
            )
            .is_ok(),
            expected
        );
    }
    assert!(get_page_impl(&db, &pages[0].metadata.id, "global", None).is_ok());
    for page in &pages[1..] {
        assert!(matches!(
            get_page_impl(&db, &page.metadata.id, "global", None),
            Err(AppError::NotFound(_))
        ));
    }
    assert!(get_page_impl(&db, &pages[4].metadata.id, "unowned", None).is_ok());
    assert!(matches!(
        get_page_impl(&db, &pages[0].metadata.id, "unowned", None),
        Err(AppError::NotFound(_))
    ));
}

#[test]
fn hidden_and_missing_have_identical_not_found_for_every_operation() {
    let db = Db::open_in_memory().unwrap();
    projects(&db);
    let hidden_kb = base(&db, "project", Some("p2"));
    let page = create(&db, &hidden_kb, "hidden");
    let get_error = |id| {
        get_page_impl(&db, id, "project", Some("p1"))
            .unwrap_err()
            .to_string()
    };
    assert_eq!(get_error(&page.metadata.id), get_error("missing"));
    let list_error = |id| {
        list_pages_impl(&db, id, "project", Some("p1"), 0, 50)
            .unwrap_err()
            .to_string()
    };
    assert_eq!(list_error(&hidden_kb), list_error("missing"));
    let create_error = |id| {
        create_page_impl(&db, input(id, "denied"), "project", Some("p1"))
            .unwrap_err()
            .to_string()
    };
    assert_eq!(create_error(&hidden_kb), create_error("missing"));
    let update_error = |id| {
        update_page_impl(&db, id, patch(1, "denied"), "project", Some("p1"))
            .unwrap_err()
            .to_string()
    };
    assert_eq!(update_error(&page.metadata.id), update_error("missing"));
    let delete_error = |id| {
        delete_page_impl(&db, id, 1, "project", Some("p1"))
            .unwrap_err()
            .to_string()
    };
    assert_eq!(delete_error(&page.metadata.id), delete_error("missing"));
    let current = get_page_impl(&db, &page.metadata.id, "all", None).unwrap();
    assert_eq!(current.content, page.content);
    assert_eq!(current.metadata.revision, 1);
}

#[test]
fn global_library_document_link_grants_library_wiki_visibility_only_while_present() {
    let db = Db::open_in_memory().unwrap();
    projects(&db);
    let kb_id = base(&db, "personal", None);
    let first = create(&db, &kb_id, "first");
    create(&db, &kb_id, "second");
    let (_, doc) = create_text_impl(&db, &kb_id, "关联来源", "资料正文").unwrap();
    let doc = doc.unwrap();
    crate::capability::knowledge::add_link_impl(&db, &doc, "project", "p1", "", None).unwrap();
    assert_eq!(
        list_pages_impl(&db, &kb_id, "project", Some("p1"), 0, 50)
            .unwrap()
            .total,
        2
    );
    assert!(get_page_impl(&db, &first.metadata.id, "project", Some("p1")).is_ok());
    assert!(matches!(
        get_page_impl(&db, &first.metadata.id, "project", Some("p2")),
        Err(AppError::NotFound(_))
    ));
    db.with_conn(|conn| {
        conn.execute("DELETE FROM knowledge_links WHERE doc_id=?1", [&doc])?;
        Ok(())
    })
    .unwrap();
    assert!(matches!(
        get_page_impl(&db, &first.metadata.id, "project", Some("p1")),
        Err(AppError::NotFound(_))
    ));
    assert!(matches!(
        update_page_impl(
            &db,
            &first.metadata.id,
            patch(1, "denied"),
            "project",
            Some("p1")
        ),
        Err(AppError::NotFound(_))
    ));
    assert!(matches!(
        delete_page_impl(&db, &first.metadata.id, 1, "project", Some("p1")),
        Err(AppError::NotFound(_))
    ));
    assert!(matches!(
        create_page_impl(&db, input(&kb_id, "denied"), "project", Some("p1")),
        Err(AppError::NotFound(_))
    ));
}

#[test]
fn link_does_not_authorize_another_projects_private_library() {
    let db = Db::open_in_memory().unwrap();
    projects(&db);
    let kb_id = base(&db, "project", Some("p2"));
    let page = create(&db, &kb_id, "private");
    let (_, doc_id) = create_text_impl(&db, &kb_id, "私有文档", "私有正文").unwrap();
    // 模拟历史遗留的跨项目关联；新关联入口已禁止创建这类关联。
    db.with_conn(|conn| {
        conn.execute(
            "INSERT INTO knowledge_links(id,doc_id,target_kind,target_id,label,created_at) \
            VALUES('legacy-link',?1,'project','p1','','1')",
            [doc_id.unwrap()],
        )?;
        Ok(())
    })
    .unwrap();
    assert!(matches!(
        get_page_impl(&db, &page.metadata.id, "project", Some("p1")),
        Err(AppError::NotFound(_))
    ));
    assert!(matches!(
        list_pages_impl(&db, &kb_id, "project", Some("p1"), 0, 50),
        Err(AppError::NotFound(_))
    ));
}

#[test]
fn deleted_project_makes_library_unowned_without_global_visibility() {
    let db = Db::open_in_memory().unwrap();
    projects(&db);
    for kind in ["project", "workspace"] {
        let kb_id = base(&db, kind, Some("p1"));
        create(&db, &kb_id, "retained");
    }
    db.with_conn(|conn| {
        conn.execute("DELETE FROM workspace_projects WHERE id='p1'", [])?;
        Ok(())
    })
    .unwrap();
    let rows = crate::capability::knowledge::list_bases_scoped_impl(
        &db,
        None,
        None,
        Some("unowned"),
        None,
    )
    .unwrap();
    assert_eq!(rows.len(), 2);
    for kb in rows {
        let page = list_pages_impl(&db, &kb.id, "unowned", None, 0, 50)
            .unwrap()
            .pages
            .remove(0);
        assert!(matches!(
            get_page_impl(&db, &page.id, "global", None),
            Err(AppError::NotFound(_))
        ));
        assert!(matches!(
            list_pages_impl(&db, &kb.id, "global", None, 0, 50),
            Err(AppError::NotFound(_))
        ));
        assert!(matches!(
            get_page_impl(&db, &page.id, "project", Some("p1")),
            Err(AppError::NotFound(_))
        ));
    }
}

#[test]
fn changing_or_deleting_parent_is_rechecked_on_next_read() {
    let db = Db::open_in_memory().unwrap();
    projects(&db);
    let kb_id = base(&db, "project", Some("p1"));
    let page = create(&db, &kb_id, "moved-parent");
    assert!(get_page_impl(&db, &page.metadata.id, "project", Some("p1")).is_ok());
    db.with_conn(|conn| {
        conn.execute(
            "UPDATE knowledge_bases SET project_id='p2' WHERE id=?1",
            [&kb_id],
        )?;
        Ok(())
    })
    .unwrap();
    assert!(matches!(
        get_page_impl(&db, &page.metadata.id, "project", Some("p1")),
        Err(AppError::NotFound(_))
    ));
    assert!(get_page_impl(&db, &page.metadata.id, "project", Some("p2")).is_ok());
    db.with_conn(|conn| {
        conn.execute("DELETE FROM knowledge_bases WHERE id=?1", [&kb_id])?;
        Ok(())
    })
    .unwrap();
    assert!(matches!(
        get_page_impl(&db, &page.metadata.id, "all", None),
        Err(AppError::NotFound(_))
    ));
}

#[test]
fn hidden_reads_and_authorized_delete_do_not_decode_page_body() {
    let db = Db::open_in_memory().unwrap();
    projects(&db);
    let kb_id = base(&db, "project", Some("p2"));
    let page = create(&db, &kb_id, "unreadable-body");
    // 模拟旧库正文类型损坏。不可见页面仍应返回 NotFound，删除也不依赖正文解码。
    db.with_conn(|conn| {
        conn.execute(
            "UPDATE knowledge_pages SET content=x'00' WHERE id=?1",
            [&page.metadata.id],
        )?;
        Ok(())
    })
    .unwrap();
    assert!(matches!(
        get_page_impl(&db, &page.metadata.id, "project", Some("p1")),
        Err(AppError::NotFound(_))
    ));
    assert!(matches!(
        get_page_impl(&db, &page.metadata.id, "all", None),
        Err(AppError::Db(_))
    ));
    assert!(
        delete_page_impl(&db, &page.metadata.id, 1, "project", Some("p2"))
            .unwrap()
            .deleted
    );
}
