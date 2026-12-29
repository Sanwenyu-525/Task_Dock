use super::*;
use rusqlite::Connection;
use std::{
    sync::{mpsc, Arc},
    time::Duration,
};

fn raw_recovery(
    db: &Db,
    id: &str,
) -> (
    i64,
    bool,
    String,
    String,
    String,
    i64,
    i64,
    i64,
    f64,
    String,
) {
    db.with_read(|conn| {
        Ok(conn.query_row(
            "SELECT sequence,cleared,base_sha256,content_sha256,content,content_bytes,
                    selection_start,selection_end,scroll_top,updated_at
             FROM novel_manuscript_recovery_drafts WHERE id=?1",
            [id],
            |row| {
                Ok((
                    row.get(0)?,
                    row.get(1)?,
                    row.get(2)?,
                    row.get(3)?,
                    row.get(4)?,
                    row.get(5)?,
                    row.get(6)?,
                    row.get(7)?,
                    row.get(8)?,
                    row.get(9)?,
                ))
            },
        )?)
    })
    .unwrap()
}

fn clear_saved(
    db: &Db,
    input: &RecoveryWrite,
    sequence: i64,
    formal_hash: &str,
    recovery_hash: &str,
) -> AppResult<()> {
    db.with_transaction(|conn| {
        store::clear_saved_in_conn(
            conn,
            &input.project_id,
            &input.chapter_id,
            &input.id,
            sequence,
            formal_hash,
            recovery_hash,
        )
    })
}

fn is_body_conflict(result: AppResult<()>) -> bool {
    matches!(result, Err(AppError::Conflict(message)) if message.starts_with("content_conflict"))
}

#[test]
fn concurrent_official_update_after_review_preserves_exact_recovery_and_allows_retry() {
    let db = Arc::new(Db::open_in_memory().unwrap());
    let (project, chapter) = seed(&db, "恢复稿清理事务竞争");
    let input = draft(&project, &chapter);
    let hash = workspace::content_sha256(&input.content);
    workspace::novel_chapter_save_content_impl(&db, &chapter, input.content.clone()).unwrap();
    save(&db, &input).unwrap();
    let before = raw_recovery(&db, &input.id);
    // The UI really read equal bodies before another window began saving.
    assert_eq!(
        workspace::novel_chapter_get_impl(&db, &chapter)
            .unwrap()
            .content,
        before.4
    );
    let (entered, wait_entered) = mpsc::channel();
    let (release, wait_release) = mpsc::channel();
    let writer_db = Arc::clone(&db);
    let writer_chapter = chapter.clone();
    let writer = std::thread::spawn(move || {
        writer_db.with_transaction(|conn| {
            workspace::novel_chapter_save_content_in_conn(
                conn,
                &writer_chapter,
                "另一窗最新正式稿".into(),
            )?;
            entered.send(()).unwrap();
            wait_release.recv_timeout(Duration::from_secs(5)).unwrap();
            Ok(())
        })
    });
    wait_entered.recv_timeout(Duration::from_secs(5)).unwrap();
    let clearer_db = Arc::clone(&db);
    let (attempted, wait_attempted) = mpsc::channel();
    let clear_project = project.clone();
    let clear_chapter = chapter.clone();
    let clear_id = input.id.clone();
    let clear_hash = hash.clone();
    let clearer = std::thread::spawn(move || {
        attempted.send(()).unwrap();
        clearer_db.with_transaction(|conn| {
            store::clear_saved_in_conn(
                conn,
                &clear_project,
                &clear_chapter,
                &clear_id,
                1,
                &clear_hash,
                &clear_hash,
            )
        })
    });
    wait_attempted.recv_timeout(Duration::from_secs(5)).unwrap();
    release.send(()).unwrap();
    writer.join().unwrap().unwrap();
    assert!(is_body_conflict(clearer.join().unwrap()));
    assert_eq!(raw_recovery(&db, &input.id), before);
    assert_eq!(
        workspace::novel_chapter_get_impl(&db, &chapter)
            .unwrap()
            .content,
        "另一窗最新正式稿"
    );
    // The author actually restores/saves the selected body and can retry safely.
    workspace::novel_chapter_save_content_checked_impl(
        &db,
        &chapter,
        input.content.clone(),
        Some(workspace::content_sha256("另一窗最新正式稿")),
    )
    .unwrap();
    clear_saved(&db, &input, 1, &hash, &hash).unwrap();
    let tombstone = raw_recovery(&db, &input.id);
    assert_eq!(tombstone.0, 1);
    assert!(tombstone.1);
    assert!(tombstone.4.is_empty());
    assert_eq!(tombstone.5, 0);
    clear_saved(&db, &input, 1, &hash, &hash).unwrap();
    assert_eq!(raw_recovery(&db, &input.id), tombstone);
}

#[test]
fn guarded_clear_checks_real_bodies_not_only_cached_hashes_and_retains_different_drafts() {
    let db = Db::open_in_memory().unwrap();
    let (project, chapter) = seed(&db, "恢复稿正文哈希保护");
    let input = draft(&project, &chapter);
    let recovery_hash = save(&db, &input).unwrap().content_sha256;
    let current_hash = workspace::content_sha256("已保存正文");
    let before = raw_recovery(&db, &input.id);
    assert!(is_body_conflict(clear_saved(
        &db,
        &input,
        1,
        &current_hash,
        &recovery_hash
    )));
    assert!(is_body_conflict(clear_saved(
        &db,
        &input,
        1,
        &current_hash,
        &current_hash
    )));
    assert_eq!(raw_recovery(&db, &input.id), before);
    // Corrupt/lagged cached current hash alone falsely says the bodies match.
    db.with_transaction(|conn| {
        conn.execute(
            "UPDATE novel_chapters SET content_sha256=?1 WHERE id=?2",
            rusqlite::params![recovery_hash, chapter],
        )?;
        Ok(())
    })
    .unwrap();
    assert!(is_body_conflict(clear_saved(
        &db,
        &input,
        1,
        &recovery_hash,
        &recovery_hash
    )));
    assert_eq!(raw_recovery(&db, &input.id), before);
    // Even with equal real body, inconsistent existing metadata fails closed.
    workspace::novel_chapter_save_content_impl(&db, &chapter, input.content.clone()).unwrap();
    db.with_transaction(|conn| {
        conn.execute(
            "UPDATE novel_chapters SET content_sha256=?1 WHERE id=?2",
            rusqlite::params![current_hash, chapter],
        )?;
        Ok(())
    })
    .unwrap();
    assert!(is_body_conflict(clear_saved(
        &db,
        &input,
        1,
        &recovery_hash,
        &recovery_hash
    )));
    assert_eq!(raw_recovery(&db, &input.id), before);
    // Recovery cached hash matches but an actual checkpoint body is corrupt.
    db.with_transaction(|conn| {
        conn.execute("UPDATE novel_chapters SET content_sha256=?1 WHERE id=?2",
            rusqlite::params![recovery_hash, chapter])?;
        conn.execute("UPDATE novel_manuscript_recovery_drafts SET content='损坏但仍唯一的恢复文本' WHERE id=?1",
            [&input.id])?;
        Ok(())
    }).unwrap();
    let damaged = raw_recovery(&db, &input.id);
    assert!(is_body_conflict(clear_saved(
        &db,
        &input,
        1,
        &recovery_hash,
        &recovery_hash
    )));
    assert_eq!(raw_recovery(&db, &input.id), damaged);
}

#[test]
fn exact_whitespace_legacy_null_formal_hash_clears_only_recovery_without_official_side_effects() {
    let db = Db::open_in_memory().unwrap();
    let (project, chapter) = seed(&db, "恢复稿旧空哈希");
    let input = draft(&project, &chapter);
    let hash = workspace::content_sha256(&input.content);
    workspace::novel_chapter_save_content_impl(&db, &chapter, input.content.clone()).unwrap();
    save(&db, &input).unwrap();
    db.with_transaction(|conn| {
        conn.execute(
            "UPDATE novel_chapters SET content_sha256=NULL WHERE id=?1",
            [&chapter],
        )?;
        Ok(())
    })
    .unwrap();
    let official_before = workspace::novel_chapter_get_impl(&db, &chapter).unwrap();
    let counts = |conn: &Connection| -> AppResult<(i64, i64)> {
        Ok((
            conn.query_row(
                "SELECT COUNT(*) FROM novel_manuscript_revisions",
                [],
                |row| row.get(0),
            )?,
            conn.query_row(
                "SELECT COUNT(*) FROM novel_writing_activity_events",
                [],
                |row| row.get(0),
            )?,
        ))
    };
    let before_counts = db.with_read(counts).unwrap();
    clear_saved(&db, &input, 1, &hash.to_uppercase(), &hash).unwrap();
    let row = raw_recovery(&db, &input.id);
    assert!(row.1);
    assert_eq!(row.0, 1);
    assert!(row.4.is_empty());
    let official_after = workspace::novel_chapter_get_impl(&db, &chapter).unwrap();
    assert_eq!(official_after.content, official_before.content);
    assert_eq!(
        official_after.summary.updated_at,
        official_before.summary.updated_at
    );
    assert_eq!(db.with_read(counts).unwrap(), before_counts);
    db.with_read(|conn| {
        let stored: Option<String> = conn.query_row(
            "SELECT content_sha256 FROM novel_chapters WHERE id=?1",
            [&chapter],
            |row| row.get(0),
        )?;
        assert!(stored.is_none());
        Ok(())
    })
    .unwrap();
}

#[test]
fn guarded_clear_respects_scope_sequence_archive_and_explicit_discard_remains_separate() {
    let db = Db::open_in_memory().unwrap();
    let (project, chapter) = seed(&db, "恢复稿精确版本保护");
    let (other_project, _) = seed(&db, "不同项目");
    let mut input = draft(&project, &chapter);
    let hash = workspace::content_sha256(&input.content);
    workspace::novel_chapter_save_content_impl(&db, &chapter, input.content.clone()).unwrap();
    save(&db, &input).unwrap();
    input.sequence = 2;
    save(&db, &input).unwrap();
    let before = raw_recovery(&db, &input.id);
    assert!(matches!(
        clear_saved(&db, &input, 1, &hash, &hash),
        Err(AppError::Conflict(_))
    ));
    assert!(matches!(
        clear_saved(&db, &input, 2, "", &hash),
        Err(AppError::Validation(_))
    ));
    assert!(matches!(
        db.with_transaction(|conn| store::clear_saved_in_conn(
            conn,
            &other_project,
            &chapter,
            &input.id,
            2,
            &hash,
            &hash
        )),
        Err(AppError::NotFound(_))
    ));
    assert_eq!(raw_recovery(&db, &input.id), before);
    db.with_transaction(|conn| {
        conn.execute(
            "UPDATE workspace_projects SET status='archived' WHERE id=?1",
            [&project],
        )?;
        Ok(())
    })
    .unwrap();
    assert!(matches!(
        clear_saved(&db, &input, 2, &hash, &hash),
        Err(AppError::Validation(_))
    ));
    assert_eq!(raw_recovery(&db, &input.id), before);
    db.with_transaction(|conn| {
        conn.execute(
            "UPDATE workspace_projects SET status='active' WHERE id=?1",
            [&project],
        )?;
        Ok(())
    })
    .unwrap();
    workspace::novel_chapter_save_content_impl(&db, &chapter, "不同正式稿".into()).unwrap();
    assert!(is_body_conflict(clear_saved(&db, &input, 2, &hash, &hash)));
    // Existing explicitly authorized discard is still available without claiming
    // that the two bodies are duplicates.
    db.with_transaction(|conn| store::clear_in_conn(conn, &project, &chapter, &input.id, 2))
        .unwrap();
    assert!(raw_recovery(&db, &input.id).1);
    input.sequence = 3;
    input.content.push_str("后续新恢复稿");
    save(&db, &input).unwrap();
    let newer = raw_recovery(&db, &input.id);
    assert!(matches!(
        clear_saved(&db, &input, 2, &hash, &hash),
        Err(AppError::Conflict(_))
    ));
    assert_eq!(raw_recovery(&db, &input.id), newer);
}

#[test]
fn clear_owner_guard_is_shared_by_discard_and_saved_clear() {
    let mut owners = sessions::Sessions::default();
    owners
        .register("own", "view", "project", "chapter", "recovery")
        .unwrap();
    assert!(matches!(
        ensure_clear_owner(
            &owners,
            "different",
            "project",
            "chapter",
            "recovery",
            Some("recovery")
        ),
        Err(AppError::Conflict(_))
    ));
    assert!(matches!(
        ensure_clear_owner(&owners, "own", "project", "chapter", "recovery", None),
        Err(AppError::Conflict(_))
    ));
    assert!(ensure_clear_owner(
        &owners,
        "own",
        "project",
        "chapter",
        "recovery",
        Some("recovery")
    )
    .is_ok());
    owners.release("own", "view", "project", "chapter", "recovery");
    assert!(
        ensure_clear_owner(&owners, "different", "project", "chapter", "recovery", None).is_ok()
    );
}

#[test]
fn independent_sqlite_writer_cannot_change_formal_body_between_guard_and_clear() {
    // A different SQLite connection models an Agent/CLI writer, not just the
    // same Db object's mutex. The guard uses the actual main IMMEDIATE writer.
    let root = std::env::temp_dir().join(format!("td-rec-guard-{}", uuid::Uuid::new_v4()));
    std::fs::create_dir(&root).unwrap();
    let db = Arc::new(Db::open(&root.join("test.db")).unwrap());
    let (project, chapter) = seed(&db, "跨连接清理保护");
    let input = draft(&project, &chapter);
    let hash = workspace::content_sha256(&input.content);
    workspace::novel_chapter_save_content_impl(&db, &chapter, input.content.clone()).unwrap();
    save(&db, &input).unwrap();
    let before = raw_recovery(&db, &input.id);
    let mut worker = db.open_worker_connection().unwrap();
    let (entered, wait_entered) = mpsc::channel();
    let (release, wait_release) = mpsc::channel();
    let worker_chapter = chapter.clone();
    let writer = std::thread::spawn(move || -> AppResult<()> {
        let tx = worker.transaction_with_behavior(rusqlite::TransactionBehavior::Immediate)?;
        workspace::novel_chapter_save_content_in_conn(
            &tx,
            &worker_chapter,
            "独立连接正式稿".into(),
        )?;
        entered.send(()).unwrap();
        wait_release.recv_timeout(Duration::from_secs(5)).unwrap();
        tx.commit()?;
        Ok(())
    });
    wait_entered.recv_timeout(Duration::from_secs(5)).unwrap();
    let guard_db = Arc::clone(&db);
    let guard_project = project.clone();
    let guard_chapter = chapter.clone();
    let guard_id = input.id.clone();
    let guard_hash = hash.clone();
    let (attempt, wait_attempt) = mpsc::channel();
    let clearer = std::thread::spawn(move || {
        attempt.send(()).unwrap();
        guard_db.with_transaction(|conn| {
            store::clear_saved_in_conn(
                conn,
                &guard_project,
                &guard_chapter,
                &guard_id,
                1,
                &guard_hash,
                &guard_hash,
            )
        })
    });
    wait_attempt.recv_timeout(Duration::from_secs(5)).unwrap();
    release.send(()).unwrap();
    writer.join().unwrap().unwrap();
    assert!(is_body_conflict(clearer.join().unwrap()));
    assert_eq!(raw_recovery(&db, &input.id), before);
    assert_eq!(
        workspace::novel_chapter_get_impl(&db, &chapter)
            .unwrap()
            .content,
        "独立连接正式稿"
    );
    drop(db);
    // Only the test-owned unique temporary directory created above.
    std::fs::remove_dir_all(root).unwrap();
}
