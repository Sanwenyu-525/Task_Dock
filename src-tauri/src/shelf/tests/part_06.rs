//! 暂存架单元测试：未分组统计、文件夹归组拒绝、分区级投递预览与执行。分片 06/06。
//!
//! 全部使用内存库 + 真实临时目录与真实文件，不落用户数据。

use super::*;

// ── 未分组统计 ──────────────────────────────────────────────

#[test]
fn ungrouped_stats_splits_files_and_folders() {
    let tmp = TempRoot::new();
    let db = Db::open_in_memory().unwrap();
    let g = group_create(&db, "资料分区").unwrap();

    let file = write_source(&tmp.0, "a.txt", b"file-a");
    let _ref = add_ref(&db, &tmp.shelf(), &file);
    let text = add_text(&db, "便签", "manual", None).unwrap();
    let dir = tmp.0.join("归档目录");
    std::fs::create_dir_all(&dir).unwrap();
    let folder = add_reference(&db, &tmp.shelf(), &dir.to_string_lossy(), "drag", None).unwrap();
    // 已归组条目不计入未分组。
    add_text(&db, "已归组", "manual", Some(&g.id)).unwrap();

    let stats = ungrouped_stats(&db).unwrap();
    assert_eq!(stats.total, 0, "新建条目默认归入 shelf-default，不属于未分组");

    // 契约核对：`add_*` 在 group_id=None 时写入 shelf-default（items::resolve_group_id）；
    // 「未分组」只承载 group_id IS NULL 的条目，正常只能由用户显式移出分区产生。
    // 文件夹被 `group_assign_many` 拒绝归组（含移出分区），所以 NULL 文件夹只可能来自历史数据，
    // 这里直接写库模拟遗留的未分组文件夹，用于验证统计的 files/folders 拆分。
    group_assign_many(&db, &[_ref.id.clone(), text.id.clone()], None).unwrap();
    db.with_conn(|conn| {
        conn.execute(
            "UPDATE shelf_items SET group_id = NULL WHERE id = ?1",
            params![&folder.id],
        )?;
        Ok(())
    })
    .unwrap();

    let stats = ungrouped_stats(&db).unwrap();
    assert_eq!(stats.total, 3);
    assert_eq!(stats.file_count, 2, "文件 + 文本计入文件数");
    assert_eq!(stats.folder_count, 1);
    // 条目 id 是裸 UUID（items.rs 用 `Uuid::new_v4()`，不带 `item-` 前缀）。
    assert_eq!(text.id.len(), 36);
    assert_eq!(folder.id.len(), 36);
    assert_ne!(text.id, folder.id);

    // kind="files" 过滤：文件夹不占文件分区配额。
    let files_only = list(
        &db,
        &ListFilter {
            kind: "files".into(),
            group_id: "none".into(),
            ..Default::default()
        },
    )
    .unwrap();
    assert_eq!(files_only.total, 2);
    assert!(files_only.items.iter().all(|i| i.kind != KIND_FOLDER));
}

#[test]
fn ungrouped_pagination_splits_beyond_first_hundred() {
    let db = Db::open_in_memory().unwrap();
    // 125 条未分组文本条目；另加一条已归组条目，不计入未分组分页。
    // `add_text(None)` 默认写入 shelf-default，必须先显式移到未分组（group_assign_many None）。
    let ids: Vec<String> = (0..125)
        .map(|i| {
            add_text(&db, &format!("未分组 {i}"), "manual", None)
                .unwrap()
                .id
        })
        .collect();
    group_assign_many(&db, &ids, None).unwrap();
    let g = group_create(&db, "他区分组").unwrap();
    add_text(&db, "已归组", "manual", Some(&g.id)).unwrap();

    let stats = ungrouped_stats(&db).unwrap();
    assert_eq!(stats.total, 125);
    assert_eq!(stats.file_count, 125);
    assert_eq!(stats.folder_count, 0);

    let first = list(
        &db,
        &ListFilter {
            kind: "files".into(),
            group_id: "none".into(),
            limit: 100,
            offset: 0,
            ..Default::default()
        },
    )
    .unwrap();
    assert_eq!(first.total, 125);
    assert_eq!(first.items.len(), 100);

    let second = list(
        &db,
        &ListFilter {
            kind: "files".into(),
            group_id: "none".into(),
            limit: 100,
            offset: 100,
            ..Default::default()
        },
    )
    .unwrap();
    assert_eq!(second.total, 125);
    assert_eq!(second.items.len(), 25);

    // 两页条目互不重复。
    let first_ids: std::collections::HashSet<&str> =
        first.items.iter().map(|i| i.id.as_str()).collect();
    assert!(second.items.iter().all(|i| !first_ids.contains(i.id.as_str())));
}

// ── 文件夹归组拒绝 ──────────────────────────────────────────

#[test]
fn group_assign_rejects_folders_and_reports_mixed_missing() {
    let tmp = TempRoot::new();
    let db = Db::open_in_memory().unwrap();
    let g = group_create(&db, "归档").unwrap();

    let dir = tmp.0.join("项目目录");
    std::fs::create_dir_all(&dir).unwrap();
    let folder = add_reference(&db, &tmp.shelf(), &dir.to_string_lossy(), "drag", None).unwrap();
    let file = add_text(&db, "普通条目", "manual", None).unwrap();
    // 两条先显式移出分区（add_* 默认写 shelf-default；文件夹不能被归组命令移出，
    // 用直接写库模拟遗留未分组文件夹），再验证 folder 被拒绝归组后仍留在未分组。
    group_assign_many(&db, &[file.id.clone()], None).unwrap();
    db.with_conn(|conn| {
        conn.execute(
            "UPDATE shelf_items SET group_id = NULL WHERE id = ?1",
            params![&folder.id],
        )?;
        Ok(())
    })
    .unwrap();

    let report = group_assign_many(
        &db,
        &[folder.id.clone(), file.id.clone(), "不存在的条目".into()],
        Some(&g.id),
    )
    .unwrap();

    assert_eq!(report.assigned, 1);
    assert_eq!(report.rejected.len(), 2);
    let folder_reject = report.rejected.iter().find(|r| r.id == folder.id).unwrap();
    assert!(folder_reject.reason.contains("文件夹"));
    let missing_reject = report.rejected.iter().find(|r| r.id == "不存在的条目").unwrap();
    assert!(missing_reject.reason.contains("不存在"));

    // 文件夹仍留在未分组；普通条目已归组。
    assert_eq!(get_item(&db, &folder.id).unwrap().group_id, None);
    assert_eq!(get_item(&db, &file.id).unwrap().group_id.as_deref(), Some(g.id.as_str()));
}

#[test]
fn group_rename_conflict_is_rejected_case_insensitive() {
    let db = Db::open_in_memory().unwrap();
    let a = group_create(&db, "设计稿").unwrap();
    let b = group_create(&db, "代码仓库").unwrap();
    assert!(group_rename(&db, &b.id, "设计稿").is_err());
    // 改名回原名自身不冲突。
    group_rename(&db, &b.id, "代码仓库").unwrap();
    // 改名到未被占用的名称必须成功；只有分组 id 不存在才是 NotFound。
    group_rename(&db, &a.id, "不存在分组").unwrap();
    assert!(group_rename(&db, "no-such-group-id", "任意名称").is_err());
}

// ── 分区投递：预览分类 ─────────────────────────────────────

fn preview_target(db: &Db, root: &Path, op_mode: &str, name: &str) -> drop_targets::DropTarget {
    let dir = root.parent().unwrap().join(format!("delivery-{name}"));
    std::fs::create_dir_all(&dir).unwrap();
    drop_targets::create(db, root, name, &dir.to_string_lossy(), true, op_mode, "rename").unwrap()
}

#[test]
fn delivery_preview_classifies_eligible_unsupported_missing_and_managed_move() {
    let tmp = TempRoot::new();
    let db = Db::open_in_memory().unwrap();
    let root = tmp.shelf();
    let g = group_create(&db, "投递分区").unwrap();

    // 可投递：引用文件。
    let src = write_source(&tmp.0, "report.pdf", b"hello");
    let eligible = add_reference(&db, &root, &src.to_string_lossy(), "picker", Some(&g.id)).unwrap();
    // 不支持：链接 / 文本。
    let link = add_link(&db, "https://example.com", Some(&g.id)).unwrap();
    let text = add_text(&db, "片段", "manual", Some(&g.id)).unwrap();
    // 失效引用：先落库再删掉磁盘源。
    let missing_src = write_source(&tmp.0, "gone.txt", b"gone");
    let missing = add_reference(&db, &root, &missing_src.to_string_lossy(), "picker", Some(&g.id)).unwrap();
    std::fs::remove_file(&missing_src).unwrap();
    // 托管副本。
    let managed = add_managed(&db, &root, &src.to_string_lossy(), "picker", Some(&g.id)).unwrap();

    // 移动模式目标：托管副本被标记移动不兼容。
    let move_target = preview_target(&db, &root, "move", "move-target");
    let preview = group_delivery::preview(&db, &root, &g.id, &move_target.id).unwrap();
    assert_eq!(preview.total, 5);
    assert_eq!(preview.eligible, 1, "只有引用文件可投递");
    assert_eq!(preview.unsupported, 2);
    assert_eq!(preview.missing, 1);
    assert_eq!(preview.managed_move_blocked, 1);
    assert!(!preview.over_batch_limit);
    assert_eq!(preview.operation, "move");

    let entry = |id: &str| preview.entries.iter().find(|e| e.id == id).unwrap();
    assert!(entry(&eligible.id).eligible);
    assert!(!entry(&link.id).eligible);
    assert!(!entry(&text.id).eligible);
    assert!(!entry(&missing.id).eligible);
    assert!(!entry(&managed.id).eligible);

    // 复制模式目标：托管副本可作为导出副本投递。
    let copy_target = preview_target(&db, &root, "copy", "copy-target");
    let preview_copy = group_delivery::preview(&db, &root, &g.id, &copy_target.id).unwrap();
    assert_eq!(preview_copy.eligible, 2, "引用文件 + 托管副本都可复制");
    assert_eq!(preview_copy.managed_move_blocked, 0);

    // 目标不存在：预览/执行都拒绝。
    assert!(group_delivery::preview(&db, &root, &g.id, "不存在目标").is_err());
    assert!(group_delivery::deliver(&db, &root, &g.id, "不存在目标", None).is_err());
    // 分区不存在：拒绝。
    assert!(group_delivery::preview(&db, &root, "不存在分区", &copy_target.id).is_err());
}

#[test]
fn delivery_preview_flags_over_batch_limit_without_truncating() {
    let tmp = TempRoot::new();
    let db = Db::open_in_memory().unwrap();
    let root = tmp.shelf();
    let g = group_create(&db, "大批量分区").unwrap();
    for i in 0..=MAX_DELIVER_BATCH {
        add_text(&db, &format!("条目 {i}"), "manual", Some(&g.id)).unwrap();
    }
    let target = preview_target(&db, &root, "copy", "bulk");
    let preview = group_delivery::preview(&db, &root, &g.id, &target.id).unwrap();
    assert_eq!(preview.total, MAX_DELIVER_BATCH as i64 + 1);
    assert!(preview.over_batch_limit);
    // 超限整批拒绝执行。
    assert!(group_delivery::deliver(&db, &root, &g.id, &target.id, None).is_err());
}

// ── 分区投递：执行 ──────────────────────────────────────────

#[test]
fn delivery_copy_keeps_source_and_record_in_group() {
    let tmp = TempRoot::new();
    let db = Db::open_in_memory().unwrap();
    let root = tmp.shelf();
    let g = group_create(&db, "复制分区").unwrap();
    let src = write_source(&tmp.0, "copy-me.txt", b"copy-bytes");
    let item = add_reference(&db, &root, &src.to_string_lossy(), "picker", Some(&g.id)).unwrap();

    let target = preview_target(&db, &root, "copy", "copy-out");
    let report = group_delivery::deliver(&db, &root, &g.id, &target.id, None).unwrap();
    assert_eq!(report.success, 1);
    assert_eq!(report.failed, 0);

    // 源文件保留；暂存记录仍在原分区，id 不变。
    assert!(src.exists());
    let kept = get_item(&db, &item.id).unwrap();
    assert_eq!(kept.group_id.as_deref(), Some(g.id.as_str()));
    assert_eq!(kept.id, item.id);

    let out_dir = PathBuf::from(&target.path);
    let copied = out_dir.join("copy-me.txt");
    assert!(copied.exists());
    assert_eq!(std::fs::read(&copied).unwrap(), b"copy-bytes");
    // 成功投递后记录最近使用。
    let refreshed = drop_targets::get(&db, &target.id).unwrap();
    assert!(!refreshed.last_used_at.is_empty());
}

#[test]
fn delivery_move_updates_path_but_keeps_id_and_group() {
    let tmp = TempRoot::new();
    let db = Db::open_in_memory().unwrap();
    let root = tmp.shelf();
    let g = group_create(&db, "移动分区").unwrap();
    let src = write_source(&tmp.0, "move-me.txt", b"move-bytes");
    let item = add_reference(&db, &root, &src.to_string_lossy(), "picker", Some(&g.id)).unwrap();

    let target = preview_target(&db, &root, "move", "move-out");
    let report = group_delivery::deliver(&db, &root, &g.id, &target.id, None).unwrap();
    assert_eq!(report.success, 1);

    // 源文件已移走；记录 id 与分区归属不变，原路径改写为新位置。
    assert!(!src.exists());
    let moved = get_item(&db, &item.id).unwrap();
    assert_eq!(moved.id, item.id);
    assert_eq!(moved.group_id.as_deref(), Some(g.id.as_str()));
    let out_dir = PathBuf::from(&target.path);
    let placed = out_dir.join("move-me.txt");
    assert!(placed.exists());
    assert_eq!(moved.original_path.as_deref(), Some(placed.to_string_lossy().as_ref()));
}

#[test]
fn deliver_rejects_ids_belonging_to_other_group() {
    let tmp = TempRoot::new();
    let db = Db::open_in_memory().unwrap();
    let root = tmp.shelf();
    let g = group_create(&db, "甲分区").unwrap();
    let other = group_create(&db, "乙分区").unwrap();
    let src = write_source(&tmp.0, "other.txt", b"x");
    let foreign = add_reference(&db, &root, &src.to_string_lossy(), "picker", Some(&other.id)).unwrap();
    let target = preview_target(&db, &root, "copy", "foreign-check");

    assert!(
        group_delivery::deliver(&db, &root, &g.id, &target.id, Some(vec![foreign.id.clone()]))
            .is_err()
    );
}

#[test]
fn deliver_report_marks_unsupported_missing_managed_move_as_skipped_in_order() {
    let tmp = TempRoot::new();
    let db = Db::open_in_memory().unwrap();
    let root = tmp.shelf();
    let g = group_create(&db, "混合分区").unwrap();

    // 可投递：引用文件。
    let src = write_source(&tmp.0, "eligible.pdf", b"hello");
    let eligible = add_reference(&db, &root, &src.to_string_lossy(), "picker", Some(&g.id)).unwrap();
    // 不支持：链接 / 文本。
    let link = add_link(&db, "https://example.com", Some(&g.id)).unwrap();
    let text = add_text(&db, "片段", "manual", Some(&g.id)).unwrap();
    // 失效引用。
    let missing_src = write_source(&tmp.0, "gone.txt", b"gone");
    let missing = add_reference(&db, &root, &missing_src.to_string_lossy(), "picker", Some(&g.id)).unwrap();
    std::fs::remove_file(&missing_src).unwrap();
    // 移动模式目标下的托管副本：移动不兼容。
    let managed = add_managed(&db, &root, &src.to_string_lossy(), "picker", Some(&g.id)).unwrap();

    // 移动模式：托管副本被标记 blocked；链接 / 文本 / 失效项一并 skipped。
    let target = preview_target(&db, &root, "move", "mixed-out");
    let preview = group_delivery::preview(&db, &root, &g.id, &target.id).unwrap();
    assert_eq!(preview.total, 5);
    assert_eq!(preview.eligible, 1);

    let report = group_delivery::deliver(&db, &root, &g.id, &target.id, None).unwrap();
    assert_eq!(report.success, 1);
    assert_eq!(report.skipped, 4);
    assert_eq!(report.failed, 0);
    assert_eq!(report.entries.len(), 5, "每个所选条目都要有逐项结果");

    // 顺序与预览清单（= 分区条目顺序）一致，前端重试按 id 对齐。
    let preview_order: Vec<&str> = preview.entries.iter().map(|e| e.id.as_str()).collect();
    let report_order: Vec<&str> = report.entries.iter().map(|e| e.id.as_str()).collect();
    assert_eq!(report_order, preview_order);

    let entry = |id: &str| report.entries.iter().find(|e| e.id == id).unwrap();
    assert_eq!(entry(&eligible.id).status, "ok");
    for skipped in [&link.id, &text.id, &missing.id, &managed.id] {
        let e = entry(skipped);
        assert_eq!(e.status, "skipped");
        assert!(e.reason.as_deref().is_some_and(|r| !r.is_empty()), "skipped 必须带原因");
        assert!(e.source.is_none() && e.target.is_none());
    }
}

#[test]
fn deliver_with_only_eligible_entry_keeps_single_ok_entry() {
    let tmp = TempRoot::new();
    let db = Db::open_in_memory().unwrap();
    let root = tmp.shelf();
    let g = group_create(&db, "纯可投递分区").unwrap();
    let src = write_source(&tmp.0, "only.txt", b"only-bytes");
    let item = add_reference(&db, &root, &src.to_string_lossy(), "picker", Some(&g.id)).unwrap();

    let target = preview_target(&db, &root, "copy", "only-out");
    let report = group_delivery::deliver(&db, &root, &g.id, &target.id, None).unwrap();
    assert_eq!(report.success, 1);
    assert_eq!(report.skipped, 0);
    assert_eq!(report.failed, 0);
    assert_eq!(report.entries.len(), 1);
    assert_eq!(report.entries[0].id, item.id);
    assert_eq!(report.entries[0].status, "ok");
}

#[test]
fn retry_subset_does_not_execute_skipped_entries() {
    let tmp = TempRoot::new();
    let db = Db::open_in_memory().unwrap();
    let root = tmp.shelf();
    let g = group_create(&db, "重试分区").unwrap();

    let ok_src = write_source(&tmp.0, "ok.txt", b"ok-bytes");
    let ok_item = add_reference(&db, &root, &ok_src.to_string_lossy(), "picker", Some(&g.id)).unwrap();
    // 失效引用：执行时归 skipped，不会进入落架链路。
    let dead_src = write_source(&tmp.0, "dead.txt", b"dead-bytes");
    let dead_item = add_reference(&db, &root, &dead_src.to_string_lossy(), "picker", Some(&g.id)).unwrap();
    std::fs::remove_file(&dead_src).unwrap();

    let target = preview_target(&db, &root, "copy", "retry-out");
    let first = group_delivery::deliver(&db, &root, &g.id, &target.id, None).unwrap();
    assert_eq!(first.success, 1);
    assert_eq!(first.skipped, 1);
    assert_eq!(first.failed, 0);
    let dead_entry = first.entries.iter().find(|e| e.id == dead_item.id).unwrap();
    assert_eq!(dead_entry.status, "skipped");
    assert!(dead_entry.reason.as_deref().is_some_and(|r| !r.is_empty()));

    let out_dir = PathBuf::from(&target.path);
    let first_ok_copy = out_dir.join("ok.txt");
    assert!(first_ok_copy.exists());

    // 只拿 skipped 项做子集：没有 eligible 条目，整批拒绝，绝不把 skipped 项再次投递。
    let retry = group_delivery::deliver(
        &db,
        &root,
        &g.id,
        &target.id,
        Some(vec![dead_item.id.clone()]),
    );
    assert!(retry.is_err(), "纯 skipped 子集没有可投递内容，必须拒绝");
    let ok_entries = first.entries.iter().filter(|e| e.id == ok_item.id).count();
    assert_eq!(ok_entries, 1, "首次结果保留成功项明细");
    // 首次成功副本仍在目标内，未被重试流程触碰。
    assert!(first_ok_copy.exists());
}
