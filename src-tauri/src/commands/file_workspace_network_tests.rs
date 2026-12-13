use super::*;

#[test]
fn disconnect_accepts_only_explicit_local_drive_roots() {
    assert_eq!(drive_name("z:\\").unwrap(), "Z:");
    assert_eq!(drive_name("Q:/").unwrap(), "Q:");
    for root in [
        "Z:",
        "Z:folder",
        "Z:\\folder",
        "\\\\server\\share\\",
        "\\\\?\\Z:\\",
        "Z:\\\\",
        "1:\\",
        " Z:\\",
        "Z:\\\0",
    ] {
        assert!(drive_name(root).is_err(), "{root:?}");
    }
}

#[test]
fn native_success_cancel_and_failures_remain_distinct() {
    assert_eq!(
        native_outcome(0, false).unwrap(),
        NetworkDriveOutcome::Completed
    );
    for code in [u32::MAX, 1223] {
        assert_eq!(
            native_outcome(code, false).unwrap(),
            NetworkDriveOutcome::Cancelled
        );
    }
    for code in [2401, 2404] {
        let error = native_outcome(code, true).unwrap_err();
        assert_eq!(error.detail, "FS_NETWORK_DRIVE_BUSY");
        assert!(!error.retryable);
    }
    assert_eq!(
        native_outcome(2250, true).unwrap_err().detail,
        "FS_NETWORK_NOT_MAPPED"
    );
    assert_eq!(
        native_outcome(1219, false).unwrap_err().detail,
        "FS_NETWORK_CREDENTIAL_CONFLICT"
    );
    assert_eq!(
        native_outcome(9999, true).unwrap_err().detail,
        "FS_NETWORK_UNMAP_FAILED"
    );
}

#[test]
fn recheck_rejects_remapped_or_unverifiable_network_targets() {
    let expected = r"remote:unc:\\server\共享\work";
    assert!(verify_identity(r"Z:\", r"\\SERVER\共享\Work\", expected).is_ok());
    assert!(verify_identity(r"Q:\", r"\\?\UNC\server\共享\work", expected).is_ok());
    for target in [
        r"\\server\other\work",
        r"\\other\共享\work",
        r"\Device\Hidden",
        r"\\server\共享\..\work",
    ] {
        assert_eq!(
            verify_identity(r"Z:\", target, expected)
                .unwrap_err()
                .detail,
            "FS_NETWORK_IDENTITY_CHANGED"
        );
    }
    assert!(verify_identity(r"Z:\", r"\\server\共享\work", "remote:temporary:Z:\\").is_err());
}

#[test]
fn ipc_result_and_error_serialization_keep_the_stable_contract() {
    assert_eq!(
        serde_json::to_value(NetworkDriveOutcome::Completed).unwrap(),
        "completed"
    );
    assert_eq!(
        serde_json::to_value(NetworkDriveOutcome::Cancelled).unwrap(),
        "cancelled"
    );
    let failure = serde_json::to_value(native_outcome(2401, true).unwrap_err()).unwrap();
    assert_eq!(failure["code"], "CONFLICT");
    assert_eq!(failure["category"], "conflict");
    assert_eq!(failure["detail"], "FS_NETWORK_DRIVE_BUSY");
    assert_eq!(failure["retryable"], false);
    assert!(failure.get("root").is_none());
    assert!(failure.get("remotePath").is_none());
}

#[cfg(windows)]
#[test]
fn native_operation_admission_is_bounded_and_released_by_its_owner() {
    let first = native::Operation::acquire().unwrap();
    assert_eq!(
        native::Operation::acquire().err().unwrap().detail,
        "FS_NETWORK_OPERATION_BUSY"
    );
    drop(first);
    assert!(native::Operation::acquire().is_ok());
}

#[tokio::test]
async fn invalid_and_unidentified_targets_stop_before_native_operations() {
    for root in [r"\\server\share", r"Z:\subfolder", "Z:"] {
        assert_eq!(
            fs_disconnect_network_drive(root.into(), r"remote:unc:\\server\share".into())
                .await
                .unwrap_err()
                .detail,
            "FS_NETWORK_INVALID_DRIVE_ROOT"
        );
    }
    for volume_id in ["", r"remote:temporary:Z:\", "volume:local"] {
        assert_eq!(
            fs_disconnect_network_drive(r"Z:\".into(), volume_id.into())
                .await
                .unwrap_err()
                .detail,
            "FS_NETWORK_IDENTITY_REQUIRED"
        );
    }
}
