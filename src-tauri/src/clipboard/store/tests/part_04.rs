//! 剪贴板持久化测试分片 4/8。

use super::*;

#[test]
fn other_app_collection_is_not_blocked_by_open_session() {
    let db = Db::open_in_memory().unwrap();
    let root = TempRoot::new();
    let mut s = settings();
    s.clipboard_group_window_secs = 45;

    // A 应用连续文本组成会话。
    let a1 = record_capture(&db, &root.0, &text_payload("A 一"), &s).unwrap();
    assert!(a1.group_id.is_none());
    let a2 = record_capture(&db, &root.0, &text_payload("A 二"), &s).unwrap();
    let ga = a2.group_id.expect("A 应用连续文本应成组");

    // B 应用插入复制：第一条成为候选，第二条应与候选成组，而不是被 A 的会话挡住。
    let b1 = record_capture(&db, &root.0, &url_payload("https://example.com/b1"), &s).unwrap();
    assert!(b1.group_id.is_none());
    let b2 = record_capture(&db, &root.0, &url_payload("https://example.com/b2"), &s).unwrap();
    let gb = b2.group_id.expect("B 应用连续链接应独立成组");
    assert_ne!(ga, gb);
    let g = get_group(&db, &gb).unwrap();
    assert_eq!(g.kind_counts.url, 2);
    assert_eq!(
        get_group(&db, &ga).unwrap().status,
        "closed",
        "A 的会话因另一应用开始新收集而结束，但内容保留"
    );
    assert_eq!(get_group(&db, &ga).unwrap().items.len(), 2);
}
#[test]
fn auto_group_stops_at_item_limit_and_restarts() {
    let db = Db::open_in_memory().unwrap();
    let root = TempRoot::new();
    let s = settings();
    let first = record_capture(&db, &root.0, &text_payload("上限 1"), &s).unwrap();
    assert!(first.group_id.is_none());
    let mut gid = None;
    for i in 2..=MAX_AUTO_GROUP_ITEMS {
        let out =
            record_capture(&db, &root.0, &text_payload(&format!("上限 {}", i)), &s).unwrap();
        gid = gid.or(out.group_id);
    }
    let gid = gid.expect("应形成文本组");
    let g = get_group(&db, &gid).unwrap();
    assert_eq!(g.items.len(), MAX_AUTO_GROUP_ITEMS, "组内数量有上限");
    assert_eq!(g.status, "collecting", "达到上限的最后一条仍属于当前会话");

    let overflow = record_capture(&db, &root.0, &text_payload("上限 溢出"), &s).unwrap();
    assert!(overflow.group_id.is_none(), "超限条目只成为新候选");
    assert_eq!(
        get_group(&db, &gid).unwrap().status,
        "closed",
        "下一条到来时结束已满的会话"
    );
    assert_eq!(
        get_group(&db, &gid).unwrap().items.len(),
        MAX_AUTO_GROUP_ITEMS,
        "已满会话内容保留"
    );
    let next = record_capture(&db, &root.0, &text_payload("上限 新组"), &s).unwrap();
    let g2 = next.group_id.expect("超限后的连续内容应可成新组");
    assert_ne!(g2, gid);
}
#[test]
fn duplicate_capture_keeps_candidate_and_creates_no_group() {
    let db = Db::open_in_memory().unwrap();
    let root = TempRoot::new();
    let s = settings();
    let a = record_capture(&db, &root.0, &text_payload("相同内容"), &s).unwrap();
    assert!(a.group_id.is_none());
    let dup = record_capture(&db, &root.0, &text_payload("相同内容"), &s).unwrap();
    assert!(!dup.created, "相同内容遵守现有去重");
    assert!(dup.group_id.is_none());
    assert_eq!(
        list_items(&db, &ClipboardFilter::default()).unwrap().len(),
        1
    );
    assert!(list_groups(&db, &ClipboardFilter::default())
        .unwrap()
        .is_empty());
    let cand = db.with_conn(|c| read_candidate(c)).unwrap().unwrap();
    assert_eq!(cand.item_id, a.item.id, "去重不覆盖候选");
}
#[test]
fn candidate_from_previous_boot_is_not_reused() {
    let db = Db::open_in_memory().unwrap();
    let root = TempRoot::new();
    let s = settings();
    let a = record_capture(&db, &root.0, &text_payload("重启前候选"), &s).unwrap();
    assert!(a.group_id.is_none());
    // 模拟上一次进程留下的候选：启动标识与当前进程不同。
    db.with_conn(|c| {
        let mut row = read_candidate(c)?.unwrap();
        row.boot = "previous-process".into();
        c.execute(
            "UPDATE application_settings SET value = ?1 WHERE key = ?2",
            params![serde_json::to_string(&row)?, CANDIDATE_KEY],
        )?;
        Ok(())
    })
    .unwrap();

    let b = record_capture(&db, &root.0, &text_payload("重启后内容"), &s).unwrap();
    assert!(b.group_id.is_none(), "跨重启的旧候选不得续用");
    assert!(list_groups(&db, &ClipboardFilter::default())
        .unwrap()
        .is_empty());
    let cand = db.with_conn(|c| read_candidate(c)).unwrap().unwrap();
    assert_eq!(cand.item_id, b.item.id);
}
#[test]
fn auto_title_covers_image_and_files_kinds() {
    let db = Db::open_in_memory().unwrap();
    let root = TempRoot::new();
    let mut s = settings();
    s.clipboard_auto_group = false;
    let img = record_capture(&db, &root.0, &image_payload(5), &s).unwrap();
    assert_eq!(img.item.title, "截图 40×30");
    assert_eq!(img.item.title_source, "auto");

    let mut files = text_payload("");
    files.kind = "files".into();
    files.file_paths = vec!["C:\\tmp\\设计稿.png".into(), "C:\\tmp\\说明.txt".into()];
    let f = record_capture(&db, &root.0, &files, &s).unwrap();
    assert!(f.item.title.starts_with("设计稿"), "文件标题应含首个文件名");
    assert!(f.item.title.contains("2 个文件"));
}
#[test]
fn separate_sessions_create_new_group_after_window() {
    let db = Db::open_in_memory().unwrap();
    let root = TempRoot::new();
    let mut s = settings();
    s.clipboard_group_window_secs = 5;
    let a = record_capture(&db, &root.0, &image_payload(1), &s).unwrap();
    assert!(a.group_id.is_none(), "首张截图只成为候选");
    let b = record_capture(&db, &root.0, &image_payload(9), &s).unwrap();
    let g1 = b.group_id.expect("同来源的第二张截图应建组");
    db.with_conn(|c| {
        c.execute(
            "UPDATE clipboard_items SET created_at = ?1 WHERE id = ?2",
            params![(Utc::now() - Duration::seconds(10)).to_rfc3339(), b.item.id],
        )?;
        Ok(())
    })
    .unwrap();
    let c = record_capture(&db, &root.0, &image_payload(2), &s).unwrap();
    assert!(c.group_id.is_none(), "超窗口的截图只成为候选");
    let first = get_group(&db, &g1).unwrap();
    assert_eq!(first.status, "closed", "过期后旧组自动结束");
    let d = record_capture(&db, &root.0, &image_payload(3), &s).unwrap();
    let g2 = d.group_id.expect("同来源的第二张截图应建新组");
    assert_ne!(g1, g2);
}
#[test]
fn reorder_remove_and_split_persist() {
    let db = Db::open_in_memory().unwrap();
    let root = TempRoot::new();
    let mut s = settings();
    s.clipboard_auto_group = false;
    let a = record_capture(&db, &root.0, &text_payload("A"), &s).unwrap();
    let b = record_capture(&db, &root.0, &text_payload("B"), &s).unwrap();
    let c = record_capture(&db, &root.0, &text_payload("C"), &s).unwrap();
    let ids = vec![a.item.id.clone(), b.item.id.clone(), c.item.id.clone()];
    let g = create_manual_group(&db, "资料", &ids).unwrap();
    let g = move_group_item(&db, &g.id, &c.item.id, 0).unwrap();
    let order: Vec<&str> = g.items.iter().map(|i| i.text.as_str()).collect();
    assert_eq!(order, vec!["C", "A", "B"]);

    let split = split_group(&db, &g.id, std::slice::from_ref(&a.item.id), "拆分").unwrap();
    assert_eq!(split.items.len(), 1);
    let left = get_group(&db, &g.id).unwrap();
    assert_eq!(left.items.len(), 2);

    let left = remove_group_item(&db, &g.id, &b.item.id).unwrap();
    assert_eq!(left.items.len(), 1);
    assert!(get_item(&db, &b.item.id).is_ok(), "移出分组不删除内容");
}
#[test]
fn backend_round2_paste_selection_keeps_missing_ids_and_reports_skipped() {
    let db = Db::open_in_memory().unwrap();
    let root = TempRoot::new();
    let a = record_capture(&db, &root.0, &text_payload("paste selection"), &settings()).unwrap();
    let requested = vec![a.item.id.clone(), "missing".into(), a.item.id.clone()];
    let selected = prepare_paste_selection(&db, &requested).unwrap();
    assert_eq!(selected, vec![a.item.id, "missing".into()]);
    let job_id = create_paste_job(&db, "", "test", "test", &selected).unwrap();
    seed_paste_items(&db, &job_id, &selected, 0).unwrap();
    record_paste_item_state(&db, &job_id, "missing", "skipped", Some("已删除")).unwrap();
    let job = get_paste_job(&db, &job_id).unwrap();
    assert_eq!(job.total, 2);
    assert_eq!(job.skipped, 1);
    assert!(prepare_paste_selection(&db, &["gone".into()]).is_err());
    assert!(prepare_paste_selection(&db, &[]).is_err());
    assert!(prepare_paste_selection(&db, &vec!["x".into(); 1001]).is_err());
}
#[test]
fn backend_continuation_deletion_cleans_snapshot_links() {
    let db = Db::open_in_memory().unwrap();
    let root = TempRoot::new();
    let mut s = settings();
    s.clipboard_auto_group = false;
    let a = record_capture(&db, &root.0, &text_payload("linked"), &s).unwrap();
    let group = create_manual_group(&db, "fixture", &[a.item.id.clone()]).unwrap();
    continuation_snapshot(&db);
    link_snapshot(&db, "continuation", "item", &a.item.id).unwrap();
    link_snapshot(&db, "continuation", "group", &group.id).unwrap();
    delete_items(&db, &root.0, &[a.item.id.clone()]).unwrap();
    assert!(snapshot_links(&db, "continuation").unwrap().is_empty());
}
#[test]
fn backend_continuation_group_delete_retains_snapshot_material() {
    let db = Db::open_in_memory().unwrap();
    let root = TempRoot::new();
    let mut s = settings();
    s.clipboard_auto_group = false;
    let a = record_capture(&db, &root.0, &text_payload("linked"), &s).unwrap();
    let group = create_manual_group(&db, "fixture", &[a.item.id.clone()]).unwrap();
    continuation_snapshot(&db);
    link_snapshot(&db, "continuation", "item", &a.item.id).unwrap();
    link_snapshot(&db, "continuation", "group", &group.id).unwrap();
    let report = delete_group(&db, &root.0, &group.id, true).unwrap();
    assert_eq!(report.deleted, 0);
    assert_eq!(report.retained_shared, 1);
    assert!(get_item(&db, &a.item.id).is_ok());
    let links = snapshot_links(&db, "continuation").unwrap();
    assert_eq!(links.len(), 1);
    assert_eq!(links[0].target_type, "item");
}
#[test]
fn backend_continuation_split_cleans_removed_group_snapshot_link() {
    let db = Db::open_in_memory().unwrap();
    let root = TempRoot::new();
    let mut s = settings();
    s.clipboard_auto_group = false;
    let a = record_capture(&db, &root.0, &text_payload("split"), &s).unwrap();
    let ids = [a.item.id.clone()];
    let group = create_manual_group(&db, "fixture", &ids).unwrap();
    continuation_snapshot(&db);
    link_snapshot(&db, "continuation", "group", &group.id).unwrap();
    let split = split_group(&db, &group.id, &ids, "new").unwrap();
    assert_eq!(split.items.len(), 1);
    assert!(snapshot_links(&db, "continuation").unwrap().is_empty());
}
#[test]
fn group_deletion_is_reference_safe() {
    let db = Db::open_in_memory().unwrap();
    let root = TempRoot::new();
    let mut s = settings();
    s.clipboard_auto_group = false;
    let a = record_capture(&db, &root.0, &text_payload("共享内容"), &s).unwrap();
    let b = record_capture(&db, &root.0, &text_payload("独占内容"), &s).unwrap();
    let g1 = create_manual_group(&db, "组一", &[a.item.id.clone(), b.item.id.clone()]).unwrap();
    let g2 = create_manual_group(&db, "组二", std::slice::from_ref(&a.item.id)).unwrap();

    let report = delete_group(&db, &root.0, &g1.id, true).unwrap();
    assert_eq!(report.deleted, 1, "只删除不再被引用的独占条目");
    assert_eq!(report.retained_shared, 1);
    assert_eq!(report.groups_deleted, 1);
    assert!(
        get_item(&db, &a.item.id).is_ok(),
        "仍被组二引用的条目必须保留"
    );
    assert!(get_item(&db, &b.item.id).is_err());
    assert!(get_group(&db, &g2.id).is_ok());

    // 删除分组（不删内容）后条目仍在
    let report = delete_group(&db, &root.0, &g2.id, false).unwrap();
    assert_eq!(report.groups_deleted, 1, "分组本身被删除");
    assert_eq!(report.deleted, 0, "保留条目时不删除内容");
    assert!(get_item(&db, &a.item.id).is_ok());

    // 分组不存在：命令成功但 groups_deleted 为 0，前端不能当成删除成功
    let missing = delete_group(&db, &root.0, "no-such-group", false).unwrap();
    assert_eq!(missing.groups_deleted, 0);
}
#[test]
fn task_link_cascades_on_task_delete_but_content_survives() {
    let db = Db::open_in_memory().unwrap();
    let root = TempRoot::new();
    let s = settings();
    let a = record_capture(&db, &root.0, &text_payload("会议纪要"), &s).unwrap();
    task(&db, "t1");
    let link = link_task(&db, "t1", "item", &a.item.id).unwrap();
    assert_eq!(task_links(&db, "t1").unwrap().len(), 1);
    db.with_conn(|c| {
        c.execute("DELETE FROM tasks WHERE id = 't1'", [])?;
        Ok(())
    })
    .unwrap();
    assert!(task_links(&db, "t1").unwrap().is_empty());
    assert!(
        get_item(&db, &a.item.id).is_ok(),
        "任务删除不得删除剪贴板内容"
    );
    let _ = link;
}
#[test]
fn oversized_capture_without_rgba_still_gets_exact_thumb() {
    // 超预算条目为了守住内存只带 png 入队；缩略图必须由 png 重新解码，
    // 既不能缺文件，也不能用与尺寸不符的残缺像素生成。
    let db = Db::open_in_memory().unwrap();
    let root = TempRoot::new();
    let mut s = settings();
    s.clipboard_auto_group = false;

    let reference = |color: u8| -> Vec<u8> {
        let mut c = image_payload(color);
        let img = c.image.take().unwrap();
        let (rgba, w, h) = image::decode_png_rgba(&img.png).unwrap();
        let (thumb, tw, th) = image::thumbnail(&rgba, w, h);
        image::encode_png(&thumb, tw, th).unwrap()
    };

    let mut no_rgba = image_payload(77);
    no_rgba.image.as_mut().unwrap().rgba = Vec::new();
    let a = record_capture(&db, &root.0, &no_rgba, &s).unwrap();
    assert!(a.created, "去掉像素不影响入库");
    assert!(a.item.has_image && a.item.has_thumb);

    let mut short_rgba = image_payload(88);
    short_rgba.image.as_mut().unwrap().rgba.truncate(4);
    let b = record_capture(&db, &root.0, &short_rgba, &s).unwrap();
    assert!(b.created && b.item.has_thumb);

    let read_thumb = |id: &str| -> Vec<u8> {
        let rel = asset_rel(&db, id, "thumb").unwrap().unwrap();
        std::fs::read(asset_abs(&root.0, &rel).unwrap()).unwrap()
    };
    assert_eq!(
        read_thumb(&a.item.id),
        reference(77),
        "无像素条目必须由 png 重新解码生成同一份缩略图"
    );
    assert_eq!(
        read_thumb(&b.item.id),
        reference(88),
        "像素长度不足时不得用残缺数据生成缩略图"
    );
}
#[test]
fn image_assets_land_on_disk_and_cleanup_removes_files() {
    let db = Db::open_in_memory().unwrap();
    let root = TempRoot::new();
    let mut s = settings();
    s.clipboard_group_window_secs = 45;
    let a = record_capture(&db, &root.0, &image_payload(7), &s).unwrap();
    assert!(a.item.has_image && a.item.has_thumb);
    let rel = asset_rel(&db, &a.item.id, "image").unwrap().unwrap();
    let abs = asset_abs(&root.0, &rel).unwrap();
    assert!(abs.exists());
    assert!(thumb_data_url(&db, &root.0, &a.item.id)
        .unwrap()
        .unwrap()
        .starts_with("data:image/png;base64,"));

    delete_items(&db, &root.0, std::slice::from_ref(&a.item.id)).unwrap();
    assert!(!abs.exists(), "引用归零后必须删除图片文件");
    assert!(get_item(&db, &a.item.id).is_err());
}
#[test]
fn retention_and_item_cap_delete_only_unprotected() {
    let db = Db::open_in_memory().unwrap();
    let root = TempRoot::new();
    let mut s = settings();
    s.clipboard_auto_group = false;
    s.clipboard_retention_days = 1;
    s.clipboard_max_items = 20;
    let old = record_capture(&db, &root.0, &text_payload("旧内容"), &s).unwrap();
    let keep = record_capture(&db, &root.0, &text_payload("收藏内容"), &s).unwrap();
    toggle_item_flag(&db, &keep.item.id, "favorite").unwrap();
    db.with_conn(|c| {
        c.execute(
            "UPDATE clipboard_items SET last_seen_at = ?1 WHERE id = ?2",
            params![(Utc::now() - Duration::days(5)).to_rfc3339(), old.item.id],
        )?;
        Ok(())
    })
    .unwrap();
    let report = cleanup(&db, &root.0, &s).unwrap();
    assert_eq!(report.items_deleted, 1);
    assert!(get_item(&db, &old.item.id).is_err());
    assert!(
        get_item(&db, &keep.item.id).is_ok(),
        "收藏内容不受保留期影响"
    );
}
#[test]
fn paste_job_tracks_remaining_and_interruption() {
    let db = Db::open_in_memory().unwrap();
    let root = TempRoot::new();
    let s = settings();
    let a = record_capture(&db, &root.0, &text_payload("一"), &s).unwrap();
    let b = record_capture(&db, &root.0, &text_payload("二"), &s).unwrap();
    let ids = vec![a.item.id.clone(), b.item.id.clone()];
    let job = create_paste_job(&db, "", "记事本", "notepad.exe", &ids).unwrap();
    update_paste_job(
        &db,
        &job,
        1,
        std::slice::from_ref(&b.item.id),
        "已发送 1 项",
    )
    .unwrap();
    let row = get_paste_job(&db, &job).unwrap();
    assert_eq!(row.sent, 1);
    assert_eq!(row.remaining_items, vec![b.item.id.clone()]);
    assert_eq!(interrupt_stale_paste_jobs(&db).unwrap(), 1);
    let row = get_paste_job(&db, &job).unwrap();
    assert_eq!(row.status, "interrupted");
}
