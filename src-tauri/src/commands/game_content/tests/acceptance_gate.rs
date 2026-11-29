use super::*;

#[test]
fn acceptance_gate_requires_mandatory_cases_and_blocks_p0() {
    let db = memdb();
    let project = make_project(&db, "验收门禁项目", "game");
    let object =
        game_content_save_impl(&db, save_input(&project.id, "mechanic", "闪避机制")).unwrap();
    let draft = game_content_design_version_create_impl(
        &db,
        GameContentDesignVersionInput {
            project_id: project.id.clone(),
            object_id: object.id.clone(),
            summary: Some("验收基线".into()),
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

    let overview =
        game_content_acceptance_overview_impl(&db, &project.id, &object.id, None, None).unwrap();
    assert_eq!(
        overview.selected_design_version_id.as_deref(),
        Some(approved.id.as_str())
    );
    assert_eq!(
        overview.selected_build_id.as_deref(),
        Some(build.id.as_str())
    );
    let gate = overview.gate.expect("应返回门禁");
    assert_eq!(gate.status, "not_tested");
    assert!(!gate.approvable);
    assert_eq!(gate.summary.mandatory_total, 0);

    let rejected = game_content_acceptance_decision_create_impl(
        &db,
        GameAcceptanceDecisionInput {
            project_id: project.id.clone(),
            object_id: object.id.clone(),
            design_version_id: approved.id.clone(),
            build_id: build.id.clone(),
            conclusion: "rejected".into(),
            scope: "对象级验收".into(),
            rationale: "尚无强制用例，先记录拒绝结论".into(),
            decided_by: "制作人".into(),
            decided_at: "2026-11-28T10:00:00+08:00".into(),
        },
    )
    .unwrap();
    assert_eq!(rejected.gate_status, "not_tested");
    assert_eq!(rejected.conclusion, "rejected");

    let premature = game_content_acceptance_decision_create_impl(
        &db,
        GameAcceptanceDecisionInput {
            project_id: project.id.clone(),
            object_id: object.id.clone(),
            design_version_id: approved.id.clone(),
            build_id: build.id.clone(),
            conclusion: "approved".into(),
            rationale: "无强制用例也批准".into(),
            decided_by: "制作人".into(),
            ..Default::default()
        },
    );
    assert!(matches!(premature, Err(AppError::Validation(_))));

    let case = game_content_test_case_save_impl(
        &db,
        GameContentTestCaseInput {
            project_id: project.id.clone(),
            object_id: object.id.clone(),
            design_version_id: Some(approved.id.clone()),
            title: "闪避取消后摇".into(),
            precondition: "地面且耐力充足".into(),
            steps: "闪避后立即攻击".into(),
            expected: "取消恢复阶段".into(),
            platform: "PC / 手柄".into(),
            mandatory: Some(true),
            ..Default::default()
        },
    )
    .unwrap();
    let failed_run = game_content_test_run_create_impl(
        &db,
        GameContentTestRunInput {
            project_id: project.id.clone(),
            object_id: object.id.clone(),
            case_id: case.id.clone(),
            expected_case_revision: Some(1),
            build_id: build.id.clone(),
            result: "failed".into(),
            actual_result: "闪避后仍进入恢复阶段".into(),
            executed_by: "QA 小周".into(),
            executed_at: "2026-11-28T10:10:00+08:00".into(),
            ..Default::default()
        },
    )
    .unwrap();
    assert_eq!(failed_run.result, "failed");
    let gate = game_content_acceptance_overview_impl(&db, &project.id, &object.id, None, None)
        .unwrap()
        .gate
        .expect("应返回门禁");
    assert_eq!(gate.status, "fail");
    assert!(!gate.approvable);
    assert_eq!(gate.summary.fail, 1);

    let p1 = game_content_acceptance_blocker_save_impl(
        &db,
        GameAcceptanceBlockerInput {
            project_id: project.id.clone(),
            object_id: object.id.clone(),
            severity: "P1".into(),
            title: "闪避取消手感偏硬".into(),
            detail: "与设计基线存在可感知差异".into(),
            status: "open".into(),
            ..Default::default()
        },
    )
    .unwrap();
    assert_eq!(p1.revision, 1);
    let gate = game_content_acceptance_overview_impl(&db, &project.id, &object.id, None, None)
        .unwrap()
        .gate
        .expect("应返回门禁");
    assert_eq!(gate.status, "blocked");
    assert_eq!(gate.summary.p1_open, 1);

    let waiver = game_content_acceptance_waiver_create_impl(
        &db,
        GameAcceptanceWaiverInput {
            project_id: project.id.clone(),
            object_id: object.id.clone(),
            target_type: "test_case".into(),
            target_id: case.id.clone(),
            reason: "首轮失败已知，排期修复前先记录风险".into(),
            approved_by: "制作人".into(),
            expires_at: "2027-01-31T18:00:00+08:00".into(),
        },
    )
    .unwrap();
    assert!(waiver.active);
    let blocker_waiver = game_content_acceptance_waiver_create_impl(
        &db,
        GameAcceptanceWaiverInput {
            project_id: project.id.clone(),
            object_id: object.id.clone(),
            target_type: "blocker".into(),
            target_id: p1.id.clone(),
            reason: "手感偏差已排期修复，先记录风险".into(),
            approved_by: "制作人".into(),
            expires_at: "2027-01-31T18:00:00+08:00".into(),
        },
    )
    .unwrap();
    assert!(blocker_waiver.active);
    let gate = game_content_acceptance_overview_impl(&db, &project.id, &object.id, None, None)
        .unwrap()
        .gate
        .expect("应返回门禁");
    assert_eq!(gate.status, "waived");
    assert_eq!(gate.summary.waived, 1);
    assert_eq!(gate.summary.p1_waived, 1);
    assert!(gate.approvable);

    let approved_decision = game_content_acceptance_decision_create_impl(
        &db,
        GameAcceptanceDecisionInput {
            project_id: project.id.clone(),
            object_id: object.id.clone(),
            design_version_id: approved.id.clone(),
            build_id: build.id.clone(),
            conclusion: "approved".into(),
            scope: "对象级验收".into(),
            rationale: "强制用例显式豁免，记录风险后批准".into(),
            decided_by: "制作人".into(),
            decided_at: "2026-11-28T10:20:00+08:00".into(),
        },
    )
    .unwrap();
    assert_eq!(approved_decision.gate_status, "waived");
    assert_eq!(approved_decision.gate_summary.waived, 1);
    assert!(approved_decision.snapshot_valid);

    let p0 = game_content_acceptance_blocker_save_impl(
        &db,
        GameAcceptanceBlockerInput {
            project_id: project.id.clone(),
            object_id: object.id.clone(),
            severity: "P0".into(),
            title: "闪避导致角色穿墙".into(),
            detail: "可在关卡边界复现，属于数据与安全级缺陷".into(),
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
            reason: "试图豁免 P0".into(),
            approved_by: "制作人".into(),
            expires_at: "2027-01-31T18:00:00+08:00".into(),
        },
    );
    assert!(matches!(p0_waiver, Err(AppError::Validation(_))));

    let gate = game_content_acceptance_overview_impl(&db, &project.id, &object.id, None, None)
        .unwrap()
        .gate
        .expect("应返回门禁");
    assert_eq!(gate.status, "blocked");
    assert_eq!(gate.summary.p0_open, 1);
    assert!(!gate.approvable);
    let after_p0 = game_content_acceptance_decision_create_impl(
        &db,
        GameAcceptanceDecisionInput {
            project_id: project.id.clone(),
            object_id: object.id.clone(),
            design_version_id: approved.id.clone(),
            build_id: build.id.clone(),
            conclusion: "approved".into(),
            rationale: "P0 未解决仍批准".into(),
            decided_by: "制作人".into(),
            ..Default::default()
        },
    );
    assert!(matches!(after_p0, Err(AppError::Validation(_))));

    let decisions = game_content_acceptance_overview_impl(&db, &project.id, &object.id, None, None)
        .unwrap()
        .decisions;
    let historical = decisions
        .iter()
        .find(|decision| decision.id == approved_decision.id)
        .expect("历史决定应保留");
    assert_eq!(historical.gate_status, "waived");
    assert_eq!(historical.gate_summary.waived, 1);
    assert_eq!(historical.gate_summary.p0_open, 0);
}
