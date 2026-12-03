//! 剪贴板持久化测试分片 1/8。

use super::*;

/// 数据作用域 Phase 2：项目关联只影响浏览范围，绝不删除剪贴板内容。
#[test]
fn project_links_filter_groups_and_cascade() {
    let tmp = TempRoot::new();
    let db = Db::open(&tmp.0.join("app.db")).unwrap();
    let root = tmp.0.join("clipboard");
    let s = settings();
    seed_project(&db, "p-a", "项目A");
    seed_project(&db, "p-b", "项目B");

    let linked = record_capture(&db, &root, &text_payload("关联内容"), &s)
        .unwrap()
        .item;
    let loose = record_capture(&db, &root, &text_payload("未关联内容"), &s)
        .unwrap()
        .item;

    // 同一条目可同时关联 A、B；重复关联幂等且保留首次时间。
    let first = link_project(&db, "p-a", "item", &linked.id).unwrap();
    link_project(&db, "p-b", "item", &linked.id).unwrap();
    let again = link_project(&db, "p-a", "item", &linked.id).unwrap();
    assert_eq!(first.created_at, again.created_at);
    assert_eq!(project_links(&db, "item", &linked.id).unwrap().len(), 2);

    // 项目筛选：A 只看到关联内容，且不会因多项目关联出现重复行。
    let by_a = list_items(
        &db,
        &ClipboardFilter {
            project_id: Some("p-a".into()),
            ..Default::default()
        },
    )
    .unwrap();
    assert_eq!(by_a.len(), 1);
    assert_eq!(by_a[0].id, linked.id);

    // 未关联筛选：只看到 loose，已关联条目被排除。
    let unlinked = list_items(
        &db,
        &ClipboardFilter {
            project_unlinked: true,
            ..Default::default()
        },
    )
    .unwrap();
    assert!(unlinked.iter().any(|i| i.id == loose.id));
    assert!(!unlinked.iter().any(|i| i.id == linked.id));

    // 分组关联让组内条目进入该项目范围（不另存副本）。
    let group = create_manual_group(&db, "项目组合", std::slice::from_ref(&linked.id)).unwrap();
    link_project(&db, "p-b", "group", &group.id).unwrap();
    let groups_b = list_groups(
        &db,
        &ClipboardFilter {
            project_id: Some("p-b".into()),
            ..Default::default()
        },
    )
    .unwrap();
    assert!(groups_b.iter().any(|g| g.id == group.id));

    // 取消关联只删关系，内容仍在。
    unlink_project(&db, "p-b", "item", &linked.id).unwrap();
    assert_eq!(project_links(&db, "item", &linked.id).unwrap().len(), 1);
    assert!(get_item(&db, &linked.id).is_ok(), "取消关联不得删除内容");

    // 删除项目：级联清掉关联行，剪贴板内容与分组都不受影响。
    crate::project_hub::service::delete_project(&db, "p-a").unwrap();
    assert!(project_links(&db, "item", &linked.id).unwrap().is_empty());
    assert!(
        get_item(&db, &linked.id).is_ok(),
        "删除项目不得删除剪贴板内容"
    );
    assert!(get_group(&db, &group.id).is_ok(), "删除项目不得删除分组");
}
#[test]
fn encrypt_history_off_keeps_plaintext_body() {
    let _guard = secure::TEST_LOCK.lock().unwrap_or_else(|e| e.into_inner());
    secure::reset_cache();
    let tmp = TempRoot::new();
    let db = Db::open(&tmp.0.join("app.db")).unwrap();
    let root = tmp.0.join("clipboard");
    let s = settings();
    assert!(!s.clipboard_encrypt_history, "默认必须保持迁移前明文行为");
    let out = record_capture(&db, &root, &text_payload("默认明文正文"), &s).unwrap();
    assert_eq!(raw_item_text(&db, &out.item.id), "默认明文正文");
    assert_eq!(get_item(&db, &out.item.id).unwrap().text, "默认明文正文");
}
#[cfg(windows)]
#[test]
fn encrypt_history_on_writes_ciphertext_and_reads_plaintext() {
    let _guard = secure::TEST_LOCK.lock().unwrap_or_else(|e| e.into_inner());
    secure::reset_cache();
    let tmp = TempRoot::new();
    let db = Db::open(&tmp.0.join("app.db")).unwrap();
    let root = tmp.0.join("clipboard");
    let mut s = settings();
    s.clipboard_encrypt_history = true;
    let sentinel = "TDCLIP-STORE-SENTINEL-7c1d";
    let mut payload = text_payload(sentinel);
    payload.html = format!("<p>{sentinel}</p>");
    let out = record_capture(&db, &root, &payload, &s).unwrap();

    let raw = raw_item_text(&db, &out.item.id);
    assert!(raw.starts_with("tdcl1:"), "落库必须是密文前缀");
    assert!(!raw.contains(sentinel), "库内不得出现明文哨兵");
    // 元数据与正文同批加密：preview/title/source_*/file_paths 不得留下明文。
    for field in [
        "preview",
        "title",
        "source_app",
        "source_title",
        "file_paths",
    ] {
        let raw = raw_item_field(&db, &out.item.id, field);
        assert!(
            raw.starts_with("tdcl1:"),
            "{field} 落库必须加密，实际: {raw}"
        );
        assert!(!raw.contains(sentinel), "{field} 不得出现明文哨兵");
    }
    assert_eq!(out.item.text, sentinel, "返回给上层的条目必须已解密");
    assert_eq!(get_item(&db, &out.item.id).unwrap().html, payload.html);
    let item = get_item(&db, &out.item.id).unwrap();
    assert_eq!(item.preview, out.item.preview, "preview 读取必须解密");
    assert_eq!(item.source_app, out.item.source_app, "来源读取必须解密");
    // 搜索改为“解密后过滤”：preview 已加密也能命中，且不泄露整段密文。
    let page = list_items(
        &db,
        &ClipboardFilter {
            search: Some("TDCLIP-STORE".into()),
            ..Default::default()
        },
    )
    .unwrap();
    assert!(page.iter().any(|i| i.id == out.item.id), "搜索必须仍能命中");
    assert!(page.iter().all(|i| !i.text.starts_with("tdcl1:")));
    assert!(page
        .iter()
        .all(|i| !i.preview.starts_with("tdcl1:") && !i.title.starts_with("tdcl1:")));

    // 来源筛选与来源聚合也必须先解密：不能拿密文做 SQL 等值/分组。
    let by_source = ClipboardFilter {
        source_app: Some(out.item.source_app.clone()),
        ..Default::default()
    };
    let source_hits = list_items(&db, &by_source).unwrap();
    assert!(source_hits.iter().any(|i| i.id == out.item.id));
    assert_eq!(count_items(&db, &by_source).unwrap(), 1);
    let sources = list_source_apps(&db, 8).unwrap();
    assert!(
        sources.iter().all(|s| !s.app.starts_with("tdcl1:")),
        "来源聚合不得返回密文"
    );
    assert!(sources
        .iter()
        .any(|s| s.app == out.item.source_app && s.count == 1));

    // 分组封面 preview 来自成员条目，也必须解密；分组搜索依赖成员解密结果。
    let group = create_manual_group(&db, "加密分组", &[out.item.id.clone()]).unwrap();
    let group = get_group(&db, &group.id).unwrap();
    assert!(
        !group.preview.starts_with("tdcl1:"),
        "分组预览不得是密文: {}",
        group.preview
    );
    let groups = list_groups(
        &db,
        &ClipboardFilter {
            search: Some("TDCLIP-STORE".into()),
            ..Default::default()
        },
    )
    .unwrap();
    assert!(
        groups.iter().any(|g| g.id == group.id),
        "成员条目命中时分组也必须命中"
    );
    // 去重依赖明文哈希：同一内容再次采集仍是同一行。
    let again = record_capture(&db, &root, &payload, &s).unwrap();
    assert!(!again.created);
    assert_eq!(again.item.id, out.item.id);
}
#[cfg(windows)]
#[test]
fn encrypted_history_reads_back_after_restart_with_empty_cache() {
    let _guard = secure::TEST_LOCK.lock().unwrap_or_else(|e| e.into_inner());
    secure::reset_cache();
    let tmp = TempRoot::new();
    let db_path = tmp.0.join("app.db");
    let root = tmp.0.join("clipboard");
    let mut s = settings();
    s.clipboard_encrypt_history = true;
    let id = {
        let db = Db::open(&db_path).unwrap();
        let out = record_capture(&db, &root, &text_payload("重启后仍可读"), &s).unwrap();
        out.item.id
    };
    // 模拟进程重启：清空内存缓存后重新打开库，必须能按信封重新解封装。
    secure::reset_cache();
    let db = Db::open(&db_path).unwrap();
    secure::prime_cache(&db).unwrap();
    assert_eq!(get_item(&db, &id).unwrap().text, "重启后仍可读");
}
#[cfg(windows)]
#[test]
fn encrypted_history_fails_closed_when_envelope_is_gone() {
    let _guard = secure::TEST_LOCK.lock().unwrap_or_else(|e| e.into_inner());
    secure::reset_cache();
    let tmp = TempRoot::new();
    let db = Db::open(&tmp.0.join("app.db")).unwrap();
    let root = tmp.0.join("clipboard");
    let mut s = settings();
    s.clipboard_encrypt_history = true;
    let out = record_capture(&db, &root, &text_payload("密钥丢失场景"), &s).unwrap();
    // 信封被删（用户配置损坏/误删）：不得把密文当正文返回。
    db.with_conn(|conn| {
        conn.execute(
            "DELETE FROM application_settings WHERE key = ?1",
            params![secure::ENVELOPE_SETTING_KEY],
        )?;
        Ok(())
    })
    .unwrap();
    secure::reset_cache();
    let err = get_item(&db, &out.item.id).unwrap_err();
    assert!(matches!(err, AppError::Db(_)), "读取必须整体失败: {err}");
}
#[cfg(windows)]
#[test]
fn encrypt_history_on_encrypts_image_assets_and_reads_them_back() {
    let _guard = secure::TEST_LOCK.lock().unwrap_or_else(|e| e.into_inner());
    secure::reset_cache();
    let tmp = TempRoot::new();
    let db = Db::open(&tmp.0.join("app.db")).unwrap();
    let root = tmp.0.join("clipboard");
    let mut s = settings();
    s.clipboard_encrypt_history = true;
    let out = record_capture(&db, &root, &solid_image([12, 34, 56, 255], 8, 6), &s).unwrap();
    let id = out.item.id.clone();

    // 落盘必须是容器密文，且不再能当 PNG 解码。
    let raw = std::fs::read(root.join("images").join(format!("{id}.png"))).unwrap();
    assert!(secure::is_encrypted_blob(&raw), "原图必须为密文容器");
    assert!(
        crate::clipboard::image::decode_png_rgba(&raw).is_err(),
        "密文不得被当作合法 PNG"
    );
    let raw_thumb = std::fs::read(root.join("thumbs").join(format!("{id}.png"))).unwrap();
    assert!(
        secure::is_encrypted_blob(&raw_thumb),
        "缩略图必须为密文容器"
    );

    // 读取路径透明解密：字节可解码，data URL 可用。
    let png = image_png(&db, &root, &id).expect("原图必须可读");
    assert_eq!(&png[..4], b"\x89PNG");
    let url = image_data_url(&db, &root, &id).unwrap().expect("应能内联");
    assert!(url.starts_with("data:image/png;base64,"));
    assert!(thumb_data_url(&db, &root, &id).unwrap().is_some());

    // 需要文件路径的旧消费方拿到的是 transient 明文副本，可被清理。
    let path = image_abs_path(&db, &root, &id).expect("应能解出明文路径");
    assert!(path.starts_with(root.join("transient")));
    let bytes = std::fs::read(&path).unwrap();
    assert_eq!(&bytes[..4], b"\x89PNG");
    assert!(purge_transient_assets(&root) >= 1);
    assert!(!path.exists(), "启动/清空后不得残留明文副本");
    // 暂存架快照不能把资产容器密文当 PNG：必须走解密后的字节。
    match crate::shelf::snapshot_clipboard_item(&db, &root, &id).unwrap() {
        crate::shelf::ClipboardSnapshot::ImagePng { png } => {
            assert_eq!(&png[..4], b"\x89PNG", "快照必须是可解码 PNG")
        }
        _ => panic!("图片快照类型不符，未返回解密 PNG"),
    }
    // 删除条目时同样清理。
    let _ = image_abs_path(&db, &root, &id);
    delete_items(&db, &root, &[id.clone()]).unwrap();
    assert!(!root
        .join("transient")
        .join(format!("{id}-image.png"))
        .exists());
}
#[test]
fn legacy_plaintext_image_assets_stay_plaintext_and_path_is_original() {
    let _guard = secure::TEST_LOCK.lock().unwrap_or_else(|e| e.into_inner());
    secure::reset_cache();
    let tmp = TempRoot::new();
    let db = Db::open(&tmp.0.join("app.db")).unwrap();
    let root = tmp.0.join("clipboard");
    let s = settings();
    let out = record_capture(&db, &root, &solid_image([7, 8, 9, 255], 5, 4), &s).unwrap();
    let id = out.item.id.clone();
    let abs = root.join("images").join(format!("{id}.png"));
    let raw = std::fs::read(&abs).unwrap();
    assert_eq!(&raw[..4], b"\x89PNG", "默认必须保持迁移前明文 PNG");
    assert_eq!(image_abs_path(&db, &root, &id).unwrap(), abs);
    assert!(image_data_url(&db, &root, &id).unwrap().is_some());
}
#[cfg(windows)]
#[test]
fn preview_cache_is_encrypted_and_reused() {
    let _guard = secure::TEST_LOCK.lock().unwrap_or_else(|e| e.into_inner());
    secure::reset_cache();
    let tmp = TempRoot::new();
    let db = Db::open(&tmp.0.join("app.db")).unwrap();
    let root = tmp.0.join("clipboard");
    let mut s = settings();
    s.clipboard_encrypt_history = true;
    let out = record_capture(&db, &root, &solid_image([90, 120, 150, 255], 40, 30), &s).unwrap();
    let id = out.item.id.clone();

    let first = preview_data_url(&db, &root, &id, true)
        .unwrap()
        .expect("应有预览");
    let cache = root
        .join("thumbs")
        .join(format!("{id}-preview-{PREVIEW_MAX_EDGE}.png"));
    assert!(cache.exists(), "预览缓存应已落盘");
    let stored = std::fs::read(&cache).unwrap();
    assert!(secure::is_encrypted_blob(&stored), "派生缓存必须加密");
    assert_ne!(
        &stored[..4.min(stored.len())],
        b"\x89PNG",
        "加密缓存不能被识别成普通 PNG"
    );
    let second = preview_data_url(&db, &root, &id, true)
        .unwrap()
        .expect("缓存应可读");
    assert_eq!(first, second, "密文缓存解密后必须与首次结果一致");
}
/// 加密开启但密钥不可用：只返回内存预览，绝不写明文缓存。
#[cfg(windows)]
#[test]
fn preview_cache_never_falls_back_to_plaintext_when_encryption_required() {
    let _guard = secure::TEST_LOCK.lock().unwrap_or_else(|e| e.into_inner());
    secure::reset_cache();
    let tmp = TempRoot::new();
    let db = Db::open(&tmp.0.join("app.db")).unwrap();
    let root = tmp.0.join("clipboard");
    // 加密关闭时采集 → 原图为明文，保证无密钥也能读出源图并生成预览。
    let s = settings();
    let out = record_capture(&db, &root, &solid_image([10, 20, 30, 255], 40, 30), &s).unwrap();
    let id = out.item.id.clone();
    let preview = preview_data_url(&db, &root, &id, true).unwrap();
    assert!(preview.is_some(), "必须仍返回内存预览");
    let cache = root
        .join("thumbs")
        .join(format!("{id}-preview-{PREVIEW_MAX_EDGE}.png"));
    assert!(!cache.exists(), "密钥不可用时不得把明文派生缓存写入磁盘");
}
/// 加密开启后，历史遗留的明文预览缓存必须被视为过期并删除。
#[cfg(windows)]
#[test]
fn stale_plaintext_preview_cache_is_dropped_once_encryption_is_required() {
    let _guard = secure::TEST_LOCK.lock().unwrap_or_else(|e| e.into_inner());
    secure::reset_cache();
    let tmp = TempRoot::new();
    let db = Db::open(&tmp.0.join("app.db")).unwrap();
    let root = tmp.0.join("clipboard");
    let s = settings();
    let out = record_capture(&db, &root, &solid_image([40, 60, 80, 255], 36, 24), &s).unwrap();
    let id = out.item.id.clone();
    preview_data_url(&db, &root, &id, false)
        .unwrap()
        .expect("明文缓存应生成");
    let cache = root
        .join("thumbs")
        .join(format!("{id}-preview-{PREVIEW_MAX_EDGE}.png"));
    assert!(cache.exists());
    assert!(!secure::is_encrypted_blob(&std::fs::read(&cache).unwrap()));

    // 升到“加密开启”后访问：旧明文缓存必须消失，不得继续作为有效缓存。
    secure::reset_cache();
    let again = preview_data_url(&db, &root, &id, true).unwrap();
    assert!(again.is_some(), "仍应返回内存预览");
    assert!(!cache.exists(), "明文派生缓存必须被删除");
}
/// 单条删除后预览缓存立即消失（不依赖 5 分钟孤儿扫描）。
#[test]
fn deleting_an_item_removes_its_preview_cache_immediately() {
    let tmp = TempRoot::new();
    let db = Db::open(&tmp.0.join("app.db")).unwrap();
    let root = tmp.0.join("clipboard");
    let s = settings();
    let out = record_capture(&db, &root, &solid_image([1, 2, 3, 255], 20, 20), &s).unwrap();
    let id = out.item.id.clone();
    preview_data_url(&db, &root, &id, false)
        .unwrap()
        .expect("预览");
    let cache = root
        .join("thumbs")
        .join(format!("{id}-preview-{PREVIEW_MAX_EDGE}.png"));
    assert!(cache.exists());

    let report = delete_items(&db, &root, &[id.clone()]).unwrap();
    assert_eq!(report.deleted, 1);
    assert!(report.cache_removed >= 1);
    assert!(!cache.exists(), "删除条目后预览缓存必须立即消失");
    assert!(!root.join("images").join(format!("{id}.png")).exists());
}
