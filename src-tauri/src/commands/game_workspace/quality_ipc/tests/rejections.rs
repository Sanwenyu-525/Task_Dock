use super::*;

#[test]
fn desktop_ipc_rejects_invalid_project_object_case_revision_build_and_sha() {
    let f = Fixture::new();
    let other_file = Artifact::new();
    let other = create_project(&f.window, "IPC 其他游戏", &other_file);
    let foreign_object = ipc(
        &f.window,
        "game_content_save",
        json!({"input":{
            "projectId":other,"objectType":"mechanic","name":"其他项目对象"
        }}),
    )
    .unwrap()["id"]
        .clone();
    let sibling = ipc(
        &f.window,
        "game_content_save",
        json!({"input":{
            "projectId":f.input["projectId"],"objectType":"mechanic","name":"同项目其他对象"
        }}),
    )
    .unwrap()["id"]
        .clone();
    let foreign_build = ipc(
        &f.window,
        "game_build_save",
        json!({
            "projectId":other,"target":"Windows","status":"success","artifactPath":other_file.path
        }),
    )
    .unwrap()["build"]["id"]
        .clone();
    let general = ipc(
        &f.window,
        "workspace_project_save",
        json!({"name":"非游戏项目","kind":"general"}),
    )
    .unwrap()["project"]["id"]
        .clone();
    let cases = vec![
        (
            "项目不存在",
            "projectId",
            json!("missing-project"),
            "NOT_FOUND",
        ),
        ("非游戏项目", "projectId", general, "VALIDATION_ERROR"),
        (
            "对象不属于当前项目",
            "objectId",
            foreign_object,
            "NOT_FOUND",
        ),
        ("测试用例不属于当前对象", "objectId", sibling, "CONFLICT"),
        (
            "用例 revision 已变化",
            "expectedCaseRevision",
            json!(0),
            "CONFLICT",
        ),
        (
            "构建不存在",
            "buildId",
            json!("missing-build"),
            "VALIDATION_ERROR",
        ),
        (
            "构建属于其他项目",
            "buildId",
            foreign_build,
            "VALIDATION_ERROR",
        ),
        (
            "SHA-256 长度错误",
            "expectedSha256",
            json!("not-a-digest"),
            "VALIDATION_ERROR",
        ),
        (
            "SHA-256 字符错误",
            "expectedSha256",
            json!("gg".repeat(32)),
            "VALIDATION_ERROR",
        ),
    ];
    for (label, key, value, code) in cases {
        let mut input = f.input.clone();
        input["requestId"] = json!(label);
        input[key] = value;
        assert_error(f.request(&input), code, label);
        assert_eq!(f.counts(), (0, 0, 0), "{label} 不应写入请求、运行或回执");
    }
    assert_error(
        f.run(&json!({"projectId":other,"requestId":f.input["requestId"]})),
        "NOT_FOUND",
        "跨项目执行不可见请求",
    );
    assert_eq!(
        ipc(
            &f.window,
            "game_test_execution_list",
            json!({"projectId":other})
        )
        .unwrap(),
        json!([])
    );
    assert_eq!(f.facts()["total"], 0);
}

#[test]
fn desktop_ipc_requires_approved_current_design_and_automation_authorization() {
    let f = Fixture::new();
    let draft = ipc(
        &f.window,
        "game_content_design_version_create",
        json!({"input":{
            "projectId":f.input["projectId"],"objectId":f.input["objectId"],"summary":"未批准设计"
        }}),
    )
    .unwrap();
    let error=ipc(&f.window,"game_content_test_case_save",json!({"input":{
        "projectId":f.input["projectId"],"objectId":f.input["objectId"],"designVersionId":draft["id"],
        "title":"不能绑定草稿","steps":"实际步骤","expected":"实际预期"
    }})).unwrap_err();
    assert_eq!(error["code"], "VALIDATION_ERROR");
    assert!(error["message"].as_str().unwrap().contains("已批准"));
    // Draft bindings are rejected at case.save; an unbound case cannot bypass that earlier boundary.
    let unbound = ipc(
        &f.window,
        "game_content_test_case_save",
        json!({"input":{
            "projectId":f.input["projectId"],"objectId":f.input["objectId"],
            "title":"没有批准基线","steps":"实际步骤","expected":"实际预期"
        }}),
    )
    .unwrap();
    let enabled = ipc(
        &f.window,
        "game_test_case_automation_set",
        json!({"input":{
            "projectId":f.input["projectId"],"objectId":f.input["objectId"],"caseId":unbound["id"],
            "expectedRevision":unbound["revision"],"automationKind":"artifact_sha256"
        }}),
    )
    .unwrap();
    let mut input = f.input.clone();
    input["caseId"] = enabled["id"].clone();
    input["expectedCaseRevision"] = enabled["revision"].clone();
    assert_error(
        f.request(&input),
        "CONFLICT",
        "没有批准设计版本不能创建执行请求",
    );
    let disabled = f.automation("manual");
    input = f.input.clone();
    input["expectedCaseRevision"] = disabled["revision"].clone();
    assert_error(f.request(&input), "CONFLICT", "未授权自动化");
    assert_eq!(f.counts(), (0, 0, 0));

    let changed = Fixture::new();
    let object = ipc(
        &changed.window,
        "game_content_get",
        json!({"id":changed.input["objectId"]}),
    )
    .unwrap()["object"]
        .clone();
    ipc(
        &changed.window,
        "game_content_save",
        json!({"input":{
            "id":object["id"],"projectId":changed.input["projectId"],"objectType":"mechanic",
            "name":object["name"],"summary":"批准后修改了设计","expectedRevision":object["revision"]
        }}),
    )
    .unwrap();
    assert_error(
        changed.request(&changed.input),
        "CONFLICT",
        "设计基线已变化",
    );
    assert_eq!(changed.counts(), (0, 0, 0));
}

#[test]
fn desktop_ipc_archived_projects_cannot_create_requests() {
    let f = Fixture::new();
    f.archive();
    assert_error(f.request(&f.input), "VALIDATION_ERROR", "项目已归档");
    assert_eq!(f.counts(), (0, 0, 0));
}

#[test]
fn desktop_ipc_rechecks_archive_case_edits_revocation_and_build_after_request() {
    for mutation in ["archive", "case", "authorization", "build"] {
        let f = Fixture::new();
        f.request(&f.input).unwrap();
        let code = match mutation {
            "archive" => {
                f.archive();
                "VALIDATION_ERROR"
            }
            "case" => {
                f.edit_case();
                "CONFLICT"
            }
            "authorization" => {
                f.automation("manual");
                "CONFLICT"
            }
            "build" => {
                ipc(&f.window,"game_build_save",json!({
                    "id":f.input["buildId"],"projectId":f.input["projectId"],"target":"Windows",
                    "status":"success","config":"changed after request","artifactPath":f.artifact.path
                })).unwrap();
                "CONFLICT"
            }
            _ => unreachable!(),
        };
        assert_error(f.run(&f.input), code, mutation);
        assert_eq!(f.counts(), (1, 0, 0), "{mutation} 不能留下运行或回执");
        assert_eq!(f.list()[0]["status"], "requested");
        assert!(f.list()[0]["receipt"].is_null());
        assert_eq!(f.facts()["total"], 0);
    }
}

#[test]
fn desktop_ipc_keeps_failed_and_missing_file_facts_out_of_object_pass_gate() {
    for missing in [false, true] {
        let f = Fixture::new();
        let mut input = f.input.clone();
        if !missing {
            input["expectedSha256"] = json!("79".repeat(32));
        }
        f.request(&input).unwrap();
        if missing {
            std::fs::remove_file(&f.artifact.path).unwrap();
        }
        let completed = f.run(&input).unwrap();
        let receipt = &completed["receipt"];
        assert_eq!(
            receipt["result"],
            if missing { "blocked" } else { "failed" }
        );
        assert!(!receipt["reason"].as_str().unwrap().is_empty());
        if missing {
            assert!(receipt["actualSha256"].is_null());
        } else {
            assert_eq!(receipt["actualSha256"], f.input["expectedSha256"]);
            assert_ne!(receipt["actualSha256"], input["expectedSha256"]);
        }
        assert_eq!(f.list(), json!([completed.clone()]));
        assert_eq!(f.counts(), (1, 1, 1));
        let facts = f.facts();
        assert_eq!(facts["total"], 1);
        assert_eq!(facts["facts"][0]["recordId"], receipt["runId"]);
        assert_eq!(facts["facts"][0]["result"], receipt["result"]);
        assert_eq!(facts["facts"][0]["trust"], "controlled");
        assert_ne!(facts["facts"][0]["evidenceStatus"], "available");
        assert_eq!(f.gate()["approvable"], false);
        assert_eq!(
            f.gate()["cases"][0]["status"],
            if missing { "blocked" } else { "fail" }
        );
    }
}

#[test]
fn desktop_ipc_rolls_back_run_receipt_and_completion_at_each_transaction_boundary() {
    for stage in ["receipt", "completion"] {
        let f = Fixture::new();
        let created = f.request(&f.input).unwrap();
        let trigger=match stage {
            "receipt"=>"CREATE TEMP TRIGGER ipc_abort_execution_receipt BEFORE INSERT ON game_test_execution_receipts
                BEGIN SELECT RAISE(ABORT,'IPC test receipt failure'); END;",
            "completion"=>"CREATE TEMP TRIGGER ipc_abort_execution_completion BEFORE UPDATE OF status ON game_test_execution_requests
                WHEN NEW.status='completed' BEGIN SELECT RAISE(ABORT,'IPC test completion failure'); END;",
            _=>unreachable!(),
        };
        f.db()
            .with_conn(|conn| {
                conn.execute_batch(trigger)?;
                Ok(())
            })
            .unwrap();
        let error = f
            .run(&f.input)
            .expect_err("injected failure must reach IPC error response");
        assert!(error["code"].is_string(), "{stage}: {error}");
        assert_eq!(f.counts(), (1, 0, 0), "{stage}: 运行和回执必须整体回滚");
        assert_eq!(f.list(), json!([created.clone()]));
        assert_eq!(f.facts()["total"], 0);
        assert_eq!(f.gate()["approvable"], false);
        let drop_trigger = if stage == "receipt" {
            "DROP TRIGGER ipc_abort_execution_receipt"
        } else {
            "DROP TRIGGER ipc_abort_execution_completion"
        };
        f.db()
            .with_conn(|conn| {
                conn.execute_batch(drop_trigger)?;
                Ok(())
            })
            .unwrap();
        let recovered = f.run(&f.input).unwrap();
        assert_eq!(recovered["receipt"]["result"], "passed");
        assert_eq!(recovered["id"], created["id"], "重试恢复原请求");
        assert_eq!(f.counts(), (1, 1, 1));
        assert_eq!(f.gate()["approvable"], true);
    }
}
