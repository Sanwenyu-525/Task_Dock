//! 剪贴板持久化测试分片 2/8。

use super::*;

/// 分组连带删除：只清理真正被删条目的缓存，共享条目保留。
#[test]
fn deleting_a_group_clears_only_its_deleted_previews() {
    let tmp = TempRoot::new();
    let db = Db::open(&tmp.0.join("app.db")).unwrap();
    let root = tmp.0.join("clipboard");
    let mut s = settings();
    // 关闭自动分组：本用例要验证的是「手动分组之间共享条目」，自动分组会再引用一次 a/b。
    s.clipboard_auto_group = false;
    let a = record_capture(&db, &root, &solid_image([200, 10, 10, 255], 20, 20), &s)
        .unwrap()
        .item
        .id;
    let b = record_capture(&db, &root, &solid_image([10, 200, 10, 255], 24, 24), &s)
        .unwrap()
        .item
        .id;
    for id in [&a, &b] {
        preview_data_url(&db, &root, id, false)
            .unwrap()
            .expect("预览");
    }
    let cache_a = root
        .join("thumbs")
        .join(format!("{a}-preview-{PREVIEW_MAX_EDGE}.png"));
    let cache_b = root
        .join("thumbs")
        .join(format!("{b}-preview-{PREVIEW_MAX_EDGE}.png"));
    assert!(cache_a.exists() && cache_b.exists());

    // b 仍被另一个分组引用：分组连带删除不得删除共享条目及其缓存。
    let g1 = create_manual_group(&db, "组A", &[a.clone(), b.clone()]).unwrap();
    create_manual_group(&db, "组B", &[b.clone()]).unwrap();
    let report = delete_group(&db, &root, &g1.id, true).unwrap();
    assert_eq!(report.deleted, 1, "只删除不再被其他分组引用的条目");
    assert_eq!(report.retained_shared, 1);
    assert!(!cache_a.exists(), "被删条目的预览缓存必须清理");
    assert!(cache_b.exists(), "共享条目的缓存不得被错误删除");
}
/// 清空历史：图片、缩略图、预览缓存与 transient 明文缓存都必须处理。
#[test]
fn clear_history_removes_images_thumbs_previews_and_transient() {
    let tmp = TempRoot::new();
    let db = Db::open(&tmp.0.join("app.db")).unwrap();
    let root = tmp.0.join("clipboard");
    let s = settings();
    let out = record_capture(&db, &root, &solid_image([9, 9, 9, 255], 32, 18), &s).unwrap();
    let id = out.item.id.clone();
    preview_data_url(&db, &root, &id, false)
        .unwrap()
        .expect("预览");
    // 模拟 OCR/另存留下的明文派生文件。
    let transient = root.join("transient");
    std::fs::create_dir_all(&transient).unwrap();
    std::fs::write(transient.join(format!("{id}-image.png")), b"plain").unwrap();

    let report = clear_history(&db, &root).unwrap();
    assert_eq!(report.items, 1);
    assert_eq!(report.failed_files, 0, "正常路径不得有未能清理的缓存");
    assert!(!root.join("images").join(format!("{id}.png")).exists());
    assert!(!root.join("thumbs").join(format!("{id}.png")).exists());
    assert!(!root
        .join("thumbs")
        .join(format!("{id}-preview-{PREVIEW_MAX_EDGE}.png"))
        .exists());
    assert!(!transient.join(format!("{id}-image.png")).exists());
}
/// 孤儿扫描必须保留「条目仍存在」的 640 预览缓存，不能每次清理都删光有效缓存。
#[test]
fn orphan_scan_keeps_preview_cache_of_live_items() {
    let tmp = TempRoot::new();
    let db = Db::open(&tmp.0.join("app.db")).unwrap();
    let root = tmp.0.join("clipboard");
    let s = settings();
    let out = record_capture(&db, &root, &solid_image([3, 3, 3, 255], 24, 16), &s).unwrap();
    let id = out.item.id.clone();
    let cache = root
        .join("thumbs")
        .join(format!("{id}-preview-{PREVIEW_MAX_EDGE}.png"));
    preview_data_url(&db, &root, &id, false)
        .unwrap()
        .expect("预览");
    assert!(cache.exists(), "前置：预览缓存应已写入");

    cleanup_orphan_files(&db, &root).unwrap();
    assert!(cache.exists(), "条目仍在时孤儿扫描不得删除有效预览缓存");

    // 条目被删后，即使预览文件以孤儿形态残留，扫描也必须清掉。
    delete_items(&db, &root, &[id.clone()]).unwrap();
    std::fs::write(&cache, b"stale-preview").unwrap();
    cleanup_orphan_files(&db, &root).unwrap();
    assert!(!cache.exists(), "条目删除后孤儿扫描应清理残留预览缓存");
}
#[test]
fn red_green_text_blue_group_survives_restart_with_exact_pixels() {
    let tmp = TempRoot::new();
    let db_path = tmp.0.join("app.db");
    let root = tmp.0.join("clipboard");
    let mut s = settings();
    s.clipboard_group_window_secs = 45;
    let mut mid_text = text_payload("中间文本 C");
    // 「截图 A→文字说明→截图 B」：说明文字与截图来自同一应用会话时必须保留顺序
    mid_text.source_app = "snippingtool.exe".into();
    let payloads = [
        solid_image([220, 40, 40, 255], 37, 23),
        solid_image([40, 180, 80, 255], 53, 31),
        mid_text,
        solid_image([40, 80, 220, 255], 61, 17),
    ];

    let (group_id, ids) = {
        let db = Db::open(&db_path).unwrap();
        let mut group_id: Option<String> = None;
        let mut ids = Vec::new();
        for p in &payloads {
            let out = record_capture(&db, &root, p, &s).unwrap();
            assert!(out.created, "四种内容互不相同，必须各建一条");
            if p.kind == "image" {
                group_id = group_id.or(out.group_id);
            }
            ids.push(out.item.id);
        }
        (group_id.expect("首张图片应建组"), ids)
    };

    // 模拟重启：关闭数据库后重新打开，顺序/分组/像素/哈希必须全部持久化。
    let db = Db::open(&db_path).unwrap();
    let g = get_group(&db, &group_id).unwrap();
    assert_eq!(g.items.len(), 4);
    assert_eq!(
        g.items.iter().map(|i| i.kind.as_str()).collect::<Vec<_>>(),
        vec!["image", "image", "text", "image"],
        "A/B/C/D 的实际复制顺序不得被分组打乱"
    );
    assert_eq!(g.image_count, 3);
    assert_eq!(
        g.items.iter().map(|i| i.id.as_str()).collect::<Vec<_>>(),
        ids.iter().map(|s| s.as_str()).collect::<Vec<_>>()
    );

    let expected = [
        ([220u8, 40, 40, 255], 37u32, 23u32),
        ([40, 180, 80, 255], 53, 31),
        ([0, 0, 0, 0], 0, 0),
        ([40, 80, 220, 255], 61, 17),
    ];
    for (idx, (color, w, h)) in expected.iter().enumerate() {
        let item = &g.items[idx];
        if item.kind == "text" {
            assert_eq!(item.text, "中间文本 C");
            continue;
        }
        let png = image_png(&db, &root, &item.id).expect("原图必须落盘");
        let (rgba, pw, ph) = image::decode_png_rgba(&png).unwrap();
        assert_eq!((pw, ph), (*w, *h), "第 {} 张图片尺寸不符", idx + 1);
        assert_eq!(item.image_width, Some(*w));
        assert_eq!(item.image_height, Some(*h));
        assert_eq!(&rgba[0..4], color.as_slice());
        assert_eq!(&rgba[rgba.len() - 4..], color.as_slice());
        assert!(
            rgba.chunks_exact(4).all(|px| px == color.as_slice()),
            "纯色图片的所有像素必须保持原色（含 Alpha）"
        );
        let (hash, byte_size): (String, i64) = db
            .with_conn(|conn| {
                Ok(conn.query_row(
                    "SELECT content_hash, byte_size FROM clipboard_items WHERE id = ?1",
                    params![item.id],
                    |r| Ok((r.get(0)?, r.get(1)?)),
                )?)
            })
            .unwrap();
        assert_eq!(hash, engine::hash_of(&normalize(&payloads[idx])));
        assert_eq!(
            byte_size,
            png.len() as i64,
            "记录的文件大小必须是真实 PNG 字节数"
        );
    }
}
#[test]
fn records_text_and_dedupes_without_new_row() {
    let db = Db::open_in_memory().unwrap();
    let root = TempRoot::new();
    let a = record_capture(&db, &root.0, &text_payload("你好"), &settings()).unwrap();
    assert!(a.created);
    assert_eq!(a.item.kind, "text");
    assert_eq!(a.item.preview, "你好");
    let b = record_capture(&db, &root.0, &text_payload("你好"), &settings()).unwrap();
    assert!(!b.created);
    assert_eq!(b.item.copy_count, 2);
    let items = list_items(&db, &ClipboardFilter::default()).unwrap();
    assert_eq!(items.len(), 1);
}
#[test]
fn filters_by_source_recent_window_and_usage_sort() {
    let db = Db::open_in_memory().unwrap();
    let root = TempRoot::new();
    let s = settings();
    let old = record_capture(&db, &root.0, &text_payload("旧但常用"), &s).unwrap();
    let chrome = record_capture(&db, &root.0, &url_payload("https://example.com/a"), &s).unwrap();
    db.with_conn(|c| {
        c.execute(
            "UPDATE clipboard_items SET last_seen_at = ?1 WHERE id = ?2",
            params!["2020-01-01T00:00:00Z", old.item.id],
        )?;
        c.execute(
            "UPDATE clipboard_items SET last_seen_at = ?1 WHERE id = ?2",
            params![crate::agents::now_iso(), chrome.item.id],
        )?;
        Ok(())
    })
    .unwrap();
    bump_copy(&db, &old.item.id).unwrap();
    bump_copy(&db, &old.item.id).unwrap();

    let source_filter = ClipboardFilter {
        source_app: Some("chrome.exe".into()),
        ..Default::default()
    };
    let hits = list_items(&db, &source_filter).unwrap();
    assert_eq!(hits.len(), 1);
    assert_eq!(hits[0].id, chrome.item.id);
    assert_eq!(count_items(&db, &source_filter).unwrap(), 1);

    let recent = ClipboardFilter {
        recent_days: Some(7),
        ..Default::default()
    };
    let hits = list_items(&db, &recent).unwrap();
    assert_eq!(hits.len(), 1, "2020 年的旧条目必须被时间窗口排除");
    assert_eq!(hits[0].id, chrome.item.id);

    let most_used = ClipboardFilter {
        sort: Some("most_used".into()),
        ..Default::default()
    };
    let hits = list_items(&db, &most_used).unwrap();
    assert_eq!(hits[0].id, old.item.id, "使用次数排序应把旧但常用条目放前");
    assert_eq!(hits[1].id, chrome.item.id);
}
#[test]
fn source_options_merge_case_and_filter_matches_nocase() {
    let db = Db::open_in_memory().unwrap();
    let root = TempRoot::new();
    let s = settings();
    let mut upper = text_payload("大小写来源");
    upper.source_app = "NOTEPAD.EXE".into();
    let item = record_capture(&db, &root.0, &upper, &s).unwrap();

    let filter = ClipboardFilter {
        source_app: Some("notepad.exe".into()),
        ..Default::default()
    };
    let hits = list_items(&db, &filter).unwrap();
    assert_eq!(hits.len(), 1);
    assert_eq!(hits[0].id, item.item.id);

    let sources = list_source_apps(&db, 8).unwrap();
    assert_eq!(sources.len(), 1, "大小写不同的同一进程只保留一个来源项");
    assert_eq!(sources[0].count, 1);
    assert_eq!(sources[0].app.to_lowercase(), "notepad.exe");
}
#[test]
fn screenshot_group_name_uses_source_then_text_and_protects_manual_rename() {
    let db = Db::open_in_memory().unwrap();
    let root = TempRoot::new();
    let mut s = settings();
    s.clipboard_group_window_secs = 45;

    // 来源标题不可靠 → 时间兜底命名
    let mut img = solid_image([200, 100, 40, 255], 30, 20);
    img.source_title = String::new();
    let first = record_capture(&db, &root.0, &img, &s).unwrap();
    assert!(first.group_id.is_none(), "首条截图只成为候选");
    // 标题、来源标题与摘要都不可靠时，候选没有可用主题。
    db.with_conn(|c| {
        c.execute(
            "UPDATE clipboard_items SET title = '', preview = '' WHERE id = ?1",
            params![first.item.id],
        )?;
        Ok(())
    })
    .unwrap();
    let second = record_capture(&db, &root.0, &image_payload(2), &s).unwrap();
    let gid = second.group_id.expect("同来源的第二张截图应建组");
    let g = get_group(&db, &gid).unwrap();
    assert!(
        g.name.starts_with("截图 · "),
        "不得再使用「截图组 N」: {}",
        g.name
    );
    assert!(!g.name.contains("截图组"), "{}", g.name);

    // 关联文本主题优先于时间兜底
    let mut note = text_payload("版本评审记录\n第二行");
    note.source_app = "snippingtool.exe".into();
    record_capture(&db, &root.0, &note, &s).unwrap();
    let g = get_group(&db, &gid).unwrap();
    assert_eq!(g.name, "截图 · 版本评审记录");

    // 用户手动改名后，后续自动命名绝不覆盖
    rename_group(&db, &gid, "我的评审截图").unwrap();
    let mut later = text_payload("补充说明");
    later.source_app = "snippingtool.exe".into();
    record_capture(&db, &root.0, &later, &s).unwrap();
    assert_eq!(get_group(&db, &gid).unwrap().name, "我的评审截图");
}
#[test]
fn copy_bump_counts_usage_without_reordering_history() {
    let db = Db::open_in_memory().unwrap();
    let root = TempRoot::new();
    let s = settings();
    let old = record_capture(&db, &root.0, &text_payload("旧内容"), &s).unwrap();
    let newest = record_capture(&db, &root.0, &text_payload("新内容"), &s).unwrap();
    // 固定时间，避免断言依赖两次 record_capture 的纳秒差
    db.with_conn(|c| {
        c.execute(
            "UPDATE clipboard_items SET last_seen_at = ?1 WHERE id = ?2",
            params!["2026-01-01T00:00:00Z", old.item.id],
        )?;
        c.execute(
            "UPDATE clipboard_items SET last_seen_at = ?1 WHERE id = ?2",
            params!["2026-01-02T00:00:00Z", newest.item.id],
        )?;
        Ok(())
    })
    .unwrap();

    bump_copy(&db, &old.item.id).unwrap();
    let items = list_items(&db, &ClipboardFilter::default()).unwrap();
    assert_eq!(items[0].id, newest.item.id, "复制旧条目不得改变排序");
    assert_eq!(items[1].id, old.item.id);
    assert_eq!(
        items[1].copy_count,
        old.item.copy_count + 1,
        "使用次数仍要累加"
    );
    assert_eq!(
        items[1].last_seen_at, "2026-01-01T00:00:00Z",
        "复制是使用操作，不得把 last_seen_at 当作新的采集时间"
    );
}
