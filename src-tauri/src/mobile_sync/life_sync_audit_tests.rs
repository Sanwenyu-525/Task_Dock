use super::*;

fn patch(key: &str, value: serde_json::Value) -> serde_json::Map<String, Value> {
    let mut map = serde_json::Map::new();
    map.insert(key.to_string(), value);
    map
}

#[test]
fn patch_quantity_keeps_legacy_zero_without_accepting_garbage() {
    // 同步复制的是既有记录，不能因为输入层现在要求正数就让历史 0 卡住同步。
    assert_eq!(
        patch_quantity(
            &patch("quantityValue", Value::String("0".into())),
            "quantityValue"
        )
        .unwrap()
        .as_deref(),
        Some("0")
    );
    assert_eq!(
        patch_quantity(
            &patch("quantityValue", Value::String("5.500".into())),
            "quantityValue"
        )
        .unwrap()
        .as_deref(),
        Some("5.5")
    );
    assert_eq!(
        patch_quantity(&patch("quantityValue", Value::Null), "quantityValue").unwrap(),
        None
    );
    assert!(patch_quantity(
        &patch("quantityValue", Value::String("1,000".into())),
        "quantityValue"
    )
    .is_err());
    assert!(patch_quantity(
        &patch("quantityValue", Value::String("1e3".into())),
        "quantityValue"
    )
    .is_err());
}

fn sync_op(entity: &str, id: &str, fields: Value) -> SyncOp {
    SyncOp {
        op_id: format!("op-{id}"),
        entity: entity.into(),
        id: id.into(),
        base_rev: 0,
        patch: fields.as_object().cloned().unwrap(),
        deleted: false,
        base_fields: Map::new(),
    }
}

fn sync_db() -> Db {
    let db = Db::open_in_memory().unwrap();
    db.with_transaction(|conn| {
        conn.execute_batch(
            "INSERT INTO life_events (id,occurred_at,created_at,updated_at)
             VALUES ('event','2026-12-01T00:00:00Z','2026-12-01T00:00:00Z','2026-12-01T00:00:00Z');",
        )?;
        Ok(())
    })
    .unwrap();
    db
}

#[test]
fn sync_money_rejects_overflow_and_preserves_exact_limit() {
    let max = crate::commands::life::MAX_AMOUNT_MINOR;
    assert_eq!(
        patch_money(&patch("amount", json!(max)), "amount").unwrap(),
        Some(max)
    );
    assert!(patch_money(&patch("amount", json!(max + 1)), "amount").is_err());
    assert!(patch_money(&patch("amount", json!(-1)), "amount").is_err());
    let db = sync_db();
    let invalid = sync_op(
        "life_event_item",
        "row",
        json!({
            "eventId":"event", "itemNameSnapshot":"大米", "currency":"CNY",
            "totalPriceMinor":max + 1
        }),
    );
    let result = apply_push(&db, "phone", &[invalid]).unwrap();
    assert!(result.ack.is_empty());
    assert_eq!(result.conflicts[0].reason, "invalid_patch");
    db.with_read(|conn| {
        assert!(load_life_event_item_row(conn, "row")?.is_none());
        Ok(())
    })
    .unwrap();
}

#[test]
fn sync_receipt_rejects_invalid_create_and_update_without_corrupting_row() {
    let db = sync_db();
    for (id, invalid_fields) in [
        ("negative", json!({"byteSize":-1})),
        ("no-remote", json!({"transferState":"transferred"})),
    ] {
        let mut fields = json!({
            "ownerType":"event", "ownerId":"event", "documentRef":id,
            "documentSource":"capture_asset"
        });
        fields
            .as_object_mut()
            .unwrap()
            .extend(invalid_fields.as_object().unwrap().clone());
        let result =
            apply_push(&db, "phone", &[sync_op("life_document_link", id, fields)]).unwrap();
        assert!(result.ack.is_empty());
        assert_eq!(result.conflicts[0].reason, "invalid_patch");
    }
    let valid = sync_op(
        "life_document_link",
        "receipt",
        json!({
            "ownerType":"event", "ownerId":"event", "documentRef":"capture",
            "documentSource":"capture_asset", "byteSize":1, "transferState":"transferred",
            "remoteRef":"received", "remoteSource":"file"
        }),
    );
    assert_eq!(
        apply_push(&db, "phone", &[valid.clone()])
            .unwrap()
            .ack
            .len(),
        1
    );
    assert_eq!(apply_push(&db, "phone", &[valid]).unwrap().ack.len(), 1);
    for (index, fields) in [json!({"byteSize":-1}), json!({"remoteRef":null})]
        .into_iter()
        .enumerate()
    {
        let mut invalid = sync_op("life_document_link", "receipt", fields);
        invalid.op_id = format!("invalid-update-{index}");
        invalid.base_rev = db
            .with_read(|conn| latest_seq(conn, "life_document_link", "receipt"))
            .unwrap();
        let result = apply_push(&db, "phone", &[invalid]).unwrap();
        assert!(result.ack.is_empty());
        assert_eq!(result.conflicts[0].reason, "invalid_patch");
    }
    db.with_read(|conn| {
        let row = load_life_document_link_row(conn, "receipt")?.unwrap();
        assert_eq!(row.byte_size, Some(1));
        assert_eq!(row.remote_ref.as_deref(), Some("received"));
        assert_eq!(
            conn.query_row("SELECT COUNT(*) FROM life_document_links", [], |r| r
                .get::<_, i64>(0))?,
            1
        );
        Ok(())
    })
    .unwrap();
}
