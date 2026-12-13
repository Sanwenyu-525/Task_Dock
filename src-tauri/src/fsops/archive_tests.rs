use super::*;

#[test]
fn extract_requires_a_bounded_preview_version() {
    assert!(validate_archive_version("").is_err());
    assert!(validate_archive_version("   ").is_err());
    assert!(validate_archive_version(&"a".repeat(160)).is_ok());
    assert!(validate_archive_version(&"a".repeat(161)).is_err());
    assert!(validate_archive_version(&"中".repeat(54)).is_err());
}

#[test]
fn compress_admission_is_bounded_and_does_not_touch_the_filesystem() {
    assert!(prepare_compress_paths(&[]).is_err());
    let oversized =
        vec![r"C:\not-created\source.txt".into(); crate::file_workspace::MAX_OP_PATHS + 1];
    assert!(prepare_compress_paths(&oversized).is_err());
    for invalid in [
        "relative.txt".to_owned(),
        "C:\\invalid\0file.txt".to_owned(),
        format!("C:\\{}", "a".repeat(4094)),
    ] {
        assert!(prepare_compress_paths(&[invalid]).is_err());
    }
    let accepted =
        prepare_compress_paths(&[r"C:\not-created\nested\..\source.txt".into()]).unwrap();
    assert_eq!(accepted, [PathBuf::from(r"C:\not-created\source.txt")]);
}

fn running_archive() -> JobHandle {
    let handle = new_handle(JobSpec {
        kind: "compress",
        total: 1,
        message: None,
        cancelable: true,
    });
    assert!(handle.begin_running(true));
    handle
}

#[test]
fn published_archive_wins_a_late_cancel_request() {
    let handle = running_archive();
    assert!(handle.cancel());
    record_archive_outcome(
        &handle,
        Ok(FsArchiveResult {
            path: "C:\\output\\archive.zip".into(),
            entry_count: 4,
            total_bytes: 1024,
        }),
        false,
        "C:\\input\\source.txt",
        Some("archive-operation"),
    );

    assert_eq!(handle.snapshot().status, "completed");
    assert_eq!(handle.snapshot().ok, 1);
    let result = handle.archive_result().unwrap();
    assert_eq!(result.entry_count, 4);
    assert_eq!(result.total_bytes, 1024);
    let report = handle.report().unwrap();
    assert_eq!(report.operation_id, "archive-operation");
    assert_eq!(
        report.entries[0].target.as_deref(),
        Some(result.path.as_str())
    );
    let snapshot = serde_json::to_string(&handle.snapshot()).unwrap();
    assert!(!snapshot.contains("C:"), "完整路径不能广播");
}

#[test]
fn observed_cancellation_has_no_result_or_false_failure() {
    let handle = running_archive();
    assert!(handle.cancel());
    record_archive_outcome(
        &handle,
        Err(AppError::Conflict("归档操作已取消".into())),
        true,
        "C:\\input\\source.txt",
        None,
    );

    assert_eq!(handle.snapshot().status, "cancelled");
    assert_eq!(handle.snapshot().failed, 0);
    assert_eq!(handle.snapshot().done, 0);
    assert!(handle.archive_result().is_none());
    assert!(handle.report().unwrap().entries.is_empty());
}

#[test]
fn cleanup_error_after_cancellation_remains_a_failure() {
    let handle = running_archive();
    assert!(handle.cancel());
    record_archive_outcome(
        &handle,
        Err(AppError::Io(std::io::Error::new(
            std::io::ErrorKind::PermissionDenied,
            "无法清理 C:\\private\\staging",
        ))),
        true,
        "C:\\input\\source.txt",
        None,
    );

    assert_eq!(handle.snapshot().status, "failed");
    assert_eq!(handle.snapshot().failed, 1);
    assert!(handle.archive_result().is_none());
    let report = handle.report().unwrap();
    assert!(report.entries[0]
        .reason
        .as_deref()
        .unwrap()
        .contains("private"));
    let snapshot = serde_json::to_string(&handle.snapshot()).unwrap();
    assert!(!snapshot.contains("private"));
}

#[test]
fn replaced_source_does_not_claim_cancellation_when_request_arrives_late() {
    let handle = running_archive();
    assert!(handle.cancel());
    record_archive_outcome(
        &handle,
        Err(AppError::Conflict("ZIP 已被替换，请重新预览".into())),
        false,
        "source.txt",
        None,
    );
    assert_eq!(handle.snapshot().status, "failed");
}
