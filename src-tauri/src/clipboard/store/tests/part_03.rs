//! 剪贴板持久化测试分片 3/8。

use super::*;

/// 清空历史：没有任何收藏/置顶时行为与旧语义一致——全部条目、分组与关联删除。
#[test]
fn clear_history_without_flags_matches_legacy_full_clear() {
    let db = Db::open_in_memory().unwrap();
    let root = TempRoot::new();
    let mut s = settings();
    s.clipboard_auto_group = false;
    let settings_before = Settings::load_clipboard(&db).settings;

    // 外部原始文件：清空历史绝不能删除它（不在剪贴板缓存目录内）
    let external =
        std::env::temp_dir().join(format!("td-clip-external-{}.txt", uuid::Uuid::new_v4()));
    std::fs::write(&external, b"original").unwrap();
    let mut file_payload = text_payload("");
    file_payload.kind = "files".into();
    file_payload.file_paths = vec![external.to_string_lossy().into_owned()];

    let text = record_capture(&db, &root.0, &text_payload("普通文本"), &s).unwrap();
    let image = record_capture(&db, &root.0, &image_payload(9), &s).unwrap();
    record_capture(&db, &root.0, &file_payload, &s).unwrap();
    let group = create_manual_group(
        &db,
        "测试分组",
        &[text.item.id.clone(), image.item.id.clone()],
    )
    .unwrap();

    task(&db, "t1");
    link_task(&db, "t1", "item", &text.item.id).unwrap();
    link_task(&db, "t1", "group", &group.id).unwrap();
    db.with_conn(|c| {
        c.execute(
            "INSERT INTO workspace_snapshots
             (id, name, note, source, item_count, created_at, updated_at)
             VALUES ('w1', '现场', '', 'manual', 0, 'now', 'now')",
            [],
        )?;
        Ok(())
    })
    .unwrap();
    link_snapshot(&db, "w1", "item", &text.item.id).unwrap();

    let rel_image = asset_rel(&db, &image.item.id, "image").unwrap().unwrap();
    let abs_image = asset_abs(&root.0, &rel_image).unwrap();
    let rel_thumb = asset_rel(&db, &image.item.id, "thumb").unwrap().unwrap();
    let abs_thumb = asset_abs(&root.0, &rel_thumb).unwrap();
    assert!(abs_image.exists() && abs_thumb.exists());

    let report = clear_history(&db, &root.0).unwrap();
    assert_eq!(report.items, 3, "全部条目都要删除，而不是只删当前页");
    assert_eq!(report.groups, 1);
    assert_eq!(report.items_retained, 0, "没有收藏/置顶时保留数必须为 0");
    assert!(report.freed_bytes > 0);
    assert_eq!(report.failed_files, 0);

    assert_eq!(count_items(&db, &ClipboardFilter::default()).unwrap(), 0);
    let stats_now = stats(&db, &s).unwrap();
    assert_eq!(stats_now.items, 0);
    assert_eq!(stats_now.groups, 0);
    assert!(!abs_image.exists(), "失去引用的原图缓存必须清理");
    assert!(!abs_thumb.exists(), "失去引用的缩略图缓存必须清理");
    assert!(external.exists(), "外部原始文件绝不能被删除");
    assert!(
        task_links(&db, "t1").unwrap().is_empty(),
        "只解除剪贴板关联"
    );
    assert!(snapshot_links(&db, "w1").unwrap().is_empty());
    let tasks: i64 = db
        .with_conn(|c| Ok(c.query_row("SELECT COUNT(*) FROM tasks", [], |r| r.get(0))?))
        .unwrap();
    assert_eq!(tasks, 1, "任务本身不得被删除");
    let snapshots: i64 = db
        .with_conn(|c| {
            Ok(c.query_row("SELECT COUNT(*) FROM workspace_snapshots", [], |r| r.get(0))?)
        })
        .unwrap();
    assert_eq!(snapshots, 1, "工作现场本身不得被删除");
    assert_eq!(
        Settings::load_clipboard(&db).settings.clipboard_auto_group,
        settings_before.clipboard_auto_group,
        "应用设置不属于剪贴板历史，必须保留"
    );
    let _ = std::fs::remove_file(&external);
}

/// 清空历史：收藏/置顶条目豁免——条目、资产、预览缓存、任务/现场关联与所在分组保留；
/// 普通条目连同其链接删除，清空后变空的分组一并删除（与单条删除的空分组语义一致）。
#[test]
fn clear_history_keeps_favorite_and_pinned_items_links_and_assets() {
    let db = Db::open_in_memory().unwrap();
    let root = TempRoot::new();
    let mut s = settings();
    s.clipboard_auto_group = false;

    // 外部原始文件：普通文件条目会被删除，但它指向的原始文件绝不能删
    let external =
        std::env::temp_dir().join(format!("td-clip-external-{}.txt", uuid::Uuid::new_v4()));
    std::fs::write(&external, b"original").unwrap();
    let mut file_payload = text_payload("");
    file_payload.kind = "files".into();
    file_payload.file_paths = vec![external.to_string_lossy().into_owned()];

    let text = record_capture(&db, &root.0, &text_payload("收藏内容"), &s).unwrap();
    toggle_item_flag(&db, &text.item.id, "favorite").unwrap();
    let image = record_capture(&db, &root.0, &image_payload(9), &s).unwrap();
    toggle_item_flag(&db, &image.item.id, "pinned").unwrap();
    let url = record_capture(&db, &root.0, &url_payload("https://example.com/a"), &s).unwrap();
    let file = record_capture(&db, &root.0, &file_payload, &s).unwrap();

    // 混合分组：含收藏条目 → 清空后保留，但普通条目的组内链接随删除移除
    let mixed = create_manual_group(
        &db,
        "混合分组",
        &[text.item.id.clone(), url.item.id.clone()],
    )
    .unwrap();
    // 全普通分组：清空后变空 → 连同分组级关联一起删除
    let plain = create_manual_group(&db, "普通分组", &[file.item.id.clone()]).unwrap();

    task(&db, "t1");
    link_task(&db, "t1", "item", &text.item.id).unwrap();
    link_task(&db, "t1", "group", &mixed.id).unwrap();
    link_task(&db, "t1", "group", &plain.id).unwrap();
    db.with_conn(|c| {
        c.execute(
            "INSERT INTO workspace_snapshots
             (id, name, note, source, item_count, created_at, updated_at)
             VALUES ('w1', '现场', '', 'manual', 0, 'now', 'now')",
            [],
        )?;
        Ok(())
    })
    .unwrap();
    link_snapshot(&db, "w1", "item", &text.item.id).unwrap();

    // 置顶图片的资产与 640 预览缓存：清空后必须原样保留
    let rel_image = asset_rel(&db, &image.item.id, "image").unwrap().unwrap();
    let abs_image = asset_abs(&root.0, &rel_image).unwrap();
    let rel_thumb = asset_rel(&db, &image.item.id, "thumb").unwrap().unwrap();
    let abs_thumb = asset_abs(&root.0, &rel_thumb).unwrap();
    let preview_cache = root
        .0
        .join("thumbs")
        .join(format!("{}-preview-{PREVIEW_MAX_EDGE}.png", image.item.id));
    preview_data_url(&db, &root.0, &image.item.id, false)
        .unwrap()
        .expect("预览缓存");
    assert!(abs_image.exists() && abs_thumb.exists() && preview_cache.exists());

    let report = clear_history(&db, &root.0).unwrap();
    assert_eq!(report.items, 2, "只删除普通条目（url + files）");
    assert_eq!(report.items_retained, 2, "收藏 + 置顶各保留一条");
    assert_eq!(report.groups, 1, "只有变空的普通分组被删除");
    assert_eq!(report.failed_files, 0);

    let left = list_items(&db, &ClipboardFilter::default()).unwrap();
    assert_eq!(left.len(), 2);
    assert!(left.iter().any(|i| i.id == text.item.id), "收藏条目保留");
    assert!(left.iter().any(|i| i.id == image.item.id), "置顶条目保留");

    // 分组：混合分组保留且只剩保留条目；全普通分组删除
    let groups = list_groups(&db, &ClipboardFilter::default()).unwrap();
    assert_eq!(groups.len(), 1, "变空的普通分组必须删除");
    let kept = get_group(&db, &mixed.id).unwrap();
    assert_eq!(
        kept.items.iter().map(|i| i.id.as_str()).collect::<Vec<_>>(),
        vec![text.item.id.as_str()],
        "被删条目的组内链接移除，保留条目的链接不动"
    );

    // 保留条目的资产与派生预览缓存绝不能被误删
    assert!(abs_image.exists(), "保留条目的原图缓存不得删除");
    assert!(abs_thumb.exists(), "保留条目的缩略图缓存不得删除");
    assert!(preview_cache.exists(), "保留条目的 640 预览缓存不得删除");
    assert!(external.exists(), "外部原始文件绝不能被删除");

    // 链接：保留条目/保留分组的关联不动，被删条目与被删分组的关联解除
    let links = task_links(&db, "t1").unwrap();
    assert!(
        links
            .iter()
            .any(|l| l.target_type == "item" && l.target_id == text.item.id),
        "保留条目的任务关联保留"
    );
    assert!(
        links
            .iter()
            .any(|l| l.target_type == "group" && l.target_id == mixed.id),
        "保留分组的任务关联保留"
    );
    assert!(
        links
            .iter()
            .all(|l| l.target_id != file.item.id && l.target_id != plain.id),
        "被删条目与被删分组的关联解除"
    );
    let snaps = snapshot_links(&db, "w1").unwrap();
    assert!(
        snaps.iter().any(|l| l.target_id == text.item.id),
        "现场关联保留"
    );

    // stats 的受保护计数与清空后状态一致
    let stats_now = stats(&db, &s).unwrap();
    assert_eq!(stats_now.items, 2);
    assert_eq!(stats_now.groups, 1);
    assert_eq!(
        stats_now.protected_items, 2,
        "protected_items 是收藏/置顶并集"
    );
    let _ = std::fs::remove_file(&external);
}
#[test]
fn clear_history_is_idempotent_on_empty_store() {
    let db = Db::open_in_memory().unwrap();
    let root = TempRoot::new();
    let first = clear_history(&db, &root.0).unwrap();
    assert_eq!(first.items, 0);
    assert_eq!(first.groups, 0);
    assert_eq!(first.items_retained, 0);
    let second = clear_history(&db, &root.0).unwrap();
    assert_eq!(second.items, 0);
    assert_eq!(second.groups, 0);
    assert_eq!(second.items_retained, 0);
    // 从未创建过 images/thumbs 目录属正常情况，不得计为失败
    assert_eq!(first.failed_files, 0);
    assert_eq!(second.failed_files, 0);
}
#[test]
fn purge_orphan_files_reports_directory_io_error_and_keeps_cleaning_others() {
    let db = Db::open_in_memory().unwrap();
    let root = TempRoot::new();
    // images 被普通文件占用：read_dir 返回真实 IO 错误（非 NotFound），
    // 不能被静默跳过，否则调用方会误以为缓存已全部清理。
    std::fs::write(root.0.join("images"), b"not a directory").unwrap();
    std::fs::create_dir_all(root.0.join("thumbs")).unwrap();
    let orphan = root.0.join("thumbs").join("orphan.png");
    std::fs::write(&orphan, b"cache").unwrap();

    let purge = purge_orphan_files(&db, &root.0).unwrap();
    assert!(
        purge.failed >= 1,
        "目录读取失败必须计入 failed，实际 failed={}",
        purge.failed
    );
    assert_eq!(purge.removed, 1, "其它可读目录仍要正常清理");
    assert!(!orphan.exists());

    // 失败可重试：修好目录后再次清理，不再报告目录级失败。
    std::fs::remove_file(root.0.join("images")).unwrap();
    std::fs::create_dir_all(root.0.join("images")).unwrap();
    let again = purge_orphan_files(&db, &root.0).unwrap();
    assert_eq!(again.failed, 0);
}
#[test]
fn purge_orphan_files_keeps_referenced_assets() {
    let db = Db::open_in_memory().unwrap();
    let root = TempRoot::new();
    let s = settings();
    let image = record_capture(&db, &root.0, &image_payload(3), &s).unwrap();
    let rel = asset_rel(&db, &image.item.id, "image").unwrap().unwrap();
    let abs = asset_abs(&root.0, &rel).unwrap();
    assert!(abs.exists());

    let purge = purge_orphan_files(&db, &root.0).unwrap();
    assert_eq!(purge.removed, 0);
    assert_eq!(purge.failed, 0);
    assert!(abs.exists(), "仍被数据库引用的缓存文件绝不能被当成孤儿删除");
}
#[test]
fn interleaved_text_keeps_screenshot_group_order() {
    let db = Db::open_in_memory().unwrap();
    let root = TempRoot::new();
    let mut s = settings();
    s.clipboard_group_window_secs = 45;
    let first = record_capture(&db, &root.0, &image_payload(1), &s).unwrap();
    assert!(first.group_id.is_none(), "首张截图只成为候选");
    let mut note1 = text_payload("第一段说明");
    note1.source_app = "snippingtool.exe".into();
    let gid = record_capture(&db, &root.0, &note1, &s)
        .unwrap()
        .group_id
        .expect("第二项应与候选一起建组");
    record_capture(&db, &root.0, &image_payload(2), &s).unwrap();
    let mut note2 = text_payload("第二段说明");
    note2.source_app = "snippingtool.exe".into();
    record_capture(&db, &root.0, &note2, &s).unwrap();
    let g = get_group(&db, &gid).unwrap();
    assert_eq!(g.items.len(), 4);
    let kinds: Vec<&str> = g.items.iter().map(|i| i.kind.as_str()).collect();
    assert_eq!(
        kinds,
        vec!["image", "text", "image", "text"],
        "必须保留实际顺序"
    );
    assert_eq!(g.image_count, 2);
    assert_eq!(g.mode, "auto");
    assert_eq!(g.status, "collecting");
}
#[test]
fn cross_source_text_stays_in_group_but_foreign_image_starts_new_session() {
    let db = Db::open_in_memory().unwrap();
    let root = TempRoot::new();
    let mut s = settings();
    s.clipboard_group_window_secs = 45;
    let first = record_capture(&db, &root.0, &image_payload(1), &s).unwrap();
    assert!(first.group_id.is_none(), "首张截图只成为候选");

    // 「截图 A → 文字 → 截图 B」：文字来自其他应用也必须留在截图流里，
    // 不能用来源应用把用户真实顺序拆散。
    let mut note = text_payload("来自其他应用的说明文字");
    note.source_app = "chrome.exe".into();
    let out = record_capture(&db, &root.0, &note, &s).unwrap();
    let gid = out.group_id.clone().expect("第二项应与候选一起建组");
    assert!(out.created);
    assert_eq!(
        out.group_id.as_deref(),
        Some(gid.as_str()),
        "跨来源文本必须并入当前截图组，保持实际顺序"
    );

    let mut unknown_src = text_payload("来源未知的说明");
    unknown_src.source_app = String::new();
    let out2 = record_capture(&db, &root.0, &unknown_src, &s).unwrap();
    assert_eq!(out2.group_id.as_deref(), Some(gid.as_str()));

    // 同来源的下一条截图继续追加
    let c = record_capture(&db, &root.0, &image_payload(2), &s).unwrap();
    assert_eq!(c.group_id.as_deref(), Some(gid.as_str()));
    let g = get_group(&db, &gid).unwrap();
    assert_eq!(g.items.len(), 4);
    assert_eq!(
        g.items.iter().map(|i| i.kind.as_str()).collect::<Vec<_>>(),
        vec!["image", "text", "text", "image"]
    );
    assert_eq!(g.image_count, 2);

    // 另一张图片且来源明确不同 → 先成为候选，不进入当前截图组
    let mut foreign = image_payload(3);
    foreign.source_app = "chrome.exe".into();
    let d = record_capture(&db, &root.0, &foreign, &s).unwrap();
    assert!(
        d.group_id.is_none(),
        "异来源图片先成为候选，不得混入当前截图组"
    );
    let old = get_group(&db, &gid).unwrap();
    assert_eq!(old.items.len(), 4, "旧截图组的顺序与内容不得被改变");
    assert!(
        old.items.iter().all(|i| i.id != d.item.id),
        "异来源图片不得进入旧组"
    );
    // 旧会话结束后，同来源的下一条图片与候选一起成组。
    close_group(&db, &gid).unwrap();
    let mut foreign2 = image_payload(4);
    foreign2.source_app = "chrome.exe".into();
    let e = record_capture(&db, &root.0, &foreign2, &s).unwrap();
    let new_gid = e.group_id.expect("同来源的第二张图片应与候选成组");
    assert_ne!(new_gid, gid, "不同来源的图片不得混入同一截图组");
    let old = get_group(&db, &gid).unwrap();
    assert_eq!(old.status, "closed", "旧截图会话必须结束");
    let new = get_group(&db, &new_gid).unwrap();
    assert_eq!(new.items.len(), 2);
}
#[test]
fn auto_title_lifecycle_and_search() {
    let db = Db::open_in_memory().unwrap();
    let root = TempRoot::new();
    let s = settings();
    let a = record_capture(&db, &root.0, &text_payload("第一条说明文字"), &s).unwrap();
    assert_eq!(a.item.title_source, "auto");
    assert!(!a.item.title.is_empty(), "文本采集时应生成自动标题");

    // 手动标题：非空 → manual
    let renamed = rename_item(&db, &a.item.id, "  我的手动标题  ").unwrap();
    assert_eq!(renamed.title, "我的手动标题");
    assert_eq!(renamed.title_source, "manual");

    // 去重路径不覆盖手动标题（同内容再次采集只累加计数）
    let again = record_capture(&db, &root.0, &text_payload("第一条说明文字"), &s).unwrap();
    assert!(!again.created);
    assert_eq!(again.item.title, "我的手动标题");
    assert_eq!(again.item.title_source, "manual");

    // 标题可被搜索命中（内容中不含该关键词）
    let f = ClipboardFilter {
        search: Some("独特关键词XYZ".into()),
        ..Default::default()
    };
    assert!(list_items(&db, &f).unwrap().is_empty());
    rename_item(&db, &a.item.id, "独特关键词XYZ").unwrap();
    let hits = list_items(&db, &f).unwrap();
    assert_eq!(hits.len(), 1);
    assert_eq!(hits[0].id, a.item.id);

    // 清空（纯空白）→ 恢复自动标题
    let regen = rename_item(&db, &a.item.id, "   ").unwrap();
    assert_eq!(regen.title_source, "auto");
    assert!(!regen.title.is_empty());
    assert_ne!(regen.title, "独特关键词XYZ");

    // 不存在的条目返回 NotFound
    let err = rename_item(&db, "no-such-id", "标题").unwrap_err();
    assert!(matches!(err, AppError::NotFound(_)));
}
#[test]
fn consecutive_text_link_and_file_copies_collect_by_type() {
    let db = Db::open_in_memory().unwrap();
    let root = TempRoot::new();
    let mut s = settings();
    s.clipboard_group_window_secs = 45;

    // 连续文本：第二条才成立正式组，组内按实际顺序保留两段。
    let t1 = record_capture(&db, &root.0, &text_payload("第一段文本"), &s).unwrap();
    assert!(t1.group_id.is_none());
    let t2 = record_capture(&db, &root.0, &text_payload("第二段文本"), &s).unwrap();
    let text_group = t2.group_id.expect("连续文本应成组");
    let g = get_group(&db, &text_group).unwrap();
    assert_eq!(g.mode, "auto");
    assert_eq!(g.status, "collecting");
    assert_eq!(g.kind_counts.text, 2, "两段文本计入文本数量");
    assert_eq!(g.kind_counts.image, 0);
    close_group(&db, &text_group).unwrap();

    // 连续链接：同来源的相邻链接成组。
    let u1 = record_capture(&db, &root.0, &url_payload("https://example.com/one"), &s).unwrap();
    assert!(u1.group_id.is_none());
    let u2 = record_capture(&db, &root.0, &url_payload("https://example.com/two"), &s).unwrap();
    let link_group = u2.group_id.expect("连续链接应成组");
    let g = get_group(&db, &link_group).unwrap();
    assert_eq!(g.kind_counts.url, 2);
    assert_eq!(g.kind_counts.text, 0, "链接不重复计入文本");
    close_group(&db, &link_group).unwrap();

    // 连续文件：每次复制一个文件条目，相邻条目成文件组。
    let f1 = record_capture(&db, &root.0, &files_payload(&["C:\\tmp\\报告.docx"]), &s).unwrap();
    assert!(f1.group_id.is_none());
    let f2 = record_capture(&db, &root.0, &files_payload(&["C:\\tmp\\预算.xlsx"]), &s).unwrap();
    let file_group = f2.group_id.expect("连续文件应成组");
    let g = get_group(&db, &file_group).unwrap();
    assert_eq!(g.kind_counts.files, 2);
    assert_eq!(g.kind_counts.image, 0);
}
#[test]
fn single_multi_file_copy_only_becomes_candidate() {
    let db = Db::open_in_memory().unwrap();
    let root = TempRoot::new();
    let s = settings();
    let out = record_capture(
        &db,
        &root.0,
        &files_payload(&["C:\\tmp\\a.png", "C:\\tmp\\b.txt"]),
        &s,
    )
    .unwrap();
    assert!(out.group_id.is_none(), "一次复制多个文件仍是一条文件条目");
    assert!(list_groups(&db, &ClipboardFilter::default())
        .unwrap()
        .is_empty());
    let cand = db
        .with_conn(|c| read_candidate(c))
        .unwrap()
        .expect("单条文件复制应保留候选，等待下一次连续复制");
    assert_eq!(cand.item_id, out.item.id);
    assert_eq!(cand.family, "file");
}
#[test]
fn unknown_source_text_copies_stay_ungrouped() {
    let db = Db::open_in_memory().unwrap();
    let root = TempRoot::new();
    let s = settings();
    let a = record_capture(
        &db,
        &root.0,
        &from_unknown_source(text_payload("来源未知一")),
        &s,
    )
    .unwrap();
    let b = record_capture(
        &db,
        &root.0,
        &from_unknown_source(text_payload("来源未知二")),
        &s,
    )
    .unwrap();
    assert!(a.group_id.is_none());
    assert!(b.group_id.is_none(), "来源未知时保守处理，不按时间猜测");
    assert!(list_groups(&db, &ClipboardFilter::default())
        .unwrap()
        .is_empty());
    let cand = db.with_conn(|c| read_candidate(c)).unwrap().unwrap();
    assert_eq!(cand.item_id, b.item.id, "后一条覆盖候选");
    assert!(!cand.source_known);
}
#[test]
fn manual_grouping_clears_candidate_promotion() {
    let db = Db::open_in_memory().unwrap();
    let root = TempRoot::new();
    let s = settings();
    let a = record_capture(&db, &root.0, &text_payload("候选内容"), &s).unwrap();
    assert!(a.group_id.is_none());
    let manual =
        create_manual_group(&db, "手动整理", std::slice::from_ref(&a.item.id)).unwrap();
    assert_eq!(manual.mode, "manual");

    let b = record_capture(&db, &root.0, &text_payload("后续内容"), &s).unwrap();
    assert!(b.group_id.is_none(), "候选已被手动归类，不能再被自动组拉入");
    assert_eq!(
        list_groups(&db, &ClipboardFilter::default()).unwrap().len(),
        1,
        "只保留手动分组"
    );
    let cand = db.with_conn(|c| read_candidate(c)).unwrap().unwrap();
    assert_eq!(cand.item_id, b.item.id);
}
#[test]
fn manual_close_starts_a_new_collection_session() {
    let db = Db::open_in_memory().unwrap();
    let root = TempRoot::new();
    let s = settings();
    let a = record_capture(&db, &root.0, &text_payload("会话一"), &s).unwrap();
    assert!(a.group_id.is_none());
    let b = record_capture(&db, &root.0, &text_payload("会话二"), &s).unwrap();
    let g1 = b.group_id.expect("连续文本应成组");
    let closed = close_group(&db, &g1).unwrap();
    assert_eq!(closed.status, "closed");

    let c = record_capture(&db, &root.0, &text_payload("会话三"), &s).unwrap();
    assert!(c.group_id.is_none(), "手动结束后第一条只成为候选");
    let d = record_capture(&db, &root.0, &text_payload("会话四"), &s).unwrap();
    let g2 = d.group_id.expect("下一段连续文本应开新组");
    assert_ne!(g1, g2);
    assert_eq!(get_group(&db, &g1).unwrap().items.len(), 2);
}
