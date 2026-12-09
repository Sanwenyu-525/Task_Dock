use super::*;
use crate::commands::game_workspace::{
    game_build_save_impl, game_release_scope_save_impl, lifecycle, GameLifecycleAction,
    GameLifecycleEvidenceKind as Kind, GameLifecycleReviewDecision, GameLifecycleStage,
};
use sha2::{Digest, Sha256};

fn approve() -> GameLifecycleAction {
    GameLifecycleAction::ReviewStage {
        decision: GameLifecycleReviewDecision::Approve,
        reason: "复核当前证据".into(),
    }
}

fn evidence(kind: Kind, reference: &str, sha: &str) -> GameLifecycleAction {
    GameLifecycleAction::RecordEvidence {
        kind,
        title: "发行依据".into(),
        details: "实际产物完整性与范围复核".into(),
        source: "QA".into(),
        reference_id: Some(reference.into()),
        occurred_at: None,
        version: (kind == Kind::ReleasePlan).then(|| "1.0.0".into()),
        channel: (kind == Kind::ReleasePlan).then(|| "Windows".into()),
        rollback_plan: (kind == Kind::ReleasePlan).then(|| "恢复稳定包".into()),
        artifact_ref: (kind == Kind::ReleasePlan).then(|| "candidate.bin".into()),
        artifact_sha256: matches!(kind, Kind::ReleasePlan | Kind::ReleaseReceipt)
            .then(|| sha.into()),
    }
}

fn decide(
    db: &Db,
    project: &str,
    fixture: &ApprovedScopeFixture,
    build: &str,
) -> GameAcceptanceDecision {
    game_content_acceptance_decision_create_impl(
        db,
        GameAcceptanceDecisionInput {
            project_id: project.into(),
            object_id: fixture.object_id.clone(),
            design_version_id: fixture.design_id.clone(),
            build_id: build.into(),
            conclusion: "approved".into(),
            rationale: "真实受控产物通过".into(),
            decided_by: "QA".into(),
            ..Default::default()
        },
    )
    .unwrap()
}

#[test]
fn controlled_content_changes_and_restoration_propagate_without_rewriting_approval_history() {
    let db = Db::open_in_memory().unwrap();
    let root = std::env::temp_dir().join(format!("td-evidence-chain-{}", uuid::Uuid::new_v4()));
    std::fs::create_dir_all(&root).unwrap();
    let artifact = root.join("candidate.bin");
    std::fs::write(&artifact, b"source candidate").unwrap();
    let modified = std::fs::metadata(&artifact).unwrap().modified().unwrap();
    let project = workspace_project_save_impl(
        &db,
        None,
        "完整性传播".into(),
        "game".into(),
        Some(root.to_string_lossy().into_owned()),
        None,
        None,
    )
    .unwrap()
    .id;
    let build = game_build_save_impl(
        &db,
        None,
        project.clone(),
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
    .unwrap()
    .id;
    let fixture = make_approved_scope(&db, &project, &build);
    let case = game_content_test_case_list_impl(&db, &project, &fixture.object_id, None, None)
        .unwrap()
        .cases
        .remove(0);
    let case = game_content_test_case_automation_set_impl(
        &db,
        &GameTestCaseAutomationInput {
            project_id: project.clone(),
            object_id: fixture.object_id.clone(),
            case_id: case.id,
            expected_revision: case.revision,
            automation_kind: "artifact_sha256".into(),
        },
    )
    .unwrap();
    let sha = format!("{:x}", Sha256::digest(b"source candidate"));
    db.with_transaction(|conn| {
        game_test_execution_request_in_conn(
            conn,
            GameTestExecutionInput {
                project_id: project.clone(),
                object_id: fixture.object_id.clone(),
                case_id: case.id.clone(),
                expected_case_revision: case.revision,
                build_id: build.clone(),
                request_id: "chain".into(),
                expected_sha256: sha.clone(),
            },
            "local",
        )
    })
    .unwrap();
    let execution = game_test_execution_run_impl(&db, &project, "chain").unwrap();
    let run = execution.receipt.as_ref().unwrap().run_id.clone();
    let run_ref = format!("object_run:{run}");
    let decision = decide(&db, &project, &fixture, &build);
    let scope = game_release_scope_save_impl(
        &db,
        GameReleaseScopeSaveInput {
            project_id: project.clone(),
            scope_id: Some(fixture.scope.id.clone()),
            expected_revision: Some(1),
            expected_iteration: 1,
            release_version: "1.0.0".into(),
            build_id: build.clone(),
            items: vec![GameReleaseScopeItemInput {
                object_id: fixture.object_id.clone(),
                required: true,
                decision_id: Some(decision.id.clone()),
            }],
        },
    )
    .unwrap();
    db.with_conn(|conn| {
        conn.execute(
            "INSERT INTO game_lifecycle_activity
            (project_id,revision,type,from_stage,to_stage,iteration,reason,actor,created_at)
            VALUES (?1,1,'stage_approved','alpha','beta',1,'测试夹具','desktop',?2)",
            params![project, crate::agents::now_iso()],
        )?;
        Ok(())
    })
    .unwrap();
    let apply = |action| {
        let state = lifecycle::get(&db, &project).unwrap();
        lifecycle::apply(&db, &project, state.revision, action)
    };
    apply(evidence(Kind::Build, &build, &sha)).unwrap();
    let ready = apply(evidence(Kind::Test, &run_ref, &sha)).unwrap();
    assert!(ready.gate.ready);
    // A warm read cache is not a fresh approval proof for callers already inside a transaction.
    assert!(db
        .with_transaction(
            |conn| crate::commands::game_workspace::game_lifecycle_apply_in_conn(
                conn,
                &project,
                ready.revision,
                approve(),
                "local-cli-test"
            )
        )
        .is_err());
    assert_eq!(
        lifecycle::get(&db, &project).unwrap().revision,
        ready.revision
    );
    apply(approve()).unwrap();
    apply(evidence(Kind::ReleasePlan, &build, &sha)).unwrap();
    apply(evidence(Kind::Test, &run_ref, &sha)).unwrap();
    let approved = apply(approve()).unwrap();
    assert_eq!(approved.activity[0].kind, "release_approved");
    let original_gate = serde_json::to_string(approved.activity[0].gate.as_ref().unwrap()).unwrap();
    assert!(
        !original_gate.contains("artifactCheck"),
        "检查时间/事件不能进入审批依据"
    );
    let history = || {
        db.with_read(|conn| Ok(conn.query_row(
        "SELECT gate_json FROM game_lifecycle_activity WHERE project_id=?1 AND type='release_approved' ORDER BY revision LIMIT 1",
        [&project],|row|row.get::<_,String>(0))?)).unwrap()
    };
    let original_history = history();
    // An identical forced recheck must not invalidate the previous semantic approval.
    {
        let _guard =
            prepare_artifact_evidence(&db, &project, ArtifactCheckScope::Lifecycle, true).unwrap();
        assert_eq!(
            lifecycle::get(&db, &project).unwrap().gate.next_stage,
            Some(GameLifecycleStage::LiveOps)
        );
    }
    let replace = |bytes: &[u8]| {
        std::fs::write(&artifact, bytes).unwrap();
        std::fs::File::options()
            .write(true)
            .open(&artifact)
            .unwrap()
            .set_times(std::fs::FileTimes::new().set_modified(modified))
            .unwrap();
    };
    replace(b"change candidate");
    {
        let _guard =
            prepare_artifact_evidence(&db, &project, ArtifactCheckScope::Build(&build), true)
                .unwrap();
        let fact = db
            .with_read(|conn| game_test_fact_get_in_conn(conn, &project, &run_ref))
            .unwrap()
            .unwrap();
        assert_eq!(fact.result, "passed", "原始执行结果必须保留");
        assert_eq!(fact.evidence_status, "stale");
        let reason = db
            .with_read(|conn| artifact_evidence_reason_in_conn(conn, &project, &run))
            .unwrap()
            .unwrap();
        assert!(!reason.is_empty());
        let overview = game_content_acceptance_overview_impl(
            &db,
            &project,
            &fixture.object_id,
            Some(fixture.design_id.clone()),
            Some(build.clone()),
        )
        .unwrap();
        assert!(!overview.gate.as_ref().unwrap().approvable);
        assert_eq!(overview.gate.as_ref().unwrap().cases[0].reason, reason);
        let old = overview
            .decisions
            .iter()
            .find(|row| row.id == decision.id)
            .unwrap();
        assert!(!old.current_valid);
        let checked = db
            .with_read(|conn| {
                game_release_scope_check_in_conn(
                    conn,
                    &project,
                    &scope.id,
                    scope.revision,
                    &crate::agents::now_iso(),
                )
            })
            .unwrap();
        assert!(!checked.ready);
        assert!(!checked.items[0].valid);
        assert!(checked.items[0]
            .reasons
            .iter()
            .any(|text| text.contains(&reason)));
        let current = lifecycle::get(&db, &project).unwrap();
        assert!(!current.gate.ready);
        assert!(current
            .gate
            .requirements
            .iter()
            .any(|req| !req.met && req.reason.contains(&reason)));
    }
    assert!(apply(approve()).is_err());
    assert!(apply(evidence(Kind::ReleaseReceipt, &build, &sha)).is_err());
    assert_eq!(history(), original_history, "失效复核不能改写历史审批");
    replace(b"source candidate");
    {
        let _guard =
            prepare_artifact_evidence(&db, &project, ArtifactCheckScope::Build(&build), true)
                .unwrap();
        let fact = db
            .with_read(|conn| game_test_fact_get_in_conn(conn, &project, &run_ref))
            .unwrap()
            .unwrap();
        assert_eq!(fact.evidence_status, "available");
        assert!(
            db.with_read(|conn| game_release_scope_check_in_conn(
                conn,
                &project,
                &scope.id,
                scope.revision,
                &crate::agents::now_iso()
            ))
            .unwrap()
            .ready
        );
        assert_eq!(
            lifecycle::get(&db, &project).unwrap().gate.next_stage,
            Some(GameLifecycleStage::LiveOps)
        );
    }
    assert!(
        decide(&db, &project, &fixture, &build).current_valid,
        "恢复后可以创建新的验收决定"
    );
    assert_eq!(history(), original_history);
    std::fs::remove_dir_all(&root).unwrap();
}
