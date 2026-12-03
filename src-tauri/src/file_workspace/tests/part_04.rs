//! 文件工作空间测试分片 04/04。

use super::*;

#[test]
fn move_overwrite_locked_target_keeps_source_and_original() {
    use std::os::windows::fs::OpenOptionsExt;
    let root = temp_root("mvovlock");
    let src_dir = root.join("in");
    fs::create_dir_all(&src_dir).unwrap();
    let src = src_dir.join("new.txt");
    let dst = root.join("new.txt");
    fs::write(&src, "new-content").unwrap();
    fs::write(&dst, "old-content").unwrap();
    let lock = std::fs::OpenOptions::new()
        .read(true)
        .share_mode(0)
        .open(&dst)
        .unwrap();
    let report = move_paths(
        &[src.to_string_lossy().into_owned()],
        &root,
        Conflict::Overwrite,
        &protected(),
    )
    .unwrap();
    drop(lock);
    assert_eq!(
        report.ok, 0,
        "目标被占用时不能报告移动成功: {:?}",
        report.entries
    );
    assert_eq!(report.failed, 1, "{:?}", report.entries);
    assert!(src.exists(), "落位失败时源文件必须保留");
    assert_eq!(
        fs::read_to_string(&dst).unwrap(),
        "old-content",
        "旧目标不能被提前删除"
    );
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

#[test]
fn move_locked_source_fails_without_half_state() {
    use std::os::windows::fs::OpenOptionsExt;
    let root = temp_root("mvlock");
    let src_dir = root.join("src");
    let dst_dir = root.join("dst");
    fs::create_dir_all(&src_dir).unwrap();
    fs::create_dir_all(&dst_dir).unwrap();
    let f = src_dir.join("busy.txt");
    fs::write(&f, "busy").unwrap();
    let lock = std::fs::OpenOptions::new()
        .read(true)
        .share_mode(0)
        .open(&f)
        .unwrap();
    let report = move_paths(
        &[f.to_string_lossy().into_owned()],
        &dst_dir,
        Conflict::Rename,
        &protected(),
    )
    .unwrap();
    drop(lock);
    assert_eq!(report.failed, 1);
    assert!(f.exists(), "源必须保留");
    assert_eq!(fs::read_to_string(&f).unwrap(), "busy");
    assert!(!dst_dir.join("busy.txt").exists(), "不得留下半个状态");
    fs::remove_dir_all(&root).unwrap();
}

#[test]
fn copy_partial_success_reports_each_entry() {
    let root = temp_root("partial");
    let src_dir = root.join("src");
    let dst_dir = root.join("dst");
    fs::create_dir_all(&src_dir).unwrap();
    fs::create_dir_all(&dst_dir).unwrap();
    fs::write(src_dir.join("good.txt"), "g").unwrap();
    let report = copy_paths(
        &[
            src_dir.join("good.txt").to_string_lossy().into_owned(),
            src_dir.join("missing.txt").to_string_lossy().into_owned(),
        ],
        &dst_dir,
        Conflict::Rename,
        &protected(),
    )
    .unwrap();
    assert_eq!(report.ok, 1);
    assert_eq!(report.failed, 1);
    assert!(dst_dir.join("good.txt").exists());
    fs::remove_dir_all(&root).unwrap();
}

#[test]
fn copy_fresh_failure_leaves_no_partial_target() {
    use std::os::windows::fs::OpenOptionsExt;
    let root = temp_root("copyfreshfail");
    let src_dir = root.join("in");
    fs::create_dir_all(&src_dir).unwrap();
    let src = src_dir.join("busy.txt");
    fs::write(&src, "busy-content").unwrap();
    // 独占锁定源（share_mode 0）：fs::copy 打开源即被拒绝，模拟复制中途失败。
    let lock = std::fs::OpenOptions::new()
        .read(true)
        .share_mode(0)
        .open(&src)
        .unwrap();
    let report = copy_paths(
        &[src.to_string_lossy().into_owned()],
        &root,
        Conflict::Rename,
        &protected(),
    )
    .unwrap();
    drop(lock);
    assert_eq!(
        report.failed, 1,
        "复制失败必须如实报告: {:?}",
        report.entries
    );
    assert!(
        !root.join("busy.txt").exists(),
        "失败的全新目标不得残留半截文件"
    );
    assert!(src.exists(), "源必须完整保留");
    fs::remove_dir_all(&root).unwrap();
}

#[test]
fn copy_depth_limit_keeps_source_intact() {
    let root = temp_root("deep");
    let mut cur = root.clone();
    // 用单字符目录名：70 层 × 2 字符仍在 MAX_PATH(260) 内。
    // 旧夹具用 `d{i}`（4 字符/层 ≈ 290 字符），在 Windows 上先撞到路径长度限制，
    // 被测的「深度上限」永远不会触发，断言必然失败。
    for i in 0..70 {
        cur = cur.join(((b'a' + (i % 26) as u8) as char).to_string());
    }
    fs::create_dir_all(&cur).unwrap();
    fs::write(cur.join("leaf.txt"), "leaf").unwrap();
    let out = root.join("out");
    fs::create_dir_all(&out).unwrap();
    let report = copy_paths(
        &[root.join("a").to_string_lossy().into_owned()],
        &out,
        Conflict::Rename,
        &protected(),
    )
    .unwrap();
    // 深度超限发生在「已经复制了前 64 层」之后：目标目录已有内容，
    // 因此按 partial 上报（内容部分落地 + 原因「已中止」），不是 failed。
    assert_eq!(report.failed, 0);
    assert_eq!(report.partial, 1, "部分复制必须计入 partial，不能算成功");
    assert!(report.entries[0]
        .reason
        .as_deref()
        .unwrap()
        .contains("中止"));
    // D-11：reason 面向用户与诊断日志，不得带出临时根目录/用户目录的绝对路径
    let reason = report.entries[0].reason.clone().unwrap_or_default();
    assert!(
        !reason.contains(&root.to_string_lossy().to_string()),
        "reason 不得泄露绝对路径"
    );
    assert!(cur.join("leaf.txt").exists(), "源必须完整保留");
    fs::remove_dir_all(&root).unwrap();
}

#[test]
fn copy_three_sources_continues_after_bad_item() {
    // D-10：三源批量中的第二项坏掉，第一/第三项仍必须各自处理，整批不得提前中止。
    let root = temp_root("d10copy");
    let src_dir = root.join("src");
    let dst_dir = root.join("dst");
    fs::create_dir_all(&src_dir).unwrap();
    fs::create_dir_all(&dst_dir).unwrap();
    fs::write(src_dir.join("good1.txt"), "one").unwrap();
    fs::write(src_dir.join("good2.txt"), "two").unwrap();
    let report = copy_paths(
        &[
            src_dir.join("good1.txt").to_string_lossy().into_owned(),
            src_dir
                .join("missing-middle.txt")
                .to_string_lossy()
                .into_owned(),
            src_dir.join("good2.txt").to_string_lossy().into_owned(),
        ],
        &dst_dir,
        Conflict::Rename,
        &protected(),
    )
    .unwrap();
    assert_eq!(report.attempted, 3);
    assert_eq!(report.ok, 2, "坏条目不得连坐后续条目");
    assert_eq!(report.failed, 1);
    assert!(dst_dir.join("good1.txt").exists());
    assert!(
        dst_dir.join("good2.txt").exists(),
        "第二项失败后第三项仍须复制"
    );
    assert_eq!(
        fs::read_to_string(dst_dir.join("good2.txt")).unwrap(),
        "two"
    );
    fs::remove_dir_all(&root).unwrap();
}

#[test]
fn move_three_sources_continues_after_bad_item() {
    let root = temp_root("d10move");
    let src_dir = root.join("src");
    let dst_dir = root.join("dst");
    fs::create_dir_all(&src_dir).unwrap();
    fs::create_dir_all(&dst_dir).unwrap();
    fs::write(src_dir.join("m1.txt"), "one").unwrap();
    fs::write(src_dir.join("m2.txt"), "two").unwrap();
    let report = move_paths(
        &[
            src_dir.join("m1.txt").to_string_lossy().into_owned(),
            src_dir
                .join("missing-middle.txt")
                .to_string_lossy()
                .into_owned(),
            src_dir.join("m2.txt").to_string_lossy().into_owned(),
        ],
        &dst_dir,
        Conflict::Rename,
        &protected(),
    )
    .unwrap();
    assert_eq!(report.ok, 2, "移动批次同样逐条独立");
    assert_eq!(report.failed, 1);
    assert!(dst_dir.join("m1.txt").exists() && dst_dir.join("m2.txt").exists());
    assert!(!src_dir.join("m1.txt").exists() && !src_dir.join("m2.txt").exists());
    fs::remove_dir_all(&root).unwrap();
}

#[test]
fn tmp_display_name_never_leaks_directory() {
    // D-11：失败原因里只允许出现临时文件名，不允许整个 Windows 用户目录。
    let tmp = Path::new(r"C:\Users\ASUS\AppData\Local\Temp\taskdock\..taskdock-tmp-123-a.txt");
    assert_eq!(tmp_display_name(tmp), "..taskdock-tmp-123-a.txt");
    assert!(!tmp_display_name(tmp).contains("Users"));
    assert!(!tmp_display_name(tmp).contains("\\"));
    assert_eq!(
        tmp_display_name(Path::new("C:\\")),
        "临时文件",
        "无文件名时用占位词"
    );
}

#[test]
fn move_dir_into_own_subtree_rejected() {
    let root = temp_root("mvsub");
    let src_dir = root.join("src");
    fs::create_dir_all(src_dir.join("inner")).unwrap();
    fs::write(src_dir.join("inner/f.txt"), "f").unwrap();
    let report = move_paths(
        &[src_dir.to_string_lossy().into_owned()],
        &src_dir.join("inner"),
        Conflict::Rename,
        &protected(),
    )
    .unwrap();
    assert_eq!(report.failed, 1);
    assert!(src_dir.join("inner/f.txt").exists());
    fs::remove_dir_all(&root).unwrap();
}

#[cfg(windows)]
#[test]
fn round3_cancel_inside_native_copy_preserves_existing_target() {
    let root = temp_root("native-copy-cancel");
    let src = root.join("source.bin");
    let dst = root.join("target.bin");
    fs::write(&src, vec![42; 8 * 1024 * 1024]).unwrap();
    fs::write(&dst, b"original").unwrap();
    let calls = std::cell::Cell::new(0);
    let error = copy_file(&src, &dst, Conflict::Overwrite, &|| {
        calls.set(calls.get() + 1);
        calls.get() >= 2
    })
    .unwrap_err();
    assert_eq!(error.code, FS_OP_CANCELLED);
    assert!(
        calls.get() >= 3,
        "native copy invoked cancellation before returning"
    );
    assert_eq!(fs::read(&dst).unwrap(), b"original");
    assert_eq!(fs::metadata(&src).unwrap().len(), 8 * 1024 * 1024);
    assert_eq!(fs::read_dir(&root).unwrap().count(), 2);
    assert!(root.starts_with(std::env::temp_dir()));
    fs::remove_dir_all(root).unwrap();
}

#[test]
fn round3_no_replace_preserves_concurrent_target_and_source() {
    let root = temp_root("copy-no-replace");
    let src = root.join("source.txt");
    let dst = root.join("target.txt");
    fs::write(&src, b"source").unwrap();
    let injected = std::cell::Cell::new(false);
    let result = copy_file(&src, &dst, Conflict::Rename, &|| {
        if !injected.get() && fs::read_dir(&root).unwrap().count() > 1 {
            fs::write(&dst, b"concurrent").unwrap();
            injected.set(true);
        }
        false
    });
    assert!(result.is_err());
    assert!(injected.get());
    assert_eq!(fs::read(&dst).unwrap(), b"concurrent");
    assert_eq!(fs::read(&src).unwrap(), b"source");
    assert_eq!(fs::read_dir(&root).unwrap().count(), 2);
    assert!(root.starts_with(std::env::temp_dir()));
    fs::remove_dir_all(root).unwrap();
}

#[test]
fn backend_round2_exhausted_copy_budget_returns_error_instead_of_panicking() {
    let root = temp_root("zero-budget");
    let source = root.join("source");
    fs::create_dir_all(&source).unwrap();
    fs::write(source.join("keep.txt"), "keep").unwrap();
    let mut budget = 0;
    assert!(copy_dir(
        &source,
        &root.join("first"),
        0,
        &mut budget,
        &|| false,
        Conflict::Rename
    )
    .is_err());
    assert!(copy_dir(
        &source,
        &root.join("second"),
        0,
        &mut budget,
        &|| false,
        Conflict::Rename
    )
    .is_err());
    assert!(source.join("keep.txt").exists());
    assert!(root.starts_with(std::env::temp_dir()));
    fs::remove_dir_all(root).unwrap();
}

#[test]
fn backend_round2_transfers_cancel_between_items_and_keep_unprocessed_sources() {
    use std::cell::RefCell;
    use std::sync::atomic::{AtomicBool, Ordering};
    for moving in [false, true] {
        let root = temp_root("cancel-transfer");
        let source = root.join("src");
        let target = root.join("dst");
        fs::create_dir_all(&source).unwrap();
        fs::create_dir_all(&target).unwrap();
        for name in ["a.txt", "b.txt", "c.txt"] {
            fs::write(source.join(name), name).unwrap();
        }
        let paths: Vec<_> = ["a.txt", "b.txt", "c.txt"]
            .iter()
            .map(|name| source.join(name).to_string_lossy().into_owned())
            .collect();
        let cancel = AtomicBool::new(false);
        let notified = RefCell::new(Vec::new());
        let progress = |entry: &FsEntryReport| {
            notified.borrow_mut().push(entry.source.clone());
            cancel.store(true, Ordering::SeqCst);
        };
        let run = if moving {
            super::move_paths_with_progress
        } else {
            super::copy_paths_with_progress
        };
        let report = run(
            &paths,
            &target,
            Conflict::Rename,
            None,
            &[],
            &|| cancel.load(Ordering::SeqCst),
            &progress,
        )
        .unwrap();
        assert_eq!(report.ok, 1);
        assert_eq!(*notified.borrow(), vec![paths[0].clone()]);
        assert!(target.join("a.txt").exists());
        assert!(!target.join("b.txt").exists());
        assert!(source.join("b.txt").exists() && source.join("c.txt").exists());
        assert_eq!(source.join("a.txt").exists(), !moving);
        assert!(root.starts_with(std::env::temp_dir()));
        fs::remove_dir_all(root).unwrap();
    }
}

#[test]
fn backend_round2_batch_rename_cancel_keeps_unprocessed_names() {
    use std::sync::atomic::{AtomicBool, Ordering};
    let root = temp_root("rename-cancel");
    for name in ["a.txt", "b.txt"] {
        fs::write(root.join(name), name).unwrap();
    }
    let items: Vec<_> = ["a.txt", "b.txt"]
        .iter()
        .map(|name| BatchRenameItem {
            path: root.join(name).to_string_lossy().into_owned(),
            new_name: format!("new-{name}"),
        })
        .collect();
    let cancel = AtomicBool::new(false);
    let report = super::batch_rename_with_progress(
        &items,
        &[],
        Some("rename-test".into()),
        &|| cancel.load(Ordering::SeqCst),
        &|_| {
            cancel.store(true, Ordering::SeqCst);
        },
    );
    assert_eq!(report.ok, 1);
    assert_eq!(report.operation_id, "rename-test");
    assert!(root.join("new-a.txt").exists() && root.join("b.txt").exists());
    assert!(!root.join("a.txt").exists() && !root.join("new-b.txt").exists());
    assert!(root.starts_with(std::env::temp_dir()));
    fs::remove_dir_all(root).unwrap();
}

#[test]
fn backend_round2_nested_junction_never_claims_complete_copy() {
    let root = temp_root("nested-junction");
    let source = root.join("source");
    let target = root.join("target");
    let external = root.join("external");
    for path in [&source, &target, &external] {
        fs::create_dir_all(path).unwrap();
    }
    fs::write(external.join("keep.txt"), "keep").unwrap();
    let link = source.join("link");
    assert!(
        make_junction(&link, &external),
        "测试环境必须能创建 junction"
    );
    let report = crate::file_workspace::copy_paths(
        &[source.to_string_lossy().into_owned()],
        &target,
        Conflict::Rename,
        None,
        &[],
    )
    .unwrap();
    assert_eq!(report.ok, 0);
    assert_eq!(report.failed + report.partial, 1);
    assert!(external.join("keep.txt").exists());
    fs::remove_dir(&link).unwrap();
    assert!(root.starts_with(std::env::temp_dir()));
    fs::remove_dir_all(root).unwrap();
}

#[test]
fn batch_rename_success_and_partial_failure_are_reported() {
    let root = temp_root("batchrn");
    fs::create_dir_all(&root).unwrap();
    fs::write(root.join("a.txt"), "a").unwrap();
    fs::write(root.join("b.txt"), "b").unwrap();
    let report = batch_rename(
        &[
            BatchRenameItem {
                path: root.join("a.txt").to_string_lossy().into_owned(),
                new_name: "001.txt".into(),
            },
            BatchRenameItem {
                path: root.join("b.txt").to_string_lossy().into_owned(),
                new_name: "bad/name.txt".into(),
            },
        ],
        &protected(),
        None,
    );
    assert_eq!(report.ok, 1);
    assert_eq!(report.failed, 1);
    assert!(root.join("001.txt").exists());
    assert!(root.join("b.txt").exists(), "失败项不能被静默删除或覆盖");
    fs::remove_dir_all(&root).unwrap();
}

#[test]
fn batch_rename_duplicate_targets_are_all_rejected_before_write() {
    let root = temp_root("batchdup");
    fs::create_dir_all(&root).unwrap();
    fs::write(root.join("a.txt"), "a").unwrap();
    fs::write(root.join("b.txt"), "b").unwrap();
    let report = batch_rename(
        &[
            BatchRenameItem {
                path: root.join("a.txt").to_string_lossy().into_owned(),
                new_name: "same.txt".into(),
            },
            BatchRenameItem {
                path: root.join("b.txt").to_string_lossy().into_owned(),
                new_name: "same.txt".into(),
            },
        ],
        &protected(),
        None,
    );
    assert_eq!(report.ok, 0);
    assert_eq!(report.failed, 2, "整组重复目标必须在执行前拒绝");
    assert!(root.join("a.txt").exists() && root.join("b.txt").exists());
    fs::remove_dir_all(&root).unwrap();
}

#[test]
fn batch_rename_existing_target_is_conflict_without_overwrite() {
    let root = temp_root("batchconf");
    fs::create_dir_all(&root).unwrap();
    fs::write(root.join("a.txt"), "a").unwrap();
    fs::write(root.join("target.txt"), "keep").unwrap();
    let report = batch_rename(
        &[BatchRenameItem {
            path: root.join("a.txt").to_string_lossy().into_owned(),
            new_name: "target.txt".into(),
        }],
        &protected(),
        None,
    );
    assert_eq!(report.ok, 0);
    assert_eq!(report.failed, 1);
    assert_eq!(fs::read_to_string(root.join("target.txt")).unwrap(), "keep");
    fs::remove_dir_all(&root).unwrap();
}

#[test]
fn hash_files_distinguishes_content_and_rejects_directory() {
    let root = temp_root("hash");
    fs::create_dir_all(root.join("d")).unwrap();
    fs::write(root.join("same1.txt"), "same").unwrap();
    fs::write(root.join("same2.txt"), "same").unwrap();
    fs::write(root.join("diff.txt"), "different").unwrap();
    let entries = hash_files(
        &[
            root.join("same1.txt").to_string_lossy().into_owned(),
            root.join("same2.txt").to_string_lossy().into_owned(),
            root.join("diff.txt").to_string_lossy().into_owned(),
            root.join("d").to_string_lossy().into_owned(),
        ],
        &protected(),
    );
    assert_eq!(entries[0].hash, entries[1].hash);
    assert_ne!(entries[0].hash, entries[2].hash);
    assert!(entries[3].error.is_some(), "目录不参与文件哈希");
    fs::remove_dir_all(&root).unwrap();
}

/// 大目录分页性能基线（2026-12-01 专项）。
///
/// 目的：确认真实 `list_dir` 在 100,000 条目内是否需要「后端枚举会话/游标分页」。
/// 当前实现每页重新 `read_dir` 并跳过 offset 之前条目；被跳过的条目只做迭代、
/// 不取 metadata，因此重复扫描成本主要是目录项迭代。默认 `#[ignore]`，
/// 避免普通回归真造 10 万文件。
///
/// 手动执行（Windows 真机）：
/// `cargo test --manifest-path src-tauri/Cargo.toml file_workspace::tests::part_04::list_dir_100k_paging_baseline -- --ignored --nocapture`
#[test]
#[ignore = "手动性能基线：会创建 100,000 个临时文件"]
fn list_dir_100k_paging_baseline() {
    use std::time::Instant;
    const N: usize = 100_000;

    let root = temp_root("perf-100k");
    let create_start = Instant::now();
    for index in 0..N {
        fs::write(root.join(format!("f{index:06}.txt")), b"x").unwrap();
    }
    let create_ms = create_start.elapsed().as_millis();

    let start = Instant::now();
    let mut offset = 0usize;
    let mut total = 0usize;
    let mut pages = 0usize;
    let mut slowest_page_ms = 0u128;
    loop {
        let page_start = Instant::now();
        let page = list_dir(&root, false, offset).unwrap();
        slowest_page_ms = slowest_page_ms.max(page_start.elapsed().as_millis());
        pages += 1;
        total += page.entries.len();
        if !page.has_more {
            break;
        }
        assert!(page.next_offset > offset, "分页停滞：nextOffset 未推进");
        offset = page.next_offset;
        assert!(pages < 64, "分页不收敛");
    }
    let elapsed = start.elapsed();

    println!(
        "[perf] create={create_ms}ms pages={pages} entries={total} total={}ms slowest_page={slowest_page_ms}ms",
        elapsed.as_millis()
    );
    assert_eq!(total, N, "100k 目录分页并集必须完整");
    // 宽松上限：真出现病理性退化（秒级以上单页 / 分钟级总耗时）必须暴露。
    assert!(
        elapsed.as_secs() < 60,
        "100k 分页耗时异常：{}ms",
        elapsed.as_millis()
    );
    fs::remove_dir_all(&root).unwrap();
}
