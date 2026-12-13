use super::*;

#[test]
fn create_defaults_empty_content_and_hash_of_empty_bytes() {
    let db = Db::open_in_memory().unwrap();
    let kb_id = base(&db, "personal", None);
    let minimal: WikiPageInput = serde_json::from_value(serde_json::json!({
        "kbId": kb_id, "pageType": "source", "slug": "minimal", "title": "空白草稿"
    }))
    .unwrap();
    let page = create_page_impl(&db, minimal, "all", None).unwrap();
    assert_eq!(page.metadata.summary, "");
    assert_eq!(page.content, "");
    assert_eq!(page.metadata.status, "draft");
    assert_eq!(page.metadata.content_hash, content_hash(b""));
    assert_eq!(page.metadata.revision, 1);
}

#[test]
fn every_allowed_type_and_status_round_trips() {
    let db = Db::open_in_memory().unwrap();
    let kb_id = base(&db, "personal", None);
    for page_type in ["source", "entity", "concept", "topic", "query"] {
        for status in ["draft", "published", "archived"] {
            let mut data = input(&kb_id, &format!("{page_type}-{status}"));
            data.page_type = page_type.into();
            data.status = status.into();
            let page = create_page_impl(&db, data, "all", None).unwrap();
            assert_eq!(page.metadata.page_type, page_type);
            assert_eq!(page.metadata.status, status);
        }
    }
}

#[test]
fn invalid_slug_title_enums_and_controls_are_rejected() {
    let db = Db::open_in_memory().unwrap();
    let kb_id = base(&db, "personal", None);
    for slug in [
        "", "UPPER", "中文", "a_b", "a/b", "a b", "-a", "a-", "a--b", "x';drop",
    ] {
        assert!(
            matches!(
                create_page_impl(&db, input(&kb_id, slug), "all", None),
                Err(AppError::Validation(_))
            ),
            "{slug}"
        );
    }
    for (field, value) in [
        ("title", "  "),
        ("title", "a\n标题"),
        ("page_type", "other"),
        ("status", "done"),
        ("summary", "a\0b"),
        ("content", "a\u{0007}b"),
    ] {
        let mut data = input(&kb_id, "invalid");
        match field {
            "title" => data.title = value.into(),
            "page_type" => data.page_type = value.into(),
            "status" => data.status = value.into(),
            "summary" => data.summary = value.into(),
            _ => data.content = value.into(),
        }
        assert!(
            matches!(
                create_page_impl(&db, data, "all", None),
                Err(AppError::Validation(_))
            ),
            "{field}"
        );
    }
    assert_eq!(
        list_pages_impl(&db, &kb_id, "all", None, 0, 50)
            .unwrap()
            .total,
        0
    );
}

#[test]
fn unicode_character_and_utf8_byte_limits_accept_boundary_and_reject_overflow() {
    let db = Db::open_in_memory().unwrap();
    let kb_id = base(&db, "personal", None);
    let bytes = crate::capability::MAX_DOCUMENT_BYTES;
    let mut data = input(&kb_id, &"a".repeat(100));
    data.title = "题".repeat(200);
    data.summary = "摘".repeat(2000);
    data.content = format!("{}{}", "文".repeat(bytes / 3), "x".repeat(bytes % 3));
    let page = create_page_impl(&db, data, "all", None).unwrap();
    assert_eq!(page.content.len(), bytes);
    for field in ["slug", "title", "summary", "content"] {
        let mut data = input(&kb_id, "overflow");
        match field {
            "slug" => data.slug = "a".repeat(101),
            "title" => data.title = "题".repeat(201),
            "summary" => data.summary = "摘".repeat(2001),
            _ => data.content = "x".repeat(bytes + 1),
        }
        assert!(
            matches!(
                create_page_impl(&db, data, "all", None),
                Err(AppError::Validation(_))
            ),
            "{field}"
        );
    }
}

#[test]
fn invalid_patch_or_revision_does_not_advance_revision() {
    let db = Db::open_in_memory().unwrap();
    let kb_id = base(&db, "personal", None);
    let page = create(&db, &kb_id, "validate-update");
    let invalid = [
        WikiPagePatch {
            expected_revision: 1,
            ..Default::default()
        },
        WikiPagePatch {
            expected_revision: 1,
            slug: Some("Bad".into()),
            ..Default::default()
        },
        WikiPagePatch {
            expected_revision: 1,
            title: Some(" ".into()),
            ..Default::default()
        },
        WikiPagePatch {
            expected_revision: 1,
            status: Some("invalid".into()),
            ..Default::default()
        },
        WikiPagePatch {
            expected_revision: 1,
            page_type: Some("invalid".into()),
            ..Default::default()
        },
        WikiPagePatch {
            expected_revision: 1,
            content: Some("x".repeat(crate::capability::MAX_DOCUMENT_BYTES + 1)),
            ..Default::default()
        },
    ];
    for update in invalid {
        assert!(matches!(
            update_page_impl(&db, &page.metadata.id, update, "all", None),
            Err(AppError::Validation(_))
        ));
    }
    for revision in [-1, 0] {
        assert!(matches!(
            update_page_impl(
                &db,
                &page.metadata.id,
                patch(revision, "invalid"),
                "all",
                None
            ),
            Err(AppError::Validation(_))
        ));
        assert!(matches!(
            delete_page_impl(&db, &page.metadata.id, revision, "all", None),
            Err(AppError::Validation(_))
        ));
    }
    assert!(matches!(
        update_page_impl(
            &db,
            &page.metadata.id,
            patch(i64::MAX, "invalid"),
            "all",
            None
        ),
        Err(AppError::Validation(_))
    ));
    let read = get_page_impl(&db, &page.metadata.id, "all", None).unwrap();
    assert_eq!(
        serde_json::to_value(read).unwrap(),
        serde_json::to_value(page).unwrap()
    );
}

#[test]
fn largest_revision_can_be_deleted_but_cannot_be_incremented() {
    let db = Db::open_in_memory().unwrap();
    let kb_id = base(&db, "personal", None);
    let page = create(&db, &kb_id, "largest-revision");
    db.with_conn(|conn| {
        conn.execute(
            "UPDATE knowledge_pages SET revision=?2 WHERE id=?1",
            rusqlite::params![page.metadata.id, i64::MAX],
        )?;
        Ok(())
    })
    .unwrap();
    assert!(matches!(
        update_page_impl(
            &db,
            &page.metadata.id,
            patch(i64::MAX, "overflow"),
            "all",
            None
        ),
        Err(AppError::Validation(_))
    ));
    let result = delete_page_impl(&db, &page.metadata.id, i64::MAX, "all", None).unwrap();
    assert!(result.deleted);
    assert_eq!(result.revision, i64::MAX);
}

#[test]
fn sql_metacharacters_remain_bound_literal_values() {
    let db = Db::open_in_memory().unwrap();
    let kb_id = base(&db, "personal", None);
    let mut data = input(&kb_id, "bound-sql");
    let literal = "引号 '; DROP TABLE knowledge_pages; -- %_\\";
    data.title = literal.into();
    data.summary = literal.into();
    data.content = literal.into();
    let page = create_page_impl(&db, data, "all", None).unwrap();
    assert_eq!(page.metadata.title, literal);
    assert_eq!(page.content, literal);
    assert!(matches!(
        get_page_impl(&db, "x' OR 1=1--", "all", None),
        Err(AppError::NotFound(_))
    ));
    assert!(matches!(
        list_pages_impl(&db, "x' OR 1=1--", "all", None, 0, 50),
        Err(AppError::NotFound(_))
    ));
    assert_eq!(
        list_pages_impl(&db, &kb_id, "all", None, 0, 50)
            .unwrap()
            .total,
        1
    );
}
