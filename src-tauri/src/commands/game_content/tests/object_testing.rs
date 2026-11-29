use super::*;

#[test]
fn test_cases_require_approved_version_and_reject_stale_edit() {
    let db = memdb();
    let project = make_project(&db, "用例项目", "game");
    let other_project = make_project(&db, "另一个游戏", "game");
    let object =
        game_content_save_impl(&db, save_input(&project.id, "mechanic", "闪避机制")).unwrap();
    let other_object =
        game_content_save_impl(&db, save_input(&project.id, "mechanic", "受击机制")).unwrap();
    let other_project_object =
        game_content_save_impl(&db, save_input(&other_project.id, "mechanic", "外力机制")).unwrap();

    let draft = game_content_design_version_create_impl(
        &db,
        GameContentDesignVersionInput {
            project_id: project.id.clone(),
            object_id: object.id.clone(),
            summary: Some("未批准基线".into()),
            author: None,
        },
    )
    .unwrap();
    let draft_case = game_content_test_case_save_impl(
        &db,
        GameContentTestCaseInput {
            project_id: project.id.clone(),
            object_id: object.id.clone(),
            design_version_id: Some(draft.id.clone()),
            title: "闪避取消后摇".into(),
            steps: "按下闪避后立即攻击".into(),
            expected: "取消恢复阶段并进入攻击".into(),
            ..Default::default()
        },
    );
    assert!(matches!(draft_case, Err(AppError::Validation(_))));

    let approved = game_content_design_version_approve_impl(&db, &draft.id).unwrap();
    let case = game_content_test_case_save_impl(
        &db,
        GameContentTestCaseInput {
            project_id: project.id.clone(),
            object_id: object.id.clone(),
            design_version_id: Some(approved.id.clone()),
            title: "闪避取消后摇".into(),
            precondition: "角色处于地面且耐力充足".into(),
            steps: "按下闪避后立即攻击".into(),
            expected: "取消恢复阶段并进入攻击".into(),
            platform: "PC / 手柄".into(),
            mandatory: Some(true),
            note: "首轮基线".into(),
            ..Default::default()
        },
    )
    .unwrap();
    assert_eq!(case.revision, 1);
    assert!(case.mandatory);
    assert_eq!(case.design_version_no, Some(1));

    let other_version = game_content_design_version_create_impl(
        &db,
        GameContentDesignVersionInput {
            project_id: project.id.clone(),
            object_id: other_object.id.clone(),
            summary: Some("别的对象".into()),
            author: None,
        },
    )
    .unwrap();
    let approved_other = game_content_design_version_approve_impl(&db, &other_version.id).unwrap();
    let cross_version = game_content_test_case_save_impl(
        &db,
        GameContentTestCaseInput {
            project_id: project.id.clone(),
            object_id: object.id.clone(),
            design_version_id: Some(approved_other.id.clone()),
            title: "错绑版本".into(),
            steps: "步骤".into(),
            expected: "预期".into(),
            ..Default::default()
        },
    );
    assert!(matches!(cross_version, Err(AppError::Validation(_))));

    let updated = game_content_test_case_save_impl(
        &db,
        GameContentTestCaseInput {
            project_id: project.id.clone(),
            object_id: object.id.clone(),
            case_id: Some(case.id.clone()),
            expected_revision: Some(1),
            design_version_id: Some(approved.id.clone()),
            title: "闪避取消后摇（修订）".into(),
            precondition: "角色处于地面".into(),
            steps: "按下闪避后立即攻击".into(),
            expected: "取消恢复阶段并进入攻击".into(),
            platform: "PC / 手柄".into(),
            mandatory: Some(false),
            note: "改为可选用例".into(),
            ..Default::default()
        },
    )
    .unwrap();
    assert_eq!(updated.revision, 2);
    assert!(!updated.mandatory);

    let stale = game_content_test_case_save_impl(
        &db,
        GameContentTestCaseInput {
            project_id: project.id.clone(),
            object_id: object.id.clone(),
            case_id: Some(case.id.clone()),
            expected_revision: Some(1),
            design_version_id: Some(approved.id.clone()),
            title: "过期修订".into(),
            steps: "步骤".into(),
            expected: "预期".into(),
            ..Default::default()
        },
    );
    assert!(matches!(stale, Err(AppError::Conflict(_))));

    let missing_revision = game_content_test_case_save_impl(
        &db,
        GameContentTestCaseInput {
            project_id: project.id.clone(),
            object_id: object.id.clone(),
            case_id: Some(case.id.clone()),
            title: "缺少 revision".into(),
            steps: "步骤".into(),
            expected: "预期".into(),
            ..Default::default()
        },
    );
    assert!(matches!(missing_revision, Err(AppError::Validation(_))));

    let cases = game_content_test_case_list_impl(&db, &project.id, &object.id, None, None).unwrap();
    assert_eq!(cases.total, 1);
    let other_cases = game_content_test_case_list_impl(
        &db,
        &other_project.id,
        &other_project_object.id,
        None,
        None,
    )
    .unwrap();
    assert_eq!(other_cases.total, 0);

    game_content_set_lifecycle_impl(&db, &object.id, true, 1).unwrap();
    let archived_write = game_content_test_case_save_impl(
        &db,
        GameContentTestCaseInput {
            project_id: project.id.clone(),
            object_id: object.id.clone(),
            title: "归档后写入".into(),
            steps: "步骤".into(),
            expected: "预期".into(),
            ..Default::default()
        },
    );
    assert!(matches!(archived_write, Err(AppError::Validation(_))));
}

#[test]
fn test_runs_are_append_only_and_preserve_case_snapshot() {
    let db = memdb();
    let project = make_project(&db, "运行项目", "game");
    let other_project = make_project(&db, "另一个游戏", "game");
    let object =
        game_content_save_impl(&db, save_input(&project.id, "mechanic", "闪避机制")).unwrap();
    let version = game_content_design_version_create_impl(
        &db,
        GameContentDesignVersionInput {
            project_id: project.id.clone(),
            object_id: object.id.clone(),
            summary: Some("验收基线".into()),
            author: None,
        },
    )
    .unwrap();
    game_content_design_version_approve_impl(&db, &version.id).unwrap();

    let case = game_content_test_case_save_impl(
        &db,
        GameContentTestCaseInput {
            project_id: project.id.clone(),
            object_id: object.id.clone(),
            design_version_id: Some(version.id.clone()),
            title: "闪避冷却边界".into(),
            precondition: "耐力满".into(),
            steps: "冷却结束前再次闪避".into(),
            expected: "第二次闪避被拒绝".into(),
            platform: "PC / 手柄".into(),
            mandatory: Some(true),
            ..Default::default()
        },
    )
    .unwrap();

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
    let item = make_item(&db, &project.id, "程序：闪避冷却");
    let dir = temp_dir("w5a-run");
    let evidence = make_asset(&db, &project.id, &dir.join("冷却日志.png"));

    let failed = game_content_test_run_create_impl(
        &db,
        GameContentTestRunInput {
            project_id: project.id.clone(),
            object_id: object.id.clone(),
            case_id: case.id.clone(),
            expected_case_revision: Some(1),
            build_id: build.id.clone(),
            result: "failed".into(),
            actual_result: "冷却结束前仍可再次闪避".into(),
            evidence_asset_id: Some(evidence.id.clone()),
            evidence_timecode: "00:12".into(),
            source: Some("manual".into()),
            executed_by: "QA 小周".into(),
            executed_at: "2026-11-27T10:10".into(),
            environment: "PC / 手柄 / 60fps".into(),
            item_id: Some(item.id.clone()),
            note: "首轮失败，已关联修复事项".into(),
        },
    )
    .unwrap();
    assert_eq!(failed.result, "failed");
    assert_eq!(failed.case_title, "闪避冷却边界");
    assert_eq!(failed.case_revision, 1);
    assert_eq!(failed.item_title.as_deref(), Some("程序：闪避冷却"));
    assert!(failed.item_exists);
    assert_eq!(failed.evidence_asset_status.as_deref(), Some("missing"));
    assert_eq!(failed.build_target.as_deref(), Some("Windows"));

    let updated_case = game_content_test_case_save_impl(
        &db,
        GameContentTestCaseInput {
            project_id: project.id.clone(),
            object_id: object.id.clone(),
            case_id: Some(case.id.clone()),
            expected_revision: Some(1),
            design_version_id: Some(version.id.clone()),
            title: "闪避冷却边界（复测版）".into(),
            precondition: "耐力满".into(),
            steps: "冷却结束前再次闪避".into(),
            expected: "第二次闪避被拒绝".into(),
            platform: "PC / 手柄".into(),
            mandatory: Some(true),
            ..Default::default()
        },
    )
    .unwrap();
    assert_eq!(updated_case.revision, 2);

    let passed = game_content_test_run_create_impl(
        &db,
        GameContentTestRunInput {
            project_id: project.id.clone(),
            object_id: object.id.clone(),
            case_id: case.id.clone(),
            expected_case_revision: Some(2),
            build_id: build.id.clone(),
            result: "passed".into(),
            actual_result: "冷却结束前第二次闪避被拒绝".into(),
            evidence_asset_id: Some(evidence.id.clone()),
            evidence_timecode: "00:41".into(),
            source: Some("manual".into()),
            executed_by: "QA 小周".into(),
            executed_at: "2026-11-27T11:10".into(),
            environment: "PC / 手柄 / 60fps".into(),
            item_id: None,
            note: "复测通过".into(),
        },
    )
    .unwrap();
    assert_eq!(passed.case_title, "闪避冷却边界（复测版）");
    assert_eq!(passed.case_revision, 2);

    let runs = game_content_test_run_list_impl(&db, &project.id, &object.id, None, None).unwrap();
    assert_eq!(runs.total, 2);
    let old_run = runs.runs.iter().find(|row| row.id == failed.id).unwrap();
    assert_eq!(old_run.case_title, "闪避冷却边界");
    assert_eq!(old_run.case_revision, 1);
    let new_run = runs.runs.iter().find(|row| row.id == passed.id).unwrap();
    assert_eq!(new_run.case_title, "闪避冷却边界（复测版）");
    assert_eq!(new_run.item_id, None);

    let stale_case_revision = game_content_test_run_create_impl(
        &db,
        GameContentTestRunInput {
            project_id: project.id.clone(),
            object_id: object.id.clone(),
            case_id: case.id.clone(),
            expected_case_revision: Some(1),
            build_id: build.id.clone(),
            result: "passed".into(),
            actual_result: "过期提交".into(),
            executed_at: "2026-11-27T12:00".into(),
            ..Default::default()
        },
    );
    assert!(matches!(stale_case_revision, Err(AppError::Conflict(_))));

    let missing_build = game_content_test_run_create_impl(
        &db,
        GameContentTestRunInput {
            project_id: project.id.clone(),
            object_id: object.id.clone(),
            case_id: case.id.clone(),
            expected_case_revision: Some(2),
            build_id: "missing-build".into(),
            result: "passed".into(),
            executed_at: "2026-11-27T12:00".into(),
            ..Default::default()
        },
    );
    assert!(matches!(missing_build, Err(AppError::NotFound(_))));

    let cross_project_run = game_content_test_run_create_impl(
        &db,
        GameContentTestRunInput {
            project_id: other_project.id.clone(),
            object_id: object.id.clone(),
            case_id: case.id.clone(),
            expected_case_revision: Some(2),
            build_id: build.id.clone(),
            result: "passed".into(),
            executed_at: "2026-11-27T12:00".into(),
            ..Default::default()
        },
    );
    assert!(matches!(cross_project_run, Err(AppError::NotFound(_))));

    let failed_without_actual = game_content_test_run_create_impl(
        &db,
        GameContentTestRunInput {
            project_id: project.id.clone(),
            object_id: object.id.clone(),
            case_id: case.id.clone(),
            expected_case_revision: Some(2),
            build_id: build.id.clone(),
            result: "failed".into(),
            actual_result: "".into(),
            executed_at: "2026-11-27T12:00".into(),
            ..Default::default()
        },
    );
    assert!(matches!(
        failed_without_actual,
        Err(AppError::Validation(_))
    ));

    game_content_set_lifecycle_impl(&db, &object.id, true, 1).unwrap();
    let archived_run = game_content_test_run_create_impl(
        &db,
        GameContentTestRunInput {
            project_id: project.id.clone(),
            object_id: object.id.clone(),
            case_id: case.id.clone(),
            expected_case_revision: Some(2),
            build_id: build.id,
            result: "passed".into(),
            executed_at: "2026-11-27T12:00".into(),
            ..Default::default()
        },
    );
    assert!(matches!(archived_run, Err(AppError::Validation(_))));

    std::fs::remove_dir_all(dir).ok();
}
