//! 暂存架移动/复制安全边界测试。

use super::*;

fn temp_dir(tag: &str) -> PathBuf {
    let dir = std::env::temp_dir().join(format!("td-fsops-{tag}-{}", uuid::Uuid::new_v4()));
    std::fs::create_dir_all(&dir).unwrap();
    dir
}

#[test]
fn rename_no_replace_refuses_to_overwrite_existing_target() {
    let dir = temp_dir("no-replace");
    let src = dir.join("src.txt");
    let dst = dir.join("dst.txt");
    std::fs::write(&src, b"source").unwrap();
    std::fs::write(&dst, b"existing").unwrap();

    let err = rename_no_replace(&src, &dst).unwrap_err();
    assert!(is_already_exists(&err), "unexpected error: {err}");
    // 两边内容都必须保持原样（源未移动、目标未被覆盖）。
    assert_eq!(std::fs::read(&src).unwrap(), b"source");
    assert_eq!(std::fs::read(&dst).unwrap(), b"existing");
    std::fs::remove_dir_all(&dir).ok();
}

#[test]
fn rename_no_replace_moves_when_target_absent() {
    let dir = temp_dir("move-ok");
    let src = dir.join("src.txt");
    let dst = dir.join("dst.txt");
    std::fs::write(&src, b"payload").unwrap();
    rename_no_replace(&src, &dst).unwrap();
    assert!(!src.exists());
    assert_eq!(std::fs::read(&dst).unwrap(), b"payload");
    std::fs::remove_dir_all(&dir).ok();
}

#[test]
fn rename_no_replace_refuses_to_overwrite_existing_directory() {
    let dir = temp_dir("dir-no-replace");
    let src = dir.join("src-dir");
    let dst = dir.join("dst-dir");
    std::fs::create_dir_all(&src).unwrap();
    std::fs::create_dir_all(&dst).unwrap();
    std::fs::write(src.join("a.txt"), b"src").unwrap();
    std::fs::write(dst.join("keep.txt"), b"keep").unwrap();

    let err = rename_no_replace(&src, &dst).unwrap_err();
    // 关键是「绝不覆盖」，具体错误码由系统决定（183 / 5 都代表目标存在）。
    assert!(src.join("a.txt").exists(), "源目录不得被移走");
    assert_eq!(
        std::fs::read(dst.join("keep.txt")).unwrap(),
        b"keep",
        "已有目录与其内容不得被替换（err={err}）"
    );
    std::fs::remove_dir_all(&dir).ok();
}

#[test]
fn copy_commit_never_replaces_file_target_created_after_final_check() {
    let dir = temp_dir("commit-race-file");
    test_support::clear();
    let src = dir.join("a.txt");
    std::fs::write(&src, b"payload").unwrap();
    let out = dir.join("out");
    std::fs::create_dir_all(&out).unwrap();
    let target = out.join("a.txt");
    let part = part_path(&target).unwrap();

    // 目标在最后一次 exists 检查之后、真正提交之前出现（并发方写入）。
    test_support::set_once("target_appears_before_commit");
    let err = copy_with_verify(&src, &part, &target, false).unwrap_err();

    assert!(
        err.to_string().contains("拒绝覆盖") || err.to_string().contains("已存在"),
        "必须以冲突失败而不是静默覆盖: {err}"
    );
    assert_eq!(
        std::fs::read(&target).unwrap(),
        b"racer",
        "绝不能覆盖并发创建的目标文件"
    );
    assert!(!part.exists(), "提交失败后必须回收临时副本");
    std::fs::remove_dir_all(&dir).ok();
}

#[test]
fn copy_commit_never_replaces_directory_target_created_after_final_check() {
    let dir = temp_dir("commit-race-dir");
    test_support::clear();
    let src = dir.join("folder");
    std::fs::create_dir_all(src.join("sub")).unwrap();
    std::fs::write(src.join("sub").join("x.txt"), b"x").unwrap();
    let out = dir.join("out");
    std::fs::create_dir_all(&out).unwrap();
    let target = out.join("folder");
    let part = part_path(&target).unwrap();

    test_support::set_once("target_appears_before_commit");
    let err = copy_with_verify(&src, &part, &target, true).unwrap_err();

    assert!(
        err.to_string().contains("拒绝覆盖") || err.to_string().contains("已存在"),
        "目录提交同样必须 fail-closed: {err}"
    );
    assert_eq!(
        std::fs::read(&target).unwrap(),
        b"racer",
        "不得覆盖目标路径"
    );
    assert!(!part.exists(), "提交失败后必须回收临时副本");
    std::fs::remove_dir_all(&dir).ok();
}

#[test]
fn claim_paths_rejects_same_and_nested_paths_until_released() {
    let dir = temp_dir("claim-tree");
    let tree = dir.join("tree");
    std::fs::create_dir_all(tree.join("sub")).unwrap();
    let child = tree.join("sub").join("a.txt");
    std::fs::write(&child, b"a").unwrap();
    let decoy = dir.join("tree2");
    std::fs::create_dir_all(&decoy).unwrap();
    let other = dir.join("other");
    std::fs::create_dir_all(&other).unwrap();

    let held = claim_paths(&[(tree.clone(), ClaimMode::Exclusive)]).unwrap();
    // 相同路径
    let err = claim_paths(&[(tree.clone(), ClaimMode::Exclusive)]).unwrap_err();
    assert!(err.to_string().contains("父子目录"), "{err}");
    // 后代路径（父目录移动 VS 子文件移动）
    let err = claim_paths(&[(child.clone(), ClaimMode::Exclusive)]).unwrap_err();
    assert!(err.to_string().contains("父子目录"), "{err}");
    // 大小写不同仍是同一路径
    let upper = PathBuf::from(tree.to_string_lossy().to_uppercase());
    assert!(
        claim_paths(&[(upper, ClaimMode::Exclusive)]).is_err(),
        "大小写不敏感"
    );
    // 名字前缀相近但不是祖先：不得误伤无关目录
    let decoy_claim = claim_paths(&[(decoy.clone(), ClaimMode::Exclusive)]).unwrap();
    drop(decoy_claim);
    let other_claim = claim_paths(&[(other.clone(), ClaimMode::Exclusive)]).unwrap();
    drop(other_claim);

    // 释放后立即可再次占用（成功/失败/提前返回都走 Drop）
    drop(held);
    let child_claim = claim_paths(&[(child.clone(), ClaimMode::Exclusive)]).unwrap();
    assert!(
        claim_paths(&[(tree.clone(), ClaimMode::Exclusive)]).is_err(),
        "子路径占用期间父目录同样冲突（双向保护）"
    );
    drop(child_claim);
    assert!(claim_paths(&[(tree.clone(), ClaimMode::Exclusive)]).is_ok());
    std::fs::remove_dir_all(&dir).ok();
}

/// 读写分层：同一稳定目录可以并行写入不同文件；独占目标文件仍互斥。
#[test]
fn shared_directory_claim_allows_parallel_writers() {
    let dir = temp_dir("claim-shared");
    let out = dir.join("out");
    std::fs::create_dir_all(&out).unwrap();

    // 两个批次都只要求目标目录保持原位：允许并行
    let a = claim_paths(&[(out.clone(), ClaimMode::Shared)]).unwrap();
    let b = claim_paths(&[(out.clone(), ClaimMode::Shared)]).unwrap();
    // 各自的最终目标文件独占，互不干扰
    let fa = claim_paths(&[(out.join("a.txt"), ClaimMode::Exclusive)]).unwrap();
    let fb = claim_paths(&[(out.join("b.txt"), ClaimMode::Exclusive)]).unwrap();
    drop((fa, fb, a, b));

    // 同一最终目标：后到者必须冲突
    let first = claim_paths(&[(out.join("same.txt"), ClaimMode::Exclusive)]).unwrap();
    let err = claim_paths(&[(out.join("same.txt"), ClaimMode::Exclusive)]).unwrap_err();
    assert!(err.to_string().contains("冲突"), "{err}");
    drop(first);
    assert!(claim_paths(&[(out.join("same.txt"), ClaimMode::Exclusive)]).is_ok());
    std::fs::remove_dir_all(&dir).ok();
}

/// 目录被独占（正在被移动/删除）时，写入方必须被拒绝；
/// 反过来，正在写入的目录也不能被搬走。
#[test]
fn exclusive_directory_blocks_shared_writers_in_both_directions() {
    let dir = temp_dir("claim-rw");
    let out = dir.join("out");
    std::fs::create_dir_all(out.join("sub")).unwrap();

    let moving = claim_paths(&[(out.clone(), ClaimMode::Exclusive)]).unwrap();
    let err = claim_paths(&[(out.clone(), ClaimMode::Shared)]).unwrap_err();
    assert!(err.to_string().contains("冲突"), "{err}");
    // 祖先独占同样挡住后代写入（把 D:\Archive 搬走会毁掉 D:\Archive\Docs 的写入）
    let err = claim_paths(&[(out.join("sub"), ClaimMode::Shared)]).unwrap_err();
    assert!(err.to_string().contains("冲突"), "{err}");
    drop(moving);

    let writing = claim_paths(&[(out.join("sub"), ClaimMode::Shared)]).unwrap();
    let err = claim_paths(&[(out.clone(), ClaimMode::Exclusive)]).unwrap_err();
    assert!(err.to_string().contains("冲突"), "{err}");
    drop(writing);
    std::fs::remove_dir_all(&dir).ok();
}

/// 一次失败的占用不能留下「部分占用」：要么全占用，要么全不占。
#[test]
fn failed_claim_does_not_partially_reserve_paths() {
    let dir = temp_dir("claim-atomic");
    let busy = dir.join("busy");
    let free = dir.join("free");
    std::fs::create_dir_all(&busy).unwrap();
    std::fs::create_dir_all(&free).unwrap();

    let held = claim_paths(&[(busy.clone(), ClaimMode::Exclusive)]).unwrap();
    let err = claim_paths(&[
        (free.clone(), ClaimMode::Exclusive),
        (busy.clone(), ClaimMode::Exclusive),
    ])
    .unwrap_err();
    assert!(err.to_string().contains("冲突"), "{err}");
    // free 没有被前一次失败留下
    let free_claim = claim_paths(&[(free.clone(), ClaimMode::Exclusive)]).unwrap();
    drop(free_claim);
    drop(held);
    std::fs::remove_dir_all(&dir).ok();
}

fn drop_target_for(
    db: &Db,
    root: &Path,
    dir: &Path,
    mode: &str,
) -> super::super::drop_targets::DropTarget {
    std::fs::create_dir_all(dir).unwrap();
    super::super::drop_targets::create(
        db,
        root,
        "归档",
        &dir.to_string_lossy(),
        true,
        mode,
        "rename",
    )
    .unwrap()
}

/// 目标目录正被其他批次移动时，复制/移动投递都必须整批拒绝（不写任何文件）。
#[test]
fn drop_into_directory_being_moved_is_rejected() {
    let dir = temp_dir("claim-target-move");
    let db = Db::open_in_memory().unwrap();
    let root = dir.join("shelf");
    let src = dir.join("a.txt");
    std::fs::write(&src, b"payload").unwrap();
    let out = dir.join("out");
    let copy_target = drop_target_for(&db, &root, &out, "copy");
    // 同一目录上的「移动模式」配置：直接改内存结构，避免重复路径被 create 拒绝
    let mut move_target = copy_target.clone();
    move_target.op_mode = "move".into();

    let moving = claim_paths(&[(out.clone(), ClaimMode::Exclusive)]).unwrap();
    for target in [&copy_target, &move_target] {
        let err = drop_paths(
            &db,
            &root,
            target,
            &[src.to_string_lossy().into_owned()],
            "b-target-claim",
        )
        .unwrap_err();
        assert!(err.to_string().contains("冲突"), "{err}");
    }
    assert!(src.exists(), "被拒绝的批次不得动源文件");
    assert!(!out.join("a.txt").exists(), "被拒绝的批次不得写目标目录");

    drop(moving);
    let report = drop_paths(
        &db,
        &root,
        &copy_target,
        &[src.to_string_lossy().into_owned()],
        "b-target-claim",
    )
    .unwrap();
    assert_eq!(report.success, 1, "{:?}", report.entries);
    std::fs::remove_dir_all(&dir).ok();
}

/// 另一个批次已在向同一目录复制另一个文件：本批次必须能并行完成，不被无谓串行化。
#[test]
fn parallel_drop_into_same_directory_only_blocks_same_target() {
    let dir = temp_dir("claim-parallel");
    let db = Db::open_in_memory().unwrap();
    let root = dir.join("shelf");
    let a = dir.join("a.txt");
    let b = dir.join("b.txt");
    std::fs::write(&a, b"a").unwrap();
    std::fs::write(&b, b"b").unwrap();
    let out = dir.join("out");
    let target = drop_target_for(&db, &root, &out, "copy");

    // 模拟另一个在途批次：共享目标目录 + 独占 out/a.txt
    let _other_dir = claim_paths(&[(out.clone(), ClaimMode::Shared)]).unwrap();
    let _other_file = claim_paths(&[(out.join("a.txt"), ClaimMode::Exclusive)]).unwrap();

    let report = drop_paths(
        &db,
        &root,
        &target,
        &[b.to_string_lossy().into_owned()],
        "b-parallel",
    )
    .unwrap();
    assert_eq!(
        report.success, 1,
        "不同目标文件必须可并行: {:?}",
        report.entries
    );
    assert_eq!(std::fs::read(out.join("b.txt")).unwrap(), b"b");

    // 同一目标文件则必须冲突（而不是两个批次各写一份）
    let err = drop_paths(
        &db,
        &root,
        &target,
        &[a.to_string_lossy().into_owned()],
        "b-parallel",
    )
    .unwrap();
    assert_eq!(err.failed, 1, "{:?}", err.entries);
    assert!(
        err.entries[0]
            .reason
            .as_deref()
            .unwrap_or("")
            .contains("冲突"),
        "{:?}",
        err.entries
    );
    assert!(a.exists(), "冲突时源文件保持原样");
    std::fs::remove_dir_all(&dir).ok();
}

/// 复制过程中目标目录被外部删除：必须失败并保留源，不得声称成功。
#[test]
fn target_dir_removed_before_commit_keeps_source_and_fails() {
    let dir = temp_dir("claim-dir-removed");
    let db = Db::open_in_memory().unwrap();
    let root = dir.join("shelf");
    let src = dir.join("a.txt");
    std::fs::write(&src, b"payload").unwrap();
    let out = dir.join("out");
    let target = drop_target_for(&db, &root, &out, "copy");

    test_support::clear();
    test_support::set_once("target_dir_removed_before_commit");
    let report = drop_paths(
        &db,
        &root,
        &target,
        &[src.to_string_lossy().into_owned()],
        "b-dir-gone",
    )
    .unwrap();

    assert_eq!(report.success, 0, "{:?}", report.entries);
    assert_eq!(report.failed, 1, "{:?}", report.entries);
    let reason = report.entries[0].reason.as_deref().unwrap_or("");
    assert!(reason.contains("已不存在"), "{reason}");
    assert_eq!(std::fs::read(&src).unwrap(), b"payload", "源文件必须完好");
    std::fs::remove_dir_all(&dir).ok();
}

/// 集成层：父目录正被移动时，同一目录树里的子文件复制必须被拒绝（而不是并发执行）。
#[test]
fn drop_batch_is_rejected_while_parent_directory_is_claimed() {
    let dir = temp_dir("claim-drop");
    let db = Db::open_in_memory().unwrap();
    let root = dir.join("shelf");
    let tree = dir.join("tree");
    std::fs::create_dir_all(&tree).unwrap();
    let child = tree.join("a.txt");
    std::fs::write(&child, b"a").unwrap();
    let out = dir.join("out");
    std::fs::create_dir_all(&out).unwrap();
    let target = super::super::drop_targets::create(
        &db,
        &root,
        "归档",
        &out.to_string_lossy(),
        true,
        "copy",
        "rename",
    )
    .unwrap();

    let held = claim_paths(&[(tree.clone(), ClaimMode::Exclusive)]).unwrap();
    let err = drop_paths(
        &db,
        &root,
        &target,
        &[child.to_string_lossy().into_owned()],
        "b-claim",
    )
    .unwrap_err();
    assert!(err.to_string().contains("父子目录"), "{err}");
    assert!(!out.join("a.txt").exists(), "冲突时不得写入任何文件");

    drop(held);
    let report = drop_paths(
        &db,
        &root,
        &target,
        &[child.to_string_lossy().into_owned()],
        "b-claim",
    )
    .unwrap();
    assert_eq!(report.success, 1, "{:?}", report.entries);
    assert!(out.join("a.txt").exists());
    std::fs::remove_dir_all(&dir).ok();
}

/// 批次失败（校验失败/异常返回）后路径占用必须释放，下一批能正常拿到锁。
#[test]
fn failed_drop_batch_releases_path_claim() {
    let dir = temp_dir("claim-release");
    let db = Db::open_in_memory().unwrap();
    let root = dir.join("shelf");
    let src = dir.join("a.txt");
    std::fs::write(&src, b"payload").unwrap();
    let out = dir.join("out");
    std::fs::create_dir_all(&out).unwrap();
    let target = super::super::drop_targets::create(
        &db,
        &root,
        "归档",
        &out.to_string_lossy(),
        true,
        "copy",
        "rename",
    )
    .unwrap();
    test_support::clear();
    test_support::set_once("copy_corrupt");

    let first = drop_paths(
        &db,
        &root,
        &target,
        &[src.to_string_lossy().into_owned()],
        "b-fail",
    )
    .unwrap();
    assert_eq!(first.failed, 1, "{:?}", first.entries);

    let second = drop_paths(
        &db,
        &root,
        &target,
        &[src.to_string_lossy().into_owned()],
        "b-retry",
    )
    .unwrap();
    assert_eq!(second.success, 1, "{:?}", second.entries);
    assert_eq!(std::fs::read(out.join("a.txt")).unwrap(), b"payload");
    std::fs::remove_dir_all(&dir).ok();
}

#[test]
fn overlaps_shelf_root_rejects_root_ancestor_and_child() {
    let root = temp_dir("shelf-root");
    let child = root.join("files");
    std::fs::create_dir_all(&child).unwrap();
    let other = temp_dir("outside");
    let ancestor = root.parent().unwrap().to_path_buf();

    assert!(overlaps_shelf_root(&root, &root));
    assert!(overlaps_shelf_root(&child, &root));
    assert!(overlaps_shelf_root(&ancestor, &root));
    assert!(!overlaps_shelf_root(&other, &root));
    std::fs::remove_dir_all(&root).ok();
    std::fs::remove_dir_all(&other).ok();
}
