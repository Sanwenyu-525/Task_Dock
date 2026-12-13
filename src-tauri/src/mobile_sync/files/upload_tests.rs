//! 故障点使用真实文件与磁盘 SQLite；drop/reopen 模拟进程在提交边界退出。

use super::*;

#[path = "upload_boundary_tests.rs"]
mod boundaries;

struct Fixture {
    base: PathBuf,
    root: PathBuf,
    db: Option<Db>,
}

impl Fixture {
    fn new() -> Self {
        let base = std::env::temp_dir().join(format!("taskdock-upload-{}", Uuid::new_v4()));
        let root = base.join("mobile_files");
        let db = Some(Db::open(&base.join("db.sqlite")).unwrap());
        Self { base, root, db }
    }
    fn db(&self) -> &Db {
        self.db.as_ref().unwrap()
    }
    fn create(&self, key: &str, size: u64) -> MobileFile {
        create_upload_idempotent(self.db(), &self.root, "device-1", "a.bin", size, key).unwrap()
    }
    fn sql(&self, sql: &str) {
        self.db()
            .with_conn(|conn| {
                conn.execute_batch(sql)?;
                Ok(())
            })
            .unwrap();
    }
    fn restart(&mut self) {
        drop(self.db.take());
        self.db = Some(Db::open(&self.base.join("db.sqlite")).unwrap());
    }
    fn recover(&self) {
        recover_pending(self.db(), &self.root).unwrap();
    }
    fn load(&self, id: &str) -> MobileFile {
        load_file(self.db(), id).unwrap()
    }
    fn finish(&self, id: &str) -> AppResult<MobileFile> {
        complete_upload(self.db(), &self.root, "device-1", id)
    }
}

impl Drop for Fixture {
    fn drop(&mut self) {
        drop(self.db.take());
        let _ = fs::remove_dir_all(&self.base);
    }
}

#[test]
fn replay_does_not_consume_quota_and_conflicts_compare_original_parameters() {
    let fixture = Fixture::new();
    let first = fixture.create("key-1", 8);
    for _ in 0..12 {
        assert_eq!(fixture.create("key-1", 8).id, first.id);
    }
    for index in 2..=MAX_PENDING_UPLOADS {
        fixture.create(&format!("key-{index}"), 8);
    }
    assert_eq!(fixture.create("key-1", 8).id, first.id);
    assert!(create_upload_idempotent(
        fixture.db(),
        &fixture.root,
        "device-1",
        "a.bin",
        8,
        "overflow"
    )
    .is_err());
    for (name, size) in [("a.bin", 9), ("a?.bin", 8), ("./a.bin", 8)] {
        assert!(matches!(
            create_upload_idempotent(fixture.db(), &fixture.root, "device-1", name, size, "key-1"),
            Err(AppError::Conflict(_))
        ));
    }
    assert_eq!(
        list_all(fixture.db()).unwrap().len(),
        MAX_PENDING_UPLOADS as usize
    );
    assert_eq!(
        fs::read_dir(fixture.root.join(SUBDIR_TMP)).unwrap().count(),
        MAX_PENDING_UPLOADS as usize
    );
}

#[test]
fn keys_are_validated_before_creation_and_legacy_creation_remains_independent() {
    let fixture = Fixture::new();
    for key in ["", "a/b", "含中文", &"x".repeat(129)] {
        assert!(matches!(
            create_upload_idempotent(fixture.db(), &fixture.root, "device-1", "a", 1, key),
            Err(AppError::Validation(_))
        ));
    }
    assert!(list_all(fixture.db()).unwrap().is_empty());
    let a = create_upload(fixture.db(), &fixture.root, "device-1", "a", 1).unwrap();
    let b = create_upload(fixture.db(), &fixture.root, "device-1", "a", 1).unwrap();
    assert_ne!(a.id, b.id);
    assert_eq!(a.client_transfer_id, None);
}

#[test]
fn insert_failure_removes_created_file_and_retry_creates_one_record() {
    let fixture = Fixture::new();
    fixture.sql("CREATE TRIGGER upload_fail BEFORE INSERT ON mobile_files BEGIN SELECT RAISE(ABORT, 'fault'); END;");
    assert!(
        create_upload_idempotent(fixture.db(), &fixture.root, "device-1", "a.bin", 8, "key")
            .is_err()
    );
    assert_eq!(
        fs::read_dir(fixture.root.join(SUBDIR_TMP)).unwrap().count(),
        0
    );
    fixture.sql("DROP TRIGGER upload_fail;");
    let first = fixture.create("key", 8);
    assert_eq!(first.id, fixture.create("key", 8).id);
}

#[test]
fn chunk_disk_write_before_progress_failure_is_recovered_without_skipping_bytes() {
    let mut fixture = Fixture::new();
    let first = fixture.create("key", CHUNK_BYTES + 3);
    fixture.sql("CREATE TRIGGER upload_fail BEFORE UPDATE OF received_chunks ON mobile_files BEGIN SELECT RAISE(ABORT, 'fault'); END;");
    let bytes = vec![5; CHUNK_BYTES as usize];
    assert!(write_chunk(fixture.db(), "device-1", &first.id, 0, &bytes).is_err());
    assert_eq!(fs::metadata(&first.stored_path).unwrap().len(), CHUNK_BYTES);
    assert_eq!(fixture.load(&first.id).received_chunks, 0);
    fixture.sql("DROP TRIGGER upload_fail;");
    fixture.restart();
    fixture.recover();
    assert_eq!(fs::metadata(&first.stored_path).unwrap().len(), 0);
    assert_eq!(fixture.create("key", CHUNK_BYTES + 3).id, first.id);
    write_chunk(fixture.db(), "device-1", &first.id, 0, &bytes).unwrap();
    write_chunk(fixture.db(), "device-1", &first.id, 1, &[6; 3]).unwrap();
    assert_eq!(fixture.finish(&first.id).unwrap().status, STATUS_READY);
}

#[test]
fn committed_prefix_survives_reopen_and_replay_excludes_uncommitted_tail() {
    let mut fixture = Fixture::new();
    let first = fixture.create("key", CHUNK_BYTES + 3);
    let bytes = vec![5; CHUNK_BYTES as usize];
    write_chunk(fixture.db(), "device-1", &first.id, 0, &bytes).unwrap();
    let mut file = OpenOptions::new()
        .append(true)
        .open(&first.stored_path)
        .unwrap();
    file.write_all(&[9; 3]).unwrap();
    file.sync_all().unwrap();
    drop(file);
    let replay = fixture.create("key", CHUNK_BYTES + 3);
    assert_eq!(
        replay.received_sha256,
        Some(format!("{:x}", Sha256::digest(&bytes)))
    );
    fixture.restart();
    fixture.recover();
    let replay = fixture.create("key", CHUNK_BYTES + 3);
    assert_eq!(replay.id, first.id);
    assert_eq!(replay.received_chunks, 1);
    assert_eq!(fs::metadata(&first.stored_path).unwrap().len(), CHUNK_BYTES);
}

#[test]
fn full_pending_without_complete_intent_is_preserved_and_can_finish_after_restart() {
    let mut fixture = Fixture::new();
    let first = fixture.create("key", 8);
    write_chunk(fixture.db(), "device-1", &first.id, 0, &[5; 8]).unwrap();
    fixture.restart();
    fixture.recover();
    assert_eq!(fixture.load(&first.id).status, STATUS_PENDING);
    assert!(fixture.create("key", 8).received_sha256.is_none());
    assert_eq!(fixture.finish(&first.id).unwrap().status, STATUS_READY);
}

#[test]
fn complete_intent_database_failure_leaves_temp_and_allows_retry() {
    let mut fixture = Fixture::new();
    let first = fixture.create("key", 8);
    write_chunk(fixture.db(), "device-1", &first.id, 0, &[5; 8]).unwrap();
    fixture.sql("CREATE TRIGGER upload_fail BEFORE UPDATE OF sha256 ON mobile_files BEGIN SELECT RAISE(ABORT, 'fault'); END;");
    assert!(fixture.finish(&first.id).is_err());
    assert!(Path::new(&first.stored_path).exists());
    assert!(fixture.load(&first.id).sha256.is_empty());
    fixture.sql("DROP TRIGGER upload_fail;");
    fixture.restart();
    fixture.recover();
    assert_eq!(fixture.finish(&first.id).unwrap().status, STATUS_READY);
}

#[test]
fn committed_intent_before_rename_is_finished_by_recovery() {
    let mut fixture = Fixture::new();
    let first = fixture.create("key", 8);
    write_chunk(fixture.db(), "device-1", &first.id, 0, &[5; 8]).unwrap();
    let hash = sha256_file(Path::new(&first.stored_path)).unwrap();
    fixture
        .db()
        .with_conn(|conn| {
            conn.execute(
                "UPDATE mobile_files SET sha256 = ?1 WHERE id = ?2",
                params![hash, first.id],
            )?;
            Ok(())
        })
        .unwrap();
    fixture.restart();
    fixture.recover();
    let ready = fixture.finish(&first.id).unwrap();
    assert_eq!(ready.status, STATUS_READY);
    assert_eq!(fs::read(&ready.stored_path).unwrap(), [5; 8]);
    assert!(!Path::new(&first.stored_path).exists());
}

#[test]
fn rename_before_ready_database_failure_is_recoverable_and_completion_is_idempotent() {
    let mut fixture = Fixture::new();
    let first = fixture.create("key", 8);
    write_chunk(fixture.db(), "device-1", &first.id, 0, &[5; 8]).unwrap();
    fixture.sql("CREATE TRIGGER upload_fail BEFORE UPDATE OF status ON mobile_files WHEN NEW.status = 'ready' BEGIN SELECT RAISE(ABORT, 'fault'); END;");
    assert!(fixture.finish(&first.id).is_err());
    let logged = fixture.load(&first.id);
    assert_eq!(logged.status, STATUS_PENDING);
    assert!(!logged.sha256.is_empty());
    assert!(!Path::new(&first.stored_path).exists());
    assert!(destination_path(&fixture.root, &first).exists());
    fixture.sql("DROP TRIGGER upload_fail;");
    fixture.restart();
    fixture.recover();
    let ready = fixture.finish(&first.id).unwrap();
    let retried = fixture.finish(&first.id).unwrap();
    assert_eq!(ready.completed_at, retried.completed_at);
    assert_eq!(fixture.create("key", 8).id, first.id);
    assert_eq!(fs::read_dir(inbox_dir(&fixture.root)).unwrap().count(), 1);
    assert_eq!(fs::read(&ready.stored_path).unwrap(), [5; 8]);
}

#[test]
fn legacy_rename_without_intent_is_adopted_before_pending_cleanup() {
    let mut fixture = Fixture::new();
    let first = create_upload(fixture.db(), &fixture.root, "device-1", "a.bin", 8).unwrap();
    write_chunk(fixture.db(), "device-1", &first.id, 0, &[5; 8]).unwrap();
    fs::rename(&first.stored_path, destination_path(&fixture.root, &first)).unwrap();
    fixture.restart();
    fixture.recover();
    assert_eq!(fixture.load(&first.id).status, STATUS_READY);
}

#[test]
fn invalid_committed_data_is_retained_as_failed_without_duplicate_recreation() {
    let mut fixture = Fixture::new();
    let first = fixture.create("key", CHUNK_BYTES + 3);
    write_chunk(
        fixture.db(),
        "device-1",
        &first.id,
        0,
        &vec![5; CHUNK_BYTES as usize],
    )
    .unwrap();
    fs::write(&first.stored_path, [5; 2]).unwrap();
    fixture.restart();
    fixture.recover();
    assert_eq!(fixture.create("key", CHUNK_BYTES + 3).status, STATUS_FAILED);
    assert_eq!(list_all(fixture.db()).unwrap().len(), 1);
}

#[test]
fn recovery_refuses_completion_log_digest_mismatch() {
    let fixture = Fixture::new();
    let first = fixture.create("key", 8);
    write_chunk(fixture.db(), "device-1", &first.id, 0, &[5; 8]).unwrap();
    fixture.sql("UPDATE mobile_files SET sha256 = 'wrong' WHERE client_transfer_id = 'key';");
    fixture.recover();
    assert_eq!(fixture.load(&first.id).status, STATUS_FAILED);
    assert!(!destination_path(&fixture.root, &first).exists());
}

#[test]
fn deleting_renamed_pending_cleans_both_paths_and_record() {
    let fixture = Fixture::new();
    let first = fixture.create("key", 8);
    write_chunk(fixture.db(), "device-1", &first.id, 0, &[5; 8]).unwrap();
    fixture.sql("CREATE TRIGGER upload_fail BEFORE UPDATE OF status ON mobile_files WHEN NEW.status = 'ready' BEGIN SELECT RAISE(ABORT, 'fault'); END;");
    assert!(fixture.finish(&first.id).is_err());
    let destination = destination_path(&fixture.root, &first);
    assert!(destination.exists());
    delete_file(fixture.db(), &fixture.root, Some("device-1"), &first.id).unwrap();
    assert!(!destination.exists());
    assert!(list_all(fixture.db()).unwrap().is_empty());
}

#[test]
fn recovery_removes_orphan_creation_file_and_keeps_live_pending() {
    let fixture = Fixture::new();
    let first = fixture.create("key", 8);
    let orphan = fixture.root.join(SUBDIR_TMP).join("orphan.part");
    fs::write(&orphan, [7; 8]).unwrap();
    fixture.recover();
    fixture.recover();
    assert!(!orphan.exists());
    assert!(Path::new(&first.stored_path).exists());
    assert_eq!(fixture.create("key", 8).id, first.id);
}
