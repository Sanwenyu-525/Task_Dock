//! 暂存架单元测试：路径安全、生命周期、引用/托管、配额、清理、分组与备份。分片 03/05。

use super::*;

#[cfg(windows)]
#[test]
fn orphan_cleanup_rejects_reparse_point_as_shelf_root() {
    let tmp = TempRoot::new();
    let db = Db::open_in_memory().unwrap();
    let outside = tmp.0.join("outside");
    let outside_files = outside.join("files");
    std::fs::create_dir_all(&outside_files).unwrap();
    let original = outside_files.join("user-original.bin");
    std::fs::write(&original, b"user data").unwrap();
    create_junction(&tmp.shelf(), &outside);

    let result = purge_orphan_files(&db, &tmp.shelf());
    assert!(result.is_err(), "暂存架根目录是 junction 时必须拒绝清理");
    assert!(original.exists(), "junction 目标中的原文件必须保持不变");
    std::fs::remove_dir(tmp.shelf()).unwrap();
}

#[cfg(windows)]
#[test]
fn orphan_cleanup_skips_reparse_point_subdirectory() {
    let tmp = TempRoot::new();
    let db = Db::open_in_memory().unwrap();
    let root = tmp.shelf();
    std::fs::create_dir_all(&root).unwrap();
    let outside_files = tmp.0.join("outside-files");
    std::fs::create_dir_all(&outside_files).unwrap();
    let original = outside_files.join("user-original.bin");
    std::fs::write(&original, b"user data").unwrap();
    create_junction(&root.join("files"), &outside_files);

    let report = purge_orphan_files(&db, &root).unwrap();
    assert!(report.skipped_files > 0, "junction 子目录应在报告中跳过");
    assert!(original.exists(), "junction 目标中的原文件必须保持不变");
    std::fs::remove_dir(root.join("files")).unwrap();
}

#[cfg(windows)]
#[test]
fn startup_part_cleanup_does_not_follow_junctions() {
    let tmp = TempRoot::new();
    let outside = tmp.0.join("outside");
    let files = outside.join("files");
    std::fs::create_dir_all(&files).unwrap();
    let stale_part = files.join("stale.part");
    std::fs::write(&stale_part, b"partial").unwrap();
    create_junction(&tmp.shelf(), &outside);

    assert!(purge_part_files(&tmp.shelf()).is_err());
    assert!(
        stale_part.exists(),
        "root junction 目标中的临时文件必须保留"
    );
    std::fs::remove_dir(tmp.shelf()).unwrap();

    let root = tmp.shelf();
    std::fs::create_dir_all(&root).unwrap();
    create_junction(&root.join("files"), &files);
    purge_part_files(&root).unwrap();
    assert!(
        stale_part.exists(),
        "子目录 junction 目标中的临时文件必须保留"
    );
    std::fs::remove_dir(root.join("files")).unwrap();
}

// ── 存在性检查 ──────────────────────────────────────────────

#[test]
fn exists_check_flags_missing_reference() {
    let tmp = TempRoot::new();
    let db = Db::open_in_memory().unwrap();
    let src = write_source(&tmp.0, "gone.txt", b"x");
    let item = add_ref(&db, &tmp.shelf(), &src);
    std::fs::remove_file(&src).unwrap();
    let reports = check_exists(&db, &tmp.shelf(), &[item.id.clone()]).unwrap();
    assert_eq!(reports[0].exists_state, "missing");
    let after = get_item(&db, &item.id).unwrap();
    assert_eq!(after.exists_state, "missing");
    // 链接恒 ok
    let link = add_link(&db, "https://example.com", None).unwrap();
    let lr = check_exists(&db, &tmp.shelf(), &[link.id]).unwrap();
    assert_eq!(lr[0].exists_state, "ok");
}

// ── 任务关联 ────────────────────────────────────────────────

#[test]
fn task_link_idempotent_and_cascade() {
    let tmp = TempRoot::new();
    let db = Db::open_in_memory().unwrap();
    let now = now_iso();
    db.with_conn(|conn| {
        conn.execute(
            "INSERT INTO tasks (id, title, created_at, updated_at) VALUES ('t1','开发任务',?1,?1)",
            params![&now],
        )?;
        Ok(())
    })
    .unwrap();
    let item = add_text(&db, "相关日志", "manual", None).unwrap();
    link_task(&db, &item.id, "t1").unwrap();
    link_task(&db, &item.id, "t1").unwrap(); // 幂等
    let links = task_links(&db, &item.id).unwrap();
    assert_eq!(links.len(), 1, "重复关联不得产生第二行");
    assert_eq!(links[0].task_title, "开发任务");
    assert!(link_task(&db, &item.id, "不存在").is_err());

    // 删除任务只级联删关联，条目保留
    db.with_conn(|conn| {
        conn.execute("DELETE FROM tasks WHERE id='t1'", [])?;
        Ok(())
    })
    .unwrap();
    assert!(
        get_item(&db, &item.id).is_ok(),
        "删除任务不得静默删除暂存资源"
    );
    assert!(task_links(&db, &item.id).unwrap().is_empty());
    let _ = tmp;
}

// ── 项目关联（v51）─────────────────────────────────────────

#[test]
fn project_link_idempotent_cascades_and_does_not_copy_content() {
    let db = Db::open_in_memory().unwrap();
    let now = now_iso();
    db.with_conn(|conn| {
        conn.execute(
            "INSERT INTO workspace_projects \
             (id, name, kind, status, root_path, dev_project_id, note, created_at, updated_at) \
             VALUES ('p1','漫剧项目','ai_comic','active','','', '', ?1, ?1)",
            params![&now],
        )?;
        Ok(())
    })
    .unwrap();
    let item = add_text(&db, "分镜提示词", "manual", None).unwrap();
    link_project(&db, &item.id, "p1").unwrap();
    link_project(&db, &item.id, "p1").unwrap();
    let links = project_links(&db, &item.id).unwrap();
    assert_eq!(links.len(), 1);
    assert_eq!(links[0].project_name, "漫剧项目");
    assert!(link_project(&db, &item.id, "missing").is_err());

    // 删除项目只删除关系，不删除暂存条目。
    db.with_conn(|conn| {
        conn.execute("DELETE FROM workspace_projects WHERE id='p1'", [])?;
        Ok(())
    })
    .unwrap();
    assert!(get_item(&db, &item.id).is_ok());
    assert!(project_links(&db, &item.id).unwrap().is_empty());

    // 删除条目时关系也级联清理（重新建项目验证外键方向）。
    db.with_conn(|conn| {
        conn.execute(
            "INSERT INTO workspace_projects \
             (id, name, kind, status, root_path, dev_project_id, note, created_at, updated_at) \
             VALUES ('p2','项目二','general','active','','', '', ?1, ?1)",
            params![&now],
        )?;
        Ok(())
    })
    .unwrap();
    link_project(&db, &item.id, "p2").unwrap();
    delete_items(
        &db,
        std::path::Path::new("unused"),
        &[item.id.clone()],
        true,
    )
    .unwrap();
    let remaining: i64 = db
        .with_read(|conn| {
            conn.query_row("SELECT COUNT(*) FROM shelf_project_links", [], |r| r.get(0))
                .map_err(AppError::from)
        })
        .unwrap();
    assert_eq!(remaining, 0);
}

// ── 备份 / 恢复 ─────────────────────────────────────────────

#[test]
fn backup_roundtrip_includes_shelf_managed_files() {
    use crate::commands::backup::{read_bundle, write_bundle, BackupKind, BackupSources};
    let tmp = TempRoot::new();
    let db = Db::open_in_memory().unwrap();
    let src = write_source(&tmp.0, "附件.bin", b"payload-123");
    add_managed(&db, &tmp.shelf(), &src.to_string_lossy(), "drag", None).unwrap();
    let png_src = write_source(&tmp.0, "图片.png", &tiny_png());
    add_managed(&db, &tmp.shelf(), &png_src.to_string_lossy(), "drag", None).unwrap();

    let bundle = tmp.0.join("bundle.json");
    let written = write_bundle(
        &db,
        BackupSources {
            archive_dir: None,
            clipboard_dir: Some(&tmp.0.join("clipboard")),
            shelf_dir: Some(&tmp.shelf()),
            data_dir: Some(&tmp.0),
        },
        &bundle,
        BackupKind::Full,
    )
    .unwrap();
    // 2 个托管文件 + 1 个缩略图
    assert_eq!(
        written.counts.get("shelf_assets").and_then(|v| v.as_i64()),
        Some(3)
    );

    // 读回：完整性校验通过且 shelf 资产全部落暂存
    let staging = tmp.0.join("staging");
    let read = read_bundle(&bundle, &staging).unwrap();
    let shelf_assets: Vec<_> = read
        .assets
        .iter()
        .filter(|a| a.rel.starts_with("shelf/"))
        .collect();
    assert_eq!(shelf_assets.len(), 3);
}

#[test]
fn backup_rejects_missing_shelf_dir_when_managed_items_exist() {
    use crate::commands::backup::{write_bundle, BackupKind, BackupSources};
    let tmp = TempRoot::new();
    let db = Db::open_in_memory().unwrap();
    let src = write_source(&tmp.0, "x.bin", b"x");
    add_managed(&db, &tmp.shelf(), &src.to_string_lossy(), "drag", None).unwrap();
    let err = write_bundle(
        &db,
        BackupSources {
            archive_dir: None,
            clipboard_dir: None,
            shelf_dir: None,
            data_dir: None,
        },
        &tmp.0.join("b.json"),
        BackupKind::Full,
    )
    .unwrap_err();
    assert!(
        err.to_string().contains("暂存架托管目录"),
        "不得静默产出无文件的备份: {err}"
    );
}

#[test]
fn fsops_cross_volume_detects_corrupted_copy_and_keeps_source() {
    let tmp = TempRoot::new();
    let db = Db::open_in_memory().unwrap();
    let src = tmp.0.join("树");
    std::fs::create_dir_all(src.join("空目录")).unwrap();
    std::fs::write(src.join("甲.txt"), b"content-alpha").unwrap();
    std::fs::write(src.join("乙.txt"), b"content-beta").unwrap();
    let item = add_ref(&db, &tmp.shelf(), &src);
    let target = tmp.0.join("dest");
    std::fs::create_dir_all(&target).unwrap();

    fsops::test_support::set_always("force_cross_volume");
    fsops::test_support::set_once("copy_corrupt");
    let report = fsops::move_items(
        &db,
        &tmp.shelf(),
        &[item.id.clone()],
        &target.to_string_lossy(),
        fsops::ConflictStrategy::Skip,
        false,
    )
    .unwrap();
    assert_eq!(report.failed, 1, "{:?}", report.entries);
    assert!(src.exists(), "校验失败后源目录必须完整保留");
    assert!(!target.join("树").exists(), "校验失败不得建立最终目标");
    assert_eq!(
        tree_files(&src),
        vec![
            ("乙.txt".to_string(), b"content-beta".to_vec()),
            ("甲.txt".to_string(), b"content-alpha".to_vec())
        ]
    );
    assert_eq!(
        get_item(&db, &item.id).unwrap().original_path.as_deref(),
        Some(src.to_string_lossy().as_ref())
    );
    let leftovers: Vec<_> = std::fs::read_dir(&target)
        .unwrap()
        .map(|e| e.unwrap().file_name().to_string_lossy().into_owned())
        .collect();
    assert!(
        leftovers.is_empty(),
        "失败后不得残留临时副本: {leftovers:?}"
    );
    clear_faults();
}

#[test]
fn fsops_cross_volume_move_preserves_nested_and_empty_dirs() {
    let tmp = TempRoot::new();
    let db = Db::open_in_memory().unwrap();
    let src = tmp.0.join("源");
    std::fs::create_dir_all(src.join("嵌套/空")).unwrap();
    std::fs::write(src.join("嵌套/说明 文档.txt"), b"unicode").unwrap();
    let item = add_ref(&db, &tmp.shelf(), &src);
    let target = tmp.0.join("目标");
    std::fs::create_dir_all(&target).unwrap();

    fsops::test_support::set_always("force_cross_volume");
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
    let moved = target.join("源");
    assert!(!src.exists());
    assert!(moved.join("嵌套/空").is_dir(), "空目录必须保留");
    assert_eq!(
        std::fs::read(moved.join("嵌套/说明 文档.txt")).unwrap(),
        b"unicode"
    );
    assert_eq!(
        get_item(&db, &item.id).unwrap().original_path.as_deref(),
        Some(moved.to_string_lossy().as_ref())
    );
    assert_eq!(journal_count(&db), 0);
    clear_faults();
}

#[test]
fn fsops_partial_source_delete_keeps_only_complete_target() {
    let tmp = TempRoot::new();
    let db = Db::open_in_memory().unwrap();
    let src = tmp.0.join("源");
    std::fs::create_dir_all(&src).unwrap();
    std::fs::write(src.join("a.txt"), b"aaa").unwrap();
    std::fs::write(src.join("b.txt"), b"bbb").unwrap();
    let item = add_ref(&db, &tmp.shelf(), &src);
    let target = tmp.0.join("目标");
    std::fs::create_dir_all(&target).unwrap();

    fsops::test_support::set_always("force_cross_volume");
    fsops::test_support::set_always("source_remove_partial_first");
    let report = fsops::move_items(
        &db,
        &tmp.shelf(),
        &[item.id.clone()],
        &target.to_string_lossy(),
        fsops::ConflictStrategy::Skip,
        false,
    )
    .unwrap();
    assert_eq!(report.partial, 1, "{:?}", report.entries);
    assert_eq!(report.failed, 0);
    let moved = target.join("源");
    assert_eq!(
        tree_files(&moved),
        vec![
            ("a.txt".to_string(), b"aaa".to_vec()),
            ("b.txt".to_string(), b"bbb".to_vec())
        ],
        "目标必须是完整副本"
    );
    assert!(src.exists(), "部分删除后源可能残留，不得递归清理");
    assert!(report.entries[0].residual_source.is_some());
    assert!(report.entries[0].recovery.is_some());
    assert_eq!(
        get_item(&db, &item.id).unwrap().original_path.as_deref(),
        Some(moved.to_string_lossy().as_ref()),
        "目标完整时应把引用切到目标"
    );
    assert_eq!(journal_count(&db), 0);
    clear_faults();
}

#[test]
fn fsops_partial_subdir_delete_keeps_target_and_residual_source() {
    let tmp = TempRoot::new();
    let db = Db::open_in_memory().unwrap();
    let src = tmp.0.join("源");
    std::fs::create_dir_all(src.join("子")).unwrap();
    std::fs::write(src.join("子/一.txt"), b"one").unwrap();
    std::fs::write(src.join("保留.txt"), b"keep").unwrap();
    let item = add_ref(&db, &tmp.shelf(), &src);
    let target = tmp.0.join("目标");
    std::fs::create_dir_all(&target).unwrap();

    fsops::test_support::set_always("force_cross_volume");
    fsops::test_support::set_always("source_remove_partial_subdir");
    let report = fsops::move_items(
        &db,
        &tmp.shelf(),
        &[item.id.clone()],
        &target.to_string_lossy(),
        fsops::ConflictStrategy::Skip,
        false,
    )
    .unwrap();
    assert_eq!(report.partial, 1, "{:?}", report.entries);
    let moved = target.join("源");
    assert!(moved.join("子/一.txt").exists());
    assert!(moved.join("保留.txt").exists());
    assert!(!src.join("子").exists(), "注入的故障应模拟部分子目录删除");
    assert!(src.join("保留.txt").exists());
    assert_eq!(
        get_item(&db, &item.id).unwrap().original_path.as_deref(),
        Some(moved.to_string_lossy().as_ref())
    );
    clear_faults();
}

#[test]
fn fsops_journal_phase_failure_never_deletes_source() {
    let tmp = TempRoot::new();
    let db = Db::open_in_memory().unwrap();
    let src = write_source(&tmp.0, "a.txt", b"payload");
    let item = add_ref(&db, &tmp.shelf(), &src);
    let target = tmp.0.join("目标");
    std::fs::create_dir_all(&target).unwrap();

    fsops::test_support::set_always("force_cross_volume");
    fsops::test_support::set_once("journal_copied_fail");
    let report = fsops::move_items(
        &db,
        &tmp.shelf(),
        &[item.id.clone()],
        &target.to_string_lossy(),
        fsops::ConflictStrategy::Skip,
        false,
    )
    .unwrap();
    assert_eq!(report.partial, 1, "{:?}", report.entries);
    let moved = target.join("a.txt");
    assert!(moved.exists(), "已校验目标必须保留");
    assert!(src.exists(), "日志阶段失败时不得删除源");
    // 模拟重启恢复：只清理本次临时副本/日志，不删除源与最终目标。
    fsops::recover_pending_file_ops(&db);
    assert!(moved.exists());
    assert!(src.exists());
    assert_eq!(journal_count(&db), 0);
    clear_faults();
}

#[test]
fn fsops_db_update_failure_keeps_target_and_recovers() {
    let tmp = TempRoot::new();
    let db = Db::open_in_memory().unwrap();
    let src = write_source(&tmp.0, "a.txt", b"payload");
    let item = add_ref(&db, &tmp.shelf(), &src);
    let target = tmp.0.join("目标");
    std::fs::create_dir_all(&target).unwrap();

    fsops::test_support::set_always("force_cross_volume");
    fsops::test_support::set_once("db_rewrite_fail");
    let report = fsops::move_items(
        &db,
        &tmp.shelf(),
        &[item.id.clone()],
        &target.to_string_lossy(),
        fsops::ConflictStrategy::Skip,
        false,
    )
    .unwrap();
    assert_eq!(report.partial, 1, "{:?}", report.entries);
    let moved = target.join("a.txt");
    assert!(moved.exists(), "数据库写入失败不得删除唯一完整副本");
    assert!(!src.exists());
    assert_eq!(
        get_item(&db, &item.id).unwrap().original_path.as_deref(),
        Some(src.to_string_lossy().as_ref())
    );
    fsops::recover_pending_file_ops(&db);
    assert!(moved.exists());
    assert_eq!(
        get_item(&db, &item.id).unwrap().original_path.as_deref(),
        Some(moved.to_string_lossy().as_ref())
    );
    assert_eq!(journal_count(&db), 0);
    clear_faults();
}

#[test]
fn recover_keeps_target_and_residual_source_after_crash() {
    let tmp = TempRoot::new();
    let db = Db::open_in_memory().unwrap();
    let src = tmp.0.join("源");
    let dst = tmp.0.join("目标");
    std::fs::create_dir_all(&src).unwrap();
    std::fs::create_dir_all(&dst).unwrap();
    // 构造「源被部分删除、目标完整」的中断现场。
    std::fs::write(src.join("残留.txt"), b"residual").unwrap();
    std::fs::write(dst.join("完整.txt"), b"complete").unwrap();
    let item = add_ref(&db, &tmp.shelf(), &src);
    insert_journal_row(&db, &item.id, "move", "copied", &src, &dst);

    fsops::recover_pending_file_ops(&db);
    assert!(dst.join("完整.txt").exists(), "恢复不得删除完整目标");
    assert!(src.join("残留.txt").exists(), "恢复不得递归清理残留源");
    assert_eq!(
        get_item(&db, &item.id).unwrap().original_path.as_deref(),
        Some(dst.to_string_lossy().as_ref())
    );
    assert_eq!(journal_count(&db), 0);
}

#[test]
fn recover_is_idempotent_and_keeps_diagnostic_when_both_missing() {
    let tmp = TempRoot::new();
    let db = Db::open_in_memory().unwrap();
    let src = tmp.0.join("源");
    let dst = tmp.0.join("目标");
    std::fs::create_dir_all(&src).unwrap();
    let item = add_ref(&db, &tmp.shelf(), &src);
    std::fs::remove_dir(&src).unwrap();
    insert_journal_row(&db, &item.id, "move", "moved", &src, &dst);

    fsops::recover_pending_file_ops(&db);
    fsops::recover_pending_file_ops(&db);
    assert_eq!(journal_count(&db), 1, "无法判定的异常必须保留诊断日志");
    assert!(!src.exists() && !dst.exists());
}

#[test]
fn fsops_parent_and_child_in_same_batch_moves_child_with_parent() {
    let tmp = TempRoot::new();
    let db = Db::open_in_memory().unwrap();
    let folder = tmp.0.join("项目");
    std::fs::create_dir_all(&folder).unwrap();
    let child = write_source(&folder, "说明.md", b"# hi");
    let folder_item = add_ref(&db, &tmp.shelf(), &folder);
    let child_item = add_ref(&db, &tmp.shelf(), &child);
    let target = tmp.0.join("归档");
    std::fs::create_dir_all(&target).unwrap();

    // 子项排在父项之前，也必须由父目录先处理。
    let report = fsops::move_items(
        &db,
        &tmp.shelf(),
        &[child_item.id.clone(), folder_item.id.clone()],
        &target.to_string_lossy(),
        fsops::ConflictStrategy::Skip,
        false,
    )
    .unwrap();
    assert_eq!(report.success, 1, "{:?}", report.entries);
    assert_eq!(report.skipped, 1);
    let moved = target.join("项目").join("说明.md");
    assert!(moved.exists());
    assert_eq!(
        Path::new(
            get_item(&db, &child_item.id)
                .unwrap()
                .original_path
                .as_deref()
                .unwrap()
        ),
        moved,
        "子记录引用必须随父目录更新"
    );
    assert!(get_item(&db, &child_item.id).is_ok(), "子记录必须保留");
}

#[test]
fn fsops_duplicate_physical_path_in_batch_is_skipped() {
    let tmp = TempRoot::new();
    let db = Db::open_in_memory().unwrap();
    let src = write_source(&tmp.0, "same.txt", b"same");
    let a = add_ref(&db, &tmp.shelf(), &src);
    let b = add_ref(&db, &tmp.shelf(), &src);
    let target = tmp.0.join("目标");
    std::fs::create_dir_all(&target).unwrap();

    let report = fsops::move_items(
        &db,
        &tmp.shelf(),
        &[a.id.clone(), b.id.clone()],
        &target.to_string_lossy(),
        fsops::ConflictStrategy::Skip,
        false,
    )
    .unwrap();
    assert_eq!(report.success, 1, "{:?}", report.entries);
    assert_eq!(report.skipped, 1);
    assert_eq!(
        std::fs::read_dir(&target).unwrap().count(),
        1,
        "同一物理路径不得重复复制/移动"
    );
    for id in [&a.id, &b.id] {
        assert_eq!(
            get_item(&db, id).unwrap().original_path.as_deref(),
            Some(target.join("same.txt").to_string_lossy().as_ref())
        );
    }
}

#[test]
fn copy_rejects_self_and_descendant_target() {
    let tmp = TempRoot::new();
    let db = Db::open_in_memory().unwrap();
    let folder = tmp.0.join("树");
    std::fs::create_dir_all(folder.join("子")).unwrap();
    std::fs::write(folder.join("a.txt"), b"a").unwrap();
    let item = add_ref(&db, &tmp.shelf(), &folder);

    for target in [folder.clone(), folder.join("子")] {
        let report = fsops::copy_items(
            &db,
            &tmp.shelf(),
            &[item.id.clone()],
            &target.to_string_lossy(),
            fsops::ConflictStrategy::Skip,
            false,
        )
        .unwrap();
        assert_eq!(report.failed, 1, "{:?}", report.entries);
        assert!(report.entries[0]
            .reason
            .as_deref()
            .unwrap()
            .contains("自身"));
    }
    assert_eq!(
        tree_files(&folder),
        vec![("a.txt".to_string(), b"a".to_vec())],
        "拒绝后不得产生重复副本"
    );
}

#[test]
fn copy_target_race_does_not_silently_overwrite() {
    let tmp = TempRoot::new();
    let db = Db::open_in_memory().unwrap();
    let src = write_source(&tmp.0, "a.txt", b"original");
    let item = add_ref(&db, &tmp.shelf(), &src);
    let target = tmp.0.join("目标");
    std::fs::create_dir_all(&target).unwrap();

    fsops::test_support::set_always("force_cross_volume");
    fsops::test_support::set_once("target_race");
    let report = fsops::move_items(
        &db,
        &tmp.shelf(),
        &[item.id.clone()],
        &target.to_string_lossy(),
        fsops::ConflictStrategy::Skip,
        false,
    )
    .unwrap();
    assert_eq!(report.failed, 1, "{:?}", report.entries);
    assert_eq!(
        std::fs::read(target.join("a.txt")).unwrap(),
        b"racer",
        "已存在的目标不得被静默覆盖"
    );
    assert_eq!(std::fs::read(&src).unwrap(), b"original");
    clear_faults();
}

#[test]
fn finish_report_distinguishes_record_cleanup_failure() {
    let tmp = TempRoot::new();
    let db = Db::open_in_memory().unwrap();
    let src = write_source(&tmp.0, "a.txt", b"a");
    let item = add_ref(&db, &tmp.shelf(), &src);
    let target = tmp.0.join("目标");
    std::fs::create_dir_all(&target).unwrap();

    fsops::test_support::set_once("record_delete_fail");
    let report = fsops::move_items(
        &db,
        &tmp.shelf(),
        &[item.id.clone()],
        &target.to_string_lossy(),
        fsops::ConflictStrategy::Skip,
        true,
    )
    .unwrap();
    assert_eq!(report.success, 1, "文件操作成功不得被记录清理失败掩盖");
    assert_eq!(report.record_cleanup_failed, 1);
    assert!(report.record_cleanup_error.is_some());
    assert_eq!(report.removed, 0);
    assert!(target.join("a.txt").exists());
    assert!(get_item(&db, &item.id).is_ok(), "失败项记录必须保留可恢复");
    assert!(report.entries[0]
        .reason
        .as_deref()
        .unwrap()
        .contains("移除暂存记录失败"));
    clear_faults();
}
