use super::super::taskbar_pins::{pin_target_id, TaskbarPin};
use super::*;

fn ids(items: &[&str]) -> Vec<String> {
    items.iter().map(|id| (*id).to_string()).collect()
}

fn target_ids(apps: &[apps::ShellApp]) -> Vec<String> {
    apps.iter().map(|app| app.target_id.clone()).collect()
}

fn native(source: PinSource, names: &[&str]) -> TaskbarPinsRead {
    TaskbarPinsRead {
        source,
        pins: names
            .iter()
            .map(|name| TaskbarPin {
                key: (*name).to_string(),
                shortcut_path: String::new(),
                display_name: (*name).to_string(),
                exe_path: String::new(),
                launch_args: String::new(),
                working_dir: String::new(),
                app_user_model_id: String::new(),
            })
            .collect(),
    }
}

fn seed_favorite(db: &Db, id: &str, uses: i64, hidden: bool) {
    db.with_conn(|conn| {
        conn.execute(
            "INSERT INTO navigation_targets
              (id,display_name,target_type,app_key,favorite,hidden,use_count,created_at,updated_at)
              VALUES (?1,?1,'application',?1,1,?2,?3,'fixture','fixture')",
            rusqlite::params![id, hidden, uses],
        )?;
        Ok(())
    })
    .unwrap();
}

fn view(db: &Db, pins: Option<&TaskbarPinsRead>) -> AppResult<DesktopShellApps> {
    db.with_conn(|conn| {
        let targets = list_targets_conn(conn, false)?;
        let mut result = apps::shell_apps_from_pin_read(targets, &RunningSnapshot::default(), pins);
        apply_saved_orders(conn, &mut result)?;
        Ok(result)
    })
}

fn order_snapshot(apps: &DesktopShellApps, surface: OrderSurface) -> &PinOrderSnapshot {
    match surface {
        OrderSurface::Dock => &apps.dock_order_snapshot,
        OrderSurface::Start => &apps.start_order_snapshot,
    }
}

fn raw(db: &Db, key: &str) -> Option<String> {
    db.get_setting_raw(key).unwrap()
}

fn write_raw(db: &Db, key: &str, value: &str) {
    db.with_conn(|conn| {
        conn.execute(
            "INSERT INTO application_settings (key,value,updated_at) VALUES (?1,?2,'fixture')
             ON CONFLICT(key) DO UPDATE SET value=excluded.value",
            rusqlite::params![key, value],
        )?;
        Ok(())
    })
    .unwrap();
}

fn stored(db: &Db, surface: OrderSurface, domain: OrderDomain) -> StoredOrder {
    serde_json::from_str(&raw(db, surface.key(domain)).unwrap()).unwrap()
}

#[test]
fn fallback_sort_never_overwrites_native_domain_or_legacy() {
    let db = Db::open_in_memory().unwrap();
    let original = r#" [ "winpin:B.lnk", "winpin:A.lnk" ] "#;
    let read = native(PinSource::ShellComplete, &["A.lnk", "B.lnk"]);
    seed_favorite(&db, "fav-a", 2, false);
    seed_favorite(&db, "fav-b", 1, false);
    for surface in [OrderSurface::Dock, OrderSurface::Start] {
        write_raw(&db, surface.legacy_key(), original);
        let first = view(&db, Some(&read)).unwrap();
        let expected = order_snapshot(&first, surface);
        assert!(expected.can_reorder);
        assert_eq!(raw(&db, surface.key(OrderDomain::Native)), None);
        assert_eq!(raw(&db, surface.key(OrderDomain::Fallback)), None);
        save_from_read(
            &db,
            surface,
            expected,
            &ids(&["winpin:B.lnk", "winpin:A.lnk"]),
            Some(&read),
        )
        .unwrap();
        let native_before = raw(&db, surface.key(OrderDomain::Native));
        let fallback = view(&db, None).unwrap();
        assert_eq!(fallback.pin_source, PinSource::LibraryFallback);
        let expected = order_snapshot(&fallback, surface);
        assert!(expected.can_reorder);
        save_from_read(&db, surface, expected, &ids(&["fav-b", "fav-a"]), None).unwrap();
        assert_eq!(raw(&db, surface.key(OrderDomain::Native)), native_before);
        assert_eq!(raw(&db, surface.legacy_key()).as_deref(), Some(original));
        assert_eq!(
            stored(&db, surface, OrderDomain::Fallback).order,
            ids(&["fav-b", "fav-a"])
        );
    }
    let recovered = view(&db, Some(&read)).unwrap();
    assert_eq!(
        target_ids(&recovered.dock),
        ids(&["winpin:B.lnk", "winpin:A.lnk"])
    );
    assert_eq!(
        target_ids(&recovered.pinned),
        ids(&["winpin:B.lnk", "winpin:A.lnk"])
    );
    let fallback = view(&db, None).unwrap();
    assert_eq!(target_ids(&fallback.pinned), ids(&["fav-b", "fav-a"]));
    assert_eq!(target_ids(&fallback.dock), ids(&["fav-b", "fav-a"]));
}

#[test]
fn native_missing_pins_keep_dormant_slots_and_recover_in_order() {
    let db = Db::open_in_memory().unwrap();
    let before = r#"["winpin:B.lnk","winpin:Missing.lnk","winpin:A.lnk"]"#;
    let available = native(PinSource::ShellComplete, &["B.lnk", "A.lnk"]);
    let restored = native(PinSource::ShellComplete, &["B.lnk", "A.lnk", "Missing.lnk"]);
    for surface in [OrderSurface::Dock, OrderSurface::Start] {
        write_raw(&db, surface.legacy_key(), before);
        let first = view(&db, Some(&available)).unwrap();
        let expected = order_snapshot(&first, surface);
        let receipt = save_from_read(
            &db,
            surface,
            expected,
            &ids(&["winpin:A.lnk", "winpin:B.lnk"]),
            Some(&available),
        )
        .unwrap();
        assert_eq!(receipt.order, ids(&["winpin:A.lnk", "winpin:B.lnk"]));
        assert_eq!(
            stored(&db, surface, OrderDomain::Native).order,
            ids(&["winpin:A.lnk", "winpin:Missing.lnk", "winpin:B.lnk"])
        );
        assert_eq!(raw(&db, surface.legacy_key()).as_deref(), Some(before));
    }
    let readback = view(&db, Some(&restored)).unwrap();
    let wanted = ids(&["winpin:A.lnk", "winpin:Missing.lnk", "winpin:B.lnk"]);
    assert_eq!(target_ids(&readback.dock), wanted);
    assert_eq!(target_ids(&readback.pinned), wanted);
}

#[test]
fn fallback_beyond_visible_limit_keeps_dormant_legacy_and_v2_items() {
    let db = Db::open_in_memory().unwrap();
    for i in 0..13 {
        seed_favorite(&db, &format!("fav-{i:02}"), 20 - i, false);
    }
    let surface = OrderSurface::Start;
    let legacy = r#"["fav-00","fav-12","fav-01"]"#;
    write_raw(&db, surface.legacy_key(), legacy);
    let first = view(&db, None).unwrap();
    assert_eq!(first.pinned.len(), 12);
    assert!(!first
        .start_order_snapshot
        .active_ids
        .contains(&"fav-12".into()));
    let mut requested = target_ids(&first.pinned);
    requested.reverse();
    let receipt =
        save_from_read(&db, surface, &first.start_order_snapshot, &requested, None).unwrap();
    assert_eq!(receipt.order, requested);
    let saved = stored(&db, surface, OrderDomain::Fallback).order;
    assert_eq!(saved.len(), 13);
    assert_eq!(saved[1], "fav-12");
    assert_eq!(raw(&db, surface.legacy_key()).as_deref(), Some(legacy));
    // 收藏12进入前12，原显示项退出；下一次排序不能丢失之前的休眠历史。
    db.with_conn(|conn| {
        conn.execute(
            "UPDATE navigation_targets SET use_count=999 WHERE id='fav-12'",
            [],
        )?;
        Ok(())
    })
    .unwrap();
    let next = view(&db, None).unwrap();
    assert!(next
        .start_order_snapshot
        .active_ids
        .contains(&"fav-12".into()));
    assert!(!next
        .start_order_snapshot
        .active_ids
        .contains(&"fav-11".into()));
    assert!(save_from_read(&db, surface, &receipt.snapshot, &requested, None).is_err());
    let mut new_order = target_ids(&next.pinned);
    new_order.reverse();
    save_from_read(&db, surface, &next.start_order_snapshot, &new_order, None).unwrap();
    let saved_again = stored(&db, surface, OrderDomain::Fallback).order;
    assert_eq!(saved_again.len(), 13);
    assert!(saved_again.contains(&"fav-11".into()));
    assert_eq!(view(&db, None).unwrap().pinned.len(), 12);
}

#[test]
fn partial_and_unknown_always_read_only_and_only_complete_reports_native_empty() {
    let db = Db::open_in_memory().unwrap();
    let surface = OrderSurface::Start;
    let complete = native(PinSource::ShellComplete, &["A.lnk", "B.lnk"]);
    let first = view(&db, Some(&complete)).unwrap();
    for source in [
        PinSource::ShellPartial,
        PinSource::DirectoryPartial,
        PinSource::Unknown,
    ] {
        for names in [&["A.lnk", "B.lnk"][..], &[][..]] {
            let read = native(source, names);
            let now = view(&db, Some(&read)).unwrap();
            assert_eq!(now.pin_source, source);
            assert!(!now.start_order_snapshot.can_reorder);
            assert!(!now.dock_order_snapshot.can_reorder);
            assert!(save_from_read(
                &db,
                surface,
                &first.start_order_snapshot,
                &ids(&["winpin:B.lnk", "winpin:A.lnk"]),
                Some(&read)
            )
            .is_err());
        }
    }
    let empty = native(PinSource::ShellComplete, &[]);
    assert_eq!(
        view(&db, Some(&empty)).unwrap().pin_source,
        PinSource::ShellComplete
    );
    assert!(view(&db, Some(&empty)).unwrap().pinned.is_empty());
    assert_eq!(
        view(&db, None).unwrap().pin_source,
        PinSource::LibraryFallback
    );
    assert_eq!(raw(&db, surface.key(OrderDomain::Native)), None);
    assert_eq!(raw(&db, surface.key(OrderDomain::Fallback)), None);
}

#[test]
fn source_projection_collision_lowers_completeness() {
    let db = Db::open_in_memory().unwrap();
    seed_favorite(&db, "matched", 1, false);
    let mut read = native(PinSource::ShellComplete, &["A.lnk", "B.lnk"]);
    for pin in &mut read.pins {
        pin.display_name = "matched".into();
    }
    // 同一个库 row 吞两个实际 native pin，既有身份语义未改；但此列表不得冒充完整。
    let result = view(&db, Some(&read)).unwrap();
    assert_eq!(result.pinned.len(), 1);
    assert_eq!(result.pin_source, PinSource::ShellPartial);
    assert!(!result.dock_order_snapshot.can_reorder);
    assert!(!result.start_order_snapshot.can_reorder);
}

#[test]
fn list_targets_conn_preserves_public_filter_and_order_contract() {
    use crate::navigation::target_resolver::list_targets;
    let db = Db::open_in_memory().unwrap();
    seed_favorite(&db, "low", 1, false);
    seed_favorite(&db, "high", 10, false);
    seed_favorite(&db, "hidden", 99, true);
    for include_hidden in [false, true] {
        let public = list_targets(&db, include_hidden).unwrap();
        let internal = db
            .with_transaction(|conn| list_targets_conn(conn, include_hidden))
            .unwrap();
        assert_eq!(
            serde_json::to_value(&public).unwrap(),
            serde_json::to_value(&internal).unwrap()
        );
        let actual = internal.into_iter().map(|row| row.id).collect::<Vec<_>>();
        let expected = if include_hidden {
            ids(&["hidden", "high", "low"])
        } else {
            ids(&["high", "low"])
        };
        assert_eq!(actual, expected);
    }
}

#[test]
fn wire_receipt_has_only_current_visible_order_and_new_opaque_revision() {
    let db = Db::open_in_memory().unwrap();
    let surface = OrderSurface::Start;
    write_raw(
        &db,
        surface.legacy_key(),
        r#"["winpin:B.lnk","winpin:Missing.lnk","winpin:A.lnk"]"#,
    );
    let read = native(PinSource::ShellComplete, &["A.lnk", "B.lnk"]);
    let first = view(&db, Some(&read)).unwrap();
    let expected = first.start_order_snapshot.clone();
    let receipt = save_from_read(
        &db,
        surface,
        &expected,
        &ids(&["winpin:A.lnk", "winpin:B.lnk"]),
        Some(&read),
    )
    .unwrap();
    let value = serde_json::to_value(&receipt).unwrap();
    assert_eq!(value["snapshot"]["source"], "shell_complete");
    assert_eq!(
        value["snapshot"]["active_ids"],
        serde_json::json!(["winpin:A.lnk", "winpin:B.lnk"])
    );
    assert_eq!(value["snapshot"]["can_reorder"], true);
    assert_eq!(
        value["order"],
        serde_json::json!(["winpin:A.lnk", "winpin:B.lnk"])
    );
    assert_ne!(receipt.snapshot.revision, expected.revision);
    assert!(!serde_json::to_string(&value)
        .unwrap()
        .contains("Missing.lnk"));
    assert_eq!(
        serde_json::from_value::<PinOrderSnapshot>(value["snapshot"].clone()).unwrap(),
        receipt.snapshot
    );
}

mod guards;
