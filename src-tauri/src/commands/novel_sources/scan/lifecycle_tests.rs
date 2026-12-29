use super::super::types::NovelSourceRootDraft;
use super::super::{root, scan_lifecycle};
use super::*;
use std::path::PathBuf;

struct Fixture {
    db: Db,
    dir: PathBuf,
    root_id: String,
}

#[test]
fn replay_keeps_an_active_scan_and_settles_an_abandoned_one() {
    let fixture = Fixture::new(false);
    let id = fixture.queue("full");
    let flag = AtomicBool::new(false);
    fixture
        .db
        .with_transaction(|conn| {
            conn.execute(
                "UPDATE novel_source_scan_runs SET status='running' WHERE id=?1",
                [&id],
            )?;
            Ok(())
        })
        .unwrap();
    let replay = || run_scan_blocking(&fixture.db, "p", &fixture.root_id, &id, &flag).unwrap();
    assert_eq!(replay().status, "running");
    fixture
        .db
        .with_transaction(|conn| {
            conn.execute(
                "UPDATE novel_source_scan_runs SET started_at='2000-01-01T00:00:00Z' WHERE id=?1",
                [&id],
            )?;
            Ok(())
        })
        .unwrap();
    let result = replay();
    assert_eq!(result.status, "failed");
    assert_eq!(result.error_code.as_deref(), Some("scan_abandoned"));
}

#[test]
fn scan_rechecks_authorization_after_claiming() {
    let fixture = Fixture::new(false);
    fs::write(
        fixture.dir.join("source/chapter.txt"),
        "第一章\n保留在源文件",
    )
    .unwrap();
    let id = fixture.queue("full");
    let denied = scan_lifecycle::run_scan_blocking_authorized(
        &fixture.db,
        "p",
        &fixture.root_id,
        &id,
        &AtomicBool::new(false),
        &|_| Err(AppError::Forbidden("来源授权已撤销".into())),
    );
    assert!(matches!(denied, Err(AppError::Forbidden(_))));
    let saved = fixture
        .db
        .with_read(|conn| scan_lifecycle::read_scan_in_conn(conn, "p", &id))
        .unwrap();
    assert_eq!(saved.status, "failed");
    assert_eq!(saved.error_code.as_deref(), Some("source_access_revoked"));
    assert_eq!(saved.files_seen, 0);
}

impl Fixture {
    fn new(persistent: bool) -> Self {
        let dir =
            std::env::temp_dir().join(format!("taskdock-scan-lifecycle-{}", uuid::Uuid::new_v4()));
        fs::create_dir_all(dir.join("source")).unwrap();
        let db = if persistent {
            Db::open(&dir.join("test.db"))
        } else {
            Db::open_in_memory()
        }
        .unwrap();
        db.with_transaction(|conn| {
            conn.execute(
                "INSERT INTO workspace_projects (id,name,kind,status,created_at,updated_at)
                VALUES ('p','扫描测试','novel','active',?1,?1)",
                [now_iso()],
            )?;
            Ok(())
        })
        .unwrap();
        let root_id = root::save_root_impl(
            &db,
            "p",
            NovelSourceRootDraft {
                root_id: None,
                folder_path: dir.join("source").to_string_lossy().into(),
                role: None,
                enabled: Some(true),
                recursive: None,
                max_depth: None,
                include_hidden: None,
                include_extensions: None,
                exclude_patterns: None,
            },
        )
        .unwrap()
        .id;
        Self { db, dir, root_id }
    }

    fn queue(&self, mode: &str) -> String {
        let scan_id = uuid::Uuid::new_v4().to_string();
        self.db
            .with_transaction(|conn| {
                scan_lifecycle::queue_scan_in_conn(conn, "p", &self.root_id, Some(mode), &scan_id)
            })
            .unwrap();
        scan_id
    }

    fn run(&self, mode: &str) -> super::super::types::NovelSourceScanRun {
        let scan_id = self.queue(mode);
        scan_lifecycle::run_scan_blocking(
            &self.db,
            "p",
            &self.root_id,
            &scan_id,
            &AtomicBool::new(false),
        )
        .unwrap()
    }

    fn hash(&self) -> String {
        self.db
            .with_read(|conn| {
                Ok(conn.query_row(
                    "SELECT content_hash FROM novel_source_files LIMIT 1",
                    [],
                    |row| row.get(0),
                )?)
            })
            .unwrap()
    }
}

#[test]
fn queued_scan_is_cancelled_before_any_file_is_read() {
    let fixture = Fixture::new(false);
    fs::write(fixture.dir.join("source/chapter.txt"), "第一章\n原正文").unwrap();
    let id = fixture.queue("full");
    fixture
        .db
        .with_transaction(|conn| scan_lifecycle::cancel_scan_in_conn(conn, "p", &id))
        .unwrap();
    let result = scan_lifecycle::run_scan_blocking(
        &fixture.db,
        "p",
        &fixture.root_id,
        &id,
        &AtomicBool::new(false),
    )
    .unwrap();
    assert_eq!(result.status, "cancelled");
    assert_eq!(result.bytes_read, 0);
    assert_eq!(result.files_seen, 0);
}

#[test]
fn persistent_cancellation_stops_checkpoints_and_rolls_back_pending_rows() {
    let fixture = Fixture::new(true);
    let id = fixture.queue("full");
    fixture
        .db
        .with_transaction(|conn| {
            conn.execute(
                "UPDATE novel_source_scan_runs SET status='running' WHERE id=?1",
                [&id],
            )?;
            Ok(())
        })
        .unwrap();
    let flag = AtomicBool::new(false);
    let control =
        ScanCancellation::new(&fixture.db, "p", &fixture.root_id, &id, &flag, &|_| Ok(()));
    control.check_now().unwrap();
    let other = rusqlite::Connection::open(fixture.dir.join("test.db")).unwrap();
    scan_lifecycle::cancel_scan_in_conn(&other, "p", &id).unwrap();
    assert!(!flag.load(Ordering::Relaxed));
    let stopped = (0..32).find_map(|_| control.checkpoint().err()).unwrap();
    assert!(is_cancel(&stopped));

    let mut rows = vec![PendingRow {
        file: WalkedFile {
            file_identity: None,
            absolute_path: fixture.dir.join("source/late.txt"),
            relative_path: "late.txt".into(),
            file_name: "late.txt".into(),
            ext: "txt".into(),
            size_bytes: 1,
            modified_ms: None,
        },
        previous: None,
        parse_status: "pending".into(),
        content_hash: Some("late-hash".into()),
        error_code: None,
        candidate_kind: None,
        candidate_reason: String::new(),
    }];
    let result = persist::flush_rows(
        &fixture.db,
        "p",
        &fixture.root_id,
        &id,
        &mut rows,
        &Counters::default(),
        &control,
    );
    assert!(is_cancel(&result.unwrap_err()));
    assert_eq!(
        fixture
            .db
            .with_read(|conn| Ok(conn.query_row(
                "SELECT COUNT(*) FROM novel_source_files",
                [],
                |row| row.get::<_, i64>(0)
            )?))
            .unwrap(),
        0
    );
}

#[test]
fn full_and_verify_rehash_files_even_when_quick_signature_matches() {
    let fixture = Fixture::new(false);
    let file = fixture.dir.join("source/chapter.txt");
    fs::write(&file, "第一章\n甲").unwrap();
    assert_eq!(fixture.run("full").status, "succeeded");
    let original = fixture.hash();
    for (mode, text) in [("full", "第一章\n乙"), ("verify", "第一章\n丙")] {
        fs::write(&file, text).unwrap();
        let metadata = fs::metadata(&file).unwrap();
        fixture
            .db
            .with_transaction(|conn| {
                conn.execute(
                    "UPDATE novel_source_files SET modified_ms=?1, size_bytes=?2",
                    params![
                        system_time_ms(metadata.modified().unwrap()),
                        metadata.len() as i64,
                    ],
                )?;
                Ok(())
            })
            .unwrap();
        assert_eq!(fixture.run("incremental").bytes_read, 0);
        let previous = fixture.hash();
        let checked = fixture.run(mode);
        assert_eq!(checked.status, "succeeded");
        assert_eq!(checked.files_changed, 1);
        assert!(checked.bytes_read > 0);
        assert_ne!(fixture.hash(), previous);
        assert_ne!(fixture.hash(), original);
    }
}

#[test]
fn completed_scan_cannot_be_claimed_and_run_again() {
    let fixture = Fixture::new(false);
    let file = fixture.dir.join("source/chapter.txt");
    fs::write(&file, "第一章\n甲").unwrap();
    let result = fixture.run("full");
    let hash = fixture.hash();
    fs::write(file, "第一章\n乙").unwrap();
    let replay = scan_lifecycle::run_scan_blocking(
        &fixture.db,
        "p",
        &fixture.root_id,
        &result.id,
        &AtomicBool::new(false),
    )
    .unwrap();
    assert_eq!(replay.status, "succeeded");
    assert_eq!(replay.bytes_read, result.bytes_read);
    assert_eq!(fixture.hash(), hash);
}

#[test]
fn incomplete_directory_walk_is_partial_and_keeps_unverified_existing_rows() {
    let fixture = Fixture::new(false);
    let child = fixture.dir.join("source/temporarily-unreadable");
    fs::create_dir_all(&child).unwrap();
    fs::write(child.join("chapter.txt"), "第一章\n旧索引该内容").unwrap();
    let removed = fixture.dir.join("source/removed.txt");
    fs::write(&removed, "第二章\n确实被删除的文件").unwrap();
    assert_eq!(fixture.run("full").status, "succeeded");
    let chapter = crate::commands::project_workspace::novel_chapter_save_impl(
        &fixture.db,
        None,
        "p".into(),
        None,
        "第一章".into(),
        None,
    )
    .unwrap()
    .id;
    fixture.db.with_transaction(|conn| {
        conn.execute(
            "INSERT INTO novel_chapter_source_provenance
             (id,project_id,chapter_id,source_file_id,relative_path,source_file_name,
              section_key,last_imported_source_hash,last_synced_chapter_hash,imported_at,created_at,updated_at)
             SELECT 'prov-test',project_id,?1,id,relative_path,file_name,'section-1',
                    content_hash,content_hash,'1','1','1'
             FROM novel_source_files WHERE file_name='chapter.txt'",
            [&chapter],
        )?;
        Ok(())
    }).unwrap();
    // An unrelated real deletion is also postponed until the whole inventory is trustworthy.
    fs::remove_file(&removed).unwrap();
    let id = fixture.queue("full");
    fixture
        .db
        .with_transaction(|conn| {
            conn.execute(
                "UPDATE novel_source_scan_runs SET status='running' WHERE id=?1",
                [&id],
            )?;
            Ok(())
        })
        .unwrap();
    run_claimed_scan_with_dir_reader(
        &fixture.db,
        "p",
        &fixture.root_id,
        &id,
        &AtomicBool::new(false),
        &|_| Ok(()),
        &|path| {
            if path.file_name().and_then(|name| name.to_str()) == Some("temporarily-unreadable") {
                Err(std::io::Error::new(
                    std::io::ErrorKind::PermissionDenied,
                    "synthetic access error",
                ))
            } else {
                fs::read_dir(path)
            }
        },
    )
    .unwrap();
    let settled = fixture
        .db
        .with_read(|conn| scan_lifecycle::read_scan_in_conn(conn, "p", &id))
        .unwrap();
    assert_eq!(settled.status, "partial");
    assert_eq!(
        settled.error_code.as_deref(),
        Some("source_walk_incomplete")
    );
    assert!(!settled.budget_exceeded);
    assert_eq!(settled.files_missing, 0);
    fixture
        .db
        .with_read(|conn| {
            assert_eq!(
                conn.query_row(
                    "SELECT COUNT(*) FROM novel_source_files WHERE parse_status='missing'",
                    [],
                    |row| row.get::<_, i64>(0),
                )?,
                0
            );
            assert_eq!(
                conn.query_row(
                    "SELECT COUNT(*) FROM novel_import_conflicts WHERE status='open'",
                    [],
                    |row| row.get::<_, i64>(0),
                )?,
                0
            );
            Ok(())
        })
        .unwrap();

    // Access is restored: the next complete scan may correctly detect actual deletions.
    let complete = fixture.run("full");
    assert_eq!(complete.status, "succeeded");
    assert_eq!(complete.files_missing, 1);
    fixture
        .db
        .with_read(|conn| {
            assert_eq!(
                conn.query_row(
                    "SELECT parse_status FROM novel_source_files WHERE file_name='chapter.txt'",
                    [],
                    |r| r.get::<_, String>(0),
                )?,
                "pending"
            );
            assert_eq!(
                conn.query_row(
                    "SELECT parse_status FROM novel_source_files WHERE file_name='removed.txt'",
                    [],
                    |r| r.get::<_, String>(0),
                )?,
                "missing"
            );
            Ok(())
        })
        .unwrap();
}

#[test]
fn oversized_file_counts_once() {
    let fixture = Fixture::new(false);
    let file = fs::File::create(fixture.dir.join("source/large.txt")).unwrap();
    file.set_len(super::super::types::MAX_SOURCE_FILE_BYTES + 1)
        .unwrap();
    drop(file);
    let result = fixture.run("full");
    assert_eq!(result.files_seen, 1);
    assert_eq!(result.files_failed, 1);
    fixture
        .db
        .with_read(|conn| {
            assert_eq!(
                conn.query_row("SELECT parse_status FROM novel_source_files", [], |r| {
                    r.get::<_, String>(0)
                })?,
                "too_large"
            );
            Ok(())
        })
        .unwrap();
}
