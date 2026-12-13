//! Regression tests for per-source transfer decisions.
use super::*;

fn temp_root(tag: &str) -> PathBuf {
    let dir = std::env::temp_dir().join(format!(
        "taskdock-transfer-{tag}-{}",
        uuid::Uuid::new_v4().simple()
    ));
    fs::create_dir(&dir).unwrap();
    dir
}

#[test]
fn mixed_transfer_decisions_preserve_skipped_and_reject_changed_overwrite() {
    let root = temp_root("transfer-mixed");
    let src = root.join("src");
    let dst = root.join("dst");
    fs::create_dir_all(&src).unwrap();
    fs::create_dir_all(&dst).unwrap();
    let names = ["skip.txt", "keep.txt", "replace.txt", "changed.txt"];
    let paths: Vec<_> = names
        .iter()
        .map(|name| {
            let path = src.join(name);
            fs::write(&path, "incoming").unwrap();
            fs::write(dst.join(name), "original").unwrap();
            path.to_string_lossy().into_owned()
        })
        .collect();
    let mode = [
        ("skip", None),
        ("rename", None),
        ("overwrite", transfer_identity(&dst.join("replace.txt"))),
        ("overwrite", transfer_identity(&dst.join("changed.txt"))),
    ];
    let details: Vec<_> = paths
        .iter()
        .zip(mode)
        .map(|(source, (strategy, identity))| TransferDecision {
            source: source.clone(),
            strategy: strategy.into(),
            target_identity: identity,
        })
        .collect();
    let decisions = TransferDecisions::new(&paths, &details).unwrap();
    fs::rename(dst.join("changed.txt"), dst.join("prior-version.txt")).unwrap();
    fs::write(dst.join("changed.txt"), "different object").unwrap();
    let report = move_paths_with_decisions(
        &paths,
        &dst,
        Conflict::Rename,
        None,
        &[root.join("protected")],
        &|| false,
        &|_| {},
        Some(&decisions),
    )
    .unwrap();
    assert_eq!((report.ok, report.skipped, report.failed), (2, 1, 1));
    assert!(src.join("skip.txt").exists());
    assert!(src.join("changed.txt").exists());
    assert!(!src.join("replace.txt").exists());
    assert_eq!(
        fs::read_to_string(dst.join("changed.txt")).unwrap(),
        "different object"
    );
    assert_eq!(
        fs::read_to_string(dst.join("replace.txt")).unwrap(),
        "incoming"
    );
    assert_eq!(
        fs::read_to_string(dst.join("keep.txt")).unwrap(),
        "original"
    );
    assert_eq!(
        fs::read_to_string(dst.join("keep (2).txt")).unwrap(),
        "incoming"
    );
    fs::remove_dir_all(&root).unwrap();
}

#[test]
fn transfer_decisions_reject_duplicate_target_overwrite_and_unlisted_source() {
    let root = temp_root("transfer-validate");
    let one = root
        .join("a")
        .join("same.txt")
        .to_string_lossy()
        .into_owned();
    let two = root
        .join("b")
        .join("SAME.txt")
        .to_string_lossy()
        .into_owned();
    let overwrite = TransferDecision {
        source: one.clone(),
        strategy: "overwrite".into(),
        target_identity: Some("1:2:3:4".into()),
    };
    assert!(TransferDecisions::new(&[one.clone(), two], &[overwrite]).is_err());
    let foreign = TransferDecision {
        source: root.join("outside").to_string_lossy().into_owned(),
        strategy: "rename".into(),
        target_identity: None,
    };
    assert!(TransferDecisions::new(&[one], &[foreign]).is_err());
    fs::remove_dir_all(&root).unwrap();
}

#[cfg(windows)]
#[test]
fn copy_skip_preserves_target_created_while_file_is_staged() {
    use crate::file_workspace::{stage, transfer};
    use std::cell::RefCell;

    let root = std::env::temp_dir().join(format!("taskdock-fw-copy-race-{}", uuid::Uuid::new_v4()));
    fs::create_dir(&root).unwrap();
    let source = root.join("source.txt");
    let target = root.join("target.txt");
    fs::write(&source, b"original source").unwrap();

    let competing_write = RefCell::new(None);
    let never_cancel = || {
        // The first poll is before staging. Later polls can observe the
        // operation's private data file before the final no-replace commit.
        let data_exists = fs::read_dir(&root).ok().into_iter().flatten().flatten().any(|entry| {
            entry.file_name().to_string_lossy().starts_with(stage::STAGE_PREFIX)
                && entry.path().join(stage::DATA_FILE).is_file()
        });
        let has_write = competing_write.borrow().is_some();
        if !has_write && data_exists {
            *competing_write.borrow_mut() = Some(fs::write(&target, b"late target"));
        }
        false
    };
    let result = transfer::copy_file_guarded(&source, &target, Conflict::Skip, &never_cancel, None);

    competing_write.into_inner().expect("poll observed the staged data").unwrap();
    let error = result.expect_err("a late target must not be replaced");
    assert_eq!(error.code, transfer::FS_OP_CONFLICT);
    assert_eq!(error.stage, "transfer");
    assert_eq!(fs::read(&source).unwrap(), b"original source");
    assert_eq!(fs::read(&target).unwrap(), b"late target");
    assert_eq!(fs::read_dir(&root).unwrap().count(), 2, "staging is cleaned up");
    fs::remove_file(&source).unwrap();
    fs::remove_file(&target).unwrap();
    fs::remove_dir(&root).unwrap();
}
