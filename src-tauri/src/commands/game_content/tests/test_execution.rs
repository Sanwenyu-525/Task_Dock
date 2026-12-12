use super::*;
use crate::commands::game_content::*;
use crate::commands::game_workspace::game_build_save_impl;
use crate::commands::project_workspace::workspace_project_save_impl;
use crate::db::Db;
use crate::error::AppError;
use rusqlite::params;
use sha2::{Digest, Sha256};
use std::path::PathBuf;

pub(super) struct Fixture {
    pub(super) db: Db,
    pub(super) root: PathBuf,
    pub(super) project: String,
    pub(super) object: String,
    pub(super) case: String,
    pub(super) revision: i64,
    pub(super) build: String,
    pub(super) sha: String,
}
impl Drop for Fixture {
    fn drop(&mut self) {
        let _ = std::fs::remove_dir_all(&self.root);
    }
}
impl Fixture {
    pub(super) fn new() -> Self {
        let db = Db::open_in_memory().unwrap();
        let root =
            std::env::temp_dir().join(format!("taskdock-game-hash-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(&root).unwrap();
        let artifact = root.join("candidate.bin");
        std::fs::write(&artifact, b"real candidate artifact").unwrap();
        let project = workspace_project_save_impl(
            &db,
            None,
            "checksum project".into(),
            "game".into(),
            Some(root.to_string_lossy().into_owned()),
            None,
            None,
        )
        .unwrap();
        let object = game_content_save_impl(
            &db,
            GameContentSaveInput {
                project_id: project.id.clone(),
                object_type: "mechanic".into(),
                name: "artifact integrity".into(),
                ..Default::default()
            },
        )
        .unwrap();
        let version = game_content_design_version_create_impl(
            &db,
            GameContentDesignVersionInput {
                project_id: project.id.clone(),
                object_id: object.id.clone(),
                summary: None,
                author: None,
            },
        )
        .unwrap();
        let version = game_content_design_version_approve_impl(&db, &version.id).unwrap();
        let case = game_content_test_case_save_impl(
            &db,
            GameContentTestCaseInput {
                project_id: project.id.clone(),
                object_id: object.id.clone(),
                design_version_id: Some(version.id),
                title: "verify candidate checksum".into(),
                steps: "read registered candidate".into(),
                expected: "SHA-256 matches".into(),
                ..Default::default()
            },
        )
        .unwrap();
        let case = game_content_test_case_automation_set_impl(
            &db,
            &GameTestCaseAutomationInput {
                project_id: project.id.clone(),
                object_id: object.id.clone(),
                case_id: case.id,
                expected_revision: case.revision,
                automation_kind: "artifact_sha256".into(),
            },
        )
        .unwrap();
        let build = game_build_save_impl(
            &db,
            None,
            project.id.clone(),
            "Windows".into(),
            None,
            None,
            "success".into(),
            None,
            None,
            None,
            Some(artifact.to_string_lossy().into_owned()),
            None,
            None,
        )
        .unwrap();
        Self {
            db,
            root,
            project: project.id,
            object: object.id,
            case: case.id,
            revision: case.revision,
            build: build.id,
            sha: format!("{:x}", Sha256::digest(b"real candidate artifact")),
        }
    }
    pub(super) fn input(&self, key: &str) -> GameTestExecutionInput {
        GameTestExecutionInput {
            project_id: self.project.clone(),
            object_id: self.object.clone(),
            case_id: self.case.clone(),
            expected_case_revision: self.revision,
            build_id: self.build.clone(),
            request_id: key.into(),
            expected_sha256: self.sha.clone(),
        }
    }
    pub(super) fn request(&self, key: &str) -> GameTestExecution {
        self.db
            .with_transaction(|c| game_test_execution_request_in_conn(c, self.input(key), "local"))
            .unwrap()
    }
    fn revoke_automation(&self) {
        game_content_test_case_automation_set_impl(
            &self.db,
            &GameTestCaseAutomationInput {
                project_id: self.project.clone(),
                object_id: self.object.clone(),
                case_id: self.case.clone(),
                expected_revision: self.revision,
                automation_kind: "manual".into(),
            },
        )
        .unwrap();
    }
    pub(super) fn manual(&self) -> GameContentTestRunInput {
        GameContentTestRunInput {
            project_id: self.project.clone(),
            object_id: self.object.clone(),
            case_id: self.case.clone(),
            expected_case_revision: Some(self.revision),
            build_id: self.build.clone(),
            result: "passed".into(),
            actual_result: "observed manually".into(),
            executed_at: crate::agents::now_iso(),
            ..Default::default()
        }
    }
}

#[test]
fn fixed_executor_reads_real_file_and_replays_one_immutable_receipt() {
    let f = Fixture::new();
    let request = f.request("first");
    assert_eq!(request.status, "requested");
    assert!(request.receipt.is_none());
    let executed = game_test_execution_run_impl(&f.db, &f.project, "first").unwrap();
    let receipt = executed.receipt.as_ref().unwrap();
    assert_eq!(receipt.result, "passed");
    assert_eq!(receipt.executor_id, EXECUTOR_ID);
    assert_eq!(receipt.actual_sha256.as_deref(), Some(f.sha.as_str()));
    assert_eq!(receipt.artifact_size, Some(23));
    let replay = game_test_execution_run_impl(&f.db, &f.project, "first").unwrap();
    assert_eq!(replay.receipt.unwrap().run_id, receipt.run_id);
    f.db.with_read(|c| {
        assert_eq!(
            c.query_row(
                "SELECT COUNT(*) FROM game_test_runs WHERE project_id=?1",
                [&f.project],
                |r| r.get::<_, i64>(0)
            )?,
            1
        );
        assert_eq!(
            run_evidence_status_in_conn(c, &f.project, &receipt.run_id)?,
            "available"
        );
        assert!(passed_test_revision_in_conn(
            c,
            &f.project,
            &format!("object_run:{}", receipt.run_id)
        )?
        .is_some());
        assert!(c
            .execute(
                "UPDATE game_test_execution_receipts SET reason='forged' WHERE execution_id=?1",
                [&request.id]
            )
            .is_err());
        Ok(())
    })
    .unwrap();
    let rows = game_content_test_run_list_impl(&f.db, &f.project, &f.object, None, None).unwrap();
    assert_eq!(rows.runs[0].trust, "controlled");
    assert_eq!(rows.runs[0].execution_request_id.as_deref(), Some("first"));
}

#[test]
fn manual_create_cannot_claim_automated_or_imported_and_skips_need_reasons() {
    let f = Fixture::new();
    for source in ["automated", "imported"] {
        let mut input = f.manual();
        input.source = Some(source.into());
        assert!(matches!(
            game_content_test_run_create_impl(&f.db, input),
            Err(AppError::Validation(_))
        ));
    }
    let mut skipped = f.manual();
    skipped.result = "skipped".into();
    skipped.actual_result = String::new();
    assert!(game_content_test_run_create_impl(&f.db, skipped).is_err());
}

#[test]
fn wrong_checksum_fails_and_missing_artifact_blocks_with_a_reason() {
    let f = Fixture::new();
    let evidence = |run: &str| {
        f.db.with_read(|conn| {
            game_test_fact_get_in_conn(conn, &f.project, &format!("object_run:{run}"))
        })
        .unwrap()
        .unwrap()
        .artifact_check
        .unwrap()
    };
    let mut input = f.input("wrong");
    input.expected_sha256 = "0".repeat(64);
    f.db.with_transaction(|c| game_test_execution_request_in_conn(c, input, "local"))
        .unwrap();
    let receipt = game_test_execution_run_impl(&f.db, &f.project, "wrong")
        .unwrap()
        .receipt
        .unwrap();
    assert_eq!(receipt.result, "failed");
    assert_eq!(receipt.actual_sha256.as_deref(), Some(f.sha.as_str()));
    assert_eq!(evidence(&receipt.run_id).original_sha256, f.sha);
    assert!(matches!(
        recheck_artifact_evidence(&f.db, &f.project, &receipt.run_id),
        Err(AppError::Conflict(_))
    ));
    f.request("missing");
    std::fs::remove_file(f.root.join("candidate.bin")).unwrap();
    let receipt = game_test_execution_run_impl(&f.db, &f.project, "missing")
        .unwrap()
        .receipt
        .unwrap();
    assert_eq!(receipt.result, "blocked");
    assert!(!receipt.reason.is_empty());
    assert!(receipt.actual_sha256.is_none());
    let check = evidence(&receipt.run_id);
    assert_eq!(check.status, "blocked");
    assert_eq!(check.source, "execution_receipt");
    assert!(check.original_sha256.is_empty());
    assert!(check.current_sha256.is_none());
    assert!(matches!(
        recheck_artifact_evidence(&f.db, &f.project, &receipt.run_id),
        Err(AppError::Conflict(_))
    ));
}

#[test]
fn unapproved_cases_stale_revisions_and_foreign_builds_cannot_be_executed() {
    let f = Fixture::new();
    let mut input = f.input("stale");
    input.expected_case_revision -= 1;
    assert!(f
        .db
        .with_transaction(|c| game_test_execution_request_in_conn(c, input, "local"))
        .is_err());
    let mut input = f.input("foreign");
    input.build_id = "foreign-build".into();
    assert!(f
        .db
        .with_transaction(|c| game_test_execution_request_in_conn(c, input, "local"))
        .is_err());
    f.revoke_automation();
    let mut input = f.input("not-enabled");
    input.expected_case_revision += 1;
    assert!(f
        .db
        .with_transaction(|c| game_test_execution_request_in_conn(c, input, "local"))
        .is_err());
}

#[test]
fn idempotency_is_content_bound_and_authorization_changes_prevent_completion() {
    let f = Fixture::new();
    let first = f.request("same");
    assert_eq!(f.request("same").id, first.id);
    let mut changed = f.input("same");
    changed.expected_sha256 = "0".repeat(64);
    assert!(matches!(
        f.db.with_transaction(|c| game_test_execution_request_in_conn(c, changed, "local")),
        Err(AppError::Conflict(_))
    ));
    f.revoke_automation();
    assert!(game_test_execution_run_impl(&f.db, &f.project, "same").is_err());
    f.db.with_read(|c| {
        assert_eq!(
            c.query_row(
                "SELECT COUNT(*) FROM game_test_execution_receipts",
                [],
                |r| r.get::<_, i64>(0)
            )?,
            0
        );
        Ok(())
    })
    .unwrap();
}

#[test]
fn changing_build_or_observed_file_invalidates_controlled_evidence() {
    let f = Fixture::new();
    let candidate = f.root.join("candidate.bin");
    let original = std::fs::read(&candidate).unwrap();
    f.request("proof");
    let run = game_test_execution_run_impl(&f.db, &f.project, "proof")
        .unwrap()
        .receipt
        .unwrap()
        .run_id;
    std::fs::write(&candidate, b"mutated artifact").unwrap();
    f.db.with_read(|c| {
        assert_eq!(run_evidence_status_in_conn(c, &f.project, &run)?, "blocked");
        Ok(())
    })
    .unwrap();
    assert_eq!(
        recheck_artifact_evidence(&f.db, &f.project, &run)
            .unwrap()
            .status,
        "stale"
    );
    f.db.with_read(|c| {
        assert_eq!(run_evidence_status_in_conn(c, &f.project, &run)?, "stale");
        Ok(())
    })
    .unwrap();
    std::fs::write(&candidate, original).unwrap();
    f.db.with_conn(|c| {
        c.execute(
            "UPDATE game_builds SET config='changed' WHERE id=?1",
            [&f.build],
        )?;
        Ok(())
    })
    .unwrap();
    let changed = recheck_artifact_evidence(&f.db, &f.project, &run).unwrap();
    assert_eq!(changed.status, "stale");
    assert_eq!(
        changed.current_sha256.as_deref(),
        Some(changed.original_sha256.as_str())
    );
    assert!(changed.reason.contains("登记已变化"));
}

#[test]
fn moving_or_restricting_a_registered_candidate_updates_the_evidence_without_touching_the_receipt()
{
    let f = Fixture::new();
    f.request("candidate-status");
    let completed = game_test_execution_run_impl(&f.db, &f.project, "candidate-status").unwrap();
    let run = &completed.receipt.as_ref().unwrap().run_id;
    let candidate = f.root.join("candidate.bin");
    let moved = f.root.join("renamed.bin");
    std::fs::rename(&candidate, &moved).unwrap();
    let missing = recheck_artifact_evidence(&f.db, &f.project, run).unwrap();
    assert_eq!(missing.status, "missing");
    assert!(missing.checked_at.is_some());
    assert!(missing.current_sha256.is_none());

    std::fs::rename(moved, &candidate).unwrap();
    let recovered = recheck_artifact_evidence(&f.db, &f.project, run).unwrap();
    assert_eq!(recovered.status, "available");
    assert_ne!(missing.id, recovered.id);

    #[cfg(windows)]
    {
        use std::os::windows::fs::OpenOptionsExt;
        let _writer = std::fs::OpenOptions::new()
            .write(true)
            .share_mode(0)
            .open(&candidate)
            .unwrap();
        assert_eq!(
            recheck_artifact_evidence(&f.db, &f.project, run)
                .unwrap()
                .status,
            "blocked"
        );
    }

    let narrower_root = f.root.join("narrow-root");
    std::fs::create_dir(&narrower_root).unwrap();
    f.db.with_conn(|conn| {
        conn.execute(
            "UPDATE workspace_projects SET root_path=?1 WHERE id=?2",
            params![narrower_root.to_string_lossy(), f.project],
        )?;
        Ok(())
    })
    .unwrap();
    let outside = recheck_artifact_evidence(&f.db, &f.project, run).unwrap();
    assert_eq!(outside.status, "untrusted");
    assert_eq!(
        outside.artifact_path,
        completed.receipt.as_ref().unwrap().artifact_path
    );
    assert_eq!(
        serde_json::to_value(
            game_test_execution_run_impl(&f.db, &f.project, "candidate-status").unwrap()
        )
        .unwrap(),
        serde_json::to_value(completed).unwrap(),
    );
}

#[test]
fn registered_requester_revocation_prevents_automatic_result_creation() {
    let f = Fixture::new();
    f.db.with_conn(|c| {
        c.execute(
            "INSERT INTO mcp_agents(id,agent_id,token_hash,scope,created_at,updated_at)
            VALUES ('hash-requester','hash-requester','','project_rw','2026-12-07','2026-12-07')",
            [],
        )?;
        Ok(())
    })
    .unwrap();
    crate::mcp::permissions::grant(&f.db, "hash-requester", "projects.write", "").unwrap();
    crate::mcp::auth::grant_project(&f.db, "hash-requester", &f.project).unwrap();
    f.db.with_transaction(|c| {
        game_test_execution_request_in_conn(c, f.input("agent"), "agent:hash-requester")
    })
    .unwrap();
    f.db.with_conn(|c| {
        c.execute(
            "UPDATE mcp_agents SET revoked_at='2026-12-07' WHERE id='hash-requester'",
            [],
        )?;
        Ok(())
    })
    .unwrap();
    assert!(matches!(
        game_test_execution_run_impl(&f.db, &f.project, "agent"),
        Err(AppError::Forbidden(_))
    ));
}

#[test]
fn executor_rejects_candidate_outside_the_canonical_project_root() {
    let f = Fixture::new();
    let outside = f.root.with_extension("outside.bin");
    std::fs::write(&outside, b"outside").unwrap();
    f.db.with_conn(|c| {
        c.execute(
            "UPDATE game_builds SET artifact_path=?1 WHERE id=?2",
            params![outside.to_string_lossy(), f.build],
        )?;
        Ok(())
    })
    .unwrap();
    f.request("outside");
    let receipt = game_test_execution_run_impl(&f.db, &f.project, "outside")
        .unwrap()
        .receipt
        .unwrap();
    assert_eq!(receipt.result, "blocked");
    assert!(receipt.actual_sha256.is_none());
    assert!(receipt.artifact_path.is_empty());
    std::fs::remove_file(outside).unwrap();
}
