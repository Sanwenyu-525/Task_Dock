use super::*;

pub(super) fn execution_facts_snapshot(db: &crate::db::Db, project: &str, run: &str) -> String {
    db.with_read(|conn| {
        Ok(conn.query_row(
            "SELECT json_array(
                json_array(q.id,q.project_id,q.object_id,q.case_id,q.case_revision,
                    q.design_version_id,q.build_id,q.build_fingerprint,q.case_snapshot_json,
                    q.request_id,q.actor,q.payload_hash,q.expected_sha256,q.status,q.requested_at),
                json_array(e.execution_id,e.project_id,e.run_id,e.executor_id,e.environment,
                    e.started_at,e.completed_at,e.result,e.reason,e.actual_sha256,
                    e.artifact_path,e.artifact_size,e.artifact_modified),
                json_array(r.id,r.project_id,r.case_id,r.case_revision,r.design_version_id,
                    r.case_snapshot_json,r.build_id,r.result,r.actual_result,r.evidence_asset_id,
                    r.evidence_timecode,r.source,r.executed_by,r.executed_at,r.environment,
                    r.item_id,r.note,r.created_at))
             FROM game_test_execution_receipts e
             JOIN game_test_execution_requests q ON q.id=e.execution_id AND q.project_id=e.project_id
             JOIN game_test_runs r ON r.id=e.run_id AND r.project_id=e.project_id
             WHERE e.project_id=?1 AND e.run_id=?2",
            params![project, run],
            |row| row.get(0),
        )?)
    })
    .unwrap()
}

pub(super) fn integrity_history_snapshot(
    db: &crate::db::Db,
    project: &str,
    run: &str,
) -> Vec<String> {
    db.with_read(|conn| {
        let mut statement = conn.prepare(
            "SELECT json_array(id,project_id,kind,actor,summary,payload_json,created_at)
             FROM project_events
             WHERE project_id=?1 AND kind='game_artifact_integrity_checked'
               AND json_extract(payload_json,'$.runId')=?2 ORDER BY id",
        )?;
        let rows = statement.query_map(params![project, run], |row| row.get(0))?;
        Ok(rows.collect::<rusqlite::Result<_>>()?)
    })
    .unwrap()
}

#[test]
fn full_and_quick_restore_keep_history_but_recheck_missing_and_same_metadata_artifacts() {
    for (label, kind) in [("full", BackupKind::Full), ("quick", BackupKind::Quick)] {
        let f = Fixture::new();
        let artifact = f.root.join("candidate.bin");
        let original = std::fs::read(&artifact).unwrap();
        let original_modified = std::fs::metadata(&artifact).unwrap().modified().unwrap();
        let request = f.request("integrity-history-backup");
        let run = game_test_execution_run_impl(&f.db, &f.project, &request.request_id)
            .unwrap()
            .receipt
            .unwrap()
            .run_id;
        let passed = recheck_artifact_evidence(&f.db, &f.project, &run).unwrap();
        assert_eq!(passed.status, "available");
        assert!(passed.id.is_some() && passed.checked_at.is_some());
        let original_facts = execution_facts_snapshot(&f.db, &f.project, &run);
        let original_history = integrity_history_snapshot(&f.db, &f.project, &run);
        assert!(!original_history.is_empty());

        let dir = f.root.join(format!("integrity-restore-{label}"));
        std::fs::create_dir_all(&dir).unwrap();
        let target = dir.join("backup.json");
        write_bundle(&f.db, BackupSources::default(), &target, kind).unwrap();
        for mutation in ["missing", "same-size-same-mtime"] {
            let read = read_bundle(&target, &dir.join(mutation)).unwrap();
            let fresh = crate::db::Db::open_in_memory().unwrap();
            let parsed = validate_bundle(&fresh, &read.data, &read.rows_dir).unwrap();
            import_parsed_with(
                &fresh,
                parsed,
                &ImportOptions {
                    allow_extended: true,
                    commit_marker: None,
                },
            )
            .unwrap();
            assert_eq!(
                execution_facts_snapshot(&fresh, &f.project, &run),
                original_facts
            );
            assert_eq!(
                integrity_history_snapshot(&fresh, &f.project, &run),
                original_history
            );
            fresh
                .with_read(|conn| {
                    let history =
                        super::evidence_history::latest_check_in_conn(conn, &f.project, &run)?
                            .unwrap();
                    assert_eq!(history.status, "untrusted");
                    assert_eq!(history.source, "history");
                    assert_eq!(history.id, passed.id);
                    assert_eq!(history.checked_at, passed.checked_at);
                    Ok(())
                })
                .unwrap();

            if mutation == "missing" {
                std::fs::remove_file(&artifact).unwrap();
            } else {
                let mut changed = original.clone();
                changed[0] ^= 1;
                std::fs::write(&artifact, &changed).unwrap();
                std::fs::File::options()
                    .write(true)
                    .open(&artifact)
                    .unwrap()
                    .set_modified(original_modified)
                    .unwrap();
                let metadata = std::fs::metadata(&artifact).unwrap();
                assert_eq!(metadata.len(), original.len() as u64);
                assert_eq!(metadata.modified().unwrap(), original_modified);
            }
            // Keep the real process cache intact: filesystem identity must reject its old digest.
            fresh
                .with_read(|conn| {
                    let current = artifact_evidence_check_in_conn(conn, &f.project, &run)?.unwrap();
                    assert_ne!(current.status, "available", "{label}/{mutation}");
                    Ok(())
                })
                .unwrap();
            {
                let _guard = prepare_artifact_evidence(
                    &fresh,
                    &f.project,
                    ArtifactCheckScope::Run(&run),
                    false,
                )
                .unwrap();
                fresh
                    .with_read(|conn| {
                        assert_ne!(
                            artifact_evidence_check_in_conn(conn, &f.project, &run)?
                                .unwrap()
                                .status,
                            "available"
                        );
                        Ok(())
                    })
                    .unwrap();
            }
            let invalid = recheck_artifact_evidence(&fresh, &f.project, &run).unwrap();
            assert_eq!(
                invalid.status,
                if mutation == "missing" {
                    "missing"
                } else {
                    "stale"
                }
            );
            assert!(invalid.id.is_some() && invalid.checked_at.is_some());
            assert_ne!(invalid.id, passed.id);
            if mutation != "missing" {
                let mut changed = original.clone();
                changed[0] ^= 1;
                assert_eq!(
                    invalid.current_sha256,
                    Some(format!("{:x}", Sha256::digest(changed)))
                );
            }
            let after_failure = integrity_history_snapshot(&fresh, &f.project, &run);
            assert!(after_failure.len() > original_history.len());
            assert!(original_history
                .iter()
                .all(|event| after_failure.contains(event)));

            std::fs::write(&artifact, &original).unwrap();
            std::fs::File::options()
                .write(true)
                .open(&artifact)
                .unwrap()
                .set_modified(original_modified)
                .unwrap();
            let recovered = recheck_artifact_evidence(&fresh, &f.project, &run).unwrap();
            assert_eq!(recovered.status, "available");
            assert_eq!(recovered.source, "local_sha256");
            assert_eq!(recovered.current_sha256.as_deref(), Some(f.sha.as_str()));
            assert_ne!(recovered.id, passed.id);
            assert_ne!(recovered.id, invalid.id);
            assert!(recovered.checked_at.is_some());
            assert_eq!(
                execution_facts_snapshot(&fresh, &f.project, &run),
                original_facts
            );
            let after_recovery = integrity_history_snapshot(&fresh, &f.project, &run);
            assert!(original_history
                .iter()
                .all(|event| after_recovery.contains(event)));
            assert!(after_recovery.len() > after_failure.len());

            // Restore over nonempty protected history, exercising the real reverse-delete order.
            let read = read_bundle(&target, &dir.join(format!("{mutation}-replace"))).unwrap();
            let parsed = validate_bundle(&fresh, &read.data, &read.rows_dir).unwrap();
            import_parsed_with(
                &fresh,
                parsed,
                &ImportOptions {
                    allow_extended: true,
                    commit_marker: None,
                },
            )
            .unwrap();
            assert_eq!(
                execution_facts_snapshot(&fresh, &f.project, &run),
                original_facts
            );
            assert_eq!(
                integrity_history_snapshot(&fresh, &f.project, &run),
                original_history
            );
        }
    }
}
