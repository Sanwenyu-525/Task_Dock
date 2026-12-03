//! 收集与暂存 V2：备份写出/读取与恢复往返。
//!
//! 只走公开 API：先构造带 V2 数据的源库，再写完整备份、读取 bundle、
//! 恢复到空目标库，最后验证五张新表与 notes.category_id 的值。

use std::path::PathBuf;

use task_dock_lib::commands::backup::{self, BackupKind, BackupSources};
use task_dock_lib::commands::restore::{self, RestoreOptions};
use task_dock_lib::db::Db;
use task_dock_lib::quick_capture::store as capture;
use task_dock_lib::shelf;

fn temp_dir(tag: &str) -> PathBuf {
    let nanos = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .unwrap()
        .as_nanos();
    let dir = std::env::temp_dir().join(format!("taskdock-v2-backup-{tag}-{nanos}"));
    std::fs::create_dir_all(&dir).unwrap();
    dir
}

fn row_count(db: &Db, table: &str) -> i64 {
    db.with_read(|conn| {
        conn.query_row(&format!("SELECT COUNT(*) FROM {table}"), [], |r| r.get(0))
            .map_err(task_dock_lib::error::AppError::from)
    })
    .unwrap()
}

#[test]
fn v2_tables_survive_backup_and_restore_roundtrip() {
    let source_dir = temp_dir("source");
    let source = Db::open(&source_dir.join("source.db")).unwrap();

    let now = "2026-12-02T20:30:00+08:00".to_string();
    let category_id = "cat-backup".to_string();
    let note_id = "note-backup".to_string();
    source
        .with_conn(|conn| {
            conn.execute(
                "INSERT INTO note_categories (id,name,color_token,icon_key,sort_order,created_at) \
                 VALUES (?1,'项目资料','blue','folder',1,?2)",
                rusqlite::params![category_id, now],
            )?;
            conn.execute(
                "INSERT INTO notes (id,title,content,category_id,created_at,updated_at) \
                 VALUES (?1,'备份笔记','正文',?2,?3,?3)",
                rusqlite::params![note_id, category_id, now],
            )?;
            conn.execute(
                "INSERT INTO note_tags (note_id,tag,created_at) VALUES (?1,'备份',?2)",
                rusqlite::params![note_id, now],
            )?;
            conn.execute(
                "INSERT INTO note_tags (note_id,tag,created_at) VALUES (?1,'V2',?2)",
                rusqlite::params![note_id, now],
            )?;
            Ok::<_, task_dock_lib::error::AppError>(())
        })
        .unwrap();

    let group = shelf::group_create(&source, "备份分区").unwrap();
    let shelf_item = shelf::add_text(&source, "暂存文本", "manual", Some(&group.id)).unwrap();
    source
        .with_conn(|conn| {
            conn.execute(
                "INSERT INTO note_shelf_links (note_id,shelf_item_id,created_at,updated_at) \
                 VALUES (?1,?2,?3,?3)",
                rusqlite::params![note_id, shelf_item.id, now],
            )?;
            Ok::<_, task_dock_lib::error::AppError>(())
        })
        .unwrap();

    let capture = capture::submit(
        &source,
        capture::SubmitCaptureInput {
            client_id: "backup-capture".into(),
            kind: "text".into(),
            content: "捕获正文".into(),
            url: None,
            note: None,
            attachment_ids: Vec::new(),
        },
    )
    .unwrap();
    capture::deliver_to_shelf(&source, &capture.id, &group.id).unwrap();
    source
        .with_conn(|conn| {
            conn.execute(
                "INSERT INTO note_capture_sources (note_id,capture_id,relation_kind,position,created_at) \
                 VALUES (?1,?2,'appended',0,?3)",
                rusqlite::params![note_id, capture.id, now],
            )?;
            Ok::<_, task_dock_lib::error::AppError>(())
        })
        .unwrap();

    let bundle = source_dir.join("v2-backup.json");
    let result =
        backup::write_bundle(&source, BackupSources::default(), &bundle, BackupKind::Full).unwrap();
    assert!(!result.partial);
    let staging = source_dir.join("staging");
    let read = backup::read_bundle(&bundle, &staging).unwrap();
    assert!(read.extended, "V2 表应进入扩展备份清单");

    let rows = std::fs::read_to_string(read.rows_dir.join("note_categories.jsonl")).unwrap();
    assert_eq!(rows.lines().count(), 1);
    assert!(rows.contains("项目资料"));
    let tag_rows = std::fs::read_to_string(read.rows_dir.join("note_tags.jsonl")).unwrap();
    assert!(tag_rows.lines().count() >= 2);
    let source_rows =
        std::fs::read_to_string(read.rows_dir.join("note_capture_sources.jsonl")).unwrap();
    assert!(source_rows.contains("converted_from") || source_rows.contains("appended"));
    let link_rows = std::fs::read_to_string(read.rows_dir.join("note_shelf_links.jsonl")).unwrap();
    assert!(link_rows.contains(&shelf_item.id));
    let delivery_rows =
        std::fs::read_to_string(read.rows_dir.join("capture_shelf_deliveries.jsonl")).unwrap();
    assert!(delivery_rows.contains(&group.id));

    let target_dir = temp_dir("target");
    let target = Db::open(&target_dir.join("target.db")).unwrap();
    restore::restore_bundle(
        &target_dir,
        &target,
        &bundle,
        &RestoreOptions {
            allow_partial: true,
            ..Default::default()
        },
    )
    .unwrap();

    assert_eq!(row_count(&target, "note_categories"), 1);
    assert!(row_count(&target, "note_tags") >= 2);
    assert!(row_count(&target, "note_capture_sources") >= 1);
    assert_eq!(row_count(&target, "note_shelf_links"), 1);
    assert_eq!(row_count(&target, "capture_shelf_deliveries"), 1);
    target
        .with_read(|conn| {
            let category_id: Option<String> = conn.query_row(
                "SELECT category_id FROM notes WHERE id = ?1",
                [&note_id],
                |r| r.get(0),
            )?;
            assert_eq!(category_id.as_deref(), Some("cat-backup"));
            Ok::<_, task_dock_lib::error::AppError>(())
        })
        .unwrap();

    drop(target);
    drop(source);
    let _ = std::fs::remove_dir_all(&source_dir);
    let _ = std::fs::remove_dir_all(&target_dir);
}
