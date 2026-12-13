use super::*;
use std::fs;

fn temp_root(label: &str) -> PathBuf {
    let root = std::env::temp_dir().join(format!("td-analysis-{label}-{}", uuid::Uuid::new_v4()));
    fs::create_dir_all(&root).unwrap();
    root
}

#[test]
fn aggregates_direct_children_and_root_files() {
    let root = temp_root("aggregate");
    fs::create_dir_all(root.join("alpha")).unwrap();
    fs::create_dir_all(root.join("beta/nested")).unwrap();
    fs::write(root.join("alpha/a.bin"), vec![0u8; 100]).unwrap();
    fs::write(root.join("alpha/b.bin"), vec![0u8; 100]).unwrap();
    fs::write(root.join("beta/nested/c.bin"), vec![0u8; 50]).unwrap();
    fs::write(root.join("root.txt"), vec![0u8; 10]).unwrap();

    let report = scan(&root).unwrap();
    assert_eq!(report.total_bytes, 260);
    assert_eq!(report.total_files, 4);
    assert_eq!(report.total_dirs, 3);
    assert!(!report.cancelled);
    assert_eq!(report.root_files_bytes, 10);
    assert_eq!(report.root_files, 1);
    assert_eq!(report.folders.len(), 2);
    assert_eq!(report.folders[0].name, "alpha");
    assert_eq!(report.folders[0].bytes, Some(200));
    assert_eq!(report.folders[0].files, Some(2));
    assert_eq!(report.folders[1].name, "beta");
    assert_eq!(report.folders[1].bytes, Some(50));
    assert!(!report.truncated);
    assert_eq!(
        report.parent.as_deref(),
        Some(root.parent().unwrap().to_string_lossy().as_ref())
    );
    fs::remove_dir_all(root).unwrap();
}

#[test]
fn caps_largest_files_and_keeps_descending_order() {
    let root = temp_root("largest");
    // 35 个文件 → 只返回最大的 30 个（1..=35 中的 6..=35）。
    for index in 1..=35u8 {
        fs::write(
            root.join(format!("f{index:02}.bin")),
            vec![0u8; index as usize],
        )
        .unwrap();
    }
    let report = scan_with_limits(&root, 10_000, Duration::from_secs(5), 8).unwrap();
    assert_eq!(report.files.len(), MAX_FILES);
    assert_eq!(report.files.first().map(|f| f.bytes), Some(35));
    assert_eq!(
        report.files.last().map(|f| f.bytes),
        Some(35 - (MAX_FILES as u64 - 1))
    );
    assert!(report
        .files
        .windows(2)
        .all(|pair| pair[0].bytes >= pair[1].bytes));
    fs::remove_dir_all(root).unwrap();
}

#[test]
fn zero_time_budget_marks_truncated() {
    let root = temp_root("budget");
    fs::create_dir_all(root.join("a")).unwrap();
    fs::write(root.join("a/x.bin"), vec![0u8; 10]).unwrap();
    let report = scan_with_limits(&root, 10_000, Duration::ZERO, 8).unwrap();
    assert!(report.truncated, "零预算必须标记为不完整");
    fs::remove_dir_all(root).unwrap();
}

#[test]
fn cancellation_returns_a_partial_report_without_reading_files() {
    let root = temp_root("cancelled");
    fs::write(root.join("unread.bin"), vec![0u8; 64]).unwrap();
    let flag = Arc::new(AtomicBool::new(true));
    let report = scan_cancellable(&root, flag, &[]).unwrap();
    assert!(report.cancelled);
    assert!(report.truncated);
    assert_eq!(report.total_files, 0);
    assert_eq!(report.total_bytes, 0);
    fs::remove_dir_all(root).unwrap();
}

#[test]
fn inaccessible_branch_stays_unknown_instead_of_zero_bytes() {
    let root = temp_root("vanished");
    let missing = root.join("removed");
    let mut walk = Walk {
        started: Instant::now(),
        entries_left: 100,
        budget: Duration::from_secs(5),
        max_depth: 40,
        truncated: false,
        skipped_links: 0,
        skipped_errors: 0,
        total_bytes: 0,
        total_files: 0,
        total_dirs: 1,
        root_files_bytes: 0,
        root_files: 0,
        largest: BinaryHeap::new(),
        cancel: None,
        scope: ScanScope::new(&root, &[]).unwrap(),
        excluded_protected: 0,
    };
    let mut branch = Branch {
        folder: DiskScanFolder {
            name: "removed".into(),
            path: missing.to_string_lossy().into_owned(),
            bytes: None,
            files: None,
        },
        pending: VecDeque::from([(missing, 1)]),
        current: None,
    };
    assert!(!branch.advance(&mut walk));
    assert_eq!(walk.skipped_errors, 1);
    assert_eq!(branch.folder.bytes, None);
    assert_eq!(branch.folder.files, None);
    fs::remove_dir_all(root).unwrap();
}

#[test]
fn more_than_one_active_batch_of_branches_is_fully_scanned() {
    let root = temp_root("many-branches");
    for index in 0..(MAX_ACTIVE_BRANCHES + 2) {
        let child = root.join(format!("d{index}"));
        fs::create_dir(&child).unwrap();
        fs::write(child.join("x.bin"), b"abc").unwrap();
    }
    let report = scan(&root).unwrap();
    assert_eq!(report.total_bytes, ((MAX_ACTIVE_BRANCHES + 2) * 3) as u64);
    assert_eq!(report.total_files, (MAX_ACTIVE_BRANCHES + 2) as u64);
    assert!(!report.truncated);
    fs::remove_dir_all(root).unwrap();
}

#[test]
fn unscanned_folders_are_null_not_zero_and_sort_last() {
    let root = temp_root("unscanned");
    fs::create_dir_all(root.join("first")).unwrap();
    fs::create_dir_all(root.join("second")).unwrap();
    // 根目录列出 2 个子目录后预算耗尽：两个都应标记为未扫描。
    let report = scan_with_limits(&root, 2, Duration::from_secs(5), 8).unwrap();
    assert!(report.truncated);
    assert_eq!(report.folders.len(), 2);
    assert!(report.folders.iter().all(|folder| folder.bytes.is_none()));
    assert!(report.folders.iter().all(|folder| folder.files.is_none()));
    fs::remove_dir_all(root).unwrap();
}

#[test]
fn large_top_level_directories_share_the_scan_budget() {
    let root = temp_root("fair-budget");
    for name in ["alpha", "beta"] {
        let child = root.join(name);
        fs::create_dir(&child).unwrap();
        for index in 0..32 {
            fs::write(child.join(format!("{index:02}.bin")), b"x").unwrap();
        }
    }

    let result = scan_with_limits(&root, 22, Duration::from_secs(5), 8);
    fs::remove_dir_all(root).unwrap();
    let report = result.unwrap();
    assert!(report.truncated);
    assert_eq!(report.total_files, 20);
    assert_eq!(report.folders.len(), 2);
    assert!(report
        .folders
        .iter()
        .all(|folder| folder.files.unwrap_or(0) > 0));
}

#[test]
fn depth_limit_only_skips_the_overdeep_subtree() {
    let root = temp_root("depth-budget");
    fs::create_dir_all(root.join("alpha/deep/skipped")).unwrap();
    fs::create_dir_all(root.join("beta")).unwrap();
    fs::write(root.join("alpha/deep/skipped/hidden.bin"), b"x").unwrap();
    fs::write(root.join("beta/visible.bin"), b"abc").unwrap();

    let result = scan_with_limits(&root, 100, Duration::from_secs(5), 2);
    fs::remove_dir_all(root).unwrap();
    let report = result.unwrap();
    assert!(report.truncated);
    assert_eq!(report.total_bytes, 3);
    assert_eq!(report.total_files, 1);
    assert_eq!(report.folders[0].name, "beta");
}

#[test]
fn rejects_relative_paths_and_files() {
    assert!(scan(Path::new("relative")).is_err());
    let root = temp_root("file-root");
    let file = root.join("x.bin");
    fs::write(&file, b"x").unwrap();
    assert!(scan(&file).is_err());
    fs::remove_dir_all(root).unwrap();
}

#[test]
fn skips_symlinked_directories_instead_of_following_them() {
    let root = temp_root("link");
    let outside = temp_root("outside");
    fs::write(outside.join("big.bin"), vec![0u8; 4096]).unwrap();
    #[cfg(windows)]
    {
        // 无权限创建符号链接时跳过该断言（环境限制，不是代码缺陷）。
        if std::os::windows::fs::symlink_dir(&outside, root.join("link")).is_err() {
            fs::remove_dir_all(root).ok();
            fs::remove_dir_all(outside).ok();
            return;
        }
    }
    let report = scan(&root).unwrap();
    assert_eq!(report.total_bytes, 0, "不得统计链接指向的外部数据");
    assert!(report.skipped_links >= 1);
    fs::remove_dir_all(root).ok();
    fs::remove_dir_all(outside).ok();
}

#[test]
fn protected_subtree_is_excluded_from_bytes_counts_and_names() {
    let root = temp_root("protected-subtree");
    let protected = root.join("app-data");
    fs::create_dir_all(protected.join("private")).unwrap();
    fs::create_dir(root.join("app-data-backup")).unwrap();
    fs::write(protected.join("private/secret-name.bin"), vec![0u8; 4096]).unwrap();
    fs::write(root.join("app-data-backup/visible.bin"), b"abc").unwrap();
    let report = scan_cancellable(
        &root,
        Arc::new(AtomicBool::new(false)),
        &[protected.clone()],
    )
    .unwrap();
    assert_eq!(report.total_bytes, 3);
    assert_eq!(report.total_files, 1);
    assert_eq!(report.total_dirs, 1);
    assert_eq!(report.excluded_protected, 1);
    assert!(!report.files.iter().any(|file| file.name.contains("secret")));
    assert!(!report
        .folders
        .iter()
        .any(|folder| folder.name == "app-data"));
    assert!(scan_cancellable(
        &protected,
        Arc::new(AtomicBool::new(false)),
        &[protected.clone()]
    )
    .is_err());
    fs::remove_dir_all(root).unwrap();
}

#[cfg(windows)]
#[test]
fn junction_ancestor_cannot_expose_protected_contents() {
    use std::os::windows::process::CommandExt;
    let root = temp_root("protected-junction");
    let target = root.join("actual");
    let protected = target.join("parent/app-data");
    fs::create_dir_all(protected.join("private")).unwrap();
    fs::write(protected.join("private/secret.bin"), vec![0u8; 4096]).unwrap();
    fs::write(target.join("parent/visible.bin"), b"abc").unwrap();
    let alias = root.join("alias");
    let output = std::process::Command::new("cmd.exe")
        .args(["/C", "mklink", "/J"])
        .arg(&alias)
        .arg(&target)
        .creation_flags(0x08000000)
        .output()
        .unwrap();
    assert!(
        output.status.success(),
        "junction fixture could not be created"
    );
    assert!(scan_cancellable(
        &alias.join("parent"),
        Arc::new(AtomicBool::new(false)),
        &[protected.clone()]
    )
    .is_err());
    assert!(scan_cancellable(
        &alias.join("parent/app-data/private"),
        Arc::new(AtomicBool::new(false)),
        &[protected]
    )
    .is_err());
    fs::remove_dir(&alias).unwrap();
    fs::remove_dir_all(root).unwrap();
}

#[cfg(windows)]
#[test]
fn nested_junction_is_skipped_without_counting_its_target() {
    use std::os::windows::process::CommandExt;
    let root = temp_root("nested-junction");
    let outside = temp_root("outside-junction");
    fs::write(outside.join("outside.bin"), vec![0u8; 4096]).unwrap();
    fs::create_dir(root.join("ordinary")).unwrap();
    fs::write(root.join("ordinary/local.bin"), b"abc").unwrap();
    let alias = root.join("ordinary/mounted");
    let output = std::process::Command::new("cmd.exe")
        .args(["/C", "mklink", "/J"])
        .arg(&alias)
        .arg(&outside)
        .creation_flags(0x08000000)
        .output()
        .unwrap();
    assert!(
        output.status.success(),
        "junction fixture could not be created"
    );
    let report = scan(&root).unwrap();
    assert_eq!(report.total_bytes, 3);
    assert_eq!(report.total_files, 1);
    assert_eq!(report.total_dirs, 1);
    assert_eq!(report.skipped_links, 1);
    fs::remove_dir(&alias).unwrap();
    fs::remove_dir_all(root).unwrap();
    fs::remove_dir_all(outside).unwrap();
}
