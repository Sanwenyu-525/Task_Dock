//! 文件工作空间测试分片 02/04。

use super::*;

#[test]
fn measure_tree_item_limit_marks_incomplete() {
    let root = temp_root("preview-items");
    let dir = root.join("many");
    fs::create_dir_all(&dir).unwrap();
    for i in 0..5 {
        fs::write(dir.join(format!("f{i}.txt")), "x").unwrap();
    }
    let measure = |max_items: usize| {
        let mut items = 0usize;
        let mut files = 0usize;
        let mut dirs = 0usize;
        let mut bytes = 0u64;
        let mut inaccessible: Vec<String> = Vec::new();
        let complete = measure_tree(
            &dir,
            0,
            &mut items,
            &mut files,
            &mut dirs,
            &mut bytes,
            &mut inaccessible,
            max_items,
        );
        (complete, items, files)
    };
    let (complete, _items, files) = measure(100);
    assert!(complete);
    assert_eq!(files, 5);
    // 条目预算耗尽：不完整，绝不把没读完的部分伪装成完整统计。
    let (complete, _items, files) = measure(3);
    assert!(!complete);
    assert!(files < 5);
    fs::remove_dir_all(&root).unwrap();
}

// ── 预览（文本编码 / 原始字节）──────────────────────────────────────

#[test]
fn read_text_preview_reports_encoding() {
    let root = temp_root("preview-encoding");
    let plain = root.join("plain.txt");
    fs::write(&plain, "hello 你好\n").unwrap();
    let preview = read_text_preview(&plain, 64 * 1024).unwrap();
    assert_eq!(preview.encoding, "UTF-8");
    assert_eq!(preview.content, "hello 你好\n");
    assert!(!preview.truncated);

    let bom = root.join("bom.txt");
    fs::write(
        &bom,
        [&[0xEF, 0xBB, 0xBF][..], "bom 文本".as_bytes()].concat(),
    )
    .unwrap();
    let preview = read_text_preview(&bom, 64 * 1024).unwrap();
    assert_eq!(preview.encoding, "UTF-8 BOM");
    assert_eq!(preview.content, "bom 文本");

    // UTF-16 LE（含 BOM）：以前会因 NUL 被误判为二进制，现在必须正确解码。
    let wide = root.join("wide.txt");
    let mut bytes = vec![0xFF, 0xFE];
    for unit in "中文 UTF-16".encode_utf16() {
        bytes.extend_from_slice(&unit.to_le_bytes());
    }
    fs::write(&wide, &bytes).unwrap();
    let preview = read_text_preview(&wide, 64 * 1024).unwrap();
    assert_eq!(preview.encoding, "UTF-16 LE");
    assert_eq!(preview.content, "中文 UTF-16");

    fs::remove_dir_all(&root).unwrap();
}

#[test]
fn read_text_preview_rejects_binary_without_bom() {
    let root = temp_root("preview-binary");
    let bin = root.join("blob.bin");
    fs::write(&bin, [0u8, 1, 2, 3, 0, 255]).unwrap();
    let err = read_text_preview(&bin, 64 * 1024).unwrap_err();
    assert!(format!("{err:?}").contains("二进制"));
    fs::remove_dir_all(&root).unwrap();
}

#[test]
fn read_text_preview_truncates_at_character_boundary() {
    let root = temp_root("preview-truncate");
    let text = root.join("long.txt");
    // 3 字节汉字重复，确保截断点落在字符中间。
    fs::write(&text, "汉".repeat(20_000)).unwrap();
    let preview = read_text_preview(&text, 16 * 1024).unwrap();
    assert!(preview.truncated);
    assert_eq!(preview.encoding, "UTF-8");
    assert!(!preview.content.ends_with('\u{FFFD}'));
    assert!(preview.content.chars().count() >= 5_000);
    fs::remove_dir_all(&root).unwrap();
}

#[test]
fn read_binary_preview_caps_and_reports_mime() {
    let root = temp_root("preview-binary-cap");
    let pdf = root.join("sample.pdf");
    fs::write(&pdf, vec![0xABu8; 100 * 1024]).unwrap();
    let preview = read_binary_preview(&pdf, 64 * 1024).unwrap();
    assert!(preview.truncated);
    assert_eq!(preview.size, 100 * 1024);
    assert_eq!(preview.mime, "application/pdf");
    // base64 解码后必须正好是上限字节（只读前缀，不整读）。
    let decoded = base64::engine::general_purpose::STANDARD
        .decode(preview.base64.as_bytes())
        .unwrap();
    assert_eq!(decoded.len(), 64 * 1024);
    fs::remove_dir_all(&root).unwrap();
}

// ── 移动 ───────────────────────────────────────────────────────────

#[test]
fn move_file_updates_source_and_target() {
    let root = temp_root("move");
    let src_dir = root.join("src");
    let dst_dir = root.join("dst");
    fs::create_dir_all(&src_dir).unwrap();
    fs::create_dir_all(&dst_dir).unwrap();
    fs::write(src_dir.join("m.txt"), "data").unwrap();
    let report = move_paths(
        &[src_dir.join("m.txt").to_string_lossy().into_owned()],
        &dst_dir,
        Conflict::Rename,
        &protected(),
    )
    .unwrap();
    assert_eq!(report.ok, 1);
    assert!(!src_dir.join("m.txt").exists());
    assert_eq!(fs::read_to_string(dst_dir.join("m.txt")).unwrap(), "data");
    fs::remove_dir_all(&root).unwrap();
}

#[test]
fn move_same_dir_is_skipped() {
    let root = temp_root("samedir");
    let src_dir = root.join("src");
    fs::create_dir_all(&src_dir).unwrap();
    fs::write(src_dir.join("x.txt"), "x").unwrap();
    let report = move_paths(
        &[src_dir.join("x.txt").to_string_lossy().into_owned()],
        &src_dir,
        Conflict::Rename,
        &protected(),
    )
    .unwrap();
    assert_eq!(report.skipped, 1);
    assert!(src_dir.join("x.txt").exists());
    fs::remove_dir_all(&root).unwrap();
}

// ── 删除 ───────────────────────────────────────────────────────────

#[test]
fn permanent_delete_removes_file_and_dir() {
    let root = temp_root("del");
    fs::write(root.join("gone.txt"), "x").unwrap();
    fs::create_dir_all(root.join("tree/deep")).unwrap();
    fs::write(root.join("tree/deep/f.bin"), [0u8; 16]).unwrap();
    let report = delete_paths(
        &[
            root.join("gone.txt").to_string_lossy().into_owned(),
            root.join("tree").to_string_lossy().into_owned(),
        ],
        true,
        &protected(),
    )
    .unwrap();
    assert_eq!(report.ok, 2);
    assert!(!root.join("gone.txt").exists());
    assert!(!root.join("tree").exists());
    fs::remove_dir_all(&root).unwrap();
}

#[test]
fn permanent_delete_rejects_invalid_batch_path_before_deleting_any_file() {
    let root = temp_root("delete-invalid-batch");
    let valid = root.join("keep.txt");
    fs::write(&valid, b"keep me").unwrap();

    let result = delete_paths(
        &[
            valid.to_string_lossy().into_owned(),
            "relative.txt".into(),
        ],
        true,
        &protected(),
    );

    assert!(matches!(result, Err(AppError::Validation(_))));
    assert_eq!(fs::read(&valid).unwrap(), b"keep me");
    fs::remove_dir_all(&root).unwrap();
}

#[test]
fn permanent_delete_rejects_protected_batch_path_before_deleting_any_file() {
    let root = temp_root("delete-protected-batch");
    let valid = root.join("keep.txt");
    let protected_root = root.join("protected");
    let guarded = protected_root.join("keep.txt");
    fs::create_dir_all(&protected_root).unwrap();
    fs::write(&valid, b"normal").unwrap();
    fs::write(&guarded, b"protected").unwrap();

    let paths = [valid.clone(), guarded.clone()].map(|p| p.to_string_lossy().into_owned());
    let result = delete_paths(&paths, true, &[protected_root]);

    assert!(matches!(result, Err(AppError::Validation(_))));
    assert_eq!(fs::read(&valid).unwrap(), b"normal");
    assert_eq!(fs::read(&guarded).unwrap(), b"protected");
    fs::remove_dir_all(&root).unwrap();
}

#[cfg(windows)]
#[test]
fn permanent_delete_removes_dangling_file_link_and_keeps_batch_order() {
    use std::os::windows::fs::symlink_file;

    let root = temp_root("delete-dangling-link");
    let target = root.join("missing-target.txt");
    let missing = root.join("missing-source.txt");
    let link = root.join("dangling-link.txt");
    let normal = root.join("ordinary.txt");
    if let Err(err) = symlink_file(&target, &link) {
        if err.kind() == std::io::ErrorKind::PermissionDenied || err.raw_os_error() == Some(1314) {
            eprintln!("未执行：当前环境无权创建符号链接（{err}）");
            fs::remove_dir(&root).unwrap();
            return;
        }
        panic!("无法创建测试符号链接：{err}");
    }
    assert!(fs::symlink_metadata(&link).unwrap().file_type().is_symlink());
    assert!(!target.exists());
    fs::write(&normal, b"ordinary").unwrap();

    let paths = [missing, link.clone(), normal.clone()].map(|p| p.to_string_lossy().into_owned());
    let report = delete_paths(&paths, true, &protected()).unwrap();

    assert_eq!(report.attempted, 3);
    assert_eq!(report.ok, 2, "{:?}", report.entries);
    assert_eq!(report.failed, 1);
    assert_eq!(report.entries.len(), paths.len());
    for (entry, path) in report.entries.iter().zip(&paths) {
        assert_eq!(&entry.source, path);
    }
    assert_eq!(report.entries[0].status, "failed");
    assert_eq!(report.entries[0].code.as_deref(), Some(FS_OP_SOURCE_MISSING));
    assert_eq!(report.entries[1].status, "ok");
    assert_eq!(report.entries[2].status, "ok");
    assert_eq!(
        fs::symlink_metadata(&link).unwrap_err().kind(),
        std::io::ErrorKind::NotFound
    );
    assert!(!target.exists());
    assert!(!normal.exists());
    fs::remove_dir(&root).unwrap();
}

#[test]
fn delete_refuses_drive_root_and_missing() {
    let root = temp_root("delroot");
    // 根目录拒绝发生在任何删除动作之前（P0：旧实现 components().count()<=1
    // 判断对 `C:\` 失效，靠 ACL 失败偶然中止；现在确定性地拒绝）。
    let report = delete_paths(&["C:\\".to_string()], true, &protected()).unwrap();
    assert_eq!(report.failed, 1);
    assert!(report.entries[0].reason.as_deref().unwrap().contains("根"),);
    // 设备路径直接在校验层拒绝。
    assert!(validate_abs_path(r"\\.\PhysicalDrive0").is_err());
    let report = delete_paths(
        &[root.join("not-there").to_string_lossy().into_owned()],
        true,
        &protected(),
    )
    .unwrap();
    assert_eq!(report.failed, 1);
    fs::remove_dir_all(&root).unwrap();
}

#[test]
fn delete_refuses_protected_dir() {
    let prot = std::env::temp_dir().join("taskdock-fw-protected");
    fs::create_dir_all(&prot).unwrap();
    fs::write(prot.join("x.txt"), "x").unwrap();
    let result = delete_paths(
        &[prot.join("x.txt").to_string_lossy().into_owned()],
        true,
        &protected(),
    );
    // 整批因保护校验失败：ensure_not_protected 直接报 Validation。
    assert!(matches!(result, Err(AppError::Validation(_))));
    let _ = fs::remove_dir_all(&prot);
}

/// P1-D：500 项分批不应再产生 500 次逐文件 Shell 调用。
/// 测试替身只记录批大小，不真正移动文件；逐项复核仍如实失败。
///
/// 对照口径（同一 Shell 入口）：
/// - 旧策略=每项单独调用 → 25 项 = 25 次 `SHFileOperationW`；
/// - 新策略=`delete_paths` 整批一次 → 25 项 = 1 次。
#[cfg(windows)]
#[test]
fn recycle_delete_uses_one_shell_call_for_whole_batch() {
    let root = temp_root("recycle-batch");
    let mut paths = Vec::new();
    for index in 0..25 {
        let file = root.join(format!("entry-{index}.txt"));
        fs::write(&file, b"x").unwrap();
        paths.push(file.to_string_lossy().into_owned());
    }
    let batch_paths: Vec<PathBuf> = paths.iter().map(PathBuf::from).collect();
    let captured = std::sync::Arc::new(Mutex::new(Vec::new()));
    let sink = captured.clone();
    set_shell_recycle_mock(Some(Box::new(move |batch| {
        sink.lock().unwrap().push(batch.len());
        0
    })));
    // 旧策略对照：逐项调用同一 Shell 入口（计数由入口自身累加）。
    for path in &batch_paths {
        let _ = recycle_delete_batch(std::slice::from_ref(path));
    }
    let per_item_calls = shell_recycle_call_count();
    assert_eq!(per_item_calls, 25, "逐项策略必须产生 25 次 Shell 调用");

    // 新策略：整批一次。
    set_shell_recycle_mock(Some(Box::new({
        let sink = captured.clone();
        move |batch| {
            sink.lock().unwrap().push(batch.len());
            0
        }
    })));
    let report = delete_paths(&paths, false, &protected()).unwrap();
    let batch_calls = shell_recycle_call_count();
    set_shell_recycle_mock(None);
    assert_eq!(batch_calls, 1);
    assert!(captured.lock().unwrap().contains(&25));
    // 替身没有真正移动文件：复核必须逐项失败，不能伪造成 ok。
    assert_eq!(report.attempted, 25);
    assert_eq!(report.ok, 0);
    assert_eq!(report.failed, 25);
    fs::remove_dir_all(&root).unwrap();
}

/// 回收站批次保序：缺失项占据自己的下标，其余结果不得错位。
#[cfg(windows)]
#[test]
fn recycle_batch_results_stay_aligned_with_input() {
    let root = temp_root("recycle-order");
    let first = root.join("a.txt");
    fs::write(&first, b"x").unwrap();
    let missing = root.join("missing.txt");
    let second = root.join("b.txt");
    fs::write(&second, b"x").unwrap();
    set_shell_recycle_mock(Some(Box::new(|_| 0)));
    let report = delete_paths(
        &[
            first.to_string_lossy().into_owned(),
            missing.to_string_lossy().into_owned(),
            second.to_string_lossy().into_owned(),
        ],
        false,
        &protected(),
    )
    .unwrap();
    set_shell_recycle_mock(None);
    assert_eq!(report.entries.len(), 3);
    assert!(report.entries[0].source.ends_with("a.txt"));
    assert!(report.entries[1].source.ends_with("missing.txt"));
    assert_eq!(
        report.entries[1].code.as_deref(),
        Some(FS_OP_SOURCE_MISSING)
    );
    assert!(report.entries[2].source.ends_with("b.txt"));
    fs::remove_dir_all(&root).unwrap();
}

#[test]
fn shell_delete_codes_map_to_stable_codes() {
    // DE_* 区间：拒绝访问 / 路径过长 / 源缺失 / 占用 / 只读。
    assert_eq!(shell_delete_code(0x71), FS_OP_ACCESS_DENIED);
    assert_eq!(shell_delete_code(0x78), FS_OP_ACCESS_DENIED);
    assert_eq!(shell_delete_code(0x7A), FS_OP_ACCESS_DENIED);
    assert_eq!(shell_delete_code(0x72), FS_OP_VALIDATION);
    assert_eq!(shell_delete_code(0x74), FS_OP_SOURCE_MISSING);
    assert_eq!(shell_delete_code(0x7C), FS_OP_SOURCE_MISSING);
    assert_eq!(shell_delete_code(0x75), FS_OP_FILE_BUSY);
    assert_eq!(shell_delete_code(0x76), FS_OP_FILE_BUSY);
    // Win32 回传码。
    assert_eq!(shell_delete_code(1223), FS_OP_CANCELLED);
    assert_eq!(shell_delete_code(5), FS_OP_ACCESS_DENIED);
    assert_eq!(shell_delete_code(2), FS_OP_SOURCE_MISSING);
    assert_eq!(shell_delete_code(3), FS_OP_SOURCE_MISSING);
    assert_eq!(shell_delete_code(32), FS_OP_FILE_BUSY);
    assert_eq!(shell_delete_code(33), FS_OP_FILE_BUSY);
    // 未单列的码（含 0：Shell 成功码不是错误码，但映射函数必须稳定）。
    assert_eq!(shell_delete_code(0), FS_OP_IO);
    assert_eq!(shell_delete_code(0x1234), FS_OP_IO);
}

/// 1) 全部成功：mock 真正删除 3 个文件并返回 0 → 3 个 ok。
#[cfg(windows)]
#[test]
fn recycle_all_success_reports_each_item_ok() {
    let root = recycle_temp_root("all-ok");
    let files: Vec<PathBuf> = (0..3).map(|i| root.join(format!("f{i}.txt"))).collect();
    for file in &files {
        fs::write(file, b"x").unwrap();
    }
    set_shell_recycle_mock(Some(Box::new(|batch: &[PathBuf]| {
        for path in batch {
            fs::remove_file(path).unwrap();
        }
        0
    })));
    let report = delete_paths(&paths_of(&files), false, &protected()).unwrap();
    set_shell_recycle_mock(None);
    assert_eq!(report.attempted, 3);
    assert_eq!(report.ok, 3, "{:?}", report.entries);
    assert_eq!(report.failed, 0);
    for (entry, file) in report.entries.iter().zip(files.iter()) {
        assert_eq!(entry.status, "ok");
        assert!(!file.exists(), "mock 已删除的文件不应仍存在");
    }
    let _ = fs::remove_dir_all(&root);
}

/// 2) 全部失败：mock 返回 0x71 且保留文件 → 3 个 failed / ACCESS_DENIED。
#[cfg(windows)]
#[test]
fn recycle_all_failure_reports_access_denied() {
    let root = recycle_temp_root("all-fail");
    let files: Vec<PathBuf> = (0..3).map(|i| root.join(format!("f{i}.txt"))).collect();
    for file in &files {
        fs::write(file, b"x").unwrap();
    }
    set_shell_recycle_mock(Some(Box::new(|_: &[PathBuf]| 0x71)));
    let report = delete_paths(&paths_of(&files), false, &protected()).unwrap();
    set_shell_recycle_mock(None);
    assert_eq!(report.failed, 3);
    for entry in &report.entries {
        assert_eq!(entry.status, "failed");
        assert_eq!(entry.code.as_deref(), Some(FS_OP_ACCESS_DENIED));
        assert_eq!(entry.stage.as_deref(), Some("recycle"));
    }
    for file in &files {
        assert!(file.exists(), "失败条目必须保留在磁盘上");
    }
    let _ = fs::remove_dir_all(&root);
}

/// 3) 部分成功：mock 只删第一个却返回整批错误 → 首个 UNVERIFIED，
///    其余 ACCESS_DENIED；结果与输入下标一一对应（不错位）。
#[cfg(windows)]
#[test]
fn recycle_partial_success_keeps_input_alignment() {
    let root = recycle_temp_root("partial");
    let files: Vec<PathBuf> = (0..3).map(|i| root.join(format!("f{i}.txt"))).collect();
    for file in &files {
        fs::write(file, b"x").unwrap();
    }
    set_shell_recycle_mock(Some(Box::new(|batch: &[PathBuf]| {
        fs::remove_file(&batch[0]).unwrap();
        0x71
    })));
    let paths = paths_of(&files);
    let report = delete_paths(&paths, false, &protected()).unwrap();
    set_shell_recycle_mock(None);
    assert_eq!(report.entries.len(), 3);
    for (entry, path) in report.entries.iter().zip(paths.iter()) {
        assert_eq!(&entry.source, path, "逐项结果必须与输入顺序一致");
    }
    assert_eq!(report.entries[0].status, "failed");
    // 第一个虽已消失，但整批报错：无法确认是本次移入回收站 → 未确认。
    assert_eq!(report.entries[0].code.as_deref(), Some(FS_OP_UNVERIFIED));
    assert_eq!(report.entries[1].code.as_deref(), Some(FS_OP_ACCESS_DENIED));
    assert_eq!(report.entries[2].code.as_deref(), Some(FS_OP_ACCESS_DENIED));
    assert!(!files[0].exists());
    assert!(files[1].exists());
    assert!(files[2].exists());
    assert_eq!(report.ok, 0);
    assert_eq!(report.failed, 3);
    let _ = fs::remove_dir_all(&root);
}

/// 4) 执行前源已消失：Shell 返回 0 → 视为成功（确实已离开原位置）。
#[cfg(windows)]
#[test]
fn recycle_missing_source_with_success_code_is_ok() {
    let root = recycle_temp_root("pre-gone");
    let gone = root.join("gone.txt"); // 从未创建
    set_shell_recycle_mock(Some(Box::new(|_: &[PathBuf]| 0)));
    let results = recycle_delete_batch(std::slice::from_ref(&gone));
    set_shell_recycle_mock(None);
    assert_eq!(results.len(), 1);
    assert!(results[0].is_ok(), "确认不存在 + 整批成功 → ok");
    let _ = fs::remove_dir_all(&root);
}

/// 5) 执行期间被其他程序删除：mock 删除文件但返回 0x71 → UNVERIFIED，不是 ok。
#[cfg(windows)]
#[test]
fn recycle_source_deleted_during_operation_is_unverified() {
    let root = recycle_temp_root("racy-gone");
    let file = root.join("racy.txt");
    fs::write(&file, b"x").unwrap();
    set_shell_recycle_mock(Some(Box::new(|batch: &[PathBuf]| {
        // 模拟「其他进程删掉了它」：Shell 并未报告成功。
        fs::remove_file(&batch[0]).unwrap();
        0x71
    })));
    let results = recycle_delete_batch(std::slice::from_ref(&file));
    set_shell_recycle_mock(None);
    let err = results[0].as_ref().unwrap_err();
    assert_eq!(err.code, FS_OP_UNVERIFIED);
    assert_eq!(err.stage, "recycle");
    let root_text = root.to_string_lossy().into_owned();
    assert!(!err.reason.contains(&root_text), "reason 不得包含完整路径");
    let _ = fs::remove_dir_all(&root);
}

/// 6) 状态不可读：直接单测分类，不改 ACL。
#[test]
fn classify_unknown_state_is_unverified_for_any_code() {
    for code in [0, 0x71, 1223] {
        let err = classify_recycle_outcome(SourceState::Unknown, code, false).unwrap_err();
        assert_eq!(err.code, FS_OP_UNVERIFIED, "code={code} 仍不可证明");
        assert_eq!(err.stage, "recycle");
    }
    // aborted 也不能把「读不到」变成成功或取消。
    let err = classify_recycle_outcome(SourceState::Unknown, 0, true).unwrap_err();
    assert_eq!(err.code, FS_OP_UNVERIFIED);
}
