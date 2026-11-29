//! 剪贴板持久化测试分片 6/8。

use super::*;

#[test]
fn image_capture_failure_leaves_no_partial_row() {
    let db = Db::open_in_memory().unwrap();
    let bad_root = std::env::temp_dir().join(format!("td-clip-bad-{}", uuid::Uuid::new_v4()));
    std::fs::write(&bad_root, b"not a directory").unwrap();
    let err = record_capture(&db, &bad_root, &image_payload(7), &settings());
    assert!(err.is_err(), "资产目录不可写时必须返回错误");
    assert_eq!(
        count_items(&db, &ClipboardFilter::default()).unwrap(),
        0,
        "资产写入失败后不能留下半条数据库记录"
    );
    let _ = std::fs::remove_file(&bad_root);
}
#[test]
fn group_page_reports_true_counts_for_one_and_nine_images() {
    let db = Db::open_in_memory().unwrap();
    let root = TempRoot::new();
    let mut s = settings();
    s.clipboard_auto_group = false;

    let one_id = record_capture(&db, &root.0, &image_payload(3), &s)
        .unwrap()
        .item
        .id;
    let one = create_manual_group(&db, "单图", std::slice::from_ref(&one_id)).unwrap();
    let page = get_group_page(&db, &one.id, Some(1), Some(0), true).unwrap();
    assert_eq!(page.items.len(), 1);
    assert_eq!((page.total_count, page.image_count), (1, 1));
    assert!(page.items[0].has_thumb, "封面查询必须带缩略图标记");

    let ids = capture_ids(&db, &root.0, (0..9).map(image_payload), &s);
    let nine = create_manual_group(&db, "九图", &ids).unwrap();
    let page = get_group_page(&db, &nine.id, Some(9), Some(0), true).unwrap();
    assert_eq!(page.items.len(), 9);
    assert_eq!((page.total_count, page.image_count), (9, 9));
    assert_eq!(
        page.items.iter().map(|i| i.id.clone()).collect::<Vec<_>>(),
        ids,
        "组内顺序必须与创建顺序一致"
    );

    // 超过上限按 50 截断，实际生效值必须回传，避免前端误判拿到了全部数据。
    let clamped = get_group_page(&db, &nine.id, Some(999), Some(-3), false).unwrap();
    assert_eq!(clamped.limit, GROUP_PAGE_MAX_LIMIT);
    assert_eq!(clamped.offset, 0, "负 offset 归零");
    assert_eq!(clamped.items.len(), 9);
    assert_eq!(clamped.total_count, 9, "截断不影响真实总数");
}
#[test]
fn group_page_hundred_images_reads_only_requested_page() {
    let db = Db::open_in_memory().unwrap();
    let root = TempRoot::new();
    let mut s = settings();
    s.clipboard_auto_group = false;

    let ids = capture_ids(&db, &root.0, (0..100).map(image_payload), &s);
    let g = create_manual_group(&db, "百图", &ids).unwrap();
    // 兼容性：完整详情接口行为不变，仍返回全部条目（整组复制走这里）。
    let full = get_group(&db, &g.id).unwrap();
    assert_eq!(full.items.len(), 100);
    let full_ids: Vec<String> = full.items.iter().map(|i| i.id.clone()).collect();

    let page = get_group_page(&db, &g.id, Some(9), Some(0), true).unwrap();
    assert_eq!(page.items.len(), 9);
    assert_eq!(
        page.items.iter().map(|i| i.id.clone()).collect::<Vec<_>>(),
        full_ids[..9].to_vec(),
        "Lite 第一页必须与完整查询的前 9 条一致"
    );
    assert_eq!((page.total_count, page.image_count), (100, 100));

    let page2 = get_group_page(&db, &g.id, Some(9), Some(9), true).unwrap();
    assert_eq!(page2.offset, 9);
    assert_eq!(page2.items[0].id, full_ids[9]);

    let full_bytes = serde_json::to_vec(&full.items).unwrap().len();
    let page_bytes = serde_json::to_vec(&page.items).unwrap().len();
    assert!(
        page_bytes * 5 < full_bytes,
        "分页载荷必须显著小于整组（{} vs {}）",
        page_bytes,
        full_bytes
    );
}
#[test]
fn group_page_five_hundred_mixed_items_preserves_order_and_omits_body() {
    let db = Db::open_in_memory().unwrap();
    let root = TempRoot::new();
    let mut s = settings();
    s.clipboard_auto_group = false;

    let mut payloads = Vec::new();
    for i in 0..500 {
        if i % 2 == 0 {
            payloads.push(text_payload(&format!("记录 {i} {}", "x".repeat(8000))));
        } else {
            payloads.push(image_payload((i / 2) as u8));
        }
    }
    let ids = capture_ids(&db, &root.0, payloads, &s);
    let g = create_manual_group(&db, "五百", &ids).unwrap();

    let full = get_group(&db, &g.id).unwrap();
    assert_eq!(full.items.len(), 500);

    // imagesOnly 在 SQL 阶段筛掉文本，按 position 顺序分页。
    let mut collected = Vec::new();
    let mut offset = 0;
    loop {
        let page = get_group_page(&db, &g.id, Some(50), Some(offset), true).unwrap();
        let n = page.items.len();
        assert_eq!((page.total_count, page.image_count), (500, 250));
        collected.extend(page.items.iter().map(|i| i.id.clone()));
        if n == 0 {
            break;
        }
        offset += n as i64;
    }
    let expected: Vec<String> = full
        .items
        .iter()
        .filter(|i| i.kind == "image")
        .map(|i| i.id.clone())
        .collect();
    assert_eq!(collected, expected, "分页拼接必须等于完整图片顺序");

    // 任一页都不携带完整正文/HTML。
    let page = get_group_page(&db, &g.id, Some(50), Some(0), false).unwrap();
    for item in &page.items {
        assert!(item.html.is_empty(), "分页条目不得携带 HTML");
        if item.kind == KIND_IMAGE {
            // 图片没有正文：尺寸描述只留在 preview，不得当成文字正文
            assert!(item.text.is_empty(), "分页图片条目不得携带正文");
            assert!(
                item.preview.starts_with("图片"),
                "图片预览只描述尺寸：{}",
                item.preview
            );
        } else {
            assert_eq!(item.text, item.preview, "分页文本条目 text 只回填 preview");
        }
        assert!(item.preview.chars().count() <= 220);
    }
    let long_text = full
        .items
        .iter()
        .find(|i| i.kind == "text")
        .expect("混合记录应包含文本");
    assert!(long_text.text.len() > 8000, "完整查询仍保留正文");

    let full_bytes = serde_json::to_vec(&full.items).unwrap().len();
    let page_bytes = serde_json::to_vec(&page.items).unwrap().len();
    assert!(
        page_bytes * 4 < full_bytes,
        "500 条混排下分页载荷应显著更小（{} vs {}）",
        page_bytes,
        full_bytes
    );
}
#[test]
fn group_page_keeps_interleaved_order_and_cover_falls_back_after_delete() {
    let db = Db::open_in_memory().unwrap();
    let root = TempRoot::new();
    let mut s = settings();
    s.clipboard_group_window_secs = 45;
    let first = record_capture(&db, &root.0, &image_payload(1), &s).unwrap();
    assert!(first.group_id.is_none(), "首张截图只成为候选");
    let mut note = text_payload("说明");
    note.source_app = "snippingtool.exe".into();
    let gid = record_capture(&db, &root.0, &note, &s)
        .unwrap()
        .group_id
        .expect("第二项应与候选一起建组");
    record_capture(&db, &root.0, &image_payload(2), &s).unwrap();

    let full = get_group(&db, &gid).unwrap();
    let page = get_group_page(&db, &gid, Some(10), Some(0), false).unwrap();
    assert_eq!(
        page.items
            .iter()
            .map(|i| i.kind.as_str())
            .collect::<Vec<_>>(),
        vec!["image", "text", "image"],
        "分页不得打乱图片/文字交错顺序"
    );
    assert_eq!(page.total_count, 3);
    assert_eq!(page.image_count, 2);

    // 封面：只取 1 条图片；封面被删后自动回退到下一张真实存在的图片。
    let cover = get_group_page(&db, &gid, Some(1), Some(0), true).unwrap();
    assert_eq!(cover.items.len(), 1);
    assert_eq!(cover.items[0].id, full.items[0].id);
    delete_items(&db, &root.0, std::slice::from_ref(&cover.items[0].id)).unwrap();
    let cover = get_group_page(&db, &gid, Some(1), Some(0), true).unwrap();
    assert_eq!(cover.items.len(), 1);
    assert_eq!(
        cover.items[0].id, full.items[2].id,
        "封面被删后回退到下一张图"
    );
    assert_eq!((cover.total_count, cover.image_count), (2, 1));
    assert!(get_group(&db, &gid).is_ok(), "组内仍有内容，分组必须保留");

    // 组不存在时必须与「空组」区分：返回 NOT_FOUND 而不是空页。
    assert_eq!(
        get_group_page(&db, "missing-group", Some(1), None, true)
            .unwrap_err()
            .code(),
        "NOT_FOUND"
    );
}
#[test]
fn group_page_not_found_and_read_failure_are_errors() {
    let db = Db::open_in_memory().unwrap();
    let err = get_group_page(&db, "missing-group", Some(10), Some(0), true).unwrap_err();
    assert_eq!(err.code(), "NOT_FOUND");

    // 模拟读取失败（隔离库内删表）：错误必须冒泡，不能返回空页伪装成功。
    let root = TempRoot::new();
    let s = settings();
    let a = record_capture(&db, &root.0, &image_payload(1), &s).unwrap();
    assert!(a.group_id.is_none(), "首张截图只成为候选");
    let b = record_capture(&db, &root.0, &image_payload(2), &s).unwrap();
    let gid = b.group_id.expect("同来源的第二张截图应建组");
    db.with_conn(|c| {
        c.execute("DROP TABLE clipboard_group_items", [])?;
        Ok(())
    })
    .unwrap();
    let failed = get_group_page(&db, &gid, Some(1), Some(0), true);
    assert!(failed.is_err(), "底层读取失败必须返回错误");
}
#[test]
fn group_item_position_counts_only_images_before_target() {
    let db = Db::open_in_memory().unwrap();
    let root = TempRoot::new();
    let mut s = settings();
    s.clipboard_auto_group = false;

    let img1 = record_capture(&db, &root.0, &image_payload(1), &s)
        .unwrap()
        .item
        .id;
    let note = record_capture(&db, &root.0, &text_payload("说明"), &s)
        .unwrap()
        .item
        .id;
    let img2 = record_capture(&db, &root.0, &image_payload(2), &s)
        .unwrap()
        .item
        .id;
    let files = record_capture(&db, &root.0, &files_payload(&["C:\\a.png"]), &s)
        .unwrap()
        .item
        .id;
    let img3 = record_capture(&db, &root.0, &image_payload(3), &s)
        .unwrap()
        .item
        .id;
    let g = create_manual_group(
        &db,
        "混合组",
        &[
            img1.clone(),
            note.clone(),
            img2.clone(),
            files.clone(),
            img3.clone(),
        ],
    )
    .unwrap();
    let page = get_group_page(&db, &g.id, Some(50), Some(0), true).unwrap();
    assert_eq!(page.image_count, 3, "组内图片总数必须只数图片条目");

    // 前面有非图片条目时，index 只数图片条目（img3 之前有 img1/img2 两张图）。
    let pos = get_group_item_position(&db, &g.id, &img3).unwrap();
    assert!(pos.found);
    assert_eq!(pos.index, Some(2));
    assert_eq!(pos.image_count, 3);
    assert_eq!(pos.total_count, 5);
    let pos1 = get_group_item_position(&db, &g.id, &img1).unwrap();
    assert_eq!(pos1.index, Some(0));
    let pos2 = get_group_item_position(&db, &g.id, &img2).unwrap();
    assert_eq!(pos2.index, Some(1));

    // 非图片条目在组内但不是图片：found=false，不报错。
    let note_pos = get_group_item_position(&db, &g.id, &note).unwrap();
    assert!(!note_pos.found);
    assert_eq!(note_pos.index, None);
    assert_eq!((note_pos.image_count, note_pos.total_count), (3, 5));

    // 不在本组内的条目：found=false，不报错。
    let outsider = record_capture(&db, &root.0, &image_payload(4), &s)
        .unwrap()
        .item
        .id;
    let outside = get_group_item_position(&db, &g.id, &outsider).unwrap();
    assert!(!outside.found);
    assert_eq!(outside.index, None);
    assert_eq!((outside.image_count, outside.total_count), (3, 5));
}
#[test]
fn group_item_position_missing_group_is_not_found() {
    let db = Db::open_in_memory().unwrap();
    let err = get_group_item_position(&db, "missing-group", "any-item").unwrap_err();
    assert_eq!(err.code(), "NOT_FOUND");
}
#[test]
fn group_item_position_revision_matches_group_page() {
    let db = Db::open_in_memory().unwrap();
    let root = TempRoot::new();
    let mut s = settings();
    s.clipboard_auto_group = false;

    let a = record_capture(&db, &root.0, &image_payload(1), &s)
        .unwrap()
        .item
        .id;
    let b = record_capture(&db, &root.0, &image_payload(2), &s)
        .unwrap()
        .item
        .id;
    let g = create_manual_group(&db, "版本组", &[a, b.clone()]).unwrap();

    let page = get_group_page(&db, &g.id, Some(9), Some(0), true).unwrap();
    let pos = get_group_item_position(&db, &g.id, &b).unwrap();
    assert!(pos.found);
    assert_eq!(pos.index, Some(1));
    assert_eq!(
        pos.revision, page.revision,
        "定位接口与分页接口的 revision 不得漂移"
    );

    // 组内容变化后两者必须同步变化（前端靠 revision 一致性判断数据是否可信）。
    let c = record_capture(&db, &root.0, &image_payload(3), &s)
        .unwrap()
        .item
        .id;
    add_to_group(&db, &g.id, std::slice::from_ref(&c)).unwrap();
    let page2 = get_group_page(&db, &g.id, Some(9), Some(0), true).unwrap();
    let pos2 = get_group_item_position(&db, &g.id, &b).unwrap();
    assert_ne!(pos2.revision, page.revision);
    assert_eq!(pos2.revision, page2.revision);
    assert_eq!(pos2.index, Some(1), "追加到组尾不影响已有图片的序位");
}
#[test]
fn group_page_switches_groups_and_revision_invalidates() {
    let db = Db::open_in_memory().unwrap();
    let root = TempRoot::new();
    let mut s = settings();
    s.clipboard_auto_group = false;

    let a = record_capture(&db, &root.0, &image_payload(1), &s).unwrap();
    let b = record_capture(&db, &root.0, &image_payload(2), &s).unwrap();
    let g1 = create_manual_group(&db, "组一", std::slice::from_ref(&a.item.id)).unwrap();
    let g2 = create_manual_group(&db, "组二", &[b.item.id.clone(), a.item.id.clone()]).unwrap();

    // 快速切换不同组：响应必须带 groupId，且各页条目互不串组。
    for round in 0..10 {
        let p1 = get_group_page(&db, &g1.id, Some(1), Some(0), false).unwrap();
        assert_eq!(p1.group_id, g1.id);
        assert_eq!(p1.items[0].id, a.item.id);
        let p2 = get_group_page(&db, &g2.id, Some(2), Some(0), false).unwrap();
        assert_eq!(p2.group_id, g2.id);
        assert_eq!(p2.items[0].id, b.item.id);
        assert_eq!(p2.total_count, 2);
        assert!(round < 10);
    }

    // 重复打开同一组：内容未变时 revision 稳定（可复用缓存）。
    let first = get_group_page(&db, &g1.id, Some(1), Some(0), false).unwrap();
    let again = get_group_page(&db, &g1.id, Some(1), Some(0), false).unwrap();
    assert_eq!(first.revision, again.revision);
    assert_eq!(first.items.len(), again.items.len());

    // 组内容变化后 revision 必须变化，且分页拿到新条目。
    add_to_group(&db, &g1.id, std::slice::from_ref(&b.item.id)).unwrap();
    let changed = get_group_page(&db, &g1.id, Some(5), Some(0), false).unwrap();
    assert_ne!(changed.revision, first.revision, "组成员变化后缓存必须失效");
    assert_eq!(changed.total_count, 2);
    assert_eq!(changed.items.len(), 2);

    // 不同 imagesOnly/分页不得复用同一缓存键语义：分页内容确实随参数变化。
    let images = get_group_page(&db, &g1.id, Some(5), Some(0), true).unwrap();
    let all = get_group_page(&db, &g1.id, Some(5), Some(0), false).unwrap();
    assert_eq!(images.items.len(), all.items.len());
    let page2 = get_group_page(&db, &g1.id, Some(1), Some(1), false).unwrap();
    assert_eq!(page2.offset, 1);
    assert_eq!(page2.items[0].id, b.item.id);
}
#[test]
fn group_cover_items_stay_in_position_order_across_groups() {
    let db = Db::open_in_memory().unwrap();
    let root = TempRoot::new();
    let mut s = settings();
    s.clipboard_auto_group = false;

    let a = capture_ids(&db, &root.0, (1..=6).map(image_payload), &s);
    let b = capture_ids(&db, &root.0, (11..=16).map(image_payload), &s);
    let ga = create_manual_group(&db, "组 A", &a).unwrap();
    let gb = create_manual_group(&db, "组 B", &b).unwrap();

    // 多组混合：每组的封面都必须是本组 position 最小的前 3 张。
    for _ in 0..5 {
        let groups = list_groups(&db, &ClipboardFilter::default()).unwrap();
        assert_eq!(cover_ids(&groups, &ga.id), a[..3].to_vec());
        assert_eq!(cover_ids(&groups, &gb.id), b[..3].to_vec());
        for (gid, ids) in [(&ga.id, &a), (&gb.id, &b)] {
            for id in cover_ids(&groups, gid) {
                assert!(ids.contains(&id), "封面不得串到其它分组");
            }
        }
    }
}
