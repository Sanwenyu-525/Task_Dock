//! 暂存架单元测试：路径安全、生命周期、引用/托管、配额、清理、分组与备份。分片 01/05。

use super::*;

#[test]
fn maintenance_gate_excludes_active_shelf_file_writes() {
    use std::sync::mpsc;
    use std::time::Duration;

    let gate = Arc::new(CopyGate::new());
    let copy = gate.acquire();
    assert!(gate.try_acquire_maintenance().is_none());
    drop(copy);

    let maintenance = gate.try_acquire_maintenance().unwrap();
    assert!(gate.try_acquire_maintenance().is_none());
    let worker_gate = Arc::clone(&gate);
    let (started, received) = mpsc::channel();
    let worker = std::thread::spawn(move || {
        let _copy = worker_gate.acquire();
        started.send(()).unwrap();
    });
    assert!(received.recv_timeout(Duration::from_millis(50)).is_err());
    drop(maintenance);
    received.recv_timeout(Duration::from_secs(2)).unwrap();
    worker.join().unwrap();
}

// ── 路径安全 ────────────────────────────────────────────────

#[test]
fn managed_rel_only_accepts_whitelisted_layout() {
    assert!(safe_managed_rel("files/abc.png").is_ok());
    assert!(safe_managed_rel("images/abc.jpg").is_ok());
    assert!(safe_managed_rel("thumbs/abc.png").is_ok());
    // 绝对路径 / 反斜杠 / 穿越 / 非法目录
    assert!(safe_managed_rel("C:/x/y.png").is_err());
    assert!(safe_managed_rel("files\\abc.png").is_err());
    assert!(safe_managed_rel("files/../secret.txt").is_err());
    assert!(safe_managed_rel("../outside.png").is_err());
    assert!(safe_managed_rel("other/abc.png").is_err());
    assert!(safe_managed_rel("").is_err());
    assert!(safe_managed_rel("files/").is_err());
}

#[test]
fn original_path_normalization_blocks_traversal() {
    assert!(normalize_original_path("relative/file.txt").is_err());
    assert!(normalize_original_path("").is_err());
    assert!(normalize_original_path("bad\0path").is_err());
    let ok = normalize_original_path("D:\\a\\.\\b\\c.txt").unwrap();
    assert_eq!(ok, PathBuf::from("D:\\a\\b\\c.txt"));
    let up = normalize_original_path("D:\\a\\..\\b.txt").unwrap();
    assert_eq!(up, PathBuf::from("D:\\b.txt"));
    // 穿越超过根：无法继续上跳
    assert!(normalize_original_path("C:\\..\\..\\x").is_err());
}

// ── 文件操作：移动 ──────────────────────────────────────────

#[test]
fn fsops_move_reference_file_updates_path_and_keeps_item_identity() {
    let tmp = TempRoot::new();
    let db = Db::open_in_memory().unwrap();
    let src_dir = tmp.0.join("源 目录");
    std::fs::create_dir_all(&src_dir).unwrap();
    let file = write_source(&src_dir, "计划 文档.txt", b"abc");
    let item = add_ref(&db, &tmp.shelf(), &file);
    let target = tmp.0.join("目标 目录");
    std::fs::create_dir_all(&target).unwrap();

    let report = fsops::move_items(
        &db,
        &tmp.shelf(),
        &[item.id.clone()],
        &target.to_string_lossy(),
        fsops::ConflictStrategy::Skip,
        false,
    )
    .unwrap();
    assert_eq!(report.success, 1, "{:?}", report.entries);
    assert_eq!(report.failed, 0);

    let moved = target.join("计划 文档.txt");
    assert!(!file.exists(), "移动后源文件不应残留");
    assert!(moved.exists(), "移动后目标文件必须存在");
    let refreshed = get_item(&db, &item.id).unwrap();
    assert_eq!(refreshed.id, item.id, "移动不得删旧建新");
    assert_eq!(
        refreshed.original_path.as_deref(),
        Some(moved.to_string_lossy().as_ref())
    );
    assert_eq!(refreshed.exists_state, "ok");
    assert_eq!(refreshed.kind, KIND_FILE);
    assert_eq!(refreshed.favorite, item.favorite);
    assert_eq!(refreshed.pinned, item.pinned);
    assert_eq!(refreshed.group_id, item.group_id);
}

#[test]
fn fsops_move_folder_updates_child_and_duplicate_references() {
    let tmp = TempRoot::new();
    let db = Db::open_in_memory().unwrap();
    let folder = tmp.0.join("项目");
    std::fs::create_dir_all(&folder).unwrap();
    let child = write_source(&folder, "说明.md", b"# hi");
    let folder_item = add_ref(&db, &tmp.shelf(), &folder);
    let child_item = add_ref(&db, &tmp.shelf(), &child);
    // 同一文件被两条记录引用，移动父目录后都必须同步，不残留失效引用。
    let duplicate = add_ref(&db, &tmp.shelf(), &child);
    let target = tmp.0.join("归档");
    std::fs::create_dir_all(&target).unwrap();

    let report = fsops::move_items(
        &db,
        &tmp.shelf(),
        &[folder_item.id.clone()],
        &target.to_string_lossy(),
        fsops::ConflictStrategy::Skip,
        false,
    )
    .unwrap();
    assert_eq!(report.success, 1);
    let moved_root = target.join("项目");
    assert!(!folder.exists());
    assert!(moved_root.join("说明.md").exists());
    for id in [&child_item.id, &duplicate.id] {
        let row = get_item(&db, id).unwrap();
        assert_eq!(
            row.original_path.as_deref(),
            Some(moved_root.join("说明.md").to_string_lossy().as_ref())
        );
        assert_eq!(row.exists_state, "ok");
    }
}

#[test]
fn fsops_move_rejects_same_dir_subdir_and_managed() {
    let tmp = TempRoot::new();
    let db = Db::open_in_memory().unwrap();
    let dir = tmp.0.join("src");
    std::fs::create_dir_all(&dir).unwrap();
    let file = write_source(&dir, "a.txt", b"a");
    let item = add_ref(&db, &tmp.shelf(), &file);
    let report = fsops::move_items(
        &db,
        &tmp.shelf(),
        &[item.id.clone()],
        &dir.to_string_lossy(),
        fsops::ConflictStrategy::Skip,
        false,
    )
    .unwrap();
    assert_eq!(report.skipped, 1);
    assert!(file.exists());
    assert!(report.entries[0]
        .reason
        .as_deref()
        .unwrap()
        .contains("目标目录"));

    // 文件夹移入自身子目录必须拒绝
    let folder = tmp.0.join("树");
    std::fs::create_dir_all(folder.join("子")).unwrap();
    let folder_item = add_ref(&db, &tmp.shelf(), &folder);
    let report = fsops::move_items(
        &db,
        &tmp.shelf(),
        &[folder_item.id.clone()],
        &folder.join("子").to_string_lossy(),
        fsops::ConflictStrategy::Skip,
        false,
    )
    .unwrap();
    assert_eq!(report.failed, 1, "{:?}", report.entries);
    assert!(folder.exists(), "拒绝后源目录不得变化");

    // managed 副本不得被当作外部原文件移动
    let managed_src = write_source(&tmp.0, "托管.txt", b"managed");
    let managed = add_managed(
        &db,
        &tmp.shelf(),
        &managed_src.to_string_lossy(),
        "picker",
        None,
    )
    .unwrap();
    let report = fsops::move_items(
        &db,
        &tmp.shelf(),
        &[managed.id.clone()],
        &dir.to_string_lossy(),
        fsops::ConflictStrategy::Skip,
        false,
    )
    .unwrap();
    assert_eq!(report.failed, 1);
    assert!(report.entries[0]
        .reason
        .as_deref()
        .unwrap()
        .contains("托管副本"));
    assert_eq!(
        get_item(&db, &managed.id).unwrap().managed_path,
        managed.managed_path
    );
}

// ── 文件操作：复制 ──────────────────────────────────────────

#[test]
fn fsops_copy_file_conflict_skip_and_rename_without_new_records() {
    let tmp = TempRoot::new();
    let db = Db::open_in_memory().unwrap();
    let a_dir = tmp.0.join("a");
    let b_dir = tmp.0.join("b");
    std::fs::create_dir_all(&a_dir).unwrap();
    std::fs::create_dir_all(&b_dir).unwrap();
    let a = write_source(&a_dir, "同名.txt", b"one");
    let b = write_source(&b_dir, "同名.txt", b"two");
    let ia = add_ref(&db, &tmp.shelf(), &a);
    let ib = add_ref(&db, &tmp.shelf(), &b);
    let target = tmp.0.join("dest");
    std::fs::create_dir_all(&target).unwrap();
    let before = list(
        &db,
        &ListFilter {
            search: None,
            kind: "all".into(),
            group_id: "all".into(),
            favorite_only: false,
            limit: 100,
            offset: 0,
            sort: "default".into(),
        },
    )
    .unwrap()
    .total;

    let report = fsops::copy_items(
        &db,
        &tmp.shelf(),
        &[ia.id.clone(), ib.id.clone()],
        &target.to_string_lossy(),
        fsops::ConflictStrategy::Skip,
        false,
    )
    .unwrap();
    assert_eq!(report.success, 1, "{:?}", report.entries);
    assert_eq!(report.skipped, 1);
    assert!(a.exists() && b.exists(), "复制必须保留源文件");
    assert!(target.join("同名.txt").exists());

    let report = fsops::copy_items(
        &db,
        &tmp.shelf(),
        &[ib.id.clone()],
        &target.to_string_lossy(),
        fsops::ConflictStrategy::Rename,
        false,
    )
    .unwrap();
    assert_eq!(report.success, 1, "{:?}", report.entries);
    assert!(target.join("同名 (1).txt").exists());
    let after = list(
        &db,
        &ListFilter {
            search: None,
            kind: "all".into(),
            group_id: "all".into(),
            favorite_only: false,
            limit: 100,
            offset: 0,
            sort: "default".into(),
        },
    )
    .unwrap()
    .total;
    assert_eq!(after, before, "复制到目录不得向暂存架重复添加记录");
}

#[test]
fn fsops_copy_folder_and_batch_partial_failure_keep_failed_entries() {
    let tmp = TempRoot::new();
    let db = Db::open_in_memory().unwrap();
    let folder = tmp.0.join("素材");
    std::fs::create_dir_all(&folder).unwrap();
    write_source(&folder, "一.txt", b"1");
    write_source(&folder, "二.txt", b"2");
    let folder_item = add_ref(&db, &tmp.shelf(), &folder);

    let missing_dir = tmp.0.join("missing");
    std::fs::create_dir_all(&missing_dir).unwrap();
    let missing = write_source(&missing_dir, "lost.txt", b"x");
    let missing_item = add_ref(&db, &tmp.shelf(), &missing);
    std::fs::remove_file(&missing).unwrap();

    let target = tmp.0.join("out");
    std::fs::create_dir_all(&target).unwrap();
    let report = fsops::copy_items(
        &db,
        &tmp.shelf(),
        &[folder_item.id.clone(), missing_item.id.clone()],
        &target.to_string_lossy(),
        fsops::ConflictStrategy::Skip,
        false,
    )
    .unwrap();
    assert_eq!(report.success, 1, "{:?}", report.entries);
    assert_eq!(report.failed, 1);
    assert!(target.join("素材").is_dir());
    assert!(target.join("素材").join("一.txt").exists());
    assert!(folder.exists());
    let failed = report
        .entries
        .iter()
        .find(|e| e.status == "failed")
        .unwrap();
    assert!(failed.reason.as_deref().unwrap().contains("失效"));
}

#[test]
fn fsops_managed_export_copy_keeps_managed_path_and_remove_after_only_record() {
    let tmp = TempRoot::new();
    let db = Db::open_in_memory().unwrap();
    let src = write_source(&tmp.0, "导出.csv", b"a,b\n");
    let managed = add_managed(&db, &tmp.shelf(), &src.to_string_lossy(), "picker", None).unwrap();
    let managed_file = tmp.shelf().join(managed.managed_path.as_deref().unwrap());
    let target = tmp.0.join("export");
    std::fs::create_dir_all(&target).unwrap();

    let report = fsops::copy_items(
        &db,
        &tmp.shelf(),
        &[managed.id.clone()],
        &target.to_string_lossy(),
        fsops::ConflictStrategy::Skip,
        false,
    )
    .unwrap();
    assert_eq!(report.success, 1, "{:?}", report.entries);
    assert!(target.join("导出.csv").is_file());
    assert!(managed_file.exists(), "导出必须保留托管副本");
    assert_eq!(
        get_item(&db, &managed.id).unwrap().managed_path,
        managed.managed_path,
        "导出不得改写 managed_path"
    );

    let report = fsops::copy_items(
        &db,
        &tmp.shelf(),
        &[managed.id.clone()],
        &target.to_string_lossy(),
        fsops::ConflictStrategy::Rename,
        true,
    )
    .unwrap();
    assert_eq!(report.removed, 1);
    assert!(get_item(&db, &managed.id).is_err());
    assert!(
        target.join("导出 (1).csv").is_file(),
        "已移动的目标文件必须保留"
    );
}

#[test]
fn fsops_copy_remove_after_keeps_reference_source_file() {
    let tmp = TempRoot::new();
    let db = Db::open_in_memory().unwrap();
    let src = write_source(&tmp.0, "引用.txt", b"keep");
    let item = add_ref(&db, &tmp.shelf(), &src);
    let target = tmp.0.join("dest2");
    std::fs::create_dir_all(&target).unwrap();
    let report = fsops::copy_items(
        &db,
        &tmp.shelf(),
        &[item.id.clone()],
        &target.to_string_lossy(),
        fsops::ConflictStrategy::Skip,
        true,
    )
    .unwrap();
    assert_eq!(report.removed, 1);
    assert!(src.exists(), "移除暂存记录不得删除用户原文件");
    assert!(target.join("引用.txt").exists());
}

// ── 失效重定位 / 恢复 / 最近目录 ────────────────────────────

#[test]
fn fsops_relocate_validates_type_and_mode() {
    let tmp = TempRoot::new();
    let db = Db::open_in_memory().unwrap();
    let old = write_source(&tmp.0, "旧.txt", b"old");
    let item = add_ref(&db, &tmp.shelf(), &old);
    std::fs::remove_file(&old).unwrap();

    let new = write_source(&tmp.0, "新 文件.txt", b"new!");
    let updated = fsops::relocate_item(&db, &item.id, &new.to_string_lossy()).unwrap();
    assert_eq!(updated.id, item.id);
    assert_eq!(
        updated.original_path.as_deref(),
        Some(new.to_string_lossy().as_ref())
    );
    assert_eq!(updated.exists_state, "ok");
    assert_eq!(updated.byte_size, 4);

    let folder = tmp.0.join("目录");
    std::fs::create_dir_all(&folder).unwrap();
    let file_item = add_ref(&db, &tmp.shelf(), &new);
    assert!(fsops::relocate_item(&db, &file_item.id, &folder.to_string_lossy()).is_err());

    let managed_src = write_source(&tmp.0, "m.txt", b"m");
    let managed = add_managed(
        &db,
        &tmp.shelf(),
        &managed_src.to_string_lossy(),
        "picker",
        None,
    )
    .unwrap();
    let err = fsops::relocate_item(&db, &managed.id, &managed_src.to_string_lossy()).unwrap_err();
    assert!(err.to_string().contains("托管副本"));
}

#[test]
fn fsops_recovery_after_disk_move_rewrites_paths() {
    let tmp = TempRoot::new();
    let db = Db::open_in_memory().unwrap();
    let src = write_source(&tmp.0, "崩溃.txt", b"data");
    let item = add_ref(&db, &tmp.shelf(), &src);
    let target = tmp.0.join("恢复目标.txt");
    // 模拟：磁盘已移动、进程在写库前退出，日志停留在 moved。
    std::fs::rename(&src, &target).unwrap();
    db.with_conn(|conn| {
        conn.execute(
            "INSERT INTO shelf_file_ops (id, item_id, op, phase, source, target, created_at) \
             VALUES ('op1', ?1, 'move', 'moved', ?2, ?3, '2026-01-01T00:00:00Z')",
            params![item.id, src.to_string_lossy(), target.to_string_lossy()],
        )?;
        Ok(())
    })
    .unwrap();

    fsops::recover_pending_file_ops(&db);
    let row = get_item(&db, &item.id).unwrap();
    assert_eq!(
        row.original_path.as_deref(),
        Some(target.to_string_lossy().as_ref())
    );
    let left: i64 = db
        .with_read(|conn| {
            conn.query_row("SELECT COUNT(*) FROM shelf_file_ops", [], |r| r.get(0))
                .map_err(AppError::from)
        })
        .unwrap();
    assert_eq!(left, 0, "恢复成功后必须清理日志");
}

#[test]
fn fsops_recent_dirs_dedup_order_pin_and_limit() {
    let tmp = TempRoot::new();
    let db = Db::open_in_memory().unwrap();
    let mut dirs = Vec::new();
    for i in 0..9 {
        let d = tmp.0.join(format!("dir{i}"));
        std::fs::create_dir_all(&d).unwrap();
        fsops::touch_recent_dir(&db, &d.to_string_lossy()).unwrap();
        dirs.push(d);
    }
    let list = fsops::list_recent_dirs(&db).unwrap();
    assert_eq!(list.len(), fsops::MAX_RECENT_DIRS, "最多保留 8 个");
    assert!(
        !list.iter().any(|d| d.path == dirs[0].to_string_lossy()),
        "超限时淘汰最久未用目录"
    );

    // 去重：再次使用不新增
    fsops::touch_recent_dir(&db, &dirs[8].to_string_lossy()).unwrap();
    assert_eq!(fsops::list_recent_dirs(&db).unwrap().len(), 8);

    fsops::set_recent_dir_pinned(&db, &dirs[8].to_string_lossy(), true).unwrap();
    let list = fsops::list_recent_dirs(&db).unwrap();
    assert!(list[0].pinned, "固定目录排在最前");
    assert_eq!(list[0].path, dirs[8].to_string_lossy());

    fsops::remove_recent_dir(&db, &dirs[7].to_string_lossy()).unwrap();
    assert_eq!(fsops::list_recent_dirs(&db).unwrap().len(), 7);
    fsops::clear_recent_dirs(&db).unwrap();
    assert!(fsops::list_recent_dirs(&db).unwrap().is_empty());
}

#[test]
fn backup_rel_validation_accepts_shelf_namespace() {
    // 剪贴板命名空间不变
    assert!(crate::commands::backup::safe_asset_rel("images/a.png").is_ok());
    assert!(crate::commands::backup::safe_asset_rel("thumbs/a.png").is_ok());
    assert!(crate::commands::backup::safe_asset_rel("files/a.txt").is_err());
    // 暂存架命名空间
    assert!(crate::commands::backup::safe_asset_rel("shelf/files/a.txt").is_ok());
    assert!(crate::commands::backup::safe_asset_rel("shelf/images/a.jpg").is_ok());
    assert!(crate::commands::backup::safe_asset_rel("shelf/thumbs/a.png").is_ok());
    // 拒绝穿越与非法目录
    assert!(crate::commands::backup::safe_asset_rel("shelf/files/../a.txt").is_err());
    assert!(crate::commands::backup::safe_asset_rel("shelf/other/a.txt").is_err());
    assert!(crate::commands::backup::safe_asset_rel("shelf/files/").is_err());
    // 裸形式（写侧）
    assert!(crate::commands::backup::safe_shelf_rel("files/a.bin").is_ok());
    assert!(crate::commands::backup::safe_shelf_rel("thumbs/../x").is_err());
}

// ── 添加 / 删除生命周期 ─────────────────────────────────────

#[test]
fn add_reference_keeps_original_and_survives_item_delete() {
    let tmp = TempRoot::new();
    let db = Db::open_in_memory().unwrap();
    let src = write_source(&tmp.0, "报告.txt", b"hello shelf");
    let item = add_ref(&db, &tmp.shelf(), &src);
    assert_eq!(item.kind, KIND_FILE);
    assert_eq!(item.storage_mode, MODE_REFERENCE);
    assert_eq!(item.byte_size, 11);
    assert_eq!(item.file_ext.as_deref(), Some("txt"));

    // 删除暂存条目：原文件必须原样保留
    let report = delete_items(&db, &tmp.shelf(), &[item.id.clone()], false).unwrap();
    assert_eq!(report.deleted, 1);
    assert_eq!(
        report.freed_bytes, 0,
        "引用模式不删除原文件，不统计释放字节"
    );
    assert!(src.exists(), "删除暂存记录绝不能删除用户原文件");
    assert!(get_item(&db, &item.id).is_err());
}

#[test]
fn add_reference_folder_and_missing_path() {
    let tmp = TempRoot::new();
    let db = Db::open_in_memory().unwrap();
    let dir = tmp.0.join("项目目录");
    std::fs::create_dir_all(&dir).unwrap();
    let item = add_reference(&db, &tmp.shelf(), &dir.to_string_lossy(), "drag", None).unwrap();
    assert_eq!(item.kind, KIND_FOLDER);

    let err = add_reference(&db, &tmp.shelf(), "D:\\不存在\\x.txt", "picker", None);
    assert!(err.is_err());
    // 相对路径拒绝
    assert!(add_reference(&db, &tmp.shelf(), "x.txt", "picker", None).is_err());
}

/// 添加失败报告必须带可机读的稳定错误码/分类，同时保持 path/reason 兼容。
#[test]
fn shelf_failed_entry_serializes_code_and_category() {
    use crate::commands::shelf::{ShelfAddReport, ShelfFailedEntry};

    let failed = ShelfFailedEntry {
        path: "D:\\tmp\\x.txt".into(),
        reason: "文件或路径不存在".into(),
        code: Some("NOT_FOUND".into()),
        category: Some("not_found".into()),
    };
    let value = serde_json::to_value(&failed).unwrap();
    assert_eq!(value["path"].as_str(), Some("D:\\tmp\\x.txt"));
    assert_eq!(value["reason"].as_str(), Some("文件或路径不存在"));
    assert_eq!(value["code"].as_str(), Some("NOT_FOUND"));
    assert_eq!(value["category"].as_str(), Some("not_found"));

    // 报告序列化保持 added/failed 契约；code/category 是附加字段。
    let report = ShelfAddReport {
        added: Vec::new(),
        failed: vec![failed],
    };
    let report_value = serde_json::to_value(&report).unwrap();
    assert_eq!(report_value["added"].as_array().map(Vec::len), Some(0));
    assert_eq!(
        report_value["failed"][0]["code"].as_str(),
        Some("NOT_FOUND")
    );
    assert_eq!(
        report_value["failed"][0]["category"].as_str(),
        Some("not_found")
    );

    // 旧构造（无结构化分类）仍可序列化，不凭空补空串。
    let legacy = ShelfFailedEntry {
        path: "x".into(),
        reason: "r".into(),
        code: None,
        category: None,
    };
    let legacy_value = serde_json::to_value(legacy).unwrap();
    assert!(legacy_value.get("code").is_none());
    assert!(legacy_value.get("category").is_none());
}

#[test]
fn managed_copy_insert_failure_cleans_only_owned_copy() {
    let tmp = TempRoot::new();
    let db = Db::open_in_memory().unwrap();
    let src = write_source(&tmp.0, "source.txt", b"source");
    let root = tmp.shelf();
    let files = root.join("files");
    std::fs::create_dir_all(&files).unwrap();
    let existing = write_source(&files, "existing.txt", b"keep");
    let reserved = write_source(&files, "reserved.txt.part", b"in progress");

    assert!(add_managed_from_with_id(&db, &root, "reserved", &src, None, "picker", None, None).is_err());
    assert!(add_managed_from_with_id(&db, &root, "existing", &src, None, "picker", None, None).is_err());
    assert!(add_managed_from(&db, &root, &src, None, "picker", Some("missing-group")).is_err());

    db.with_conn(|conn| {
        conn.execute_batch(
            "CREATE TRIGGER reject_managed_fixture BEFORE INSERT ON shelf_items
             BEGIN SELECT RAISE(ABORT, 'fixture managed insert failed'); END;",
        )?;
        Ok(())
    })
    .unwrap();
    let error = add_managed_from_with_id(&db, &root, "new", &src, None, "picker", None, None)
        .unwrap_err();
    assert!(error.to_string().contains("fixture managed insert failed"));
    assert!(!item_exists(&db, "new").unwrap());
    assert_eq!(std::fs::read_dir(&files).unwrap().count(), 2);
    assert_eq!(std::fs::read(reserved).unwrap(), b"in progress");
    assert_eq!(std::fs::read(existing).unwrap(), b"keep");
    assert_eq!(std::fs::read(src).unwrap(), b"source");
}

#[test]
fn managed_copy_roundtrip_and_delete_removes_owned_file() {
    let tmp = TempRoot::new();
    let db = Db::open_in_memory().unwrap();
    let src = write_source(&tmp.0, "数据.csv", "a,b,c\n1,2,3\n".as_bytes());
    let item = add_managed(&db, &tmp.shelf(), &src.to_string_lossy(), "drag", None).unwrap();
    assert_eq!(item.storage_mode, MODE_MANAGED);
    let rel = item.managed_path.clone().unwrap();
    assert!(rel.starts_with("files/"));
    let managed_abs = tmp.shelf().join(&rel);
    assert!(managed_abs.exists());
    assert_eq!(
        std::fs::read(&managed_abs).unwrap(),
        std::fs::read(&src).unwrap()
    );
    assert_ne!(managed_abs, src, "托管副本不得指向原文件");

    delete_items(&db, &tmp.shelf(), &[item.id.clone()], false).unwrap();
    assert!(
        !managed_abs.exists(),
        "删除托管条目必须删除 Task Dock 拥有的副本"
    );
    assert!(src.exists(), "托管删除也不得触碰原文件");
}

#[test]
fn managed_png_generates_thumb() {
    let tmp = TempRoot::new();
    let db = Db::open_in_memory().unwrap();
    let src = write_source(&tmp.0, "截图.png", &tiny_png());
    let item = add_managed(&db, &tmp.shelf(), &src.to_string_lossy(), "drag", None).unwrap();
    assert_eq!(item.kind, KIND_IMAGE);
    assert!(tmp.shelf().join(format!("thumbs/{}.png", item.id)).exists());
    let url = read_image_data_url(&db, &tmp.shelf(), &item.id, false).unwrap();
    assert!(url.unwrap().starts_with("data:image/png;base64,"));
}

#[test]
fn managed_copy_rejects_folder() {
    let tmp = TempRoot::new();
    let db = Db::open_in_memory().unwrap();
    let dir = tmp.0.join("dir");
    std::fs::create_dir_all(&dir).unwrap();
    let err = add_managed(&db, &tmp.shelf(), &dir.to_string_lossy(), "drag", None).unwrap_err();
    assert!(
        err.to_string().contains("引用模式"),
        "文件夹必须明确拒绝托管: {err}"
    );
}

#[test]
fn managed_quota_enforced_and_no_residue() {
    let tmp = TempRoot::new();
    let db = Db::open_in_memory().unwrap();
    db.set_setting("shelf_max_storage_mb", json!(1)).unwrap();
    let big = vec![0u8; 2 * 1024 * 1024];
    let src = write_source(&tmp.0, "big.bin", &big);
    let err = add_managed(&db, &tmp.shelf(), &src.to_string_lossy(), "drag", None).unwrap_err();
    assert!(err.to_string().contains("配额"), "超配额必须报错: {err}");
    let files = tmp.shelf().join("files");
    let leftover = std::fs::read_dir(&files).map(|d| d.count()).unwrap_or(0);
    assert_eq!(leftover, 0, "失败添加不得残留文件");
}

#[test]
fn interrupted_copy_part_file_purged() {
    let tmp = TempRoot::new();
    let files = tmp.shelf().join("files");
    std::fs::create_dir_all(&files).unwrap();
    std::fs::write(files.join("ghost.bin.part"), b"half").unwrap();
    std::fs::write(files.join("real.bin"), b"full").unwrap();
    purge_part_files(&tmp.shelf()).unwrap();
    assert!(!files.join("ghost.bin.part").exists());
    assert!(files.join("real.bin").exists());
}

// ── 链接 / 文本 ─────────────────────────────────────────────

#[test]
fn link_and_text_items() {
    let db = Db::open_in_memory().unwrap();
    let link = add_link(&db, "https://example.com/docs?page=1", None).unwrap();
    assert_eq!(link.kind, KIND_LINK);
    assert_eq!(
        link.content.as_deref(),
        Some("https://example.com/docs?page=1")
    );
    // 非法 URL 拒绝
    assert!(add_link(&db, "javascript:alert(1)", None).is_err());
    assert!(add_link(&db, "file:///c:/windows", None).is_err());

    let text = add_text(&db, "第一行\n第二行", "manual", None).unwrap();
    assert_eq!(text.kind, KIND_TEXT);
    assert!(text.display_name.contains("第一行"));
    assert!(add_text(&db, "   ", "manual", None).is_err());
    // 单条读取必须带出 content（回归：列表查询不含 content，get_item 必须单独补）
    let (content, truncated) = read_text(&db, Path::new(""), &text.id).unwrap();
    assert_eq!(content, "第一行\n第二行");
    assert!(!truncated);
    // content 不进列表载荷（大文本不进前端内存）
    let page = list(
        &db,
        &ListFilter {
            limit: 10,
            ..Default::default()
        },
    )
    .unwrap();
    assert!(page.items.iter().all(|i| i.content.is_none()));
}
