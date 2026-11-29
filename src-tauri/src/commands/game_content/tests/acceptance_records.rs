use super::*;

#[test]
fn acceptance_blockers_revision_and_waiver_validation() {
    let db = memdb();
    let project = make_project(&db, "阻断项目", "game");
    let object =
        game_content_save_impl(&db, save_input(&project.id, "mechanic", "受击硬直")).unwrap();
    let blocker = game_content_acceptance_blocker_save_impl(
        &db,
        GameAcceptanceBlockerInput {
            project_id: project.id.clone(),
            object_id: object.id.clone(),
            severity: "P1".into(),
            title: "受击硬直过长".into(),
            detail: "轻击也进入 1.2 秒硬直".into(),
            status: "open".into(),
            ..Default::default()
        },
    )
    .unwrap();
    let stale_update = game_content_acceptance_blocker_save_impl(
        &db,
        GameAcceptanceBlockerInput {
            project_id: project.id.clone(),
            object_id: object.id.clone(),
            blocker_id: Some(blocker.id.clone()),
            expected_revision: Some(0),
            severity: "P1".into(),
            title: "受击硬直过长".into(),
            status: "resolved".into(),
            resolution: "已调整为 0.4 秒".into(),
            ..Default::default()
        },
    );
    assert!(matches!(stale_update, Err(AppError::Conflict(_))));

    let no_resolution = game_content_acceptance_blocker_save_impl(
        &db,
        GameAcceptanceBlockerInput {
            project_id: project.id.clone(),
            object_id: object.id.clone(),
            blocker_id: Some(blocker.id.clone()),
            expected_revision: Some(1),
            severity: "P1".into(),
            title: "受击硬直过长".into(),
            status: "resolved".into(),
            ..Default::default()
        },
    );
    assert!(matches!(no_resolution, Err(AppError::Validation(_))));

    let resolved = game_content_acceptance_blocker_save_impl(
        &db,
        GameAcceptanceBlockerInput {
            project_id: project.id.clone(),
            object_id: object.id.clone(),
            blocker_id: Some(blocker.id.clone()),
            expected_revision: Some(1),
            severity: "P1".into(),
            title: "受击硬直过长".into(),
            detail: "已调整".into(),
            status: "resolved".into(),
            resolution: "硬直从 1.2 秒缩短到 0.4 秒".into(),
            ..Default::default()
        },
    )
    .unwrap();
    assert_eq!(resolved.status, "resolved");
    assert_eq!(resolved.revision, 2);
    assert!(resolved.resolved_at.is_some());

    let p0 = game_content_acceptance_blocker_save_impl(
        &db,
        GameAcceptanceBlockerInput {
            project_id: project.id.clone(),
            object_id: object.id.clone(),
            severity: "P0".into(),
            title: "受击状态导致存档损坏".into(),
            status: "open".into(),
            ..Default::default()
        },
    )
    .unwrap();
    let p0_waiver = game_content_acceptance_waiver_create_impl(
        &db,
        GameAcceptanceWaiverInput {
            project_id: project.id.clone(),
            object_id: object.id.clone(),
            target_type: "blocker".into(),
            target_id: p0.id.clone(),
            reason: "P0 不应允许豁免".into(),
            approved_by: "制作人".into(),
            expires_at: "2027-01-31T18:00:00+08:00".into(),
        },
    );
    assert!(matches!(p0_waiver, Err(AppError::Validation(_))));

    let expired_waiver = game_content_acceptance_waiver_create_impl(
        &db,
        GameAcceptanceWaiverInput {
            project_id: project.id.clone(),
            object_id: object.id.clone(),
            target_type: "blocker".into(),
            target_id: resolved.id.clone(),
            reason: "过期豁免".into(),
            approved_by: "制作人".into(),
            expires_at: "2026-11-27T18:00:00+08:00".into(),
        },
    );
    assert!(matches!(expired_waiver, Err(AppError::Validation(_))));

    game_content_set_lifecycle_impl(&db, &object.id, true, 1).unwrap();
    let archived_blocker = game_content_acceptance_blocker_save_impl(
        &db,
        GameAcceptanceBlockerInput {
            project_id: project.id.clone(),
            object_id: object.id.clone(),
            severity: "P1".into(),
            title: "归档后写阻断".into(),
            status: "open".into(),
            ..Default::default()
        },
    );
    assert!(matches!(archived_blocker, Err(AppError::Validation(_))));
    let archived_waiver = game_content_acceptance_waiver_create_impl(
        &db,
        GameAcceptanceWaiverInput {
            project_id: project.id.clone(),
            object_id: object.id.clone(),
            target_type: "blocker".into(),
            target_id: p0.id.clone(),
            reason: "归档后写豁免".into(),
            approved_by: "制作人".into(),
            expires_at: "2027-01-31T18:00:00+08:00".into(),
        },
    );
    assert!(matches!(archived_waiver, Err(AppError::Validation(_))));
}

#[test]
fn release_refs_only_reference_approved_decisions() {
    let db = memdb();
    let project = make_project(&db, "发布项目", "game");
    let object = game_content_save_impl(&db, save_input(&project.id, "mechanic", "格挡")).unwrap();
    let draft = game_content_design_version_create_impl(
        &db,
        GameContentDesignVersionInput {
            project_id: project.id.clone(),
            object_id: object.id.clone(),
            summary: Some("格挡基线".into()),
            author: None,
        },
    )
    .unwrap();
    let approved = game_content_design_version_approve_impl(&db, &draft.id).unwrap();
    let build = game_build_save_impl(
        &db,
        None,
        project.id.clone(),
        "Windows".into(),
        Some("unity".into()),
        Some("dev".into()),
        "success".into(),
        None,
        None,
        None,
        None,
        None,
        None,
    )
    .unwrap();
    let case = game_content_test_case_save_impl(
        &db,
        GameContentTestCaseInput {
            project_id: project.id.clone(),
            object_id: object.id.clone(),
            design_version_id: Some(approved.id.clone()),
            title: "格挡成功减免伤害".into(),
            steps: "按住格挡承受一次攻击".into(),
            expected: "伤害按配置减免".into(),
            platform: "PC".into(),
            mandatory: Some(true),
            ..Default::default()
        },
    )
    .unwrap();
    let dir = temp_dir("w5b-release");
    let evidence_path = dir.join("格挡证据.png");
    std::fs::write(&evidence_path, b"png").unwrap();
    let evidence = make_asset(&db, &project.id, &evidence_path);
    let passed = game_content_test_run_create_impl(
        &db,
        GameContentTestRunInput {
            project_id: project.id.clone(),
            object_id: object.id.clone(),
            case_id: case.id.clone(),
            expected_case_revision: Some(1),
            build_id: build.id.clone(),
            result: "passed".into(),
            actual_result: "减免生效".into(),
            evidence_asset_id: Some(evidence.id.clone()),
            executed_by: "QA".into(),
            executed_at: "2026-11-28T11:00:00+08:00".into(),
            ..Default::default()
        },
    )
    .unwrap();
    assert_eq!(passed.result, "passed");
    let gate = game_content_acceptance_overview_impl(&db, &project.id, &object.id, None, None)
        .unwrap()
        .gate
        .expect("应返回门禁");
    assert_eq!(gate.status, "pass");
    assert!(gate.approvable);

    let decision = game_content_acceptance_decision_create_impl(
        &db,
        GameAcceptanceDecisionInput {
            project_id: project.id.clone(),
            object_id: object.id.clone(),
            design_version_id: approved.id.clone(),
            build_id: build.id.clone(),
            conclusion: "approved".into(),
            rationale: "强制用例通过，证据可读".into(),
            decided_by: "制作人".into(),
            decided_at: "2026-11-28T11:10:00+08:00".into(),
            ..Default::default()
        },
    )
    .unwrap();
    let release = game_release_ref_create_impl(
        &db,
        GameReleaseRefInput {
            project_id: project.id.clone(),
            object_id: object.id.clone(),
            decision_id: decision.id.clone(),
            release_name: "2026.11 内部试玩版".into(),
            channel: "steam_playtest".into(),
            url: "https://example.com/build/2026-11".into(),
            note: "首个通过对象级验收的构建".into(),
        },
    )
    .unwrap();
    assert_eq!(release.decision_id, decision.id);

    let rejected = game_content_acceptance_decision_create_impl(
        &db,
        GameAcceptanceDecisionInput {
            project_id: project.id.clone(),
            object_id: object.id.clone(),
            design_version_id: approved.id.clone(),
            build_id: build.id.clone(),
            conclusion: "rejected".into(),
            rationale: "发布范围不符合预期".into(),
            decided_by: "制作人".into(),
            ..Default::default()
        },
    )
    .unwrap();
    let rejected_release = game_release_ref_create_impl(
        &db,
        GameReleaseRefInput {
            project_id: project.id.clone(),
            object_id: object.id.clone(),
            decision_id: rejected.id,
            release_name: "不应允许".into(),
            ..Default::default()
        },
    );
    assert!(matches!(rejected_release, Err(AppError::Validation(_))));

    let other_project = make_project(&db, "别的项目", "game");
    let cross_project_release = game_release_ref_create_impl(
        &db,
        GameReleaseRefInput {
            project_id: other_project.id.clone(),
            object_id: object.id.clone(),
            decision_id: decision.id.clone(),
            release_name: "跨项目".into(),
            ..Default::default()
        },
    );
    assert!(cross_project_release.is_err());

    game_content_set_lifecycle_impl(&db, &object.id, true, 1).unwrap();
    let archived_release = game_release_ref_create_impl(
        &db,
        GameReleaseRefInput {
            project_id: project.id.clone(),
            object_id: object.id.clone(),
            decision_id: decision.id,
            release_name: "归档后发布引用".into(),
            ..Default::default()
        },
    );
    assert!(matches!(archived_release, Err(AppError::Validation(_))));
    std::fs::remove_dir_all(dir).ok();
}
