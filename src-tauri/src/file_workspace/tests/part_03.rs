//! 文件工作空间测试分片 03/04。

use super::*;

/// 纯函数：Gone / Present 的其他分支（不依赖 Shell 替身）。
#[test]
fn classify_gone_and_present_matrix() {
    assert!(classify_recycle_outcome(SourceState::Gone, 0, false).is_ok());
    assert!(classify_recycle_outcome(SourceState::Gone, 0x71, true).is_ok());
    assert_eq!(
        classify_recycle_outcome(SourceState::Gone, 0x71, false)
            .unwrap_err()
            .code,
        FS_OP_UNVERIFIED
    );
    assert_eq!(
        classify_recycle_outcome(SourceState::Present, 0, false)
            .unwrap_err()
            .code,
        FS_OP_IO
    );
    assert_eq!(
        classify_recycle_outcome(SourceState::Present, 0x75, false)
            .unwrap_err()
            .code,
        FS_OP_FILE_BUSY
    );
    assert_eq!(
        classify_recycle_outcome(SourceState::Present, 0, true)
            .unwrap_err()
            .code,
        FS_OP_CANCELLED
    );
}

/// 8) 用户取消：文件仍在 → CANCELLED；已被删除 → ok。
#[cfg(windows)]
#[test]
fn recycle_aborted_reports_cancelled_only_when_source_remains() {
    let root = recycle_temp_root("aborted");
    let kept = root.join("kept.txt");
    fs::write(&kept, b"x").unwrap();
    set_shell_recycle_mock(Some(Box::new(|_: &[PathBuf]| 0x75)));
    set_shell_recycle_aborted(true);
    let results = recycle_delete_batch(std::slice::from_ref(&kept));
    assert_eq!(
        results[0].as_ref().unwrap_err().code,
        FS_OP_CANCELLED,
        "中止且源仍在 → 取消"
    );
    assert!(kept.exists());

    let removed = root.join("removed.txt");
    fs::write(&removed, b"x").unwrap();
    set_shell_recycle_mock(Some(Box::new(|batch: &[PathBuf]| {
        fs::remove_file(&batch[0]).unwrap();
        0
    })));
    set_shell_recycle_aborted(true);
    let results = recycle_delete_batch(std::slice::from_ref(&removed));
    set_shell_recycle_mock(None);
    assert!(results[0].is_ok(), "中止前已处理的条目确实已移走 → ok");
    let _ = fs::remove_dir_all(&root);
}

/// 9) 符号链接：处理链接本身，不跟随目标。环境无法创建链接时如实跳过。
#[cfg(windows)]
#[test]
fn recycle_symlink_removes_link_without_touching_target() {
    use std::os::windows::fs::symlink_file;
    let root = recycle_temp_root("symlink");
    let target = root.join("target.txt");
    fs::write(&target, b"keep").unwrap();
    let link = root.join("link.txt");
    match symlink_file(&target, &link) {
        Ok(()) => {
            assert_eq!(source_state(&link), SourceState::Present);
            set_shell_recycle_mock(Some(Box::new(|batch: &[PathBuf]| {
                for path in batch {
                    // 删除链接本身（Windows 上 remove_file 不会跟进目标）。
                    fs::remove_file(path).unwrap();
                }
                0
            })));
            let report =
                delete_paths(&[link.to_string_lossy().into_owned()], false, &protected()).unwrap();
            set_shell_recycle_mock(None);
            assert_eq!(report.ok, 1, "{:?}", report.entries);
            assert!(fs::symlink_metadata(&link).is_err(), "链接本身必须被处理");
            assert!(target.exists(), "符号链接目标文件必须仍存在（不跟随）");
        }
        Err(err) => {
            eprintln!("未执行：环境无法创建符号链接（{err}），跳过断言");
        }
    }
    let _ = fs::remove_dir_all(&root);
}

/// 10) 500 项整批：500 个 ok，且只有 1 次 Shell 调用。
#[cfg(windows)]
#[test]
fn recycle_500_items_use_single_shell_call() {
    let root = recycle_temp_root("batch-500");
    let mut files = Vec::with_capacity(MAX_OP_PATHS);
    for i in 0..MAX_OP_PATHS {
        let file = root.join(format!("f{i:03}.txt"));
        fs::write(&file, b"x").unwrap();
        files.push(file);
    }
    set_shell_recycle_mock(Some(Box::new(|batch: &[PathBuf]| {
        for path in batch {
            fs::remove_file(path).unwrap();
        }
        0
    })));
    let report = delete_paths(&paths_of(&files), false, &protected()).unwrap();
    let calls = shell_recycle_call_count();
    set_shell_recycle_mock(None);
    assert_eq!(report.attempted, MAX_OP_PATHS);
    assert_eq!(report.ok, MAX_OP_PATHS, "{:?}", report.entries.first());
    assert_eq!(calls, 1, "500 项必须只触发 1 次 Shell 调用");
    let _ = fs::remove_dir_all(&root);
}

/// 11) 多批连续执行：每批各 1 次 Shell 调用，结果互不污染。
#[cfg(windows)]
#[test]
fn recycle_consecutive_batches_do_not_leak_results() {
    let root = recycle_temp_root("batches");
    let make_batch = |prefix: &str| -> (Vec<PathBuf>, Vec<String>) {
        let files: Vec<PathBuf> = (0..200)
            .map(|i| root.join(format!("{prefix}{i:03}.txt")))
            .collect();
        for file in &files {
            fs::write(file, b"x").unwrap();
        }
        let paths = paths_of(&files);
        (files, paths)
    };
    let (first_files, first_paths) = make_batch("a");
    let (second_files, second_paths) = make_batch("b");
    set_shell_recycle_mock(Some(Box::new(|batch: &[PathBuf]| {
        for path in batch {
            fs::remove_file(path).unwrap();
        }
        0
    })));
    let first = delete_paths(&first_paths, false, &protected()).unwrap();
    let calls_after_first = shell_recycle_call_count();
    let second = delete_paths(&second_paths, false, &protected()).unwrap();
    let calls_after_second = shell_recycle_call_count();
    set_shell_recycle_mock(None);
    assert_eq!(calls_after_first, 1);
    assert_eq!(calls_after_second, 2);
    assert_eq!(first.ok, 200);
    assert_eq!(second.ok, 200);
    // 互不污染：各自 entries 只指向自己的输入。
    for (entry, path) in first.entries.iter().zip(first_paths.iter()) {
        assert_eq!(&entry.source, path);
    }
    for (entry, path) in second.entries.iter().zip(second_paths.iter()) {
        assert_eq!(&entry.source, path);
    }
    assert!(first_files.iter().all(|f| !f.exists()));
    assert!(second_files.iter().all(|f| !f.exists()));
    let _ = fs::remove_dir_all(&root);
}

/// 真实回收站批量删除对照：需显式开启，只创建唯一前缀测试文件。
/// 运行：`cargo test --lib recycle_batch_native_bench -- --ignored --nocapture`
/// 会在用户回收站留下 `taskdock-recycle-bench-*` 前缀的测试条目（不清理既有条目）。
#[cfg(windows)]
#[test]
#[ignore = "真实回收站批量删除耗时对照，需 TD_RECYCLE_BATCH_BENCH=1"]
fn recycle_batch_native_bench() {
    if std::env::var("TD_RECYCLE_BATCH_BENCH").as_deref() != Ok("1") {
        println!("MEASURE skipped: TD_RECYCLE_BATCH_BENCH!=1");
        return;
    }
    let root =
        std::env::temp_dir().join(format!("taskdock-recycle-bench-{}", uuid::Uuid::new_v4()));
    fs::create_dir_all(&root).unwrap();
    let mut paths = Vec::new();
    for index in 0..60 {
        let file = root.join(format!("item-{index}.txt"));
        fs::write(&file, b"bench").unwrap();
        paths.push(file.to_string_lossy().into_owned());
    }
    let started = std::time::Instant::now();
    let report = delete_paths(&paths, false, &protected()).unwrap();
    println!(
        "MEASURE recycle_batch items={} ok={} failed={} ms={}",
        report.attempted,
        report.ok,
        report.failed,
        started.elapsed().as_millis()
    );
    assert_eq!(report.ok, 60, "真实回收站批量删除应全部成功");
    let _ = fs::remove_dir_all(&root);
    println!("MEASURE note: 测试条目保留在回收站，前缀 taskdock-recycle-bench-*");
}

// ── 创建 / 重命名 ──────────────────────────────────────────────────

#[test]
fn create_dir_and_file_no_silent_overwrite() {
    let root = temp_root("create");
    fs::create_dir(root.join("newdir")).unwrap();
    let made = create_dir(&root, "newdir");
    assert!(matches!(made, Err(AppError::Conflict(_))));
    fs::write(root.join("exists.txt"), "").unwrap();
    assert!(create_file(&root, "exists.txt").is_err());
    let created = create_file(&root, "新建.md").unwrap();
    assert!(created.exists());
    fs::remove_dir_all(&root).unwrap();
}

#[test]
fn rename_rejects_cross_dir_and_conflict() {
    let root = temp_root("rename");
    fs::create_dir_all(root.join("a")).unwrap();
    fs::write(root.join("a/old.txt"), "").unwrap();
    fs::write(root.join("a/new.txt"), "").unwrap();
    // 重名冲突
    assert!(rename(&root.join("a/old.txt"), "new.txt").is_err());
    // 跨目录名称（含分隔符）拒绝
    assert!(rename(&root.join("a/old.txt"), "..\\old.txt").is_err());
    let renamed = rename(&root.join("a/old.txt"), "renamed.txt").unwrap();
    assert!(renamed.exists());
    assert!(!root.join("a/old.txt").exists());
    fs::remove_dir_all(&root).unwrap();
}

#[test]
fn rename_allows_case_only_change() {
    let root = temp_root("rename-case");
    fs::create_dir_all(&root).unwrap();
    let source = root.join("CaseOnly.txt");
    fs::write(&source, "x").unwrap();
    let renamed = rename(&source, "caseonly.txt").unwrap();
    assert_eq!(
        renamed.file_name().unwrap().to_string_lossy(),
        "caseonly.txt"
    );
    assert!(root.join("caseonly.txt").exists());
    fs::remove_dir_all(&root).unwrap();
}

#[test]
fn batch_rename_allows_case_only_change() {
    let root = temp_root("batch-case");
    fs::create_dir_all(&root).unwrap();
    let source = root.join("CaseOnly.txt");
    fs::write(&source, "x").unwrap();
    let items = vec![BatchRenameItem {
        path: source.to_string_lossy().into_owned(),
        new_name: "caseonly.txt".into(),
    }];
    let report = batch_rename(&items, &[], None);
    assert_eq!(report.ok, 1, "report: {report:?}");
    assert!(root.join("caseonly.txt").exists());
    fs::remove_dir_all(&root).unwrap();
}

// ── 属性 / 签名 / 类别 ─────────────────────────────────────────────

#[test]
fn stat_reports_kind_and_children() {
    let root = temp_root("stat");
    fs::create_dir_all(root.join("d")).unwrap();
    fs::write(root.join("d/f.txt"), "abc").unwrap();
    let stat = stat_path(&root.join("d").to_string_lossy());
    assert_eq!(stat.exists, true);
    assert_eq!(stat.kind, "dir");
    assert_eq!(stat.child_count, Some(1));
    assert!(stat.attributes.contains(&"directory"));
    let stat = stat_path(&root.join("missing").to_string_lossy());
    assert_eq!(stat.exists, false);
    assert!(stat.attributes.is_empty());
    assert_eq!(stat.accessed_ms, None);
    fs::remove_dir_all(&root).unwrap();
}

#[test]
fn attribute_names_maps_bits_without_duplicates() {
    assert_eq!(attribute_names(0), vec!["normal"]);
    let names = attribute_names(FILE_ATTRIBUTE_READONLY | FILE_ATTRIBUTE_HIDDEN);
    assert_eq!(names, vec!["readonly", "hidden"]);
    let names = attribute_names(FILE_ATTRIBUTE_REPARSE_POINT | FILE_ATTRIBUTE_DIRECTORY);
    assert!(names.contains(&"reparse"));
    assert!(names.contains(&"directory"));
    assert!(!names.contains(&"normal"));
}

#[test]
fn dir_signature_tracks_existence() {
    let root = temp_root("sig");
    let sig = dir_signature(&root);
    assert!(sig.exists && sig.is_dir);
    let sig = dir_signature(&root.join("nope"));
    assert!(!sig.exists);
    fs::remove_dir_all(&root).unwrap();
}

#[test]
fn category_mapping_aligns_tones() {
    assert_eq!(category_of(true, false, ""), "folder");
    assert_eq!(category_of(false, true, ""), "link");
    assert_eq!(category_of(false, false, "png"), "image");
    assert_eq!(category_of(false, false, "mp4"), "video");
    assert_eq!(category_of(false, false, "zip"), "archive");
    assert_eq!(category_of(false, false, "rs"), "code");
    assert_eq!(category_of(false, false, "xlsx"), "sheet");
    assert_eq!(category_of(false, false, "exe"), "program");
    assert_eq!(category_of(false, false, "md"), "text");
    assert_eq!(category_of(false, false, "xyz"), "other");
}

// ── P0 安全：路径规范化 / 保护边界 / 重解析点 / 占用与回滚 ─────────────

#[test]
fn normalize_lexical_resolves_dots_separators_and_prefixes() {
    assert_eq!(
        normalize_lexical(Path::new(r"C:\a\..\b")),
        PathBuf::from(r"C:\b")
    );
    assert_eq!(
        normalize_lexical(Path::new(r"C:\a\.\b\")),
        PathBuf::from(r"C:\a\b")
    );
    assert_eq!(
        normalize_lexical(Path::new(r"C:\..")),
        PathBuf::from(r"C:\")
    );
    assert_eq!(
        normalize_lexical(Path::new(r"c:/x/Y")),
        PathBuf::from(r"C:\x\Y")
    );
    assert_eq!(
        normalize_lexical(Path::new(r"\\?\C:\a\b")),
        PathBuf::from(r"C:\a\b")
    );
    assert_eq!(
        normalize_lexical(Path::new(r"\\?\UNC\srv\share\a")),
        PathBuf::from(r"\\srv\share\a")
    );
    assert_eq!(
        normalize_lexical(Path::new(r"\\srv\share")),
        PathBuf::from(r"\\srv\share")
    );
    assert_eq!(
        normalize_lexical(Path::new(r"C:\a\..\..\..")),
        PathBuf::from(r"C:\")
    );
}

#[test]
fn is_under_respects_component_boundary() {
    let root = temp_root("under");
    let prot = root.join("appdata");
    let lookalike = root.join("appdatabackup");
    assert!(is_under(&prot.join("x"), &prot));
    assert!(is_under(&prot, &prot));
    // 前缀相似但分量不同：不在保护内（P0：旧前缀比较会误伤）。
    assert!(!is_under(&lookalike, &prot));
    // `..` 穿越先被词法解析：跳出保护目录的不匹配，落入的匹配。
    assert!(!is_under(&prot.join("..").join("elsewhere"), &prot));
    assert!(is_under(
        &root.join("appdata").join("sub").join("..").join("f"),
        &prot
    ));
    // 大小写与正斜杠分隔符。
    let weird = PathBuf::from(
        prot.to_string_lossy()
            .to_ascii_uppercase()
            .replace('\\', "/"),
    );
    assert!(is_under(&weird.join("f.txt"), &prot));
    fs::remove_dir_all(&root).unwrap();
}

#[test]
fn protected_prefix_lookalike_is_deletable_inner_is_not() {
    let root = temp_root("protedge");
    let prot = root.join("protected");
    let lookalike = root.join("protected-backup");
    fs::create_dir_all(&prot).unwrap();
    fs::create_dir_all(&lookalike).unwrap();
    fs::write(lookalike.join("keep.txt"), "x").unwrap();
    // 相似前缀路径不属于保护目录：允许删除。
    let report = delete_paths(
        &[lookalike.join("keep.txt").to_string_lossy().into_owned()],
        true,
        &[prot.clone()],
    )
    .unwrap();
    assert_eq!(report.ok, 1);
    assert!(!lookalike.join("keep.txt").exists());
    // 保护目录内部：整批拒绝。
    fs::write(prot.join("inner.txt"), "x").unwrap();
    let result = delete_paths(
        &[prot.join("inner.txt").to_string_lossy().into_owned()],
        true,
        &[prot.clone()],
    );
    assert!(matches!(result, Err(AppError::Validation(_))));
    assert!(prot.join("inner.txt").exists());
    fs::remove_dir_all(&root).unwrap();
}

#[test]
fn traversal_into_protected_is_rejected() {
    let root = temp_root("traversal");
    let prot = root.join("protected");
    fs::create_dir_all(prot.join("deep")).unwrap();
    fs::write(prot.join("deep/secret.txt"), "x").unwrap();
    fs::create_dir_all(root.join("unrelated")).unwrap();
    let sneaky = root
        .join("unrelated")
        .join("..")
        .join("protected")
        .join("deep")
        .join("secret.txt");
    let result = delete_paths(
        &[sneaky.to_string_lossy().into_owned()],
        true,
        &[prot.clone()],
    );
    assert!(matches!(result, Err(AppError::Validation(_))));
    assert!(prot.join("deep/secret.txt").exists());
    fs::remove_dir_all(&root).unwrap();
}

#[test]
fn junction_bypass_into_protected_is_rejected() {
    let root = temp_root("juncbypass");
    let prot = root.join("protected");
    fs::create_dir_all(&prot).unwrap();
    fs::write(prot.join("secret.txt"), "x").unwrap();
    let link = root.join("junk");
    if make_junction(&link, &prot) {
        // 目标目录是 junction（真实路径在保护目录内）：写入侧拒绝。
        let result = copy_paths(
            &[root.join("src.txt").to_string_lossy().into_owned()],
            &link,
            Conflict::Rename,
            &[prot.clone()],
        );
        assert!(matches!(result, Err(AppError::Validation(_))));
        let _ = fs::remove_dir(&link);
    } else {
        eprintln!("ENVIRONMENT BLOCKED: junction 创建失败，跳过真实路径断言");
    }
    fs::remove_dir_all(&root).unwrap();
}

#[test]
fn deleting_junction_keeps_target_both_modes() {
    let root = temp_root("juncdel");
    let target = root.join("real-target");
    fs::create_dir_all(&target).unwrap();
    fs::write(target.join("marker.txt"), "keep").unwrap();
    // 回收站删除（permanent=false，SHFileOperationW）：删链接本身，目标完好。
    let link = root.join("to-target");
    if make_junction(&link, &target) {
        let report =
            delete_paths(&[link.to_string_lossy().into_owned()], false, &protected()).unwrap();
        assert_eq!(report.ok, 1, "回收站删除报告: {:?}", report.entries);
        assert!(!link.exists());
        assert!(target.join("marker.txt").exists());
    } else {
        eprintln!("ENVIRONMENT BLOCKED: junction 创建失败，跳过回收站断言");
    }
    // 永久删除：delete_tree 重解析点分支只删链接本身。
    let link2 = root.join("to-target2");
    if make_junction(&link2, &target) {
        let report =
            delete_paths(&[link2.to_string_lossy().into_owned()], true, &protected()).unwrap();
        assert_eq!(report.ok, 1, "永久删除报告: {:?}", report.entries);
        assert!(!link2.exists());
        assert!(target.join("marker.txt").exists());
    }
    assert!(target.join("marker.txt").exists(), "目标目录绝不能被误删");
    fs::remove_dir_all(&root).unwrap();
}

#[test]
fn overwrite_locked_target_keeps_original_data() {
    use std::os::windows::fs::OpenOptionsExt;
    let root = temp_root("ovlock");
    let src_dir = root.join("in");
    fs::create_dir_all(&src_dir).unwrap();
    let src = src_dir.join("new.txt");
    let dst = root.join("new.txt");
    fs::write(&src, "new-content").unwrap();
    fs::write(&dst, "old-content").unwrap();
    // 独占打开目标（share_mode 0）：真实模拟「覆盖复制中途失败」。
    let lock = std::fs::OpenOptions::new()
        .read(true)
        .share_mode(0)
        .open(&dst)
        .unwrap();
    let report = copy_paths(
        &[src.to_string_lossy().into_owned()],
        &root,
        Conflict::Overwrite,
        &protected(),
    )
    .unwrap();
    drop(lock);
    assert_eq!(
        report.failed, 1,
        "覆盖失败必须如实报告: {:?}",
        report.entries
    );
    assert_eq!(
        fs::read_to_string(&dst).unwrap(),
        "old-content",
        "目标原数据必须保留"
    );
    // 解锁后重试成功，且无临时文件残留。
    let report = copy_paths(
        &[src.to_string_lossy().into_owned()],
        &root,
        Conflict::Overwrite,
        &protected(),
    )
    .unwrap();
    assert_eq!(report.ok, 1);
    assert_eq!(fs::read_to_string(&dst).unwrap(), "new-content");
    let leftovers: Vec<_> = fs::read_dir(&root)
        .unwrap()
        .filter_map(|e| e.ok())
        .filter(|e| {
            e.file_name()
                .to_string_lossy()
                .starts_with(".taskdock-tmp-")
        })
        .collect();
    assert!(leftovers.is_empty(), "临时文件必须清理: {leftovers:?}");
    fs::remove_dir_all(&root).unwrap();
}
