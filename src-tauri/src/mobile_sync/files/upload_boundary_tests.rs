use super::*;

#[test]
#[cfg(windows)]
fn transient_file_lock_preserves_pending_and_does_not_block_later_recovery() {
    use std::os::windows::fs::OpenOptionsExt;
    let fixture = Fixture::new();
    let first = fixture.create("key-1", 8);
    let second = fixture.create("key-2", 8);
    let (blocked, good) = if first.id < second.id {
        (first, second)
    } else {
        (second, first)
    };
    for file in [&blocked, &good] {
        write_chunk(fixture.db(), "device-1", &file.id, 0, &[5; 8]).unwrap();
        let hash = sha256_file(Path::new(&file.stored_path)).unwrap();
        fixture
            .db()
            .with_conn(|conn| {
                conn.execute(
                    "UPDATE mobile_files SET sha256 = ?1 WHERE id = ?2",
                    params![hash, file.id],
                )?;
                Ok(())
            })
            .unwrap();
    }
    let orphan = fixture.root.join(SUBDIR_TMP).join("orphan.part");
    fs::write(&orphan, [7; 8]).unwrap();
    let locked = OpenOptions::new()
        .read(true)
        .write(true)
        .share_mode(3)
        .open(&blocked.stored_path)
        .unwrap();
    assert!(matches!(
        recover_pending(fixture.db(), &fixture.root),
        Err(AppError::Io(_))
    ));
    assert_eq!(fixture.load(&blocked.id).status, STATUS_PENDING);
    assert_eq!(fixture.load(&good.id).status, STATUS_READY);
    assert!(!orphan.exists());
    drop(locked);
    fixture.recover();
    assert_eq!(fixture.load(&blocked.id).status, STATUS_READY);
}

#[test]
fn committed_ready_with_lost_response_replays_after_real_database_reopen() {
    let mut fixture = Fixture::new();
    let first = fixture.create("key", 8);
    write_chunk(fixture.db(), "device-1", &first.id, 0, &[5; 8]).unwrap();
    let ready = fixture.finish(&first.id).unwrap();
    let completed_at = ready.completed_at.clone();
    let sha256 = ready.sha256.clone();
    drop(ready); // 服务端已提交，客户端未保存这次响应。
    fixture.restart();
    fixture.recover();
    let replay = fixture.create("key", 8);
    assert_eq!(replay.id, first.id);
    assert_eq!(replay.status, STATUS_READY);
    assert_eq!(replay.completed_at, completed_at);
    assert_eq!(replay.sha256, sha256);
    let completed_again = fixture.finish(&first.id).unwrap();
    assert_eq!(completed_again.completed_at, completed_at);
    assert_eq!(fs::read_dir(inbox_dir(&fixture.root)).unwrap().count(), 1);
    assert_eq!(
        fs::read_dir(fixture.root.join(SUBDIR_TMP)).unwrap().count(),
        0
    );
    assert_eq!(fs::read(&replay.stored_path).unwrap(), [5; 8]);
}

#[test]
#[cfg(windows)]
fn rename_sharing_violation_keeps_durable_intent_for_restart() {
    use std::os::windows::fs::OpenOptionsExt;
    let mut fixture = Fixture::new();
    let first = fixture.create("key", 8);
    write_chunk(fixture.db(), "device-1", &first.id, 0, &[5; 8]).unwrap();
    // 允许读写但不共享 DELETE，真实 Win32 句柄会让后续 rename 失败。
    let locked = OpenOptions::new()
        .read(true)
        .write(true)
        .share_mode(3)
        .open(&first.stored_path)
        .unwrap();
    assert!(matches!(fixture.finish(&first.id), Err(AppError::Io(_))));
    assert!(!fixture.load(&first.id).sha256.is_empty());
    assert!(Path::new(&first.stored_path).exists());
    assert!(!destination_path(&fixture.root, &first).exists());
    drop(locked);
    fixture.restart();
    fixture.recover();
    assert_eq!(fixture.load(&first.id).status, STATUS_READY);
}

#[test]
fn keyed_previous_chunk_retry_cannot_change_committed_prefix() {
    let fixture = Fixture::new();
    let first = fixture.create("key", CHUNK_BYTES + 1);
    let bytes = vec![5; CHUNK_BYTES as usize];
    write_chunk(fixture.db(), "device-1", &first.id, 0, &bytes).unwrap();
    write_chunk(fixture.db(), "device-1", &first.id, 0, &bytes).unwrap();
    assert!(matches!(
        write_chunk(
            fixture.db(),
            "device-1",
            &first.id,
            0,
            &vec![6; CHUNK_BYTES as usize]
        ),
        Err(AppError::Conflict(_))
    ));
    assert_eq!(fs::read(&first.stored_path).unwrap(), bytes);
    assert_eq!(fixture.load(&first.id).received_chunks, 1);
    // 旧上传仍保留上一块重写语义。
    let old = create_upload(fixture.db(), &fixture.root, "device-1", "old", 1).unwrap();
    write_chunk(fixture.db(), "device-1", &old.id, 0, &[1]).unwrap();
    write_chunk(fixture.db(), "device-1", &old.id, 0, &[2]).unwrap();
    assert_eq!(fs::read(old.stored_path).unwrap(), [2]);
}

#[test]
fn ambiguous_unjournaled_copies_are_retained_and_can_be_explicitly_deleted() {
    let fixture = Fixture::new();
    let first = fixture.create("key", 8);
    write_chunk(fixture.db(), "device-1", &first.id, 0, &[5; 8]).unwrap();
    let destination = destination_path(&fixture.root, &first);
    fs::write(&destination, [6; 8]).unwrap();
    fixture.recover();
    assert_eq!(fixture.load(&first.id).status, STATUS_FAILED);
    assert_eq!(fs::read(&first.stored_path).unwrap(), [5; 8]);
    assert_eq!(fs::read(&destination).unwrap(), [6; 8]);
    delete_file(fixture.db(), &fixture.root, Some("device-1"), &first.id).unwrap();
    assert!(!destination.exists());
    assert!(!Path::new(&first.stored_path).exists());
}

#[test]
fn inconsistent_completion_does_not_block_other_recoverable_records() {
    let fixture = Fixture::new();
    let bad = fixture.create("bad", CHUNK_BYTES + 1);
    fs::write(destination_path(&fixture.root, &bad), [6; 8]).unwrap();
    let good = fixture.create("good", 8);
    write_chunk(fixture.db(), "device-1", &good.id, 0, &[5; 8]).unwrap();
    let hash = sha256_file(Path::new(&good.stored_path)).unwrap();
    fixture
        .db()
        .with_conn(|conn| {
            conn.execute(
                "UPDATE mobile_files SET sha256 = ?1 WHERE id = ?2",
                params![hash, good.id],
            )?;
            Ok(())
        })
        .unwrap();
    fixture.recover();
    assert_eq!(fixture.load(&bad.id).status, STATUS_FAILED);
    assert_eq!(fixture.load(&good.id).status, STATUS_READY);
}

#[test]
fn competing_database_connections_replay_same_key_without_consuming_extra_quota() {
    let fixture = Fixture::new();
    let second_db = Db::open(&fixture.base.join("db.sqlite")).unwrap();
    let third_db = Db::open(&fixture.base.join("db.sqlite")).unwrap();
    let root = fixture.root.clone();
    let root2 = root.clone();
    let barrier = std::sync::Arc::new(std::sync::Barrier::new(2));
    let barrier2 = barrier.clone();
    let a = std::thread::spawn(move || {
        barrier.wait();
        create_upload_idempotent(&second_db, &root, "device-1", "a", 8, "same")
            .unwrap()
            .id
    });
    let b = std::thread::spawn(move || {
        barrier2.wait();
        create_upload_idempotent(&third_db, &root2, "device-1", "a", 8, "same")
            .unwrap()
            .id
    });
    assert_eq!(a.join().unwrap(), b.join().unwrap());
    assert_eq!(list_all(fixture.db()).unwrap().len(), 1);
    assert_eq!(
        fs::read_dir(fixture.root.join(SUBDIR_TMP)).unwrap().count(),
        1
    );
}
