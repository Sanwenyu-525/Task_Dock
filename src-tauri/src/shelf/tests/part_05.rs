//! 暂存架单元测试：路径安全、生命周期、引用/托管、配额、清理、分组与备份。分片 05/05。

use super::*;

#[test]
fn drop_batch_partial_failure_isolated_and_missing_source_reported() {
    let tmp = TempRoot::new();
    let db = Db::open_in_memory().unwrap();
    let root = tmp.shelf();
    let ok = write_source(&tmp.0, "ok.txt", b"1");
    let gone = write_source(&tmp.0, "gone.txt", b"2");
    std::fs::remove_file(&gone).unwrap();
    let target = add_target(&db, &root, &tmp.0, "归档", "out");

    let report = fsops::drop_paths(
        &db,
        &root,
        &target,
        &[
            ok.to_string_lossy().into_owned(),
            gone.to_string_lossy().into_owned(),
        ],
        "b1",
    )
    .unwrap();
    assert_eq!(report.success, 1);
    assert_eq!(report.failed, 1);
    let failed = report
        .entries
        .iter()
        .find(|e| e.status == "failed")
        .unwrap();
    assert!(failed.reason.as_deref().unwrap().contains("已不存在"));
    assert!(tmp.0.join("out").join("ok.txt").exists());
}

#[test]
fn drop_parent_and_child_in_one_batch_processes_parent_only() {
    let tmp = TempRoot::new();
    let db = Db::open_in_memory().unwrap();
    let root = tmp.shelf();
    let folder = tmp.0.join("嵌套");
    std::fs::create_dir_all(&folder).unwrap();
    let child = write_source(&folder, "child.txt", b"c");
    let target = add_target(&db, &root, &tmp.0, "归档", "out");

    let report = fsops::drop_paths(
        &db,
        &root,
        &target,
        &[
            child.to_string_lossy().into_owned(),
            folder.to_string_lossy().into_owned(),
        ],
        "b1",
    )
    .unwrap();
    assert_eq!(report.success, 1, "{:?}", report.entries);
    assert_eq!(report.skipped, 1);
    assert!(tmp.0.join("out").join("嵌套").join("child.txt").exists());
    assert!(
        !tmp.0.join("out").join("child.txt").exists(),
        "子项不得被单独复制到根"
    );
}

/// 移动模式下父目录被搬走后源路径已不存在：类型必须在操作前判定，子项不能误报失败。
#[test]
fn drop_move_parent_and_child_counts_child_as_carried_by_parent() {
    let tmp = TempRoot::new();
    let db = Db::open_in_memory().unwrap();
    let root = tmp.shelf();
    let folder = tmp.0.join("移动嵌套");
    std::fs::create_dir_all(folder.join("sub")).unwrap();
    let child = write_source(&folder, "child.txt", b"c");
    let grandchild = write_source(&folder.join("sub"), "deep.txt", b"d");
    let dir = tmp.0.join("moved");
    std::fs::create_dir_all(&dir).unwrap();
    let target = drop_targets::create(
        &db,
        &root,
        "移动目标",
        &dir.to_string_lossy(),
        true,
        "move",
        "rename",
    )
    .unwrap();

    let report = fsops::drop_paths(
        &db,
        &root,
        &target,
        &[
            grandchild.to_string_lossy().into_owned(),
            child.to_string_lossy().into_owned(),
            folder.to_string_lossy().into_owned(),
        ],
        "b-move-tree",
    )
    .unwrap();

    assert_eq!(report.total, 3);
    assert_eq!(report.success, 1, "{:?}", report.entries);
    assert_eq!(report.skipped, 2, "{:?}", report.entries);
    assert_eq!(
        report.failed, 0,
        "父目录移动成功不得把子项计入失败: {:?}",
        report.entries
    );
    assert_eq!(report.partial, 0);
    assert_eq!(
        report.success + report.skipped + report.failed + report.partial,
        report.total,
        "统计必须覆盖全部条目"
    );
    let out = dir.join("移动嵌套");
    assert_eq!(std::fs::read(out.join("child.txt")).unwrap(), b"c");
    assert_eq!(
        std::fs::read(out.join("sub").join("deep.txt")).unwrap(),
        b"d"
    );
    assert!(!folder.exists(), "移动模式清理源目录");
}

/// 父目录部分完成（源清理失败）时，子项不得被无条件声称为成功。
#[test]
fn drop_partial_parent_marks_children_partial_with_recovery_hint() {
    let tmp = TempRoot::new();
    let db = Db::open_in_memory().unwrap();
    let root = tmp.shelf();
    let folder = tmp.0.join("部分完成");
    std::fs::create_dir_all(&folder).unwrap();
    let child = write_source(&folder, "child.txt", b"c");
    let dir = tmp.0.join("partial-out");
    std::fs::create_dir_all(&dir).unwrap();
    let target = drop_targets::create(
        &db,
        &root,
        "移动目标",
        &dir.to_string_lossy(),
        true,
        "move",
        "rename",
    )
    .unwrap();

    // 跨卷分支 + 源清理只删掉一个文件 → 父目录 partial（源可能残留）
    fsops::test_support::set_always("force_cross_volume");
    fsops::test_support::set_always("source_remove_partial_first");
    let report = fsops::drop_paths(
        &db,
        &root,
        &target,
        &[
            child.to_string_lossy().into_owned(),
            folder.to_string_lossy().into_owned(),
        ],
        "b-partial",
    )
    .unwrap();
    fsops::test_support::clear();

    assert_eq!(report.partial, 2, "{:?}", report.entries);
    assert_eq!(
        report.success, 0,
        "部分完成不得计入成功: {:?}",
        report.entries
    );
    assert_eq!(report.failed, 0);
    let child_entry = report
        .entries
        .iter()
        .find(|e| e.display_name == "child.txt")
        .unwrap();
    assert_eq!(child_entry.status, "partial");
    assert!(child_entry.reason.as_deref().unwrap().contains("部分完成"));
    assert!(child_entry.recovery.is_some(), "必须给出人工处理建议");
    assert!(
        child_entry.residual_source.is_some(),
        "必须指出可能残留的源"
    );
    // 目标完整可用，源目录可能残留
    assert!(dir.join("部分完成").join("child.txt").exists());
}

/// 父目录处理失败时，同批次里互不相关的文件仍应正常完成。
#[test]
fn drop_parent_failure_does_not_block_unrelated_file() {
    let tmp = TempRoot::new();
    let db = Db::open_in_memory().unwrap();
    let root = tmp.shelf();
    let folder = tmp.0.join("坏目录");
    std::fs::create_dir_all(&folder).unwrap();
    write_source(&folder, "inside.txt", b"i");
    let independent = write_source(&tmp.0, "independent.txt", b"solo");
    let target = add_target(&db, &root, &tmp.0, "归档", "out");

    // 第一个复制操作（父目录）注入校验失败
    fsops::test_support::set_once("copy_corrupt");
    let report = fsops::drop_paths(
        &db,
        &root,
        &target,
        &[
            folder.to_string_lossy().into_owned(),
            independent.to_string_lossy().into_owned(),
        ],
        "b-fail",
    )
    .unwrap();
    fsops::test_support::clear();

    assert_eq!(report.failed, 1, "{:?}", report.entries);
    assert_eq!(report.success, 1, "{:?}", report.entries);
    let failed = report
        .entries
        .iter()
        .find(|e| e.status == "failed")
        .unwrap();
    assert_eq!(failed.display_name, "坏目录");
    assert!(
        !tmp.0.join("out").join("坏目录").exists(),
        "校验失败的临时目录必须回收，不得留下半成品"
    );
    assert_eq!(
        std::fs::read(tmp.0.join("out").join("independent.txt")).unwrap(),
        b"solo"
    );
}

/// 同名目录 + 自动重命名：绝不覆盖已有目录。
#[test]
fn drop_folder_conflict_renames_without_overwriting_existing_directory() {
    let tmp = TempRoot::new();
    let db = Db::open_in_memory().unwrap();
    let root = tmp.shelf();
    let folder = tmp.0.join("项目");
    std::fs::create_dir_all(&folder).unwrap();
    write_source(&folder, "new.txt", b"new");
    let target = add_target(&db, &root, &tmp.0, "归档", "out");
    let existing = tmp.0.join("out").join("项目");
    std::fs::create_dir_all(&existing).unwrap();
    std::fs::write(existing.join("keep.txt"), b"keep").unwrap();

    let report = fsops::drop_paths(
        &db,
        &root,
        &target,
        &[folder.to_string_lossy().into_owned()],
        "b-dup",
    )
    .unwrap();
    assert_eq!(report.success, 1, "{:?}", report.entries);
    assert_eq!(
        std::fs::read(existing.join("keep.txt")).unwrap(),
        b"keep",
        "已有同名目录不得被替换"
    );
    assert!(tmp.0.join("out").join("项目 (1)").join("new.txt").exists());
}

/// 同名策略为 skip 时，父目录整体跳过，子项不能被单独复制到目标根目录。
#[test]
fn drop_skipped_parent_does_not_copy_children_separately() {
    let tmp = TempRoot::new();
    let db = Db::open_in_memory().unwrap();
    let root = tmp.shelf();
    let folder = tmp.0.join("项目");
    std::fs::create_dir_all(&folder).unwrap();
    let child = write_source(&folder, "child.txt", b"c");
    std::fs::create_dir_all(tmp.0.join("out").join("项目")).unwrap();
    let target = drop_targets::create(
        &db,
        &root,
        "跳过",
        &tmp.0.join("out").to_string_lossy(),
        true,
        "copy",
        "skip",
    )
    .unwrap();

    let report = fsops::drop_paths(
        &db,
        &root,
        &target,
        &[
            child.to_string_lossy().into_owned(),
            folder.to_string_lossy().into_owned(),
        ],
        "b-skip-tree",
    )
    .unwrap();
    assert_eq!(report.skipped, 2, "{:?}", report.entries);
    assert_eq!(report.success, 0, "{:?}", report.entries);
    assert_eq!(report.failed, 0);
    assert!(
        !tmp.0.join("out").join("child.txt").exists(),
        "父目录整体跳过时，子项不得被单独复制"
    );
    assert!(child.exists(), "跳过不删除源");
}

#[test]
fn drop_rejects_unavailable_target_without_touching_any_file() {
    let tmp = TempRoot::new();
    let db = Db::open_in_memory().unwrap();
    let root = tmp.shelf();
    let src = write_source(&tmp.0, "a.txt", b"a");
    let target = add_target(&db, &root, &tmp.0, "归档", "out");
    // 目录在配置之后消失（外接盘拔出 / 网络盘断开）
    std::fs::remove_dir_all(tmp.0.join("out")).unwrap();

    let err = fsops::drop_paths(
        &db,
        &root,
        &target,
        &[src.to_string_lossy().into_owned()],
        "b1",
    )
    .unwrap_err();
    assert!(err.to_string().contains("不可用"), "{err}");
    assert!(src.exists());
    assert!(!tmp.0.join("out").exists());
}

#[test]
fn drop_unknown_target_id_is_rejected_by_command_layer_path() {
    let tmp = TempRoot::new();
    let db = Db::open_in_memory().unwrap();
    assert!(drop_targets::get(&db, "no-such-id").is_err());
    assert!(drop_targets::resolve_dir(&db, &tmp.shelf(), "no-such-id").is_err());
}

#[test]
fn drop_target_reorder_handles_duplicate_sort_orders_and_boundaries() {
    let tmp = TempRoot::new();
    let db = Db::open_in_memory().unwrap();
    let root = tmp.shelf();
    let a = add_target(&db, &root, &tmp.0, "A", "a");
    let b = add_target(&db, &root, &tmp.0, "B", "b");
    let c = add_target(&db, &root, &tmp.0, "C", "c");
    // 三行 sort_order 完全相同：旧实现交换相同值 = 空操作
    for (t, created) in [
        (&a, "2026-01-01T00:00:01Z"),
        (&b, "2026-01-01T00:00:02Z"),
        (&c, "2026-01-01T00:00:03Z"),
    ] {
        force_order(&db, &t.id, 5, created);
    }
    assert_eq!(
        ids(&drop_targets::list(&db).unwrap()),
        vec![a.id.as_str(), b.id.as_str(), c.id.as_str()]
    );

    let moved = drop_targets::reorder(&db, &c.id.as_str(), "up").unwrap();
    assert_eq!(
        ids(&moved),
        vec![a.id.as_str(), c.id.as_str(), b.id.as_str()],
        "重复排序值也必须真正上移"
    );
    assert_eq!(stored_orders(&db), vec![0, 1, 2], "顺带规范化为连续序号");
    // 名称/路径/模式不受影响
    assert_eq!(moved[1].name, "C");
    assert_eq!(moved[1].path, c.path);
    assert_eq!(moved[1].op_mode, "copy");

    // 继续上移到首位，再点一次是幂等的
    let moved = drop_targets::reorder(&db, &c.id.as_str(), "up").unwrap();
    assert_eq!(
        ids(&moved),
        vec![c.id.as_str(), a.id.as_str(), b.id.as_str()]
    );
    let again = drop_targets::reorder(&db, &c.id.as_str(), "up").unwrap();
    assert_eq!(
        ids(&again),
        vec![c.id.as_str(), a.id.as_str(), b.id.as_str()],
        "首位继续上移不报错也不改变顺序"
    );

    // 下移回中间，再到末位，末位继续下移幂等
    assert_eq!(
        ids(&drop_targets::reorder(&db, &c.id.as_str(), "down").unwrap()),
        vec![a.id.as_str(), c.id.as_str(), b.id.as_str()]
    );
    assert_eq!(
        ids(&drop_targets::reorder(&db, &c.id.as_str(), "down").unwrap()),
        vec![a.id.as_str(), b.id.as_str(), c.id.as_str()]
    );
    assert_eq!(
        ids(&drop_targets::reorder(&db, &c.id.as_str(), "down").unwrap()),
        vec![a.id.as_str(), b.id.as_str(), c.id.as_str()]
    );
}

#[test]
fn drop_target_reorder_normalizes_sparse_sort_orders() {
    let tmp = TempRoot::new();
    let db = Db::open_in_memory().unwrap();
    let root = tmp.shelf();
    let a = add_target(&db, &root, &tmp.0, "A", "a");
    let b = add_target(&db, &root, &tmp.0, "B", "b");
    let c = add_target(&db, &root, &tmp.0, "C", "c");
    force_order(&db, &a.id.as_str(), 10, "2026-01-01T00:00:01Z");
    force_order(&db, &b.id.as_str(), 20, "2026-01-01T00:00:02Z");
    force_order(&db, &c.id.as_str(), 30, "2026-01-01T00:00:03Z");

    let moved = drop_targets::reorder(&db, &b.id.as_str(), "up").unwrap();
    assert_eq!(
        ids(&moved),
        vec![b.id.as_str(), a.id.as_str(), c.id.as_str()]
    );
    assert_eq!(stored_orders(&db), vec![0, 1, 2]);
}

#[test]
fn drop_target_reorder_after_middle_delete_keeps_remaining_order() {
    let tmp = TempRoot::new();
    let db = Db::open_in_memory().unwrap();
    let root = tmp.shelf();
    let a = add_target(&db, &root, &tmp.0, "A", "a");
    let b = add_target(&db, &root, &tmp.0, "B", "b");
    let c = add_target(&db, &root, &tmp.0, "C", "c");
    drop_targets::delete(&db, &b.id.as_str()).unwrap();

    assert_eq!(
        ids(&drop_targets::list(&db).unwrap()),
        vec![a.id.as_str(), c.id.as_str()]
    );
    // 剩余两行 sort_order 是 0/2（删除后不连续）：上移仍必须生效
    let moved = drop_targets::reorder(&db, &c.id.as_str(), "up").unwrap();
    assert_eq!(ids(&moved), vec![c.id.as_str(), a.id.as_str()]);
    assert_eq!(stored_orders(&db), vec![0, 1]);
}

#[test]
fn drop_target_reorder_is_safe_under_concurrent_clicks() {
    use std::sync::Arc;
    let tmp = TempRoot::new();
    let db = Arc::new(Db::open_in_memory().unwrap());
    let root = tmp.shelf();
    let a = add_target(&db, &root, &tmp.0, "A", "a");
    let b = add_target(&db, &root, &tmp.0, "B", "b");
    let c = add_target(&db, &root, &tmp.0, "C", "c");

    let handles: Vec<_> = [b.id.clone(), c.id.clone(), a.id.clone()]
        .into_iter()
        .map(|id| {
            let db = Arc::clone(&db);
            std::thread::spawn(move || {
                for i in 0..20 {
                    let dir = if i % 2 == 0 { "up" } else { "down" };
                    drop_targets::reorder(&db, &id, dir).unwrap();
                }
            })
        })
        .collect();
    for h in handles {
        h.join().unwrap();
    }

    // 并发点击后：三个目标一个不少、sort_order 仍是 0..n-1 的排列
    let list = drop_targets::list(&db).unwrap();
    let mut got: Vec<&str> = ids(&list);
    got.sort_unstable();
    let mut want = vec![a.id.as_str(), b.id.as_str(), c.id.as_str()];
    want.sort_unstable();
    assert_eq!(got, want);
    assert_eq!(stored_orders(&db), vec![0, 1, 2]);
}

#[test]
fn drop_limits_target_count() {
    let tmp = TempRoot::new();
    let db = Db::open_in_memory().unwrap();
    let root = tmp.shelf();
    for i in 0..drop_targets::MAX_DROP_TARGETS {
        let dir = tmp.0.join(format!("t{i}"));
        std::fs::create_dir_all(&dir).unwrap();
        drop_targets::create(&db, &root, "", &dir.to_string_lossy(), true, "", "").unwrap();
    }
    let extra = tmp.0.join("extra");
    std::fs::create_dir_all(&extra).unwrap();
    let err =
        drop_targets::create(&db, &root, "", &extra.to_string_lossy(), true, "", "").unwrap_err();
    assert!(err.to_string().contains("最多"));
}

#[test]
fn drop_journal_recovery_cleans_only_own_part_file() {
    let tmp = TempRoot::new();
    let db = Db::open_in_memory().unwrap();
    let src = write_source(&tmp.0, "src.txt", b"payload");
    let dir = tmp.0.join("out");
    std::fs::create_dir_all(&dir).unwrap();
    let part = dir.join(".src.txt.deadbeef.shelf-part");
    std::fs::write(&part, b"partial").unwrap();

    // 构造「复制中断」现场：日志指向本次临时副本
    let journal_id = "j-drop-1";
    db.with_conn(|conn| {
        conn.execute(
            "INSERT INTO shelf_file_ops (id, item_id, op, phase, source, target, created_at) \
             VALUES (?1, ?2, 'copy', 'intent', ?3, ?4, ?5)",
            params![
                journal_id,
                "drop:batch-x",
                src.to_string_lossy(),
                part.to_string_lossy(),
                "2026-01-01T00:00:00Z"
            ],
        )?;
        Ok(())
    })
    .unwrap();

    fsops::recover_pending_file_ops(&db);
    assert!(src.exists(), "恢复不得删除源文件");
    assert!(!part.exists(), "应清理本批次自己的临时副本");
    let left: i64 = db
        .with_read(|conn| {
            Ok(conn.query_row("SELECT COUNT(*) FROM shelf_file_ops", [], |r| r.get(0))?)
        })
        .unwrap();
    assert_eq!(left, 0, "安全终态后应清掉日志");
}

#[test]
fn recent_sort_ignores_pinned_and_is_stable() {
    let tmp = TempRoot::new();
    let db = Db::open_in_memory().unwrap();
    let pinned_at = "2020-01-01T00:00:00.000Z";

    let mut old = Vec::new();
    for i in 0..10 {
        let src = write_source(&tmp.0, &format!("old-{i}.txt"), b"old");
        old.push(add_ref(&db, &tmp.shelf(), &src));
    }
    // 10 条旧条目全部置顶，并把创建时间压到 2020：
    // 若最近查询仍带 pinned 优先，新条目会被挤出前 4。
    db.with_conn(|conn| {
        for item in &old {
            conn.execute(
                "UPDATE shelf_items SET pinned = 1, created_at = ?1 WHERE id = ?2",
                rusqlite::params![pinned_at, item.id],
            )?;
        }
        Ok(())
    })
    .unwrap();

    let newest = add_ref(
        &db,
        &tmp.shelf(),
        &write_source(&tmp.0, "newest.txt", b"new"),
    );

    let recent = list(
        &db,
        &ListFilter {
            sort: "recent".into(),
            limit: 4,
            ..Default::default()
        },
    )
    .unwrap();
    assert_eq!(
        recent.items[0].id, newest.id,
        "最近列表第一条必须是刚添加的普通条目"
    );
    assert!(!recent.items[0].pinned);
    assert_eq!(recent.items.len(), 4);

    // 默认排序保持原语义：置顶优先，不被 recent 参数改变。
    let normal = list(
        &db,
        &ListFilter {
            limit: 4,
            ..Default::default()
        },
    )
    .unwrap();
    assert!(normal.items[0].pinned, "默认排序仍应置顶优先");
    assert_ne!(normal.items[0].id, newest.id);

    // 相同 created_at 时按 id DESC 稳定排列，重复查询结果一致。
    let all = list(
        &db,
        &ListFilter {
            sort: "recent".into(),
            limit: 100,
            ..Default::default()
        },
    )
    .unwrap();
    let same_time: Vec<&str> = all
        .items
        .iter()
        .filter(|i| i.created_at == pinned_at)
        .map(|i| i.id.as_str())
        .collect();
    let mut expected = same_time.clone();
    expected.sort_by(|a, b| b.cmp(a));
    assert_eq!(same_time, expected, "同时间条目必须按 id 倒序稳定排列");

    assert!(
        list(
            &db,
            &ListFilter {
                sort: "bogus".into(),
                ..Default::default()
            }
        )
        .is_err(),
        "未知排序参数必须明确报错，不能静默改变语义"
    );
}

/// 文件夹条目作为落点：临时目标不落库，但语义必须与投递目标一致
/// （复制 + 同名自动重命名），且诊断 metadata 用的 target_id 不能带用户路径。
#[test]
fn adhoc_folder_target_copies_without_overwrite_and_keeps_path_out_of_target_id() {
    let tmp = TempRoot::new();
    let db = Db::open_in_memory().unwrap();
    let root = tmp.shelf();

    let src_dir = tmp.0.join("src");
    std::fs::create_dir_all(&src_dir).unwrap();
    let src = src_dir.join("封面.png");
    std::fs::write(&src, b"png").unwrap();

    let folder = tmp.0.join("小说工作空间");
    std::fs::create_dir_all(&folder).unwrap();
    std::fs::write(folder.join("封面.png"), b"old").unwrap();

    let target = drop_targets::adhoc_folder_target(&folder.to_string_lossy());
    assert_eq!(target.id, drop_targets::ADHOC_FOLDER_TARGET_ID);
    assert!(
        !target.id.contains("小说工作空间"),
        "target_id 会进诊断 metadata，绝不能包含用户路径"
    );
    assert_eq!(
        target.op_mode, "copy",
        "拖进文件夹只增副本，绝不默认搬走源文件"
    );
    assert_eq!(
        target.conflict, "rename",
        "同名必须自动重命名，不覆盖已有文件"
    );
    assert!(target.available);
    assert_eq!(target.path, folder.to_string_lossy());

    let report = fsops::drop_paths(
        &db,
        &root,
        &target,
        &[src.to_string_lossy().into_owned()],
        "adhoc-1",
    )
    .unwrap();
    assert_eq!(report.success, 1, "{:?}", report.entries);
    assert_eq!(report.target_id, drop_targets::ADHOC_FOLDER_TARGET_ID);
    assert_eq!(
        std::fs::read(folder.join("封面.png")).unwrap(),
        b"old",
        "已有同名文件必须保持原样"
    );
    assert_eq!(std::fs::read(folder.join("封面 (1).png")).unwrap(), b"png");
    assert!(src.exists(), "复制语义：源文件必须保留");

    // 目录已消失（外接盘拔出/被删）时临时目标必须自报不可用，投递前就会被拒绝。
    let missing = drop_targets::adhoc_folder_target(&tmp.0.join("gone").to_string_lossy());
    assert!(!missing.available);
}
