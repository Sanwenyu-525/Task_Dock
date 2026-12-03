//! 收集与暂存 V2 后端公共 API 集成测试。
//!
//! 这些用例从库外部调用公开 API，避免依赖 `#[cfg(test)]` 模块；覆盖 v121
//! 迁移、Shelf 分区批量归组/删除、Capture 专注分页与分区投递。

use std::path::PathBuf;

use rusqlite::Connection;
use task_dock_lib::db::{apply_migrations, migrations_for_test, Db};
use task_dock_lib::error::AppError;
use task_dock_lib::quick_capture::store as capture;
use task_dock_lib::shelf;

fn temp_dir(tag: &str) -> PathBuf {
    let nanos = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .unwrap()
        .as_nanos();
    let dir = std::env::temp_dir().join(format!("taskdock-v2-{tag}-{nanos}"));
    std::fs::create_dir_all(&dir).unwrap();
    dir
}

fn input(client_id: &str, content: &str) -> capture::SubmitCaptureInput {
    capture::SubmitCaptureInput {
        client_id: client_id.into(),
        kind: "text".into(),
        content: content.into(),
        url: None,
        note: None,
        attachment_ids: Vec::new(),
    }
}

#[test]
fn shelf_groups_assign_reorder_and_delete_keep_items_consistent() {
    let dir = temp_dir("shelf-groups");
    let db = Db::open(&dir.join("t.db")).unwrap();

    let first = shelf::group_create(&db, "待读").unwrap();
    shelf::group_update_appearance(&db, &first.id, "star", "amber").unwrap();
    let item = shelf::add_text(&db, "分区条目", "manual", Some(&first.id)).unwrap();

    let groups = shelf::list_groups(&db).unwrap();
    let first_row = groups.iter().find(|g| g.id == first.id).unwrap();
    assert_eq!(first_row.icon_key, "star");
    assert_eq!(first_row.color_token, "amber");
    assert_eq!(first_row.file_count, 1);

    let second = shelf::group_create(&db, "归档").unwrap();
    let all_groups = shelf::list_groups(&db).unwrap();
    let mut ordered = all_groups.iter().map(|g| g.id.clone()).collect::<Vec<_>>();
    ordered.retain(|id| id != &second.id);
    ordered.insert(1, second.id.clone());
    shelf::group_reorder(&db, &ordered).unwrap();
    let reordered = shelf::list_groups(&db).unwrap();
    assert_eq!(
        reordered.iter().map(|g| g.id.clone()).collect::<Vec<_>>(),
        ordered
    );

    shelf::group_assign_many(&db, &[item.id.clone()], Some(&second.id)).unwrap();
    let moved_group: String = db
        .with_read(|conn| {
            conn.query_row(
                "SELECT group_id FROM shelf_items WHERE id = ?1",
                [&item.id],
                |r| r.get(0),
            )
            .map_err(AppError::from)
        })
        .unwrap();
    assert_eq!(moved_group, second.id);

    shelf::group_delete(&db, &second.id).unwrap();
    let fallback_group: String = db
        .with_read(|conn| {
            conn.query_row(
                "SELECT group_id FROM shelf_items WHERE id = ?1",
                [&item.id],
                |r| r.get(0),
            )
            .map_err(AppError::from)
        })
        .unwrap();
    assert_eq!(fallback_group, "shelf-default");
    assert!(!shelf::list_groups(&db)
        .unwrap()
        .iter()
        .any(|g| g.id == second.id));

    shelf::group_reorder(
        &db,
        &shelf::list_groups(&db)
            .unwrap()
            .iter()
            .map(|g| g.id.clone())
            .collect::<Vec<_>>(),
    )
    .unwrap();
    let missing = vec!["missing-group".to_string()];
    assert!(shelf::group_assign_many(&db, &[item.id.clone()], Some(missing[0].as_str())).is_err());
    drop(db);
    let _ = std::fs::remove_dir_all(&dir);
}

#[test]
fn capture_focus_session_freezes_upper_bound_and_delivery_is_idempotent() {
    let dir = temp_dir("capture-focus");
    let db = Db::open(&dir.join("t.db")).unwrap();
    for (idx, content) in ["一", "二", "三", "四"].iter().enumerate() {
        capture::submit(&db, input(&format!("c{idx}"), content)).unwrap();
    }

    let first = capture::focus_page(&db, Some("inbox"), None, None, Some(2), None, None).unwrap();
    assert_eq!(first.total, 4);
    assert_eq!(first.items.len(), 2);
    assert!(first.has_more);
    assert!(first.session_token.starts_with("v1:"));

    // 会话开始后新增记录：更高 rowid 被高水位排除。
    capture::submit(&db, input("late", "会话外新增")).unwrap();
    let second = capture::focus_page(
        &db,
        Some("inbox"),
        None,
        None,
        Some(2),
        first.next_cursor.as_deref(),
        Some(&first.session_token),
    )
    .unwrap();
    assert_eq!(second.total, 4, "会话总数必须冻结");
    assert_eq!(second.items.len(), 2);
    assert!(!second.has_more);
    assert!(!second.items.iter().any(|i| i.id.starts_with("late")));

    let group = shelf::group_create(&db, "投递箱").unwrap();
    let delivered = first.items[0].id.clone();
    let one = capture::deliver_to_shelf(&db, &delivered, &group.id).unwrap();
    let two = capture::deliver_to_shelf(&db, &delivered, &group.id).unwrap();
    assert!(!one.duplicate);
    assert!(two.duplicate);
    assert_eq!(two.shelf_item_id, one.shelf_item_id);
    assert_eq!(two.delivery_count, 2);
    assert_eq!(capture::get(&db, &delivered).unwrap().status, "inbox");

    let report = capture::batch_mark_handled(
        &db,
        &[
            first.items[1].id.clone(),
            "missing-capture".into(),
            first.items[1].id.clone(),
        ],
    )
    .unwrap();
    assert_eq!(report.requested, 2, "重复 ID 应去重");
    assert_eq!(report.succeeded, 1);
    assert_eq!(report.failed.len(), 1);

    drop(db);
    let _ = std::fs::remove_dir_all(&dir);
}

#[test]
fn v121_migration_is_additive_and_tolerates_legacy_duplicate_shelf_names() {
    let dir = temp_dir("mig121");
    let path = dir.join("t.db");
    {
        let conn = Connection::open(&path).unwrap();
        conn.pragma_update(None, "foreign_keys", "ON").unwrap();
        let migrations = migrations_for_test();
        let idx121 = migrations.iter().position(|(v, _)| *v == 121).unwrap();
        apply_migrations(&conn, 0, &migrations[..idx121]).unwrap();
        conn.execute(
            "INSERT INTO shelf_groups (id, name, builtin, sort_order, created_at) \
             VALUES ('legacy-a', '重名分区', 0, 90, '2026-01-01T00:00:00Z'), \
                    ('legacy-b', '重名分区', 0, 91, '2026-01-01T00:00:00Z')",
            [],
        )
        .unwrap();
    }

    let db = Db::open(&path).unwrap();
    db.with_conn(|conn| {
        let version: i64 = conn.query_row("PRAGMA user_version", [], |r| r.get(0))?;
        assert!(version >= 121, "至少应升级到 v121，实际 {version}");
        let note_cols: Vec<String> = conn
            .prepare("PRAGMA table_info(notes)")?
            .query_map([], |r| r.get::<_, String>(1))?
            .collect::<Result<_, _>>()?;
        assert!(note_cols.contains(&"category_id".to_string()));
        let tables: Vec<String> = conn
            .prepare(
                "SELECT name FROM sqlite_master WHERE type = 'table' AND name IN \
                 ('note_categories','note_tags','note_capture_sources', \
                  'note_shelf_links','capture_shelf_deliveries')",
            )?
            .query_map([], |r| r.get::<_, String>(0))?
            .collect::<Result<_, _>>()?;
        assert_eq!(tables.len(), 5);
        let duplicates: i64 = conn.query_row(
            "SELECT COUNT(*) FROM shelf_groups WHERE name = '重名分区' COLLATE NOCASE",
            [],
            |r| r.get(0),
        )?;
        assert_eq!(duplicates, 2);
        Ok::<_, AppError>(())
    })
    .unwrap();
    drop(db);
    let _ = std::fs::remove_dir_all(&dir);
}
