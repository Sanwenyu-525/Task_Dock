use super::tests::Fixture;
use super::*;
use crate::commands::backup::{read_bundle, write_bundle, BackupKind, BackupSources};
use crate::commands::data::{import_parsed_with, validate_bundle, ImportOptions};
use crate::commands::game_content::*;
use crate::commands::game_workspace::game_test_save_impl;
use crate::error::AppError;
use rusqlite::params;
use sha2::{Digest, Sha256};

#[path = "provenance_tests/case_history.rs"]
mod case_history;
#[path = "provenance_tests/integrity_restore.rs"]
mod integrity_restore;

#[test]
fn complete_and_quick_backup_restore_the_run_and_fixed_executor_receipt() {
    let f = Fixture::new();
    let request = f.request("receipt-backup");
    let observed = game_test_execution_run_impl(&f.db, &f.project, &request.request_id).unwrap();
    let receipt = observed.receipt.unwrap();
    let recorded =
        f.db.with_read(|conn| {
            game_test_fact_get_in_conn(conn, &f.project, &format!("object_run:{}", receipt.run_id))
        })
        .unwrap()
        .unwrap();
    for (label, kind) in [("full", BackupKind::Full), ("quick", BackupKind::Quick)] {
        let dir = f.root.join(label);
        std::fs::create_dir_all(&dir).unwrap();
        let target = dir.join("backup.json");
        write_bundle(&f.db, BackupSources::default(), &target, kind).unwrap();
        let read = read_bundle(&target, &dir.join("rows")).unwrap();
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
        fresh
            .with_read(|conn| {
                let execution = game_test_execution_get_by_request_in_conn(
                    conn,
                    &f.project,
                    &request.request_id,
                )?;
                let restored = execution.receipt.unwrap();
                assert_eq!(restored.run_id, receipt.run_id);
                assert_eq!(restored.actual_sha256, receipt.actual_sha256);
                let fact =
                    game_test_fact_get_in_conn(conn, &f.project, &recorded.fact_id)?.unwrap();
                assert_eq!(fact.trust, "controlled");
                assert_eq!(
                    fact.execution_request_id.as_deref(),
                    Some(request.request_id.as_str())
                );
                Ok(())
            })
            .unwrap();
    }
}

#[test]
fn imported_records_preserve_identity_and_reject_conflicting_replays() {
    let f = Fixture::new();
    let imported = || GameTestRunImportInput {
        run: f.manual(),
        external_source: "outside-ci".into(),
        external_record_id: "run-42".into(),
    };
    // Use a stable execution time so this really is the same external event.
    let mut first = imported();
    first.run.executed_at = "2026-12-07T00:00:00Z".into();
    let mut replay = imported();
    replay.run.executed_at = first.run.executed_at.clone();
    let run =
        f.db.with_transaction(|c| game_content_test_run_import_in_conn(c, first))
            .unwrap();
    assert_eq!(run.trust, "imported");
    assert_eq!(run.external_record_id.as_deref(), Some("run-42"));
    assert_eq!(
        f.db.with_transaction(|c| game_content_test_run_import_in_conn(c, replay.clone()))
            .unwrap()
            .id,
        run.id
    );
    replay.run.actual_result = "different event".into();
    assert!(matches!(
        f.db.with_transaction(|c| game_content_test_run_import_in_conn(c, replay)),
        Err(AppError::Conflict(_))
    ));
    f.db.with_read(|c| {
        assert_eq!(
            run_evidence_status_in_conn(c, &f.project, &run.id)?,
            "missing"
        );
        Ok(())
    })
    .unwrap();
}

#[test]
fn historical_automated_and_imported_rows_are_untrusted_and_not_relabelled() {
    let f = Fixture::new();
    for source in ["automated", "imported"] {
        let run = game_content_test_run_create_impl(&f.db, f.manual()).unwrap();
        f.db.with_conn(|c| {
            c.execute(
                "UPDATE game_test_runs SET source=?1 WHERE id=?2",
                params![source, run.id],
            )?;
            Ok(())
        })
        .unwrap();
        f.db.with_read(|c| {
            assert_eq!(
                run_evidence_status_in_conn(c, &f.project, &run.id)?,
                "untrusted"
            );
            Ok(())
        })
        .unwrap();
    }
    let rows = game_content_test_run_list_impl(&f.db, &f.project, &f.object, None, None).unwrap();
    assert!(rows.runs.iter().all(|row| row.trust == "legacy_unverified"));
}

#[test]
fn unified_facts_keep_full_project_record_and_legacy_fingerprints() {
    let f = Fixture::new();
    let manual = game_test_save_impl(
        &f.db,
        None,
        f.project.clone(),
        Some(f.build.clone()),
        "project pass".into(),
        Some("full project scope".into()),
        "passed".into(),
        None,
        Some("summary".into()),
        Some(2),
        None,
        Some("note".into()),
    )
    .unwrap();
    f.request("fact");
    game_test_execution_run_impl(&f.db, &f.project, "fact").unwrap();
    f.db.with_read(|c| {
        let facts = game_test_fact_list_in_conn(c, &f.project, None, None)?;
        assert_eq!(facts.total, 2);
        assert_eq!(facts.facts.len(), 2);
        let project = facts
            .facts
            .iter()
            .find(|r| r.record_kind == "project_test")
            .unwrap();
        assert_eq!(project.project_test.as_ref().unwrap().defect_count, 2);
        assert_eq!(project.project_test.as_ref().unwrap().note, "note");
        let raw = passed_test_revision_in_conn(c, &f.project, &manual.id)?.unwrap();
        assert_eq!(
            Some(raw.clone()),
            passed_test_revision_in_conn(c, &f.project, &format!("project_test:{}", manual.id))?
        );
        let snapshot: String = c.query_row(
            "SELECT json_array(t.updated_at,t.build_id,t.title,t.scope,t.tested_at,t.summary,
            t.defect_count,b.updated_at,b.artifact_path,b.built_at) FROM game_tests t
            JOIN game_builds b ON b.id=t.build_id AND b.project_id=t.project_id WHERE t.id=?1",
            [&manual.id],
            |r| r.get(0),
        )?;
        assert_eq!(raw, format!("{:x}", Sha256::digest(snapshot.as_bytes())));
        Ok(())
    })
    .unwrap();
}

#[test]
fn facts_lookup_and_registration_metadata_are_project_scoped() {
    let f = Fixture::new();
    let row = game_test_save_impl(
        &f.db,
        None,
        f.project.clone(),
        Some(f.build.clone()),
        "registered".into(),
        None,
        "passed".into(),
        None,
        None,
        None,
        None,
        None,
    )
    .unwrap();
    f.request("lookup");
    let receipt = game_test_execution_run_impl(&f.db, &f.project, "lookup")
        .unwrap()
        .receipt
        .unwrap();
    f.db.with_conn(|c| {
        c.execute("INSERT INTO agent_resource_revisions
            (id,resource_kind,resource_id,revision,updated_at,updated_by,actor_kind,source,content_hash)
            VALUES ('registration','game.test',?1,1,?2,'tester','agent','cli','')",params![row.id,row.updated_at])?;
        let fact=game_test_fact_get_in_conn(c,&f.project,&row.id)?.unwrap();
        assert_eq!(fact.registered_by.as_deref(),Some("agent:tester"));
        assert_eq!(fact.registration_source.as_deref(),Some("cli"));
        assert!(game_test_fact_get_in_conn(c,&f.project,&format!("object_run:{}",receipt.run_id))?.is_some());
        assert!(game_test_fact_get_in_conn(c,&f.project,"object_run:missing")?.is_none());
        c.execute("UPDATE game_tests SET updated_at='newer-time' WHERE id=?1",[&row.id])?;
        assert!(game_test_fact_get_in_conn(c,&f.project,&row.id)?.unwrap().registered_by.is_none());
        Ok(())
    }).unwrap();
}

#[test]
fn receipt_failure_rolls_back_the_run_and_request_completion_together() {
    let f = Fixture::new();
    f.request("rollback");
    f.db.with_conn(|c| {
        c.execute_batch(
            "CREATE TRIGGER fail_test_receipt BEFORE INSERT ON game_test_execution_receipts
            BEGIN SELECT RAISE(ABORT,'injected receipt failure'); END;",
        )?;
        Ok(())
    })
    .unwrap();
    assert!(game_test_execution_run_impl(&f.db, &f.project, "rollback").is_err());
    f.db.with_read(|c| {
        assert_eq!(
            c.query_row("SELECT COUNT(*) FROM game_test_runs", [], |r| r
                .get::<_, i64>(0))?,
            0
        );
        assert_eq!(
            game_test_execution_list_in_conn(c, &f.project, None)?[0].status,
            "requested"
        );
        Ok(())
    })
    .unwrap();
}

#[test]
fn revising_a_case_revokes_the_old_execution_authorization() {
    let f = Fixture::new();
    let edited = game_content_test_case_save_impl(
        &f.db,
        GameContentTestCaseInput {
            project_id: f.project.clone(),
            object_id: f.object.clone(),
            case_id: Some(f.case.clone()),
            expected_revision: Some(f.revision),
            title: "gameplay assertion".into(),
            steps: "play".into(),
            expected: "win".into(),
            ..Default::default()
        },
    )
    .unwrap();
    assert_eq!(edited.automation_kind, "manual");
    let mut request = f.input("edited");
    request.expected_case_revision = edited.revision;
    assert!(f
        .db
        .with_transaction(|c| game_test_execution_request_in_conn(c, request, "local"))
        .is_err());
}

#[test]
fn a_design_change_invalidates_old_approved_baselines_for_execution_and_stage_evidence() {
    let f = Fixture::new();
    f.request("design-proof");
    let run = game_test_execution_run_impl(&f.db, &f.project, "design-proof")
        .unwrap()
        .receipt
        .unwrap()
        .run_id;
    f.db.with_conn(|c| {
        c.execute("UPDATE game_content_objects SET name='changed live design' WHERE project_id=?1 AND id=?2",
            params![f.project,f.object])?;
        assert_eq!(run_evidence_status_in_conn(c,&f.project,&run)?,"stale");
        assert!(passed_test_revision_in_conn(c,&f.project,&format!("object_run:{run}"))?.is_none());
        Ok(())
    }).unwrap();
    assert!(f
        .db
        .with_transaction(|c| game_test_execution_request_in_conn(
            c,
            f.input("design-changed"),
            "local"
        ))
        .is_err());
}
