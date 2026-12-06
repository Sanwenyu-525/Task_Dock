use super::*;

fn purchase_db() -> Db {
    let db = Db::open_in_memory().unwrap();
    db.with_transaction(|conn| {
        conn.execute_batch(
            "INSERT INTO life_items (id,name,normalized_name,created_at,updated_at)
             VALUES ('item','大米','大米','2026-11-01T00:00:00Z','2026-11-01T00:00:00Z');
             INSERT INTO life_events (id,occurred_at,created_at,updated_at)
             VALUES ('event','2026-11-10T00:00:00Z','2026-11-10T00:00:00Z','2026-11-10T00:00:00Z');
             INSERT INTO life_event_items (id,event_id,item_id,item_name_snapshot,created_at,updated_at)
             VALUES ('row','event','item','大米','2026-11-10T00:00:00Z','2026-11-10T00:00:00Z');",
        )?;
        Ok(())
    })
    .unwrap();
    db
}

fn edit_item() -> LifeItemInput {
    LifeItemInput {
        item_id: Some("item".into()),
        name: Some("大米".into()),
        quantity_value: Some("2".into()),
        ..Default::default()
    }
}

#[test]
fn purchase_edit_keeps_historical_snapshot_after_item_rename() {
    let db = purchase_db();
    db.with_transaction(|conn| {
        conn.execute(
            "UPDATE life_items SET name='新商品名',normalized_name='新商品名'",
            [],
        )?;
        Ok(())
    })
    .unwrap();
    let result = event_update::update_life_event(
        &db,
        "event".into(),
        LifeEventInput {
            items: Some(vec![edit_item()]),
            ..Default::default()
        },
    )
    .unwrap();
    assert_eq!(result.items[0].item_name_snapshot, "大米");
    assert_eq!(result.items[0].quantity_value.as_deref(), Some("2"));
}

#[test]
fn purchase_edit_can_replace_deleted_item_by_explicit_name() {
    let db = purchase_db();
    db.with_transaction(|conn| {
        conn.execute(
            "UPDATE life_items SET deleted_at='2026-11-11T00:00:00Z'",
            [],
        )?;
        Ok(())
    })
    .unwrap();
    let result = event_update::update_life_event(
        &db,
        "event".into(),
        LifeEventInput {
            items: Some(vec![edit_item()]),
            ..Default::default()
        },
    )
    .unwrap();
    assert_ne!(result.items[0].item_id.as_deref(), Some("item"));
    assert_eq!(result.items[0].item_name_snapshot, "大米");
}

#[test]
fn invalid_purchase_edit_rolls_back_event_items_and_created_product() {
    let db = purchase_db();
    let invalid = LifeItemInput {
        name: Some("不应留下的商品".into()),
        quantity_value: Some("0".into()),
        ..Default::default()
    };
    assert!(event_update::update_life_event(
        &db,
        "event".into(),
        LifeEventInput {
            merchant: Some("不应保存的商家".into()),
            items: Some(vec![edit_item(), invalid]),
            ..Default::default()
        },
    )
    .is_err());
    db.with_read(|conn| {
        let result = load_event_detail(conn, "event")?;
        assert!(result.event.merchant.is_empty());
        assert_eq!(result.items.len(), 1);
        assert_eq!(result.items[0].quantity_value, None);
        assert_eq!(
            conn.query_row("SELECT COUNT(*) FROM life_items", [], |row| row
                .get::<_, i64>(0))?,
            1
        );
        Ok(())
    })
    .unwrap();
}

#[test]
fn default_currency_is_resolved_on_current_transaction_connection() {
    let db = purchase_db();
    db.set_setting("life_default_currency", serde_json::json!("JPY"))
        .unwrap();
    let mut item = edit_item();
    item.total_price = Some("123".into());
    let result = event_update::update_life_event(
        &db,
        "event".into(),
        LifeEventInput {
            items: Some(vec![item]),
            ..Default::default()
        },
    )
    .unwrap();
    assert_eq!(result.items[0].currency, "JPY");
    assert_eq!(result.items[0].amount_scale, 0);
    assert_eq!(result.items[0].total_price_minor, Some(123));
}

#[test]
fn duplicate_product_rows_count_distinct_purchases_and_previous_event() {
    let db = purchase_db();
    db.with_transaction(|conn| {
        conn.execute_batch(
            "INSERT INTO life_event_items (id,event_id,item_id,item_name_snapshot,created_at,updated_at)
             VALUES ('row2','event','item','大米','2026-11-10T00:00:00Z','2026-11-10T00:00:00Z');
             INSERT INTO life_events (id,occurred_at,created_at,updated_at)
             VALUES ('old','2026-11-01T00:00:00Z','2026-11-01T00:00:00Z','2026-11-01T00:00:00Z');
             INSERT INTO life_event_items (id,event_id,item_id,item_name_snapshot,created_at,updated_at)
             VALUES ('oldrow','old','item','大米','2026-11-01T00:00:00Z','2026-11-01T00:00:00Z');",
        )?;
        let summary = load_life_item_summary(conn, "item")?.unwrap();
        assert_eq!(summary.purchase_count, 2);
        assert_eq!(summary.interval_days, Some(9));
        assert_eq!(list_purchases_for_item(conn, "item", 10)?.len(), 3);
        Ok(())
    })
    .unwrap();
}

#[test]
fn history_links_are_scoped_and_attached_to_each_matching_row() {
    let db = purchase_db();
    db.with_transaction(|conn| {
        conn.execute_batch(
            "INSERT INTO life_event_items (id,event_id,item_id,item_name_snapshot,created_at,updated_at)
             VALUES ('row2','event','item','大米','2026-11-10T00:00:00Z','2026-11-10T00:00:00Z');
             INSERT INTO life_document_links (id,owner_type,owner_id,document_ref,document_source,created_at,updated_at)
             VALUES ('old-link','event','event','receipt','attachment','2026-01-01','2026-01-01');",
        )?;
        for index in 0..1001 {
            conn.execute(
                "INSERT INTO life_document_links (id,owner_type,owner_id,document_ref,document_source,created_at,updated_at)
                 VALUES (?1,'event','unrelated',?1,'attachment','2026-12-01','2026-12-01')",
                params![format!("new-{index:04}")],
            )?;
        }
        let mut purchases = list_purchases_for_item(conn, "item", 10)?;
        attach_event_links(conn, &mut purchases)?;
        assert_eq!(purchases.len(), 2);
        assert!(purchases.iter().all(|row| row.links.len() == 1 && row.links[0].id == "old-link"));
        Ok(())
    })
    .unwrap();
}

#[test]
fn receipt_pagination_preserves_order_filters_and_default_limit() {
    let db = purchase_db();
    db.with_transaction(|conn| {
        for index in 0..205 {
            conn.execute(
                "INSERT INTO life_document_links (id,owner_type,owner_id,document_ref,document_source,created_at,updated_at)
                 VALUES (?1,'event','event',?1,'attachment','2026-12-01','2026-12-01')",
                params![format!("link-{index:04}")],
            )?;
        }
        let first = load_links(conn, None, None)?;
        let second = load_links_page(conn, Some("event"), Some("event"), 200, 200)?;
        assert_eq!(first.len(), 200);
        assert_eq!(first[0].id, "link-0204");
        assert_eq!(second.len(), 5);
        assert_eq!(second[0].id, "link-0004");
        assert!(load_links_page(conn, None, None, 205, 200)?.is_empty());
        assert_eq!(load_links_page(conn, None, None, 6, 7)?.len(), 7);
        assert_eq!(load_links_page(conn, None, None, 0, 0)?.len(), 1);
        assert!(load_links_page(conn, Some("item"), None, 0, 200)?.is_empty());
        Ok(())
    })
    .unwrap();
}

#[test]
fn recent_event_keeps_separator_inside_product_name() {
    let db = purchase_db();
    db.with_transaction(|conn| {
        conn.execute(
            "UPDATE life_event_items SET item_name_snapshot='米、面组合装'",
            [],
        )?;
        let rows = queries::recent_events(conn, 20, None)?;
        assert_eq!(rows[0].item_names, vec!["米、面组合装"]);
        Ok(())
    })
    .unwrap();
}

#[test]
fn received_file_availability_is_derived_consistently_without_changing_link() {
    let db = purchase_db();
    db.with_transaction(|conn| {
        conn.execute_batch(
            "INSERT INTO life_document_links (id,owner_type,owner_id,document_ref,document_source,
                remote_ref,remote_source,transfer_state,created_at,updated_at)
             VALUES ('receipt','event','event','capture','capture_asset','received','file',
                'transferred','2026-12-01','2026-12-01');",
        )?;
        // 恢复时 mobile_files 不随备份保留，引用仍留存但不得显示为本机可用。
        assert_eq!(
            load_link(conn, "receipt")?.unwrap().local_file_available,
            Some(false)
        );
        conn.execute_batch(
            "INSERT INTO mobile_files (id,direction,name,size,status,stored_path,chunk_size,chunks,
                created_at,updated_at) VALUES ('received','to_desktop','receipt.jpg',1,'ready',
                'received/receipt.jpg',1,1,'2026-12-01','2026-12-01');",
        )?;
        assert_eq!(
            load_links(conn, None, None)?[0].local_file_available,
            Some(true)
        );
        assert_eq!(
            load_event_detail(conn, "event")?.links[0].local_file_available,
            Some(true)
        );
        let mut history = list_purchases_for_item(conn, "item", 10)?;
        attach_event_links(conn, &mut history)?;
        assert_eq!(history[0].links[0].local_file_available, Some(true));
        for sql in [
            "UPDATE mobile_files SET direction='to_phone'",
            "UPDATE mobile_files SET direction='to_desktop',status='pending'",
            "UPDATE mobile_files SET status='ready',stored_path=''",
        ] {
            conn.execute(sql, [])?;
            assert_eq!(
                load_link(conn, "receipt")?.unwrap().local_file_available,
                Some(false)
            );
        }
        assert_eq!(
            load_link(conn, "receipt")?.unwrap().transfer_state,
            "transferred"
        );
        conn.execute(
            "UPDATE life_document_links SET remote_source='shelf_item'",
            [],
        )?;
        assert_eq!(
            load_link(conn, "receipt")?.unwrap().local_file_available,
            None
        );
        Ok(())
    })
    .unwrap();
}

#[test]
fn amount_without_currency_and_default_requires_explicit_choice() {
    let db = Db::open_in_memory().unwrap();
    let item = LifeItemInput {
        name: Some("大米".into()),
        total_price: Some("48".into()),
        ..Default::default()
    };
    let err = db
        .with_read(|conn| build_event_item_values(conn, &item))
        .unwrap_err();
    match err {
        AppError::Validation(message) => assert!(message.contains("请选择货币")),
        other => panic!("期望校验错误，实际 {other:?}"),
    }
}
