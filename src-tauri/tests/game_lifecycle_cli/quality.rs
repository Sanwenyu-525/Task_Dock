use task_dock_lib::commands::{
    game_content::{
        game_content_acceptance_decision_create_impl, game_content_link_create_impl,
        game_content_playtest_observation_create_impl, game_content_playtest_session_create_impl,
        game_content_test_case_automation_set_impl, game_content_test_run_create_impl,
        game_test_execution_run_impl, GameAcceptanceDecisionInput, GameContentLinkInput,
        GameContentTestRunInput, GamePlaytestObjectLinkInput, GamePlaytestObservationCreateInput,
        GamePlaytestSessionCreateInput,
    },
    game_workspace::{
        game_asset_save_impl, game_build_save_impl, game_release_scope_save_impl,
        GameReleaseScopeItemInput, GameReleaseScopeSaveInput,
    },
};

use super::{auth, json, string, Db, Path, Run, Value};

pub(super) fn register_item_and_asset(
    db: &Db,
    run: &mut Run,
    project: &str,
    object: &str,
) -> (String, String) {
    let item = run.call(
        false,
        &[
            "project",
            "item",
            "save",
            "--project-id",
            project,
            "--payload",
            r#"{"title":"修复主循环重开异常","stage":"未复测","status":"todo"}"#,
        ],
        None,
    );
    let item_id = string(&item["data"]["id"]).to_owned();
    let evidence = run.dir.join("project").join("playtest-notes.txt");
    std::fs::write(&evidence, "隔离验收：重开关卡后已检查状态恢复。").unwrap();
    let saved = game_asset_save_impl(
        db,
        None,
        project.into(),
        "other".into(),
        "复测观察记录".into(),
        evidence.to_string_lossy().into_owned(),
        Some(item_id.clone()),
        None,
    )
    .unwrap();
    assert!(saved.path_exists);
    for (kind, id) in [("asset", saved.id.as_str()), ("item", item_id.as_str())] {
        let link = game_content_link_create_impl(
            db,
            GameContentLinkInput {
                project_id: project.into(),
                object_id: object.into(),
                target_kind: kind.into(),
                target_id: id.into(),
                ..Default::default()
            },
        )
        .unwrap();
        assert_eq!(link.target_id, id);
    }
    (item_id, saved.id)
}

pub(super) fn register_build(
    db: &Db,
    root: &Path,
    project: &str,
    version: &str,
    item: &str,
) -> (String, String) {
    let package = format!("隔离游戏构建 {version}");
    let path = root.join(format!("{version}.zip"));
    std::fs::write(&path, package.as_bytes()).unwrap();
    let build = game_build_save_impl(
        db,
        None,
        project.into(),
        "windows".into(),
        Some("godot".into()),
        Some(version.into()),
        "success".into(),
        None,
        None,
        None,
        Some(path.to_string_lossy().into_owned()),
        Some(item.into()),
        None,
    )
    .unwrap();
    assert!(build.artifact_exists);
    (build.id, auth::sha256_hex(&package))
}

pub(super) fn create_case(
    run: &mut Run,
    project: &str,
    object: &str,
    design: &str,
    artifact_check: bool,
) -> Value {
    let (key, title, steps, expected) = if artifact_check {
        (
            "artifact-integrity-case",
            "候选文件完整性",
            "计算产物摘要",
            "与预期摘要相同",
        )
    } else {
        (
            "gameplay-test-case",
            "主循环回归",
            "完成任务后退出并重开",
            "重开后状态一致",
        )
    };
    run.write(
        true,
        project,
        ["test-case", "save"],
        key,
        json!({
            "objectId": object, "designVersionId": design, "title": title,
            "steps": steps, "expected": expected, "mandatory": !artifact_check
        }),
        None,
    )
}

pub(super) struct Candidate<'a> {
    pub project: &'a str,
    pub object: &'a str,
    pub design: &'a str,
    pub build: &'a str,
    pub item: &'a str,
    pub evidence: &'a str,
}

impl Candidate<'_> {
    pub(super) fn manual_run(&self, db: &Db, case: &Value, failed: bool) -> String {
        let row = game_content_test_run_create_impl(
            db,
            GameContentTestRunInput {
                project_id: self.project.into(),
                object_id: self.object.into(),
                case_id: string(&case["id"]).into(),
                expected_case_revision: case["revision"].as_i64(),
                build_id: self.build.into(),
                result: if failed { "failed" } else { "passed" }.into(),
                actual_result: if failed {
                    "重开后丢失进度，转制作修复"
                } else {
                    "复测通过，重开后进度还原"
                }
                .into(),
                evidence_asset_id: Some(self.evidence.into()),
                item_id: Some(self.item.into()),
                environment: "隔离 Windows 验收".into(),
                executed_by: "验收员".into(),
                executed_at: chrono::Utc::now().to_rfc3339(),
                ..Default::default()
            },
        )
        .unwrap();
        assert_eq!(row.item_id.as_deref(), Some(self.item));
        assert_eq!(row.trust, "manual");
        format!("object_run:{}", row.id)
    }

    pub(super) fn approve(&self, db: &Db, expected: bool) {
        let decision = game_content_acceptance_decision_create_impl(
            db,
            GameAcceptanceDecisionInput {
                project_id: self.project.into(),
                object_id: self.object.into(),
                design_version_id: self.design.into(),
                build_id: self.build.into(),
                conclusion: "approved".into(),
                scope: "主循环与候选构建".into(),
                rationale: "独立核对实现、复测结果和证据".into(),
                decided_by: "独立验收员".into(),
                ..Default::default()
            },
        );
        if expected {
            assert!(decision.unwrap().current_valid);
        } else {
            assert!(decision.is_err(), "失败的用例不能通过对象验收");
        }
    }

    pub(super) fn execute(&self, db: &Db, run: &mut Run, case: &Value, sha: &str) {
        let authorized = game_content_test_case_automation_set_impl(
            db,
            &serde_json::from_value(json!({
                "projectId":self.project,"objectId":self.object,"caseId":case["id"],
                "expectedRevision":case["revision"],"automationKind":"artifact_sha256",
            }))
            .unwrap(),
        )
        .unwrap();
        let fields = json!({"objectId":self.object, "caseId":case["id"], "expectedCaseRevision":authorized.revision,
            "buildId":self.build,"expectedSha256":sha});
        let request = run.write(
            true,
            self.project,
            ["test-execution", "request"],
            "rc-artifact-check",
            fields.clone(),
            None,
        );
        assert_eq!(request["status"], "requested");
        assert_eq!(request["receipt"], Value::Null);
        assert_eq!(
            run.write(
                true,
                self.project,
                ["test-execution", "request"],
                "rc-artifact-check",
                fields,
                None
            ),
            request
        );
        let observed =
            game_test_execution_run_impl(db, self.project, string(&request["requestId"])).unwrap();
        let receipt = observed.receipt.unwrap();
        assert_eq!(receipt.executor_id, "taskdock.artifact_sha256.v1");
        assert_eq!(receipt.actual_sha256.as_deref(), Some(sha));
        assert_eq!(receipt.result, "passed");
    }

    fn scope_input(&self, version: &str, iteration: i64) -> GameReleaseScopeSaveInput {
        GameReleaseScopeSaveInput {
            project_id: self.project.into(),
            scope_id: None,
            expected_revision: None,
            expected_iteration: iteration,
            release_version: version.into(),
            build_id: self.build.into(),
            items: vec![GameReleaseScopeItemInput {
                object_id: self.object.into(),
                required: true,
                decision_id: None,
            }],
        }
    }

    pub(super) fn scope(&self, db: &Db, version: &str, iteration: i64) -> String {
        let scope = game_release_scope_save_impl(db, self.scope_input(version, iteration)).unwrap();
        assert_eq!(scope.revision, 1);
        assert!(scope.items[0].decision_id.is_some());
        scope.id
    }

    pub(super) fn concurrent_scope_revision(&self, database: &Path, scope_id: String) {
        let first = Db::open(database).unwrap();
        let second = Db::open(database).unwrap();
        let mut input = self.scope_input("0.1.0", 1);
        input.scope_id = Some(scope_id);
        input.expected_revision = Some(1);
        let mirror = input.clone();
        let barrier = std::sync::Barrier::new(2);
        let (a, b) = std::thread::scope(|threads| {
            let worker = threads.spawn(|| {
                barrier.wait();
                game_release_scope_save_impl(&first, input)
            });
            barrier.wait();
            let result = game_release_scope_save_impl(&second, mirror);
            (worker.join().unwrap(), result)
        });
        assert!(
            matches!((&a, &b), (Ok(row), Err(task_dock_lib::error::AppError::Conflict(_)))
            | (Err(task_dock_lib::error::AppError::Conflict(_)), Ok(row)) if row.revision == 2),
            "{a:?} / {b:?}"
        );
    }

    pub(super) fn feedback(&self, db: &Db) -> String {
        let session = game_content_playtest_session_create_impl(
            db,
            GamePlaytestSessionCreateInput {
                project_id: self.project.into(),
                build_id: Some(self.build.into()),
                object_links: vec![GamePlaytestObjectLinkInput {
                    object_id: self.object.into(),
                    design_version_id: Some(self.design.into()),
                }],
                goal: Some("运营阶段重开体验".into()),
                played_at: Some(chrono::Utc::now().to_rfc3339()),
                source: Some("manual".into()),
                ..Default::default()
            },
        )
        .unwrap();
        game_content_playtest_observation_create_impl(
            db,
            GamePlaytestObservationCreateInput {
                project_id: self.project.into(),
                session_id: session.id,
                object_id: self.object.into(),
                category: "readability".into(),
                description: Some("玩家希望重开后有更明确的进度反馈".into()),
                evidence_asset_id: Some(self.evidence.into()),
                ..Default::default()
            },
        )
        .unwrap()
        .id
    }
}
