//! commands/clipboard 测试分片 2。

use super::*;

#[test]
fn files_scan_image_one_hit_one_missing_counts_failed() {
    let dir = TempDir::new("files-img-ok");
    std::fs::write(dir.path.join("item-image.png"), b"png").unwrap();
    let mut missing = test_item(KIND_IMAGE, vec![]);
    missing.id = "img-miss".into();
    let items = vec![test_item(KIND_IMAGE, vec![]), missing];
    // 第一条命中白名单，第二条 id 未命中按缺失处理；全部命中场景见下面的白名单用例。
    let scan = scan_files_items(&items, image_resolver(&dir.path, &["item-image"]));
    assert_eq!(scan.image_total, 2);
    assert_eq!(scan.image_copied, 1);
    assert_eq!((scan.image_total - scan.image_copied), 1);
    assert_eq!(scan.paths.len(), 1);
    assert!(scan.skipped);
    assert!(scan.warnings.iter().any(|w| w.contains("图片文件缺失")));
}


#[test]
fn files_scan_image_all_hit_counts_copied() {
    let dir = TempDir::new("files-img-all");
    let mut items = Vec::new();
    for i in 0..2 {
        let mut it = test_item(KIND_IMAGE, vec![]);
        it.id = format!("img-{i}");
        std::fs::write(dir.path.join(format!("{}.png", it.id)), b"png").unwrap();
        items.push(it);
    }
    let scan = scan_files_items(&items, image_resolver(&dir.path, &["img-0", "img-1"]));
    assert_eq!(scan.image_total, 2);
    assert_eq!(scan.image_copied, 2);
    assert_eq!((scan.image_total - scan.image_copied), 0);
    assert_eq!(scan.paths.len(), 2);
    assert!(!scan.skipped);
    assert!(scan.warnings.is_empty());
}


#[test]
fn files_scan_mixed_files_and_images_all_valid() {
    let dir = TempDir::new("files-mixed-ok");
    let f = dir.path.join("report.docx");
    std::fs::write(&f, b"x").unwrap();
    let mut img = test_item(KIND_IMAGE, vec![]);
    img.id = "img-1".into();
    std::fs::write(dir.path.join("img-1.png"), b"png").unwrap();
    let items = vec![test_item(KIND_FILES, vec![f.display().to_string()]), img];
    let scan = scan_files_items(&items, image_resolver(&dir.path, &["img-1"]));
    assert_eq!(scan.paths.len(), 2);
    assert_eq!(scan.image_copied, 1);
    assert_eq!((scan.image_total - scan.image_copied), 0);
    assert!(!scan.skipped);
    assert!(scan.warnings.is_empty());
}


#[test]
fn files_scan_text_mixed_is_partial_and_skips_text() {
    let dir = TempDir::new("files-text-mix");
    let f = dir.path.join("a.txt");
    std::fs::write(&f, b"x").unwrap();
    let items = vec![
        test_item(KIND_FILES, vec![f.display().to_string()]),
        test_item("text", vec![]),
    ];
    let scan = scan_files_items(&items, |_| None);
    assert_eq!(scan.paths.len(), 1, "只有有效文件计入");
    assert!(scan.skipped);
    assert!(scan.warnings.iter().any(|w| w.contains("不是文件/图片")));
    let partial = scan.skipped || !scan.warnings.is_empty();
    assert!(partial, "文本被排除时必须部分成功");
}


#[test]
fn files_scan_html_mixed_is_partial_and_skips_html() {
    let dir = TempDir::new("files-html-mix");
    let f = dir.path.join("a.txt");
    std::fs::write(&f, b"x").unwrap();
    let items = vec![
        test_item(KIND_FILES, vec![f.display().to_string()]),
        test_item("html", vec![]),
    ];
    let scan = scan_files_items(&items, |_| None);
    assert_eq!(scan.paths.len(), 1);
    assert!(scan.skipped);
    assert!(scan.warnings.iter().any(|w| w.contains("不是文件/图片")));
}


#[test]
fn files_scan_partial_missing_paths_keep_valid() {
    let dir = TempDir::new("files-partial");
    let existing = dir.path.join("ok.txt");
    std::fs::write(&existing, b"x").unwrap();
    let missing = dir.path.join("gone.txt");
    let items = vec![test_item(
        KIND_FILES,
        vec![
            existing.display().to_string(),
            missing.display().to_string(),
        ],
    )];
    let scan = scan_files_items(&items, |_| None);
    assert_eq!(scan.paths.len(), 1, "保留有效路径");
    assert!(scan.skipped);
    assert!(scan.warnings.iter().any(|w| w.contains("已不存在")));
}


#[test]
fn files_scan_empty_path_list_records_skip_reason() {
    let items = vec![test_item(KIND_FILES, vec![])];
    let scan = scan_files_items(&items, |_| None);
    assert!(scan.paths.is_empty());
    assert!(scan.skipped);
    assert!(scan.warnings.iter().any(|w| w.contains("没有有效文件路径")));
}


#[test]
fn files_scan_all_invalid_returns_empty_for_err_branch() {
    let missing = r"C:\definitely-missing\no-such-file.dat";
    let items = vec![
        test_item(KIND_FILES, vec![missing.into()]),
        test_item(KIND_IMAGE, vec![]),
    ];
    let scan = scan_files_items(&items, |_| None);
    assert!(
        scan.paths.is_empty(),
        "全部无效时上层返回 Err，不产生 Report"
    );
    assert_eq!(scan.image_total, 1);
    assert_eq!(scan.image_copied, 0);
    assert_eq!((scan.image_total - scan.image_copied), 1);
}


#[test]
fn files_scan_mixed_valid_and_invalid_counts_only_valid() {
    let dir = TempDir::new("files-mixed-bad");
    let f = dir.path.join("ok.txt");
    std::fs::write(&f, b"x").unwrap();
    let missing = dir.path.join("gone.txt");
    let mut img = test_item(KIND_IMAGE, vec![]);
    img.id = "img-miss".into();
    let items = vec![
        test_item(
            KIND_FILES,
            vec![f.display().to_string(), missing.display().to_string()],
        ),
        test_item("text", vec![]),
        img,
    ];
    let scan = scan_files_items(&items, image_resolver(&dir.path, &[]));
    assert_eq!(scan.paths.len(), 1, "只计入有效文件");
    assert_eq!(scan.image_total, 1);
    assert_eq!(scan.image_copied, 0);
    assert_eq!((scan.image_total - scan.image_copied), 1);
    assert!(scan.skipped);
    assert_eq!(scan.warnings.len(), 3, "缺失文件 / 文本 / 缺失图片各一条");
    let partial = scan.skipped || !scan.warnings.is_empty();
    assert!(partial);
}
