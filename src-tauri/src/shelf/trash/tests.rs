use super::*;
use chrono::{Duration, Utc};
use rusqlite::params;

fn test_db() -> Db {
    Db::open_in_memory().expect("in-memory db")
}

fn test_root(tag: &str) -> std::path::PathBuf {
    let dir = std::env::temp_dir().join(format!("td-shelf-trash-{tag}-{}", uuid::Uuid::new_v4()));
    std::fs::create_dir_all(dir.join("files")).expect("files dir");
    std::fs::create_dir_all(dir.join("thumbs")).expect("thumbs dir");
    dir
}

fn cleanup(root: &Path) {
    let _ = std::fs::remove_dir_all(root);
}

fn seed(db: &Db, text: &str) -> String {
    crate::shelf::add_text(db, text, "manual", None)
        .expect("add text")
        .id
}

/// 给条目挂上真实托管文件并返回其绝对路径。
fn attach_managed(db: &Db, root: &Path, id: &str) -> std::path::PathBuf {
    let name = format!("{}.txt", uuid::Uuid::new_v4());
    let rel = format!("files/{name}");
    let abs = root.join("files").join(&name);
    let content = b"managed-bytes";
    std::fs::write(&abs, content).expect("write managed file");
    db.with_conn(|conn| {
        conn.execute(
            "UPDATE shelf_items SET managed_path = ?1, byte_size = ?2 WHERE id = ?3",
            params![rel, content.len() as i64, id],
        )
        .map_err(AppError::from)
    })
    .expect("update managed_path");
    abs
}

fn item_exists(db: &Db, id: &str) -> bool {
    db.with_read(|conn| {
        conn.query_row(
            "SELECT 1 FROM shelf_items WHERE id = ?1",
            params![id],
            |_| Ok(()),
        )
        .optional()
        .map(|row| row.is_some())
        .map_err(AppError::from)
    })
    .expect("query item")
}

fn insert_task(db: &Db, id: &str) {
    db.with_conn(|conn| {
        conn.execute(
            "INSERT INTO tasks (id, title, created_at, updated_at) VALUES (?1, 't', ?2, ?2)",
            params![id, now_iso()],
        )
        .map_err(AppError::from)
    })
    .expect("insert task");
}

fn insert_project(db: &Db, id: &str) {
    db.with_conn(|conn| {
        conn.execute(
            "INSERT INTO workspace_projects \
               (id, name, kind, status, root_path, note, created_at, updated_at) \
               VALUES (?1, 'p', 'general', 'active', '', '', ?2, ?2)",
            params![id, now_iso()],
        )
        .map_err(AppError::from)
    })
    .expect("insert project");
}

#[test]
fn soft_delete_keeps_managed_file_and_writes_snapshot() {
    let db = test_db();
    let root = test_root("soft-delete");
    let id = seed(&db, "soft delete item");
    let file = attach_managed(&db, &root, &id);
    let thumb = root.join("thumbs").join(format!("{id}.png"));
    std::fs::write(&thumb, b"thumb").expect("write thumb");

    let report = soft_delete(&db, &[id.clone()], false).expect("soft delete");
    assert_eq!(report.removed, 1);
    assert_eq!(report.skipped_protected, 0);
    assert_eq!(report.managed_retained, 1);
    assert!(!report.batch_id.is_empty());
    assert!(!item_exists(&db, &id));
    assert!(file.exists(), "托管文件必须保留到清理阶段");
    assert!(thumb.exists(), "缩略图必须保留到清理阶段");
    assert_eq!(count(&db).unwrap(), 1);

    let payload: String = db
        .with_read(|conn| {
            conn.query_row(
                "SELECT payload FROM shelf_trash WHERE batch_id = ?1",
                params![report.batch_id],
                |row| row.get(0),
            )
            .map_err(AppError::from)
        })
        .expect("payload");
    let snapshot: JsonValue = serde_json::from_str(&payload).expect("snapshot json");
    let expected_rel = format!("files/{}", file.file_name().unwrap().to_string_lossy());
    assert_eq!(
        snapshot["item"]["managed_path"].as_str(),
        Some(expected_rel.as_str())
    );
    assert!(snapshot["tags"].is_array());

    cleanup(&root);
}

#[test]
fn restore_brings_back_row_tags_group_and_relations() {
    let db = test_db();
    let root = test_root("restore");
    let group = crate::shelf::group_create(&db, "恢复分组").expect("group");
    let id = crate::shelf::add_text(&db, "restore item", "manual", Some(&group.id))
        .expect("add text")
        .id;
    let file = attach_managed(&db, &root, &id);
    let task_id = "task-restore";
    let project_id = "project-restore";
    insert_task(&db, task_id);
    insert_project(&db, project_id);
    db.with_conn(|conn| {
        conn.execute(
            "INSERT INTO shelf_task_links (task_id, item_id, created_at) VALUES (?1, ?2, ?3)",
            params![task_id, id, now_iso()],
        )?;
        conn.execute(
            "INSERT INTO shelf_project_links (project_id, item_id, created_at) \
               VALUES (?1, ?2, ?3)",
            params![project_id, id, now_iso()],
        )?;
        Ok(())
    })
    .expect("insert links");
    crate::shelf::tags::add_tags(&db, &[id.clone()], &["素材".into()]).expect("tags");

    let report = soft_delete(&db, &[id.clone()], false).expect("soft delete");
    assert_eq!(report.removed, 1);
    assert!(!item_exists(&db, &id));

    let restored = restore(&db, &report.batch_id).expect("restore");
    assert_eq!(restored.restored, 1);
    assert_eq!(restored.conflicts, 0);
    assert_eq!(restored.restored_relations, 3);
    assert!(item_exists(&db, &id));
    assert_eq!(count(&db).unwrap(), 0);
    assert!(file.exists(), "恢复后托管文件仍可用");

    let (group_id, favorite): (Option<String>, i64) = db
        .with_read(|conn| {
            conn.query_row(
                "SELECT group_id, favorite FROM shelf_items WHERE id = ?1",
                params![id],
                |row| Ok((row.get(0)?, row.get(1)?)),
            )
            .map_err(AppError::from)
        })
        .expect("restored row");
    assert_eq!(group_id.as_deref(), Some(group.id.as_str()));
    assert_eq!(favorite, 0);
    assert_eq!(
        crate::shelf::tags::item_tags(&db, &id).unwrap(),
        vec!["素材".to_string()]
    );
    let links: (i64, i64) = db
        .with_read(|conn| {
            let tasks: i64 = conn.query_row(
                "SELECT COUNT(*) FROM shelf_task_links WHERE item_id = ?1",
                params![id],
                |row| row.get(0),
            )?;
            let projects: i64 = conn.query_row(
                "SELECT COUNT(*) FROM shelf_project_links WHERE item_id = ?1",
                params![id],
                |row| row.get(0),
            )?;
            Ok((tasks, projects))
        })
        .expect("restored links");
    assert_eq!(links, (1, 1));

    cleanup(&root);
}

#[test]
fn restore_nulls_missing_group() {
    let db = test_db();
    let root = test_root("restore-group");
    let group = crate::shelf::group_create(&db, "临时分组").expect("group");
    let id = crate::shelf::add_text(&db, "group item", "manual", Some(&group.id))
        .expect("add text")
        .id;
    attach_managed(&db, &root, &id);
    let report = soft_delete(&db, &[id.clone()], false).expect("soft delete");
    crate::shelf::group_delete(&db, &group.id).expect("delete group");

    let restored = restore(&db, &report.batch_id).expect("restore");
    assert_eq!(restored.restored, 1);
    let group_id: Option<String> = db
        .with_read(|conn| {
            conn.query_row(
                "SELECT group_id FROM shelf_items WHERE id = ?1",
                params![id],
                |row| row.get(0),
            )
            .map_err(AppError::from)
        })
        .expect("group id");
    assert_eq!(group_id, None, "已删除的分组必须置 NULL");

    cleanup(&root);
}

#[test]
fn protected_items_are_skipped_unless_explicit() {
    let db = test_db();
    let id = seed(&db, "protected item");
    db.with_conn(|conn| {
        conn.execute(
            "UPDATE shelf_items SET favorite = 1 WHERE id = ?1",
            params![id],
        )
        .map_err(AppError::from)
    })
    .expect("favorite");

    let report = soft_delete(&db, &[id.clone()], false).expect("soft delete");
    assert_eq!(report.removed, 0);
    assert_eq!(report.skipped_protected, 1);
    assert!(report.batch_id.is_empty());
    assert!(item_exists(&db, &id));

    let forced = soft_delete(&db, &[id.clone()], true).expect("soft delete forced");
    assert_eq!(forced.removed, 1);
    assert_eq!(forced.skipped_protected, 0);
    assert!(!item_exists(&db, &id));
}

#[test]
fn restore_does_not_overwrite_existing_item() {
    let db = test_db();
    let id = seed(&db, "original item");
    let report = soft_delete(&db, &[id.clone()], false).expect("soft delete");
    db.with_conn(|conn| {
          conn.execute(
              "INSERT INTO shelf_items \
               (id, kind, display_name, source_kind, storage_mode, byte_size, created_at, updated_at) \
               VALUES (?1, 'text', 'current item', 'manual', 'reference', 0, ?2, ?2)",
              params![id, now_iso()],
          )
          .map_err(AppError::from)
      })
      .expect("reinsert same id");

    let restored = restore(&db, &report.batch_id).expect("restore");
    assert_eq!(restored.restored, 0);
    assert_eq!(restored.conflicts, 1);
    assert_eq!(count(&db).unwrap(), 0);
    let name: String = db
        .with_read(|conn| {
            conn.query_row(
                "SELECT display_name FROM shelf_items WHERE id = ?1",
                params![id],
                |row| row.get(0),
            )
            .map_err(AppError::from)
        })
        .expect("name");
    assert_eq!(name, "current item", "冲突时不得覆盖现存条目");
}

#[test]
fn restore_unknown_batch_returns_zeros() {
    let db = test_db();
    let report = restore(&db, "no-such-batch").expect("restore");
    assert_eq!(report.restored, 0);
    assert_eq!(report.conflicts, 0);
    assert_eq!(report.restored_relations, 0);
}

#[test]
fn purge_batch_deletes_files_and_trash_rows() {
    let db = test_db();
    let root = test_root("purge");
    let id = seed(&db, "purge item");
    let file = attach_managed(&db, &root, &id);
    let thumb = root.join("thumbs").join(format!("{id}.png"));
    std::fs::write(&thumb, b"thumb").expect("write thumb");
    let keep = seed(&db, "keep item");
    let report = soft_delete(&db, &[id.clone()], false).expect("soft delete");

    let purged = purge_batch(&db, &root, &report.batch_id).expect("purge");
    assert_eq!(purged.batches, 1);
    assert_eq!(purged.items, 1);
    assert_eq!(purged.freed_bytes, b"managed-bytes".len() as i64);
    assert_eq!(purged.failed_files, 0);
    assert!(!file.exists());
    assert!(!thumb.exists());
    assert_eq!(count(&db).unwrap(), 0);
    assert!(item_exists(&db, &keep), "清理回收站不得影响现存条目");

    cleanup(&root);
}

#[test]
fn purge_expired_only_removes_old_batches() {
    let db = test_db();
    let root = test_root("expired");
    let old_id = seed(&db, "old item");
    let old_file = attach_managed(&db, &root, &old_id);
    let old_batch = soft_delete(&db, &[old_id.clone()], false).expect("soft delete old");
    let new_id = seed(&db, "new item");
    let new_file = attach_managed(&db, &root, &new_id);
    let new_batch = soft_delete(&db, &[new_id], false).expect("soft delete new");

    let old_time = (Utc::now() - Duration::hours(TRASH_RETENTION_HOURS + 1))
        .to_rfc3339_opts(chrono::SecondsFormat::Millis, true);
    db.with_conn(|conn| {
        conn.execute(
            "UPDATE shelf_trash SET deleted_at = ?1 WHERE batch_id = ?2",
            params![old_time, old_batch.batch_id],
        )
        .map_err(AppError::from)
    })
    .expect("age old batch");

    let purged = purge_expired(&db, &root).expect("purge expired");
    assert_eq!(purged.batches, 1);
    assert_eq!(purged.items, 1);
    assert!(!old_file.exists());
    assert!(new_file.exists());
    assert_eq!(count(&db).unwrap(), 1);

    let remaining: String = db
        .with_read(|conn| {
            conn.query_row("SELECT batch_id FROM shelf_trash", [], |row| row.get(0))
                .map_err(AppError::from)
        })
        .expect("remaining batch");
    assert_eq!(remaining, new_batch.batch_id);

    cleanup(&root);
}

#[test]
fn soft_delete_caps_batch_size() {
    let db = test_db();
    let ids: Vec<String> = (0..=MAX_TRASH_ITEMS)
        .map(|i| seed(&db, &format!("cap item {i}")))
        .collect();
    let report = soft_delete(&db, &ids, false).expect("soft delete");
    assert_eq!(report.removed, MAX_TRASH_ITEMS);
    assert_eq!(count(&db).unwrap(), MAX_TRASH_ITEMS as i64);
    assert!(
        item_exists(&db, &ids[MAX_TRASH_ITEMS]),
        "超出上限的条目保持不动"
    );
}

#[test]
fn empty_and_duplicate_input_is_stable() {
    let db = test_db();
    let report = soft_delete(&db, &[], false).expect("empty input");
    assert_eq!(report.removed, 0);
    assert!(report.batch_id.is_empty());

    let id = seed(&db, "dup item");
    let duplicated = vec![id.clone(), id.clone(), format!("  {id}  ")];
    let report = soft_delete(&db, &duplicated, false).expect("duplicates");
    assert_eq!(report.removed, 1);
    assert_eq!(count(&db).unwrap(), 1);
}

/// 回收站保留期内，孤儿清理不得把快照仍引用的托管文件/缩略图当无主文件删除。
/// 这是撤销真实可用的前提（否则只恢复记录、文件已被永久删掉）。
#[test]
fn orphan_cleanup_keeps_managed_files_referenced_by_trash() {
    let db = test_db();
    let root = test_root("orphan-safety");
    let id = seed(&db, "截图.png");
    let managed = attach_managed(&db, &root, &id);
    db.with_conn(|conn| {
        conn.execute(
            "UPDATE shelf_items SET kind = 'image', file_ext = 'png' WHERE id = ?1",
            params![id],
        )
        .map_err(AppError::from)
    })
    .unwrap();
    let thumb = root.join("thumbs").join(format!("{id}.png"));
    std::fs::write(&thumb, b"thumb").expect("write thumb");

    let deleted = soft_delete(&db, std::slice::from_ref(&id), false).expect("soft delete");
    assert_eq!(deleted.removed, 1);
    assert!(managed.exists() && thumb.exists(), "软删除不得动托管副本");

    let orphans = crate::shelf::purge_orphan_files(&db, &root).expect("orphan cleanup");
    assert_eq!(orphans.removed_files, 0, "回收站引用必须计入孤儿清理引用集");
    assert!(managed.exists(), "保留期内托管主文件必须存在");
    assert!(thumb.exists(), "保留期内缩略图必须存在");

    let restored = restore(&db, &deleted.batch_id).expect("restore");
    assert_eq!(restored.restored, 1);
    assert!(managed.exists(), "撤销后文件仍可用");

    cleanup(&root);
}
