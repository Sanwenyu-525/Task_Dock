use super::*;

#[test]
fn invalid_incomplete_duplicate_and_over_limit_ids_never_write() {
    let db = Db::open_in_memory().unwrap();
    let surface = OrderSurface::Dock;
    let read = native(PinSource::ShellComplete, &["A.lnk", "B.lnk"]);
    let first = view(&db, Some(&read)).unwrap();
    let expected = &first.dock_order_snapshot;
    for request in [
        vec![],
        ids(&["winpin:A.lnk"]),
        ids(&["winpin:A.lnk", "winpin:A.lnk"]),
        ids(&["winpin:A.lnk", "not-present"]),
        ids(&["winpin:A.lnk", " winpin:B.lnk"]),
        ids(&["winpin:A.lnk", "\0"]),
        vec!["a".repeat(301), "winpin:B.lnk".into()],
        (0..65).map(|i| format!("id-{i}")).collect(),
    ] {
        assert!(save_from_read(&db, surface, expected, &request, Some(&read)).is_err());
        assert_eq!(raw(&db, surface.key(OrderDomain::Native)), None);
    }
    // 真实 collector 允许这样的 ImplicitAppShortcuts 相对 key，必须明确拒绝，不能截断。
    let key = format!(
        r"ImplicitAppShortcuts\{}\{}.lnk",
        "a".repeat(64),
        "b".repeat(220)
    );
    let long_id = pin_target_id(&key);
    assert!(long_id.chars().count() > MAX_ID_CHARS);
    let long_read = native(PinSource::ShellComplete, &[&key]);
    let long_view = view(&db, Some(&long_read)).unwrap();
    assert_eq!(
        long_view.dock_order_snapshot.active_ids,
        vec![long_id.clone()]
    );
    assert!(!long_view.dock_order_snapshot.can_reorder);
    let mut forged = long_view.dock_order_snapshot;
    forged.can_reorder = true;
    assert!(save_from_read(&db, surface, &forged, &[long_id], Some(&long_read)).is_err());
    assert_eq!(raw(&db, surface.key(OrderDomain::Native)), None);
    assert_eq!(raw(&db, surface.legacy_key()), None);
}

#[test]
fn same_snapshot_concurrent_cas_has_one_winner_and_independent_surface() {
    use std::sync::{Arc, Barrier};
    let db = Arc::new(Db::open_in_memory().unwrap());
    let read = native(PinSource::ShellComplete, &["A.lnk", "B.lnk"]);
    let first = view(&db, Some(&read)).unwrap();
    assert_ne!(
        first.dock_order_snapshot.revision,
        first.start_order_snapshot.revision
    );
    assert!(save_from_read(
        &db,
        OrderSurface::Start,
        &first.dock_order_snapshot,
        &ids(&["winpin:A.lnk", "winpin:B.lnk"]),
        Some(&read)
    )
    .is_err());
    let barrier = Arc::new(Barrier::new(3));
    let mut workers = Vec::new();
    for order in [
        ids(&["winpin:B.lnk", "winpin:A.lnk"]),
        ids(&["winpin:A.lnk", "winpin:B.lnk"]),
    ] {
        let db = db.clone();
        let read = read.clone();
        let expected = first.dock_order_snapshot.clone();
        let barrier = barrier.clone();
        workers.push(std::thread::spawn(move || {
            barrier.wait();
            save_from_read(&db, OrderSurface::Dock, &expected, &order, Some(&read))
        }));
    }
    barrier.wait();
    let outcomes: Vec<_> = workers
        .into_iter()
        .map(|worker| worker.join().unwrap())
        .collect();
    assert_eq!(outcomes.iter().filter(|result| result.is_ok()).count(), 1);
    assert_eq!(
        outcomes
            .iter()
            .filter(|result| matches!(result, Err(AppError::Conflict(_))))
            .count(),
        1
    );
    let winner = outcomes.into_iter().find_map(Result::ok).unwrap();
    let confirmed = view(&db, Some(&read)).unwrap();
    assert_eq!(target_ids(&confirmed.dock), winner.order);
    assert_eq!(confirmed.dock_order_snapshot, winner.snapshot);
    assert_eq!(confirmed.start_order_snapshot, first.start_order_snapshot);
    // ABA 不允许旧修订再次使用，即便另一次拖拽恢复原顺序。
    let again = save_from_read(
        &db,
        OrderSurface::Dock,
        &winner.snapshot,
        &ids(&["winpin:A.lnk", "winpin:B.lnk"]),
        Some(&read),
    )
    .unwrap();
    assert_ne!(again.snapshot.revision, winner.snapshot.revision);
    assert!(save_from_read(
        &db,
        OrderSurface::Dock,
        &first.dock_order_snapshot,
        &ids(&["winpin:A.lnk", "winpin:B.lnk"]),
        Some(&read)
    )
    .is_err());
}

#[test]
fn same_id_set_source_flip_and_library_transaction_membership_changes_reject() {
    let db = Db::open_in_memory().unwrap();
    seed_favorite(&db, "fav-a", 2, false);
    seed_favorite(&db, "fav-b", 1, false);
    let mut read = native(PinSource::ShellComplete, &["A.lnk", "B.lnk"]);
    read.pins[0].display_name = "fav-a".into();
    read.pins[1].display_name = "fav-b".into();
    let native_view = view(&db, Some(&read)).unwrap();
    let fallback = view(&db, None).unwrap();
    assert_eq!(
        native_view.start_order_snapshot.active_ids,
        fallback.start_order_snapshot.active_ids
    );
    assert_ne!(native_view.pin_source, fallback.pin_source);
    assert!(save_from_read(
        &db,
        OrderSurface::Start,
        &native_view.start_order_snapshot,
        &ids(&["fav-b", "fav-a"]),
        None
    )
    .is_err());
    assert!(save_from_read(
        &db,
        OrderSurface::Start,
        &fallback.start_order_snapshot,
        &ids(&["fav-b", "fav-a"]),
        Some(&read)
    )
    .is_err());
    db.with_conn(|conn| {
        conn.execute(
            "UPDATE navigation_targets SET favorite=0 WHERE id='fav-b'",
            [],
        )?;
        Ok(())
    })
    .unwrap();
    assert!(save_from_read(
        &db,
        OrderSurface::Start,
        &fallback.start_order_snapshot,
        &ids(&["fav-b", "fav-a"]),
        None
    )
    .is_err());
    assert_eq!(
        raw(&db, OrderSurface::Start.key(OrderDomain::Fallback)),
        None
    );
    assert_eq!(raw(&db, OrderSurface::Start.key(OrderDomain::Native)), None);
}

#[test]
fn damaged_storage_and_failed_write_preserve_prior_bytes() {
    let db = Db::open_in_memory().unwrap();
    let surface = OrderSurface::Dock;
    let key = surface.key(OrderDomain::Native);
    let read = native(PinSource::ShellComplete, &["A.lnk", "B.lnk"]);
    let first = view(&db, Some(&read)).unwrap();
    let desired = ids(&["winpin:B.lnk", "winpin:A.lnk"]);
    let receipt = save_from_read(
        &db,
        surface,
        &first.dock_order_snapshot,
        &desired,
        Some(&read),
    )
    .unwrap();
    let saved = raw(&db, key).unwrap();
    db.with_conn(|conn| {
        conn.execute_batch(
            "CREATE TRIGGER fixture_reject_order BEFORE UPDATE ON application_settings
             WHEN OLD.key='desktop_shell_dock_order_native_v2'
             BEGIN SELECT RAISE(ABORT, 'fixture'); END;",
        )?;
        Ok(())
    })
    .unwrap();
    assert!(save_from_read(
        &db,
        surface,
        &receipt.snapshot,
        &ids(&["winpin:A.lnk", "winpin:B.lnk"]),
        Some(&read)
    )
    .is_err());
    assert_eq!(raw(&db, key).as_deref(), Some(saved.as_str()));
    db.with_conn(|conn| {
        conn.execute_batch("DROP TRIGGER fixture_reject_order;")?;
        Ok(())
    })
    .unwrap();
    // 损坏 JSON / 未知版本均禁止修改原记录，又不禁止应用列表查看。
    for bad in [
        "not-json",
        r#"{"version":99,"generation":"unrecognized","order":[]}"#,
    ] {
        write_raw(&db, key, bad);
        let now = view(&db, Some(&read)).unwrap();
        assert_eq!(now.dock.len(), 2);
        assert!(!now.dock_order_snapshot.can_reorder);
        assert!(save_from_read(&db, surface, &receipt.snapshot, &desired, Some(&read)).is_err());
        assert_eq!(raw(&db, key).as_deref(), Some(bad));
    }
    // SQLite 类型故障真实读取错误不能转为不存在。
    let blob = b"fixture-order-bytes";
    db.with_conn(|conn| {
        conn.execute(
            "UPDATE application_settings SET value=?1 WHERE key=?2",
            rusqlite::params![blob.as_slice(), key],
        )?;
        Ok(())
    })
    .unwrap();
    assert!(view(&db, Some(&read)).is_err());
    assert!(save_from_read(&db, surface, &receipt.snapshot, &desired, Some(&read)).is_err());
    let after: (String, Vec<u8>) = db
        .with_conn(|conn| {
            Ok(conn.query_row(
                "SELECT typeof(value),CAST(value AS BLOB) FROM application_settings WHERE key=?1",
                [key],
                |row| Ok((row.get(0)?, row.get(1)?)),
            )?)
        })
        .unwrap();
    assert_eq!(after, ("blob".into(), blob.to_vec()));
}

#[test]
fn dormant_capacity_limit_rejects_without_dropping_prior_order() {
    let db = Db::open_in_memory().unwrap();
    let surface = OrderSurface::Start;
    let read = native(PinSource::ShellComplete, &["New.lnk", "A.lnk"]);
    let legacy: Vec<String> = std::iter::once("winpin:A.lnk".into())
        .chain((0..63).map(|i| format!("winpin:Dormant{i}.lnk")))
        .collect();
    let raw_legacy = serde_json::to_string(&legacy).unwrap();
    write_raw(&db, surface.legacy_key(), &raw_legacy);
    let first = view(&db, Some(&read)).unwrap();
    assert!(!first.start_order_snapshot.can_reorder);
    let mut forged = first.start_order_snapshot;
    forged.can_reorder = true;
    assert!(save_from_read(
        &db,
        surface,
        &forged,
        &ids(&["winpin:A.lnk", "winpin:New.lnk"]),
        Some(&read)
    )
    .is_err());
    assert_eq!(
        raw(&db, surface.legacy_key()).as_deref(),
        Some(raw_legacy.as_str())
    );
    assert_eq!(raw(&db, surface.key(OrderDomain::Native)), None);
}
