use super::*;
use crate::commands::game_content::*;
use crate::commands::project_workspace::workspace_project_save_impl;
use crate::db::Db;
use crate::error::AppError;
use rusqlite::params;

pub(in crate::commands::game_workspace) struct ApprovedScopeFixture {
    pub scope: GameReleaseScope,
    pub decision_id: String,
    pub object_id: String,
    pub design_id: String,
    path: std::path::PathBuf,
}

impl Drop for ApprovedScopeFixture {
    fn drop(&mut self) {
        let _ = std::fs::remove_file(&self.path);
    }
}

pub(in crate::commands::game_workspace) fn make_approved_scope(
    db: &Db,
    project_id: &str,
    build_id: &str,
) -> ApprovedScopeFixture {
    let object = game_content_save_impl(
        db,
        GameContentSaveInput {
            project_id: project_id.into(),
            object_type: "system".into(),
            name: "发行核心系统".into(),
            ..Default::default()
        },
    )
    .unwrap();
    let design = game_content_design_version_create_impl(
        db,
        GameContentDesignVersionInput {
            project_id: project_id.into(),
            object_id: object.id.clone(),
            ..Default::default()
        },
    )
    .unwrap();
    game_content_design_version_approve_impl(db, &design.id).unwrap();
    let case = game_content_test_case_save_impl(
        db,
        GameContentTestCaseInput {
            project_id: project_id.into(),
            object_id: object.id.clone(),
            design_version_id: Some(design.id.clone()),
            title: "发行强制回归".into(),
            steps: "启动并保存".into(),
            expected: "存档正确".into(),
            mandatory: Some(true),
            ..Default::default()
        },
    )
    .unwrap();
    let path = std::env::temp_dir().join(format!("taskdock-scope-{}.txt", uuid::Uuid::new_v4()));
    std::fs::write(&path, b"manual QA evidence").unwrap();
    let asset_id = uuid::Uuid::new_v4().to_string();
    db.with_conn(|conn| {
        conn.execute(
            "INSERT INTO game_assets (id, project_id, kind, name, path, created_at, updated_at)
            VALUES (?1, ?2, 'other', '人工验证证据', ?3, 'initial', 'initial')",
            params![asset_id, project_id, path.to_string_lossy()],
        )?;
        Ok(())
    })
    .unwrap();
    game_content_test_run_create_impl(
        db,
        GameContentTestRunInput {
            project_id: project_id.into(),
            object_id: object.id.clone(),
            case_id: case.id,
            expected_case_revision: Some(case.revision),
            build_id: build_id.into(),
            result: "passed".into(),
            actual_result: "存档正确".into(),
            evidence_asset_id: Some(asset_id),
            executed_by: "QA".into(),
            executed_at: "2026-12-01T09:00:00Z".into(),
            ..Default::default()
        },
    )
    .unwrap();
    let decision = game_content_acceptance_decision_create_impl(
        db,
        GameAcceptanceDecisionInput {
            project_id: project_id.into(),
            object_id: object.id.clone(),
            design_version_id: design.id.clone(),
            build_id: build_id.into(),
            conclusion: "approved".into(),
            rationale: "强制测试通过".into(),
            decided_by: "负责人".into(),
            ..Default::default()
        },
    )
    .unwrap();
    assert!(decision.current_valid, "{:?}", decision.invalid_reasons);
    let scope = db
        .with_transaction(|conn| {
            game_release_scope_save_in_conn(
                conn,
                GameReleaseScopeSaveInput {
                    project_id: project_id.into(),
                    scope_id: None,
                    expected_revision: None,
                    expected_iteration: 1,
                    release_version: "1.0.0".into(),
                    build_id: build_id.into(),
                    items: vec![GameReleaseScopeItemInput {
                        object_id: object.id.clone(),
                        required: true,
                        decision_id: None,
                    }],
                },
                "desktop",
            )
        })
        .unwrap();
    ApprovedScopeFixture {
        scope,
        decision_id: decision.id,
        object_id: object.id,
        design_id: design.id,
        path,
    }
}

fn setup() -> (Db, String, ApprovedScopeFixture) {
    let db = Db::open_in_memory().unwrap();
    let project = workspace_project_save_impl(
        &db,
        None,
        "发行范围测试".into(),
        "game".into(),
        None,
        None,
        None,
    )
    .unwrap();
    db.with_conn(|conn| {
        conn.execute("INSERT INTO game_builds (id, project_id, target, status, built_at, created_at, updated_at)
            VALUES ('build', ?1, 'Windows', 'success', '2026-12-01T08:00:00Z', 'initial', 'initial')", [&project.id])?;
        Ok(())
    }).unwrap();
    let fixture = make_approved_scope(&db, &project.id, "build");
    (db, project.id, fixture)
}

fn check(db: &Db, project: &str, scope: &GameReleaseScope) -> GameReleaseScopeGateSnapshot {
    db.with_read(|conn| {
        game_release_scope_check_in_conn(
            conn,
            project,
            &scope.id,
            scope.revision,
            &crate::agents::now_iso(),
        )
    })
    .unwrap()
}

#[test]
fn scope_auto_captures_decision_and_revisions_preserve_history() {
    let (db, project, fixture) = setup();
    assert_eq!(
        fixture.scope.items[0].decision_id.as_deref(),
        Some(fixture.decision_id.as_str())
    );
    assert_eq!(fixture.scope.items[0].run_ids.len(), 1);
    assert!(check(&db, &project, &fixture.scope).ready);
    let input = GameReleaseScopeSaveInput {
        project_id: project.clone(),
        scope_id: Some(fixture.scope.id.clone()),
        expected_revision: Some(1),
        expected_iteration: 1,
        release_version: "1.0.0".into(),
        build_id: "build".into(),
        items: vec![GameReleaseScopeItemInput {
            object_id: fixture.object_id.clone(),
            required: true,
            decision_id: None,
        }],
    };
    let revised = db
        .with_transaction(|conn| game_release_scope_save_in_conn(conn, input.clone(), "desktop"))
        .unwrap();
    assert_eq!(revised.revision, 2);
    assert!(check(&db, &project, &revised).ready);
    assert!(!check(&db, &project, &fixture.scope).ready);
    assert!(matches!(
        db.with_transaction(|conn| game_release_scope_save_in_conn(conn, input, "desktop")),
        Err(AppError::Conflict(_))
    ));
    let old = db
        .with_read(|conn| {
            game_release_scope_get_in_conn(conn, &project, &fixture.scope.id, Some(1))
        })
        .unwrap();
    assert_eq!(
        serde_json::to_string(&old).unwrap(),
        serde_json::to_string(&fixture.scope).unwrap()
    );
}

#[test]
fn changed_design_and_build_invalidate_decisions_without_rewriting_history() {
    let (db, project, fixture) = setup();
    let before: String = db
        .with_read(|conn| {
            Ok(conn.query_row(
                "SELECT gate_snapshot_json FROM game_acceptance_decisions WHERE id = ?1",
                [&fixture.decision_id],
                |row| row.get(0),
            )?)
        })
        .unwrap();
    db.with_conn(|conn| {
        conn.execute("UPDATE game_content_objects SET summary = '设计变化', revision = revision + 1 WHERE id = ?1", [&fixture.object_id])?;
        Ok(())
    }).unwrap();
    let result = check(&db, &project, &fixture.scope);
    assert!(!result.ready);
    assert!(result.items[0]
        .reasons
        .iter()
        .any(|reason| reason.contains("已变化")));
    let gate = db
        .with_read(|conn| {
            acceptance_gate_for_conn(
                conn,
                &project,
                &fixture.object_id,
                &fixture.design_id,
                "build",
            )
        })
        .unwrap();
    assert!(!gate.approvable);
    assert_eq!(gate.status, "stale");
    let after: String = db
        .with_read(|conn| {
            Ok(conn.query_row(
                "SELECT gate_snapshot_json FROM game_acceptance_decisions WHERE id = ?1",
                [&fixture.decision_id],
                |row| row.get(0),
            )?)
        })
        .unwrap();
    assert_eq!(before, after);
    db.with_conn(|conn| {
        conn.execute(
            "UPDATE game_builds SET artifact_path = 'changed.zip' WHERE id = 'build'",
            [],
        )?;
        Ok(())
    })
    .unwrap();
    assert!(check(&db, &project, &fixture.scope)
        .reasons
        .iter()
        .any(|reason| reason.contains("构建已变化")));
}

#[test]
fn legacy_decision_is_readable_but_cannot_approve_a_new_release() {
    let (db, project, fixture) = setup();
    db.with_conn(|conn| {
        conn.execute("UPDATE game_acceptance_decisions SET gate_snapshot_json = json_set(
            json_remove(gate_snapshot_json, '$.objectRevision', '$.designContentHash', '$.buildFingerprint'), '$.schemaVersion', 1)
            WHERE id = ?1", [&fixture.decision_id])?;
        Ok(())
    }).unwrap();
    let overview =
        game_content_acceptance_overview_impl(&db, &project, &fixture.object_id, None, None)
            .unwrap();
    assert!(overview.decisions[0].snapshot_valid);
    assert!(!overview.decisions[0].current_valid);
    assert!(overview.decisions[0]
        .invalid_reasons
        .iter()
        .any(|reason| reason.contains("历史决定")));
    assert!(!check(&db, &project, &fixture.scope).ready);
}

#[test]
fn required_dependencies_and_in_scope_optional_blockers_are_enforced() {
    let (db, project, fixture) = setup();
    let other = game_content_save_impl(
        &db,
        GameContentSaveInput {
            project_id: project.clone(),
            object_type: "system".into(),
            name: "未纳入系统".into(),
            ..Default::default()
        },
    )
    .unwrap();
    db.with_conn(|conn| {
        conn.execute("INSERT INTO game_acceptance_blockers (id, project_id, object_id, severity, title, created_at, updated_at)
            VALUES ('outside-p0', ?1, ?2, 'P0', '范围外阻断', 'initial', 'initial')", params![project, other.id])?;
        Ok(())
    }).unwrap();
    assert!(check(&db, &project, &fixture.scope).ready);
    game_content_relation_create_impl(
        &db,
        GameContentRelationInput {
            project_id: project.clone(),
            source_object_id: fixture.object_id.clone(),
            target_object_id: other.id.clone(),
            relation_type: "depends_on".into(),
            note: None,
        },
    )
    .unwrap();
    assert!(check(&db, &project, &fixture.scope).items[0]
        .reasons
        .iter()
        .any(|reason| reason.contains("必需依赖")));
    let revised = db
        .with_transaction(|conn| {
            game_release_scope_save_in_conn(
                conn,
                GameReleaseScopeSaveInput {
                    project_id: project.clone(),
                    scope_id: Some(fixture.scope.id.clone()),
                    expected_revision: Some(1),
                    expected_iteration: 1,
                    release_version: "1.0.0".into(),
                    build_id: "build".into(),
                    items: vec![
                        GameReleaseScopeItemInput {
                            object_id: fixture.object_id.clone(),
                            required: true,
                            decision_id: None,
                        },
                        GameReleaseScopeItemInput {
                            object_id: other.id,
                            required: false,
                            decision_id: None,
                        },
                    ],
                },
                "desktop",
            )
        })
        .unwrap();
    assert!(check(&db, &project, &revised)
        .reasons
        .iter()
        .any(|reason| reason.contains("P0/P1")));
}

#[test]
fn beta_and_release_use_the_declared_scope_and_revisions_invalidate_prior_approvals() {
    use crate::commands::game_workspace::{
        lifecycle, GameLifecycleAction, GameLifecycleEvidenceKind as Kind,
        GameLifecycleReviewDecision,
    };
    let (db, project, fixture) = setup();
    let outside = game_content_save_impl(
        &db,
        GameContentSaveInput {
            project_id: project.clone(),
            object_type: "system".into(),
            name: "下个版本对象".into(),
            ..Default::default()
        },
    )
    .unwrap();
    db.with_conn(|conn| {
        conn.execute("INSERT INTO game_lifecycle_activity
            (project_id, revision, type, from_stage, to_stage, iteration, reason, actor, created_at)
            VALUES (?1, 1, 'stage_approved', 'alpha', 'beta', 1, '测试夹具', 'desktop', '2026-12-01T08:00:00Z')", [&project])?;
        conn.execute("INSERT INTO game_acceptance_blockers (id, project_id, object_id, severity, title, created_at, updated_at)
            VALUES ('next-version-p0', ?1, ?2, 'P0', '下个版本问题', 'initial', 'initial')", params![project, outside.id])?;
        Ok(())
    }).unwrap();
    let apply = |action| {
        let current = lifecycle::get(&db, &project).unwrap();
        lifecycle::apply(&db, &project, current.revision, action)
    };
    let evidence = |kind, reference: String| GameLifecycleAction::RecordEvidence {
        kind,
        title: "发行依据".into(),
        details: "核对本轮版本与构建".into(),
        source: "QA".into(),
        reference_id: Some(reference),
        occurred_at: None,
        version: (kind == Kind::ReleasePlan).then(|| "1.0.0".into()),
        channel: (kind == Kind::ReleasePlan).then(|| "Windows".into()),
        rollback_plan: (kind == Kind::ReleasePlan).then(|| "恢复稳定包".into()),
        artifact_ref: (kind == Kind::ReleasePlan).then(|| "ci://release/package.zip".into()),
        artifact_sha256: matches!(kind, Kind::ReleasePlan | Kind::ReleaseReceipt)
            .then(|| "ad".repeat(32)),
    };
    let approve = || GameLifecycleAction::ReviewStage {
        decision: GameLifecycleReviewDecision::Approve,
        reason: "人工独立核对".into(),
    };
    apply(evidence(Kind::Build, "build".into())).unwrap();
    let run_ref = format!("object_run:{}", fixture.scope.items[0].run_ids[0]);
    let beta = apply(evidence(Kind::Test, run_ref.clone())).unwrap();
    assert!(beta.gate.ready, "{:?}", beta.gate.requirements);
    apply(approve()).unwrap();
    apply(evidence(Kind::ReleasePlan, "build".into())).unwrap();
    assert!(apply(evidence(Kind::Test, run_ref)).unwrap().gate.ready);
    let approved = apply(approve()).unwrap();
    assert_eq!(approved.activity[0].kind, "release_approved");
    assert_eq!(
        approved.activity[0]
            .gate
            .as_ref()
            .unwrap()
            .release_scope
            .as_ref()
            .unwrap()
            .scope_revision,
        1
    );
    db.with_transaction(|conn| {
        game_release_scope_save_in_conn(
            conn,
            GameReleaseScopeSaveInput {
                project_id: project.clone(),
                scope_id: Some(fixture.scope.id.clone()),
                expected_revision: Some(1),
                expected_iteration: 1,
                release_version: "1.0.0".into(),
                build_id: "build".into(),
                items: vec![GameReleaseScopeItemInput {
                    object_id: fixture.object_id.clone(),
                    required: true,
                    decision_id: None,
                }],
            },
            "desktop",
        )
    })
    .unwrap();
    let changed = lifecycle::get(&db, &project).unwrap();
    assert!(!changed.gate.ready);
    assert!(apply(evidence(Kind::ReleaseReceipt, "build".into())).is_err());
    assert!(
        apply(evidence(Kind::ReleasePlan, "build".into()))
            .unwrap()
            .gate
            .ready
    );
    let reviewed = apply(approve()).unwrap();
    assert_eq!(
        reviewed.activity[0]
            .gate
            .as_ref()
            .unwrap()
            .release_scope
            .as_ref()
            .unwrap()
            .scope_revision,
        2
    );
    assert!(reviewed
        .activity
        .iter()
        .filter_map(|row| row.gate.as_ref())
        .filter_map(|gate| gate.release_scope.as_ref())
        .any(|scope| scope.scope_revision == 1));
}

#[path = "tests/evidence_propagation.rs"]
mod evidence_propagation;
