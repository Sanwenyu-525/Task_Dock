//! 文件工作空间测试分片 01/04。

use super::*;

#[test]
fn read_utf8_bom_preview_preserves_damage_but_omits_incomplete_truncation_tail() {
    const CAP: usize = 16 * 1024;
    let root = temp_root("preview-bom-truncate");
    let path = root.join("bom.txt");

    // Leave two bytes of a valid three-byte character inside the read cap.
    let mut bytes = b"\xef\xbb\xbfA\xff".to_vec();
    bytes.resize(CAP - 2, b'x');
    bytes.extend_from_slice("汉".as_bytes());
    fs::write(&path, &bytes).unwrap();
    let preview = read_text_preview(&path, 1).unwrap();
    assert!(preview.truncated);
    assert_eq!(preview.encoding, "UTF-8 BOM");
    assert_eq!(preview.content, format!("A\u{fffd}{}", "x".repeat(CAP - 7)));

    // The same incomplete prefix at the actual EOF is file damage, not the read cap.
    fs::write(&path, b"\xef\xbb\xbfA\xe6\xb1").unwrap();
    let preview = read_text_preview(&path, 1).unwrap();
    assert!(!preview.truncated);
    assert_eq!(preview.encoding, "UTF-8 BOM");
    assert_eq!(preview.content, "A\u{fffd}");

    fs::remove_file(&path).unwrap();
    fs::remove_dir(&root).unwrap();
}

#[test]
fn utf16_incomplete_surrogate_is_only_discarded_for_a_truncated_preview() {
    use crate::file_workspace::ops_preview::decode_text_preview;

    for (encoding, bytes) in [
        ("UTF-16 LE", [0xff, 0xfe, 0x41, 0x00, 0x3d, 0xd8]),
        ("UTF-16 BE", [0xfe, 0xff, 0x00, 0x41, 0xd8, 0x3d]),
    ] {
        assert_eq!(
            decode_text_preview(&bytes, true).unwrap(),
            ("A".to_owned(), encoding.to_owned()),
        );
        assert_eq!(
            decode_text_preview(&bytes, false).unwrap(),
            ("A\u{fffd}".to_owned(), encoding.to_owned()),
        );
    }
}

// ── 名称清洗 ────────────────────────────────────────────────────────

#[test]
fn sanitize_rejects_traversal_and_reserved() {
    assert!(sanitize_name("..").is_err());
    assert!(sanitize_name(".").is_err());
    assert!(sanitize_name("a/b").is_err());
    assert!(sanitize_name("a\\b").is_err());
    assert!(sanitize_name("a:b").is_err());
    assert!(sanitize_name("").is_err());
    assert!(sanitize_name("name.").is_err());
    // 首尾空白按 trim 处理（用户意图是 "name"），不是错误。
    assert_eq!(sanitize_name("name ").unwrap(), "name");
    assert!(sanitize_name("CON").is_err());
    // 保留名检查看主名（首段）：nul.txt 同样被拒。
    assert!(sanitize_name("nul.txt").is_err());
}

#[test]
fn sanitize_allows_common_names() {
    assert_eq!(sanitize_name("  设计文档.md  ").unwrap(), "设计文档.md");
    assert_eq!(sanitize_name("MyGame.exe").unwrap(), "MyGame.exe");
}

// ── 列目录 ─────────────────────────────────────────────────────────

#[test]
fn list_dir_reports_entries_and_hidden_filter() {
    let root = temp_root("list");
    fs::create_dir_all(root.join("sub")).unwrap();
    fs::write(root.join("a.png"), [1, 2, 3]).unwrap();
    fs::write(root.join("b.txt"), "hi").unwrap();
    let listing = list_dir(&root, true, 0).unwrap();
    assert_eq!(listing.has_more, false);
    let names: Vec<&str> = listing.entries.iter().map(|e| e.name.as_str()).collect();
    assert!(names.contains(&"sub"));
    assert!(names.contains(&"a.png"));
    assert!(names.contains(&"b.txt"));
    let png = listing.entries.iter().find(|e| e.name == "a.png").unwrap();
    assert_eq!(png.category, "image");
    assert_eq!(png.size, Some(3));
    let sub = listing.entries.iter().find(|e| e.name == "sub").unwrap();
    assert_eq!(sub.kind, "dir");
    assert_eq!(sub.category, "folder");
    let txt = listing.entries.iter().find(|e| e.name == "b.txt").unwrap();
    assert_eq!(txt.category, "text");
    // 隐藏过滤：无隐藏属性时 show_hidden=false 不改变结果。
    let listing2 = list_dir(&root, false, 0).unwrap();
    assert_eq!(listing2.entries.len(), listing.entries.len());
    fs::remove_dir_all(&root).unwrap();
}

#[test]
fn list_dir_pagination_beyond_page_limit() {
    let root = temp_root("pager");
    // 一页上限由 MAX_LIST_ENTRIES 决定；造一个小的 offset 分页场景验证语义：
    // 建 5 项，每轮按 nextOffset 推进，直到 has_more=false。
    for i in 0..5 {
        fs::write(root.join(format!("f{i}.txt")), "x").unwrap();
    }
    let mut offset = 0usize;
    let mut rounds = 0;
    let mut seen: Vec<String> = Vec::new();
    loop {
        let page = list_dir(&root, true, offset).unwrap();
        for e in &page.entries {
            seen.push(e.name.clone());
        }
        rounds += 1;
        // 契约：nextOffset 显式等于 scanned；前端一律用 nextOffset 翻页。
        assert_eq!(page.next_offset, page.scanned);
        offset = page.next_offset;
        if !page.has_more {
            break;
        }
        assert!(rounds < 50, "分页不收敛");
    }
    assert_eq!(seen.len(), 5);
    let mut sorted = seen.clone();
    sorted.sort();
    let mut expected: Vec<String> = (0..5).map(|i| format!("f{i}.txt")).collect();
    expected.sort();
    assert_eq!(sorted, expected);
    fs::remove_dir_all(&root).unwrap();
}

#[test]
fn pagination_union_is_complete_no_dup_no_missing() {
    let root = temp_root("pagerunion");
    const TOTAL: usize = 20;
    for i in 0..TOTAL {
        fs::write(root.join(format!("f{i:02}.txt")), "x").unwrap();
    }
    let (seen, next_offsets, rounds) = traverse_paged(&root, true, 4, 8);
    assert!(rounds >= 3, "必须真实跨多页遍历（>=3 页）");
    assert_eq!(seen.len(), TOTAL, "各页并集必须覆盖全部条目");
    let mut sorted = seen.clone();
    sorted.sort();
    let mut expected: Vec<String> = (0..TOTAL).map(|i| format!("f{i:02}.txt")).collect();
    expected.sort();
    assert_eq!(sorted, expected, "不重不漏");
    // 偏移单调推进，最后一页 nextOffset 等于目录条目总数。
    for pair in next_offsets.windows(2) {
        assert!(pair[1] >= pair[0]);
    }
    assert_eq!(*next_offsets.last().unwrap(), TOTAL);
    fs::remove_dir_all(&root).unwrap();
}

#[test]
fn pagination_hidden_items_consume_offset_but_are_filtered() {
    let root = temp_root("pagerhidden");
    // 6 个可见 + 10 个隐藏，交错创建；隐藏项计入磁盘偏移但不返回。
    for i in 0..6 {
        fs::write(root.join(format!("v{i}.txt")), "x").unwrap();
    }
    for i in 0..10 {
        let hidden = root.join(format!("h{i}.txt"));
        fs::write(&hidden, "x").unwrap();
        #[cfg(windows)]
        mark_hidden(&hidden);
    }
    // show_hidden=false：可见并集 == 6 个 v*；隐藏项不出现在结果里。
    let (visible, _, rounds) = traverse_paged(&root, false, 2, 5);
    assert!(rounds >= 3, "隐藏项消耗偏移后必须跨多页");
    let mut visible_sorted = visible.clone();
    visible_sorted.sort();
    let mut expected: Vec<String> = (0..6).map(|i| format!("v{i}.txt")).collect();
    expected.sort();
    assert_eq!(visible_sorted, expected);
    assert!(visible.iter().all(|n| !n.starts_with('h')));

    // 首页 nextOffset 大于本页返回条数：证明隐藏项确实消耗了偏移。
    let first = list_dir_with_limits(&root, false, 0, 2, 5).unwrap();
    assert!(first.next_offset > first.entries.len());

    // show_hidden=true：16 项全部返回。
    let (all, _, _) = traverse_paged(&root, true, 4, 8);
    assert_eq!(all.len(), 16);
    fs::remove_dir_all(&root).unwrap();
}

#[test]
fn pagination_offset_beyond_end_returns_empty_no_more() {
    let root = temp_root("pageroob");
    for i in 0..3 {
        fs::write(root.join(format!("f{i}.txt")), "x").unwrap();
    }
    // offset 超界：空页、has_more=false，scanned/nextOffset 等于目录条目总数。
    let page = list_dir_with_limits(&root, true, 100, 4, 8).unwrap();
    assert!(page.entries.is_empty());
    assert_eq!(page.scanned, 3);
    assert_eq!(page.next_offset, 3);
    assert_eq!(page.has_more, false);
    fs::remove_dir_all(&root).unwrap();
}

#[test]
fn pagination_stops_on_scan_budget_then_completes() {
    let root = temp_root("pagerbudget");
    for i in 0..12 {
        fs::write(root.join(format!("f{i:02}.txt")), "x").unwrap();
    }
    // 扫描预算 5、返回条数上限放到很大：第一条停止路径 = 扫描预算耗尽。
    let first = list_dir_with_limits(&root, true, 0, 100, 5).unwrap();
    assert_eq!(first.has_more, true);
    assert!(first.entries.len() < 100, "预算停止不应触达返回条数上限");
    assert_eq!(first.next_offset, 5);
    assert!(first.next_offset > 0);
    let (seen, _, _) = traverse_paged(&root, true, 100, 5);
    assert_eq!(seen.len(), 12, "预算分页续拉后仍须读全");
    fs::remove_dir_all(&root).unwrap();
}

#[test]
fn pagination_stops_on_entry_count_limit_then_completes() {
    let root = temp_root("pagercount");
    for i in 0..12 {
        fs::write(root.join(format!("f{i:02}.txt")), "x").unwrap();
    }
    // 返回条数上限 3、扫描预算放到很大：第二条停止路径 = 返回条数上限。
    let first = list_dir_with_limits(&root, true, 0, 3, 100).unwrap();
    assert_eq!(first.has_more, true);
    assert_eq!(first.entries.len(), 3);
    assert!(first.next_offset > 0);
    let (seen, _, rounds) = traverse_paged(&root, true, 3, 100);
    assert!(rounds >= 4, "3 条/页 × 12 项必须跨 4 页");
    assert_eq!(seen.len(), 12, "条数上限分页续拉后仍须读全");
    fs::remove_dir_all(&root).unwrap();
}

#[test]
fn pagination_failed_entry_consumes_offset_without_blocking() {
    let root = temp_root("pagerfail");
    for i in 0..5 {
        fs::write(root.join(format!("f{i}.txt")), "x").unwrap();
    }
    // 注入一条读取失败项：它消耗偏移但不返回，其余条目正常列举。
    let read = fs::read_dir(&root).unwrap();
    let mut items: Vec<std::io::Result<fs::DirEntry>> = read.collect();
    let total = items.len();
    items[1] = Err(std::io::Error::new(std::io::ErrorKind::Other, "boom"));
    let listing = list_entries(items.into_iter(), &root, true, 0, 100, 100);
    assert_eq!(listing.entries.len(), total - 1, "失败项不返回");
    assert_eq!(listing.skipped_unreadable, 1, "后续调用者可识别目录未读全");
    assert_eq!(listing.scanned, total, "失败项仍计入已消费位置");
    assert_eq!(listing.next_offset, listing.scanned);
    assert_eq!(listing.has_more, false);
    fs::remove_dir_all(&root).unwrap();
}

#[test]
fn list_dir_missing_fails_not_found() {
    let root = temp_root("missing");
    let result = list_dir(&root.join("nope"), false, 0);
    assert!(matches!(result, Err(AppError::NotFound(_))));
    fs::remove_dir_all(&root).unwrap();
}

// ── 复制 ───────────────────────────────────────────────────────────

#[test]
fn copy_files_with_skip_and_rename_conflict() {
    let root = temp_root("copy");
    let src_dir = root.join("src");
    let dst_dir = root.join("dst");
    fs::create_dir_all(&src_dir).unwrap();
    fs::create_dir_all(&dst_dir).unwrap();
    fs::write(src_dir.join("f.txt"), "v1").unwrap();
    fs::write(dst_dir.join("f.txt"), "old").unwrap();

    // skip：目标已存在 → 跳过，内容不变。
    let report = copy_paths(
        &[src_dir.join("f.txt").to_string_lossy().into_owned()],
        &dst_dir,
        Conflict::Skip,
        &protected(),
    )
    .unwrap();
    assert_eq!(report.skipped, 1);
    assert_eq!(fs::read_to_string(dst_dir.join("f.txt")).unwrap(), "old");

    // rename：目标已存在 → f (2).txt，两者保留。
    let report = copy_paths(
        &[src_dir.join("f.txt").to_string_lossy().into_owned()],
        &dst_dir,
        Conflict::Rename,
        &protected(),
    )
    .unwrap();
    assert_eq!(report.ok, 1);
    assert_eq!(fs::read_to_string(dst_dir.join("f (2).txt")).unwrap(), "v1");
    assert_eq!(fs::read_to_string(dst_dir.join("f.txt")).unwrap(), "old");
    fs::remove_dir_all(&root).unwrap();
}

#[test]
fn copy_dir_recursively_and_parent_dedup() {
    let root = temp_root("copydir");
    let src_dir = root.join("src");
    let dst_dir = root.join("dst");
    fs::create_dir_all(src_dir.join("nested/deep")).unwrap();
    fs::write(src_dir.join("nested/deep/leaf.txt"), "leaf").unwrap();
    fs::write(src_dir.join("top.txt"), "top").unwrap();
    fs::create_dir_all(&dst_dir).unwrap();
    let report = copy_paths(
        &[
            src_dir
                .join("nested/deep/leaf.txt")
                .to_string_lossy()
                .into_owned(),
            src_dir.join("nested").to_string_lossy().into_owned(),
        ],
        &dst_dir,
        Conflict::Rename,
        &protected(),
    )
    .unwrap();
    // 父目录 nested 先处理；leaf 是其子项 → skipped 随父。
    assert_eq!(report.ok, 1);
    assert_eq!(report.skipped, 1);
    assert!(dst_dir.join("nested/deep/leaf.txt").exists());
    fs::remove_dir_all(&root).unwrap();
}

#[test]
fn copy_rejects_dir_into_itself() {
    let root = temp_root("selfcopy");
    let src_dir = root.join("src");
    fs::create_dir_all(src_dir.join("inner")).unwrap();
    // 完全相同路径：明确拒绝。
    let report = copy_paths(
        &[src_dir.to_string_lossy().into_owned()],
        &src_dir,
        Conflict::Rename,
        &protected(),
    )
    .unwrap();
    assert_eq!(report.failed, 1);
    assert!(report.entries[0]
        .reason
        .as_deref()
        .unwrap()
        .contains("相同"));
    // 复制进自身子树：拒绝（防递归膨胀）。
    let report = copy_paths(
        &[src_dir.to_string_lossy().into_owned()],
        &src_dir.join("inner"),
        Conflict::Rename,
        &protected(),
    )
    .unwrap();
    assert_eq!(report.failed, 1);
    assert!(report.entries[0]
        .reason
        .as_deref()
        .unwrap()
        .contains("自身内部"));
    fs::remove_dir_all(&root).unwrap();
}

// ── 操作预演 ───────────────────────────────────────────────────────

#[test]
fn preview_transfer_counts_and_detects_conflicts() {
    let root = temp_root("preview");
    let src_dir = root.join("src");
    let dst_dir = root.join("dst");
    fs::create_dir_all(src_dir.join("nested")).unwrap();
    fs::create_dir_all(&dst_dir).unwrap();
    fs::write(src_dir.join("a.txt"), "1234").unwrap();
    fs::write(src_dir.join("nested/b.txt"), "56").unwrap();

    let preview = preview_transfer(
        &[src_dir.to_string_lossy().into_owned()],
        &dst_dir.to_string_lossy(),
        "copy",
    )
    .unwrap();
    // 源目录本身 + a.txt + nested + b.txt。
    assert_eq!(preview.items, 4);
    assert_eq!(preview.files, 2);
    assert_eq!(preview.dirs, 2);
    assert_eq!(preview.bytes, 6);
    assert!(preview.conflicts.is_empty());
    assert!(preview.complete);

    // 单文件同名冲突：目标已有 a.txt。
    fs::write(dst_dir.join("a.txt"), "old").unwrap();
    let preview = preview_transfer(
        &[src_dir.join("a.txt").to_string_lossy().into_owned()],
        &dst_dir.to_string_lossy(),
        "copy",
    )
    .unwrap();
    assert_eq!(preview.conflicts.len(), 1);
    assert_eq!(preview.conflicts[0].kind, "file");

    // 重复源只统计一次，并单独列出。
    let duplicate = src_dir.join("a.txt").to_string_lossy().into_owned();
    let preview = preview_transfer(
        &[duplicate.clone(), duplicate],
        &dst_dir.to_string_lossy(),
        "copy",
    )
    .unwrap();
    assert_eq!(preview.items, 1);
    assert_eq!(preview.duplicates.len(), 1);
    fs::remove_dir_all(&root).unwrap();
}

#[test]
fn preview_transfer_rejects_move_into_own_subtree() {
    let root = temp_root("preview-self");
    let src_dir = root.join("src");
    fs::create_dir_all(src_dir.join("inner")).unwrap();
    let result = preview_transfer(
        &[src_dir.to_string_lossy().into_owned()],
        &src_dir.join("inner").to_string_lossy(),
        "move",
    );
    assert!(result.is_err());
    fs::remove_dir_all(&root).unwrap();
}

// r9：预演完整性——任何无法可靠统计的条目都必须影响 complete，绝不伪造完整统计。

#[test]
fn preview_transfer_marks_vanished_source_incomplete() {
    let root = temp_root("preview-vanished");
    let dst_dir = root.join("dst");
    fs::create_dir_all(&dst_dir).unwrap();
    let ghost = root.join("ghost.txt");
    fs::write(&ghost, "x").unwrap();
    // 预演前源被删除（复制中途消失的等价场景）。
    fs::remove_file(&ghost).unwrap();
    let preview = preview_transfer(
        &[ghost.to_string_lossy().into_owned()],
        &dst_dir.to_string_lossy(),
        "copy",
    )
    .unwrap();
    assert!(!preview.complete);
    assert_eq!(preview.inaccessible.len(), 1);
    assert_eq!(preview.items, 0);
    assert_eq!(preview.files, 0);
    assert_eq!(preview.bytes, 0);
    fs::remove_dir_all(&root).unwrap();
}

#[test]
fn preview_transfer_rejects_missing_target_dir() {
    let root = temp_root("preview-no-target");
    let src = root.join("a.txt");
    fs::write(&src, "x").unwrap();
    let result = preview_transfer(
        &[src.to_string_lossy().into_owned()],
        &root.join("no-such-dir").to_string_lossy(),
        "copy",
    );
    assert!(result.is_err());
    fs::remove_dir_all(&root).unwrap();
}

#[test]
fn preview_transfer_detects_dir_conflict() {
    let root = temp_root("preview-dir-conflict");
    let src_dir = root.join("src");
    let dst_dir = root.join("dst");
    fs::create_dir_all(&src_dir).unwrap();
    fs::create_dir_all(dst_dir.join("src")).unwrap();
    let preview = preview_transfer(
        &[src_dir.to_string_lossy().into_owned()],
        &dst_dir.to_string_lossy(),
        "copy",
    )
    .unwrap();
    assert_eq!(preview.conflicts.len(), 1);
    assert_eq!(preview.conflicts[0].kind, "dir");
    fs::remove_dir_all(&root).unwrap();
}

#[test]
fn measure_tree_metadata_failure_marks_incomplete() {
    // 直接调用内部函数模拟「枚举到条目但元数据读取失败」（无权限/被占用的
    // 真实路径都走同一错误分支）：必须进入 inaccessible 且不当作零字节成功。
    let root = temp_root("preview-meta-err");
    let missing = root.join("missing.bin");
    let mut items = 0usize;
    let mut files = 0usize;
    let mut dirs = 0usize;
    let mut bytes = 0u64;
    let mut inaccessible: Vec<String> = Vec::new();
    let complete = measure_tree(
        &missing,
        0,
        &mut items,
        &mut files,
        &mut dirs,
        &mut bytes,
        &mut inaccessible,
        PREVIEW_MAX_ITEMS,
    );
    assert!(!complete);
    assert_eq!(inaccessible.len(), 1);
    assert_eq!(files, 0);
    assert_eq!(dirs, 0);
    fs::remove_dir_all(&root).unwrap();
}

#[test]
fn measure_tree_depth_limit_marks_incomplete() {
    let root = temp_root("preview-depth");
    // 物理创建 66+ 层会超出 MAX_PATH（取决于机器 LongPaths 配置），因此：
    // 1) 中等深度（10 层）物理递归应完整；
    // 2) 深度上限分支用「从 MAX_RECURSE_DEPTH 起步」的边界调用验证——
    //    生产路径中同一分支由真实深层目录触发（depth > 64 即失败）。
    let mut deep = root.join("d0");
    for level in 1..10 {
        deep = deep.join(format!("d{level}"));
    }
    fs::create_dir_all(&deep).unwrap();
    fs::write(deep.join("leaf.txt"), "x").unwrap();
    let measure_at = |start_depth: usize| {
        let mut items = 0usize;
        let mut files = 0usize;
        let mut dirs = 0usize;
        let mut bytes = 0u64;
        let mut inaccessible: Vec<String> = Vec::new();
        let complete = measure_tree(
            &root.join("d0"),
            start_depth,
            &mut items,
            &mut files,
            &mut dirs,
            &mut bytes,
            &mut inaccessible,
            PREVIEW_MAX_ITEMS,
        );
        (complete, dirs, files)
    };
    let (complete, dirs, files) = measure_at(0);
    assert!(complete);
    assert_eq!(dirs, 10);
    assert_eq!(files, 1);
    // 深度上限：任何继续递归的调用都必须不完整，不得静默截断当完整。
    let (complete, _dirs, _files) = measure_at(MAX_RECURSE_DEPTH);
    assert!(!complete);
    let (complete, _dirs, _files) = measure_at(MAX_RECURSE_DEPTH + 5);
    assert!(!complete);
    fs::remove_dir_all(&root).unwrap();
}
