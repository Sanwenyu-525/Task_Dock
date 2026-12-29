use super::{confirm, fs, json, sha256_bytes, Fixture, Repo, Value};
use crate::{
    delivery::{accept, review, seed},
    request,
};
use task_dock_lib::development_lifecycle::{quality, quality_queue};

fn fixture() -> Fixture {
    let f = Fixture::new();
    seed(&f.db);
    f.sql("UPDATE dws_task_links SET build_id='b1',dev_project_id='main' WHERE id='d1'");
    f
}

fn view(f: &Fixture) -> Value {
    json!(quality::read(&f.db, "a", "f1").unwrap())
}

fn save(f: &Fixture) -> Value {
    f.write();
    let saved = confirm(&f.db, &f.request()).unwrap();
    let q = view(f);
    let run = &q["artifactRuns"][0];
    assert_eq!(run["runId"], saved.operation_id);
    assert_eq!(run["buildLinkId"], "d1");
    assert_eq!(run["devProjectId"], "main");
    assert_eq!(run["buildId"], "b1");
    assert_eq!(run["commit"], f.repo.sha);
    assert_eq!(run["artifactName"], "app.exe");
    assert_eq!(run["artifactSha256"], sha256_bytes(b"binary"));
    assert_eq!(run["bytes"], 6);
    assert_eq!(
        run["reportSha256"],
        sha256_bytes(f.report.to_string().as_bytes())
    );
    assert!(run["unavailableReason"].is_null());
    run.clone()
}

fn input(f: &Fixture, run: &Value) -> Value {
    let q = view(f);
    let results: Vec<_> = q["criteria"]
        .as_str()
        .unwrap()
        .lines()
        .map(|criterion| {
            json!({"criterion":criterion,"verdict":"pass","note":"","evidenceKind":"artifact_test",
        "evidenceId":run["runId"],"assertionName":"smoke launch"})
        })
        .collect();
    json!({"operationId":uuid::Uuid::new_v4().to_string(),"expectedRevision":q["revision"],
        "criteriaVersion":q["criteriaVersion"],"scopeVersion":q["scopeVersion"],
        "codeSnapshot":f.repo.sha,"results":results,
        "artifact":{"buildLinkId":run["buildLinkId"],"runId":run["runId"],"digest":run["digest"]}})
}

fn check_current(f: &Fixture, current: bool) {
    let q = view(f);
    let latest = &q["history"][0];
    assert_eq!(latest["current"], current, "{latest}");
    if !current {
        assert!(!latest["staleReason"].as_str().unwrap().is_empty());
    }
    let queue = quality_queue::read(&f.db, &request()).unwrap();
    assert_eq!(
        queue
            .features
            .iter()
            .find(|row| row.r#ref.id == "f1")
            .unwrap()
            .quality_state,
        if current { "current" } else { "stale" }
    );
}

#[test]
fn requires_saved_run_exact_commit_and_each_selected_assertion() {
    let f = fixture();
    let pending = f.request();
    assert_eq!(view(&f)["requiresArtifact"], true);
    assert_eq!(view(&f)["artifactRuns"], json!([]));
    let fake = json!({"runId":pending.operation_id,"buildLinkId":"d1","digest":"a".repeat(64)});
    assert!(accept(&f.db, input(&f, &fake)).is_err());
    let run = save(&f);
    assert_eq!(
        run["assertions"],
        json!([{"name":"smoke launch","status":"passed"}])
    );
    assert!(accept(&f.db, review(&f.db)).is_err());
    let valid = input(&f, &run);
    for (pointer, value) in [
        ("/artifact/buildLinkId", "d2"),
        ("/artifact/runId", "other"),
        ("/artifact/digest", &"0".repeat(64)),
        ("/codeSnapshot", &f.repo.sha[..12]),
        ("/codeSnapshot", &"f".repeat(40)),
        ("/results/1/evidenceKind", "build"),
        ("/results/1/evidenceId", "other"),
        ("/results/1/assertionName", "unrelated test"),
        ("/results/1/assertionName", "Smoke launch"),
        ("/results/1/assertionName", "smoke launch "),
        ("/results/1/assertionName", ""),
    ] {
        let mut bad = valid.clone();
        *bad.pointer_mut(pointer).unwrap() = json!(value);
        assert!(accept(&f.db, bad).is_err(), "{pointer} {value}");
    }
    assert_eq!(view(&f)["history"], json!([]));
    let id = accept(&f.db, valid.clone()).unwrap();
    assert_eq!(accept(&f.db, valid.clone()).unwrap(), id);
    let mut changed = valid;
    changed["results"][0]["note"] = json!("other");
    assert!(accept(&f.db, changed).is_err());
    let q = view(&f);
    assert_eq!(q["history"].as_array().unwrap().len(), 1);
    let saved = &q["history"][0];
    assert_eq!(saved["id"], id);
    assert_eq!(saved["codeSnapshot"], f.repo.sha);
    let mut metadata = run;
    metadata.as_object_mut().unwrap().remove("assertions");
    metadata
        .as_object_mut()
        .unwrap()
        .remove("unavailableReason");
    assert_eq!(saved["artifact"], metadata);
    for result in saved["results"].as_array().unwrap() {
        assert_eq!(result["assertionName"], "smoke launch");
        assert_eq!(result["assertionStatus"], "passed");
    }
    check_current(&f, true);
}

#[test]
fn shared_build_does_not_displace_other_executions_and_manifests_stay_independent() {
    let mut f = fixture();
    let first = save(&f);
    f.sql("WITH RECURSIVE n(x) AS (VALUES(1) UNION ALL SELECT x+1 FROM n WHERE x<22)
        INSERT INTO tasks(id,title,status,created_at,updated_at)
        SELECT 'more-'||x,'附加任务','pending','a','a' FROM n;
        INSERT INTO planning_feature_task_links(id,workspace_project_id,feature_id,task_id,relation,created_at)
        SELECT 'ft-'||id,'a','f1',id,'tests','a' FROM tasks WHERE id LIKE 'more-%';
        INSERT INTO dws_task_links(id,project_id,task_id,build_id,dev_project_id,created_at,updated_at)
        SELECT 'extra-'||id,'a',id,'b1','main','a','a' FROM tasks WHERE id LIKE 'more-%'");
    f.report["testResults"][0]["assertionResults"][1]["fullName"] = json!("other");
    f.write();
    let source = f.dir().join("test-reports");
    fs::rename(source.join("smoke"), source.join("second")).unwrap();
    f.selection.source_name = "second".into();
    confirm(&f.db, &f.request()).unwrap();
    let q = view(&f);
    assert_eq!(q["artifactRuns"].as_array().unwrap().len(), 2);
    assert_eq!(q["runsTruncated"], false);
    assert_eq!(q["artifactRuns"][1]["runId"], first["runId"]);
    assert!(q["artifactRuns"][0]["unavailableReason"].is_null());
    assert!(q["artifactRuns"][1]["unavailableReason"].is_string());
}

#[test]
fn default_repo_same_build_number_unrelated_task_and_foreign_workspace_cannot_substitute() {
    let f = fixture();
    let run = save(&f);
    let _second = Repo::new(&f.db, "second");
    f.sql("UPDATE dws_task_links SET build_id='b1' WHERE id='d2'");
    assert!(quality::read(&f.db, "b", "f1").is_err());
    for sql in [
        "UPDATE dws_task_links SET dev_project_id=NULL WHERE id='d1'",
        "UPDATE dws_task_links SET dev_project_id='second' WHERE id='d1'",
        "UPDATE dws_task_links SET dev_project_id='main',build_id='b2' WHERE id='d1'",
        "UPDATE dws_task_links SET build_id='b1',task_id='t2' WHERE id='d1'",
        "UPDATE dws_task_links SET task_id='t1' WHERE id='d1';
         UPDATE development_lifecycle_operations SET workspace_project_id='b' WHERE action='artifact_test_import'",
    ] {
        f.sql(sql);
        assert_eq!(view(&f)["artifactRuns"],json!([]),"{sql}");
        assert!(accept(&f.db,input(&f,&run)).is_err(),"{sql}");
    }
}

#[test]
fn failed_or_incomplete_run_cannot_pass_even_with_a_passing_assertion() {
    for (status, verdict) in [("failed", "fail"), ("pending", "incomplete")] {
        let mut f = fixture();
        f.manifest["artifactAssertions"] = json!(["smoke launch", "unrelated test"]);
        f.report["testResults"][0]["assertionResults"][1]["status"] = json!(status);
        f.report["numPassedTests"] = json!(1);
        if status == "failed" {
            f.report["numFailedTests"] = json!(1);
            f.report["success"] = json!(false);
            f.manifest["exitCode"] = json!(1);
        } else {
            f.report["numPendingTests"] = json!(1);
        }
        let run = save(&f);
        assert_eq!(run["verdict"], verdict);
        let mut attempt = input(&f, &run);
        assert!(accept(&f.db, attempt.clone()).is_err());
        for result in attempt["results"].as_array_mut().unwrap() {
            result["assertionName"] = json!("unrelated test");
        }
        assert!(accept(&f.db, attempt).is_err());
        for decision in ["fail", "blocked", "waived"] {
            let mut draft = input(&f, &run);
            for result in draft["results"].as_array_mut().unwrap() {
                result["verdict"] = json!(decision);
                result.as_object_mut().unwrap().remove("assertionName");
            }
            assert!(accept(&f.db, draft.clone()).is_err());
            for result in draft["results"].as_array_mut().unwrap() {
                result["note"] = json!("需重新验证");
            }
            accept(&f.db, draft).unwrap();
        }
    }
}

#[test]
fn archive_and_failed_receipt_leave_no_partial_review() {
    let f = fixture();
    let run = save(&f);
    let draft = input(&f, &run);
    f.sql(
        "CREATE TRIGGER deny_accept BEFORE INSERT ON development_lifecycle_operations
        WHEN NEW.action='accept' BEGIN SELECT RAISE(ABORT,'rollback'); END",
    );
    assert!(accept(&f.db, draft.clone()).is_err());
    assert_eq!(view(&f)["history"], json!([]));
    f.sql("DROP TRIGGER deny_accept");
    accept(&f.db, draft).unwrap();
    f.sql("UPDATE workspace_projects SET status='archived' WHERE id='a'");
    assert_eq!(view(&f)["readOnly"], true);
    assert!(accept(&f.db, input(&f, &run)).is_err());
    assert_eq!(view(&f)["history"].as_array().unwrap().len(), 1);
}

#[test]
fn revision_criteria_and_feature_task_scope_require_new_review() {
    let f = fixture();
    let run = save(&f);
    accept(&f.db, input(&f, &run)).unwrap();
    for sql in [
        "UPDATE planning_features SET revision=revision+1 WHERE id='f1'",
        "UPDATE planning_features SET description='修订的功能内容' WHERE id='f1'",
        "INSERT INTO planning_feature_steps(id,feature_id,title,created_at,updated_at)
         VALUES('step','f1','核对页头','2026','2026')",
        "UPDATE planning_feature_steps SET sort_order=2 WHERE id='step'",
        "UPDATE planning_features SET acceptance_criteria='启动预览' WHERE id='f1'",
        "INSERT INTO planning_feature_task_links(id,workspace_project_id,feature_id,task_id,relation,created_at)
         VALUES('added','a','f1','t2','tests','2026-12-12')",
    ] {
        let old = input(&f,&run);
        f.sql(sql);
        check_current(&f,false);
        assert!(accept(&f.db,old).is_err());
        accept(&f.db,input(&f,&run)).unwrap();
        check_current(&f,true);
        assert_eq!(view(&f)["history"][1]["current"],false);
    }
    f.sql("UPDATE dws_task_links SET dev_project_id=NULL WHERE id='d1'");
    check_current(&f, false);
}

#[test]
fn replaced_bytes_and_changed_report_invalidate_live_evidence_but_allow_receipt_replay() {
    for artifact in [true, false] {
        let mut f = fixture();
        let run = save(&f);
        let draft = input(&f, &run);
        let id = accept(&f.db, draft.clone()).unwrap();
        let fresh = input(&f, &run);
        if artifact {
            fs::write(f.dir().join("artifacts/app.exe"), b"edited").unwrap();
        } else {
            f.report["testResults"][0]["assertionResults"][1]["fullName"] = json!("other test");
            f.write();
        }
        assert!(accept(&f.db, fresh).is_err());
        check_current(&f, false);
        let q = view(&f);
        assert!(q["artifactRuns"][0]["unavailableReason"].is_string());
        assert_eq!(
            q["history"][0]["artifact"]["reportSha256"],
            run["reportSha256"]
        );
        assert_eq!(accept(&f.db, draft).unwrap(), id);
        assert_eq!(view(&f)["history"].as_array().unwrap().len(), 1);
    }
}

#[path = "feature_review/release_artifact.rs"]
mod release_artifact;

#[test]
fn local_vitest_failure_bug_retest_and_acceptance_are_bound_to_the_same_file() {
    use task_dock_lib::development_lifecycle::artifact_tests::{failure_bugs, runner};
    let f = fixture();
    let root = f
        .repo
        .ledger()
        .parent()
        .unwrap()
        .parent()
        .unwrap()
        .to_path_buf();
    fs::create_dir_all(root.join("node_modules/vitest")).unwrap();
    fs::create_dir_all(root.join("src")).unwrap();
    let cli = std::path::Path::new(env!("CARGO_MANIFEST_DIR"))
        .parent()
        .unwrap()
        .join("node_modules/vitest/vitest.mjs");
    assert!(cli.is_file(), "需要项目已安装的 Vitest");
    fs::write(
        root.join("node_modules/vitest/vitest.mjs"),
        format!(
            "import {{pathToFileURL}} from 'node:url'; await import(pathToFileURL({}).href);",
            json!(cli)
        ),
    )
    .unwrap();
    fs::write(
        root.join("vitest.config.mjs"),
        "export default { test: { globals: true } };",
    )
    .unwrap();
    let suite = root.join("src/artifact.test.ts");
    let arrange = |expected: &str| {
        fs::write(&suite,format!(
        "import {{readFileSync}} from 'node:fs'; test('smoke launch',()=>expect(readFileSync(process.env.TASKDOCK_ARTIFACT_PATH,'utf8')).toBe('{}'));",expected)).unwrap()
    };
    arrange("wrong");
    let req = |op: &str, previous: Option<&str>| runner::Request {
        target: f.selection.target.clone(),
        operation_id: op.into(),
        previous_id: previous.map(str::to_owned),
    };
    let first = req("local-failure", None);
    assert!(runner::execute(&f.db, &first, |_| false).is_err());
    let failed = runner::execute(&f.db, &first, |_| true).unwrap();
    assert_eq!(failed.snapshot.report.verdict, "fail");
    assert_eq!(failed.snapshot.report.failed, 1);
    assert_eq!(
        runner::execute(&f.db, &first, |_| panic!("重复运行"))
            .unwrap()
            .operation_id,
        "local-failure"
    );
    f.sql("INSERT INTO collab_issues(id,project_id,kind,title,status,created_at,updated_at) VALUES('regression','current','bug','启动错误','open','now','now')");
    let failure = failure_bugs::FailureRef {
        workspace_project_id: "a".into(),
        run_id: failed.operation_id.clone(),
        assertion_name: failed.snapshot.report.assertions[0].name.clone(),
    };
    failure_bugs::link(
        &f.db,
        &failure_bugs::LinkRequest {
            failure,
            planning_project_id: "current".into(),
            bug_id: "regression".into(),
            expected_revision: 1,
            operation_id: "link-local".into(),
            confirmed: true,
        },
    )
    .unwrap();
    assert!(accept(&f.db, input(&f, &view(&f)["artifactRuns"][0])).is_err());
    arrange("binary");
    let passed =
        runner::execute(&f.db, &req("local-retest", Some("local-failure")), |_| true).unwrap();
    assert_eq!(passed.retest_of.as_deref(), Some("local-failure"));
    assert_eq!(passed.snapshot.report.verdict, "pass");
    let run = view(&f)["artifactRuns"][0].clone();
    let mut form = input(&f, &run);
    for row in form["results"].as_array_mut().unwrap() {
        row["assertionName"] = json!(passed.snapshot.report.assertions[0].name);
    }
    accept(&f.db, form).unwrap();
    assert_eq!(view(&f)["history"][0]["current"], true);
    arrange("wrong");
    runner::execute(&f.db, &req("regressed", Some("local-retest")), |_| true).unwrap();
    assert_eq!(view(&f)["history"][0]["current"], false);
    assert!(accept(&f.db, input(&f, &run)).is_err());
    let page = super::read(&f.db, &f.selection.target).unwrap();
    assert_eq!(page.history.len(), 3);
    assert_eq!(
        page.failure_bug_counts
            .iter()
            .find(|c| c.run_id == "local-failure")
            .unwrap()
            .count,
        1
    );
    f.sql("UPDATE workspace_projects SET status='archived' WHERE id='a'");
    assert!(runner::execute(&f.db, &req("archived", Some("regressed")), |_| panic!()).is_err());
}
