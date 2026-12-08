use super::*;
use std::cell::Cell;

struct Files {
    root: PathBuf,
    candidate: PathBuf,
}
impl Files {
    fn new() -> Self {
        let root =
            std::env::temp_dir().join(format!("taskdock-g02-files-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(&root).unwrap();
        let candidate = root.join("candidate.bin");
        std::fs::write(&candidate, b"same length candidate A").unwrap();
        Self { root, candidate }
    }
    fn prepare(&self) -> PreparedArtifact {
        prepare_artifact(
            self.root.to_str().unwrap(),
            self.candidate.to_str().unwrap(),
        )
        .unwrap()
    }
    fn observe(&self) -> ArtifactObservation {
        self.prepare().observe(&AtomicBool::new(false)).unwrap()
    }
}
impl Drop for Files {
    fn drop(&mut self) {
        let _ = std::fs::remove_dir_all(&self.root);
    }
}
fn failure<T>(result: ReadResult<T>) -> ArtifactReadError {
    match result {
        Err(error) => error,
        Ok(_) => panic!("expected a safe-read failure"),
    }
}

#[test]
fn equal_length_preserved_mtime_edits_hash_real_bytes_and_original_content_can_recover() {
    let f = Files::new();
    let original = f.observe();
    let (original_sha, original_identity) = (original.sha256.clone(), original.identity.clone());
    drop(original);
    let timestamp = std::fs::metadata(&f.candidate).unwrap().modified().unwrap();
    std::fs::write(&f.candidate, b"same length candidate B").unwrap();
    File::options()
        .write(true)
        .open(&f.candidate)
        .unwrap()
        .set_modified(timestamp)
        .unwrap();
    assert_eq!(
        std::fs::metadata(&f.candidate).unwrap().modified().unwrap(),
        timestamp
    );
    let changed = f.observe();
    assert_ne!(changed.identity, original_identity);
    assert_ne!(changed.sha256, original_sha);
    assert_eq!(
        changed.sha256,
        format!("{:x}", Sha256::digest(b"same length candidate B"))
    );
    drop(changed);
    std::fs::write(&f.candidate, b"same length candidate A").unwrap();
    assert_eq!(
        f.observe().sha256,
        original_sha,
        "fresh SHA permits recovery without rewriting receipts"
    );
}

#[test]
fn same_path_same_bytes_replacement_changes_identity_but_reverification_uses_content() {
    let f = Files::new();
    let original = f.observe();
    let (identity, digest) = (original.identity.clone(), original.sha256.clone());
    drop(original);
    let timestamp = std::fs::metadata(&f.candidate).unwrap().modified().unwrap();
    std::fs::rename(&f.candidate, f.root.join("original.bin")).unwrap();
    std::fs::write(&f.candidate, b"same length candidate A").unwrap();
    File::options()
        .write(true)
        .open(&f.candidate)
        .unwrap()
        .set_modified(timestamp)
        .unwrap();
    let replacement = f.observe();
    assert_ne!(replacement.identity, identity);
    assert_eq!(
        replacement.sha256, digest,
        "new identity alone cannot establish a digest mismatch"
    );
}

#[test]
fn missing_moved_and_restored_files_are_probed_at_the_registered_path() {
    let f = Files::new();
    let original_sha = f.observe().sha256;
    let moved = f.root.join("moved.bin");
    std::fs::rename(&f.candidate, &moved).unwrap();
    assert_eq!(
        failure(prepare_artifact(
            f.root.to_str().unwrap(),
            f.candidate.to_str().unwrap()
        ))
        .status,
        "missing"
    );
    std::fs::rename(&moved, &f.candidate).unwrap();
    assert_eq!(f.observe().sha256, original_sha);
    std::fs::remove_file(&f.candidate).unwrap();
    assert_eq!(
        failure(prepare_artifact(
            f.root.to_str().unwrap(),
            f.candidate.to_str().unwrap()
        ))
        .status,
        "missing"
    );
}

#[test]
fn outside_paths_are_untrusted_and_directories_are_blocked() {
    let f = Files::new();
    let outside = f.root.with_extension("outside.bin");
    std::fs::write(&outside, b"outside").unwrap();
    let error = failure(prepare_artifact(
        f.root.to_str().unwrap(),
        outside.to_str().unwrap(),
    ));
    std::fs::remove_file(outside).unwrap();
    assert_eq!(error.status, "untrusted");
    let absent_outside = f.root.with_extension("missing.bin");
    assert_eq!(
        failure(prepare_artifact(
            f.root.to_str().unwrap(),
            absent_outside.to_str().unwrap()
        ))
        .status,
        "untrusted"
    );
    let escape = f.root.join("..").join(absent_outside.file_name().unwrap());
    assert_eq!(
        failure(prepare_artifact(
            f.root.to_str().unwrap(),
            escape.to_str().unwrap()
        ))
        .status,
        "untrusted"
    );
    let directory = f.root.join("directory");
    std::fs::create_dir(&directory).unwrap();
    assert_eq!(
        failure(prepare_artifact(
            f.root.to_str().unwrap(),
            directory.to_str().unwrap()
        ))
        .status,
        "blocked"
    );
}

#[test]
fn streaming_reads_multiple_bounded_chunks_and_matches_the_whole_file_sha() {
    let f = Files::new();
    let bytes: Vec<u8> = (0..(64 * 1024 * 3 + 17))
        .map(|index| (index % 251) as u8)
        .collect();
    std::fs::write(&f.candidate, &bytes).unwrap();
    let mut chunks = 0;
    let observed = f
        .prepare()
        .observe_with(
            &AtomicBool::new(false),
            Instant::now() + CHECK_TIMEOUT,
            Instant::now,
            || {
                chunks += 1;
            },
        )
        .unwrap();
    assert!(
        chunks >= 4,
        "the reader must not read the full file into one buffer"
    );
    assert_eq!(observed.size, bytes.len() as i64);
    assert_eq!(observed.sha256, format!("{:x}", Sha256::digest(&bytes)));
    observed
        .ensure_current(f.root.to_str().unwrap(), f.candidate.to_str().unwrap())
        .unwrap();
}

#[test]
fn cancellation_before_or_during_read_does_not_publish_a_digest_and_releases_handles() {
    let f = Files::new();
    let cancel = AtomicBool::new(true);
    let cancelled = failure(f.prepare().observe(&cancel));
    assert_eq!(cancelled.status, "blocked");
    assert!(cancelled.error.user_message().contains("取消"));
    cancel.store(false, Ordering::Release);
    let mut chunks = 0;
    let cancelled = failure(f.prepare().observe_with(
        &cancel,
        Instant::now() + CHECK_TIMEOUT,
        Instant::now,
        || {
            chunks += 1;
            cancel.store(true, Ordering::Release);
        },
    ));
    assert_eq!(chunks, 1);
    assert_eq!(cancelled.status, "blocked");
    std::fs::write(&f.candidate, b"after cancellation").unwrap();
    assert_eq!(
        f.observe().sha256,
        format!("{:x}", Sha256::digest(b"after cancellation"))
    );
}

#[test]
fn deadline_before_and_during_streaming_is_deterministic_without_sleeping() {
    let f = Files::new();
    let start = Instant::now();
    let mut chunks = 0;
    let expired = failure(f.prepare().observe_with(
        &AtomicBool::new(false),
        start,
        || start,
        || {
            chunks += 1;
        },
    ));
    assert_eq!(chunks, 0);
    assert_eq!(expired.status, "blocked");
    assert!(expired.error.user_message().contains("60 秒"));
    let clock = Cell::new(start);
    let deadline = start + CHECK_TIMEOUT;
    let expired = failure(f.prepare().observe_with(
        &AtomicBool::new(false),
        deadline,
        || clock.get(),
        || {
            chunks += 1;
            clock.set(deadline);
        },
    ));
    assert_eq!(chunks, 1);
    assert_eq!(expired.status, "blocked");
    std::fs::write(&f.candidate, b"after timeout").unwrap();
    assert_eq!(
        f.observe().sha256,
        format!("{:x}", Sha256::digest(b"after timeout"))
    );
}

#[cfg(windows)]
#[test]
fn held_proofs_reject_real_write_delete_replace_and_project_directory_rename() {
    let f = Files::new();
    let moved_root = f.root.with_extension("moved");
    let moved_file = f.root.join("moved.bin");
    let mut attempts = 0;
    let proof = f
        .prepare()
        .observe_with(
            &AtomicBool::new(false),
            Instant::now() + CHECK_TIMEOUT,
            Instant::now,
            || {
                attempts += 1;
                assert!(std::fs::write(&f.candidate, b"same length candidate B").is_err());
                assert!(std::fs::rename(&f.candidate, &moved_file).is_err());
                assert!(std::fs::rename(&f.root, &moved_root).is_err());
            },
        )
        .unwrap();
    assert!(attempts > 0);
    assert!(std::fs::remove_file(&f.candidate).is_err());
    proof
        .ensure_current(f.root.to_str().unwrap(), f.candidate.to_str().unwrap())
        .unwrap();
    drop(proof);
    std::fs::write(&f.candidate, b"same length candidate B").unwrap();
    std::fs::rename(&f.candidate, moved_file).unwrap();
}

#[cfg(windows)]
#[test]
fn existing_writer_is_blocked_and_releasing_it_allows_a_fresh_check() {
    use std::os::windows::fs::OpenOptionsExt;
    let f = Files::new();
    let writer = OpenOptions::new()
        .write(true)
        .share_mode(7)
        .open(&f.candidate)
        .unwrap();
    assert_eq!(
        failure(prepare_artifact(
            f.root.to_str().unwrap(),
            f.candidate.to_str().unwrap()
        ))
        .status,
        "blocked"
    );
    drop(writer);
    assert!(!f.observe().sha256.is_empty());
}

#[cfg(windows)]
#[test]
fn a_real_junction_is_untrusted_and_extended_local_prefixes_remain_compatible() {
    let f = Files::new();
    let canonical_root = std::fs::canonicalize(&f.root).unwrap();
    let canonical_file = std::fs::canonicalize(&f.candidate).unwrap();
    let plain = f.prepare();
    let extended = prepare_artifact(
        canonical_root.to_str().unwrap(),
        canonical_file.to_str().unwrap(),
    )
    .unwrap();
    assert_eq!(plain.identity, extended.identity);
    drop((plain, extended));
    let target = f.root.join("real");
    let link = f.root.join("junction");
    std::fs::create_dir(&target).unwrap();
    std::fs::write(target.join("candidate.bin"), b"linked").unwrap();
    let output = std::process::Command::new("cmd.exe")
        .args(["/d", "/c", "mklink", "/J"])
        .arg(&link)
        .arg(&target)
        .output()
        .unwrap();
    assert!(
        output.status.success(),
        "{}",
        String::from_utf8_lossy(&output.stderr)
    );
    let error = failure(prepare_artifact(
        f.root.to_str().unwrap(),
        link.join("candidate.bin").to_str().unwrap(),
    ));
    std::fs::remove_dir(link).unwrap();
    assert_eq!(error.status, "untrusted");
}

#[cfg(unix)]
#[test]
fn real_symlinks_are_untrusted_and_an_in_read_edit_with_preserved_mtime_is_blocked() {
    let f = Files::new();
    let link = f.root.join("link.bin");
    std::os::unix::fs::symlink(&f.candidate, &link).unwrap();
    assert_eq!(
        failure(prepare_artifact(
            f.root.to_str().unwrap(),
            link.to_str().unwrap()
        ))
        .status,
        "untrusted"
    );
    let timestamp = std::fs::metadata(&f.candidate).unwrap().modified().unwrap();
    let mut edited = false;
    let error = failure(f.prepare().observe_with(
        &AtomicBool::new(false),
        Instant::now() + CHECK_TIMEOUT,
        Instant::now,
        || {
            if !edited {
                std::fs::write(&f.candidate, b"same length candidate B").unwrap();
                File::options()
                    .write(true)
                    .open(&f.candidate)
                    .unwrap()
                    .set_modified(timestamp)
                    .unwrap();
                edited = true;
            }
        },
    ));
    assert!(edited);
    assert_eq!(error.status, "blocked");
}
