use super::{
    build_commit::{digest, Repo},
    setup, AppError, Db,
};
use serde_json::{json, to_value, Value};
use std::{fs, path::PathBuf};
use task_dock_lib::{
    collab::util::sha256_bytes,
    development_lifecycle::artifact_tests::{confirm, preview, read, Confirm, Selection, Target},
};

struct Fixture {
    db: Db,
    repo: Repo,
    selection: Selection,
    build: Value,
    manifest: Value,
    report: Value,
}

impl Fixture {
    fn new() -> Self {
        let db = setup();
        let repo = Repo::new(&db, "main");
        let dir = repo.ledger().join("builds/b1");
        fs::create_dir(dir.join("artifacts")).unwrap();
        fs::create_dir_all(dir.join("test-reports/smoke")).unwrap();
        let bytes = b"binary";
        fs::write(dir.join("artifacts/app.exe"), bytes).unwrap();
        let artifact = json!({"name":"app.exe","sha256":sha256_bytes(bytes),"bytes":bytes.len()});
        let mut build = repo.record();
        build["exitCode"] = json!(0);
        build["artifacts"] = json!([artifact]);
        build["artifacts"][0]["kind"] = json!("file");
        repo.build(build.clone());
        let selection = Selection {
            target: Target {
                workspace_project_id: "a".into(),
                dev_project_id: "main".into(),
                build_id: "b1".into(),
                ledger_digest: digest(&db, "main"),
                artifact_name: "app.exe".into(),
            },
            source_name: "smoke".into(),
        };
        let manifest = json!({
            "format":"taskdock-artifact-test/v1","buildId":"b1","commit":repo.sha,"artifact":artifact,
            "command":"vitest run --reporter=json","exitCode":0,"channel":"automated",
            "observedAt":"2026-12-11T12:00:00Z","reportFile":"results.json","artifactAssertions":["smoke launch"]
        });
        let report = json!({
            "numTotalTests":2,"numPassedTests":2,"numFailedTests":0,"numPendingTests":0,"success":true,
            "testResults":[{"assertionResults":[
                {"fullName":"smoke launch","status":"passed"},
                {"fullName":"unrelated test","status":"passed"}
            ]}]
        });
        let f = Self {
            db,
            repo,
            selection,
            build,
            manifest,
            report,
        };
        f.write();
        f
    }
    fn dir(&self) -> PathBuf {
        self.repo.ledger().join("builds/b1")
    }
    fn write(&self) {
        let dir = self.dir().join("test-reports/smoke");
        fs::write(dir.join("manifest.json"), self.manifest.to_string()).unwrap();
        fs::write(dir.join("results.json"), self.report.to_string()).unwrap();
    }
    fn view(&self) -> Value {
        to_value(read(&self.db, &self.selection.target).unwrap()).unwrap()
    }
    fn request(&self) -> Confirm {
        let p = to_value(preview(&self.db, &self.selection).unwrap()).unwrap();
        assert_eq!(p["snapshot"]["target"], json!(self.selection.target));
        assert_eq!(p["snapshot"]["current"], self.view()["current"]);
        Confirm {
            selection: self.selection.clone(),
            operation_id: uuid::Uuid::new_v4().to_string(),
            preview_token: p["previewToken"].as_str().unwrap().into(),
            acknowledge_operator_binding: true,
        }
    }
    fn sql(&self, sql: &str) {
        self.db
            .with_transaction(|c| Ok(c.execute_batch(sql)?))
            .unwrap();
    }
    fn counts(&self) -> [i64; 4] {
        self.db.with_read(|c|Ok(c.query_row(
            "SELECT (SELECT count(*) FROM development_lifecycle_operations WHERE action='artifact_test_import' AND workspace_project_id='a'),
                    (SELECT count(*) FROM project_events WHERE kind='artifact_test_import' AND project_id='a'),
                    (SELECT count(*) FROM dev_acceptance_records),
                    (SELECT count(*) FROM collab_plans WHERE id='ca' AND status='accepting')",
            [],|r|Ok([r.get(0)?,r.get(1)?,r.get(2)?,r.get(3)?]))?)).unwrap()
    }
}

#[test]
fn preview_is_read_only_and_confirmation_is_bound_and_idempotent() {
    let f = Fixture::new();
    let view = f.view();
    assert_eq!(view["sources"], json!(["smoke"]));
    assert_eq!(view["current"]["commit"], f.repo.sha);
    assert_eq!(view["current"]["artifact"], f.manifest["artifact"]);
    let mut req = f.request();
    assert_eq!(f.counts(), [0, 0, 0, 1]);
    assert_eq!(f.view()["history"], json!([]));
    req.acknowledge_operator_binding = false;
    assert!(confirm(&f.db, &req).is_err());
    req.acknowledge_operator_binding = true;
    let run = to_value(confirm(&f.db, &req).unwrap()).unwrap();
    assert_eq!(run["operationId"], req.operation_id);
    let report = &run["snapshot"]["report"];
    assert_eq!(report["verdict"], "pass");
    assert_eq!(report["passed"], 1);
    assert_eq!(report["total"], 2);
    assert_eq!(
        report["assertions"],
        json!([{"name":"smoke launch","status":"passed"}])
    );
    assert_eq!(
        report["reportSha256"],
        sha256_bytes(f.report.to_string().as_bytes())
    );
    assert_eq!(
        report["manifestSha256"],
        sha256_bytes(f.manifest.to_string().as_bytes())
    );
    assert_eq!(to_value(confirm(&f.db, &req).unwrap()).unwrap(), run);
    req.operation_id = uuid::Uuid::new_v4().to_string();
    assert!(matches!(confirm(&f.db, &req), Err(AppError::Conflict(_))));
    assert_eq!(f.counts(), [1, 1, 0, 1]);
    assert_eq!(f.view()["history"], json!([run]));
}

#[test]
fn unrelated_failures_do_not_count_as_artifact_failures_and_failed_runs_are_independent() {
    let mut f = Fixture::new();
    f.manifest["exitCode"] = json!(1);
    f.report["success"] = json!(false);
    f.report["numPassedTests"] = json!(1);
    f.report["numFailedTests"] = json!(1);
    f.report["testResults"][0]["assertionResults"][1]["status"] = json!("failed");
    f.write();
    let mut req = f.request();
    let first = to_value(confirm(&f.db, &req).unwrap()).unwrap();
    assert_eq!(first["snapshot"]["report"]["verdict"], "incomplete");
    assert_eq!(first["snapshot"]["report"]["failed"], 0);
    f.report["testResults"][0]["assertionResults"][0]["status"] = json!("failed");
    f.report["testResults"][0]["assertionResults"][1]["status"] = json!("passed");
    f.write();
    let second = f.request();
    req.preview_token = second.preview_token.clone();
    assert!(confirm(&f.db, &req).is_err());
    let failure = to_value(confirm(&f.db, &second).unwrap()).unwrap();
    assert_eq!(failure["snapshot"]["report"]["verdict"], "fail");
    assert_eq!(failure["snapshot"]["report"]["failed"], 1);
    assert_eq!(f.counts(), [2, 2, 0, 1]);
    fs::write(f.dir().join("artifacts/app.exe"), b"edited").unwrap();
    let view = f.view();
    assert!(view["current"].is_null());
    assert!(view["unavailableReason"].is_string());
    let history = view["history"].as_array().unwrap();
    assert_eq!(history.len(), 2);
    assert!(history.contains(&first) && history.contains(&failure));
    assert!(preview(&f.db, &f.selection).is_err());
}

#[test]
fn rechecks_report_manifest_and_archive_at_confirmation() {
    let mut f = Fixture::new();
    let req = f.request();
    f.report["testResults"][0]["assertionResults"][1]["fullName"] = json!("changed");
    f.write();
    assert!(confirm(&f.db, &req).is_err());
    let req = f.request();
    f.manifest["command"] = json!("vitest run changed");
    f.write();
    assert!(confirm(&f.db, &req).is_err());
    let req = f.request();
    f.sql("UPDATE workspace_projects SET status='archived' WHERE id='a'");
    assert_eq!(f.view()["readOnly"], true);
    assert!(confirm(&f.db, &req).is_err());
    assert_eq!(f.counts(), [0, 0, 0, 1]);
}

#[test]
fn failed_event_or_receipt_rolls_back_entire_import() {
    let f = Fixture::new();
    for table in ["project_events", "development_lifecycle_operations"] {
        let req = f.request();
        f.sql(&format!("CREATE TRIGGER deny_import BEFORE INSERT ON {table} BEGIN SELECT RAISE(ABORT,'rollback'); END"));
        assert!(confirm(&f.db, &req).is_err());
        f.sql("DROP TRIGGER deny_import");
        assert_eq!(f.counts(), [0, 0, 0, 1]);
        assert_eq!(f.view()["history"], json!([]));
    }
    confirm(&f.db, &f.request()).unwrap();
    assert_eq!(f.counts(), [1, 1, 0, 1]);
}

#[test]
fn project_repository_build_and_artifact_cannot_be_substituted() {
    let f = Fixture::new();
    let _second = Repo::new(&f.db, "second");
    let req = f.request();
    for (field, value) in [
        ("workspaceProjectId", "b"),
        ("devProjectId", "missing"),
        ("devProjectId", "second"),
        ("buildId", "../b1"),
        ("artifactName", "other.exe"),
        ("artifactName", "../app.exe"),
    ] {
        let mut target = json!(f.selection.target);
        target[field] = json!(value);
        let mut changed = req.clone();
        changed.selection.target = serde_json::from_value(target).unwrap();
        if value == "b" || value == "missing" {
            assert!(read(&f.db, &changed.selection.target).is_err());
        }
        assert!(preview(&f.db, &changed.selection).is_err(), "{field}");
        assert!(confirm(&f.db, &changed).is_err(), "{field}");
    }
    f.sql("UPDATE workspace_projects SET dev_project_id=NULL WHERE id='a'");
    assert!(read(&f.db, &req.selection.target).is_err());
    assert!(confirm(&f.db, &req).is_err());
    assert_eq!(f.counts(), [0, 0, 0, 1]);
}

#[test]
fn requires_success_clean_snapshot_real_git_object_and_exact_artifact() {
    let mut f = Fixture::new();
    let req = f.request();
    for (pointer, value) in [
        ("/status", json!("failed")),
        ("/exitCode", json!(1)),
        ("/exitCode", Value::Null),
        ("/dirty", json!(true)),
        ("/dirty", Value::Null),
        ("/artifacts/0/kind", json!("dir")),
        ("/artifacts/0/bytes", json!(7)),
        ("/artifacts/0/sha256", json!("a".repeat(64))),
    ] {
        let mut build = f.build.clone();
        *build.pointer_mut(pointer).unwrap() = value;
        f.repo.build(build);
        f.selection.target.ledger_digest = digest(&f.db, "main");
        assert!(f.view()["current"].is_null(), "{pointer}");
        assert!(preview(&f.db, &f.selection).is_err(), "{pointer}");
        assert!(confirm(&f.db, &req).is_err(), "{pointer}");
    }
    f.repo.build(f.build.clone());
    f.selection = req.selection.clone();
    f.repo.snapshot(json!({"id":"s1","commit":"b".repeat(40)}));
    assert!(f.view()["current"].is_null());
    assert!(confirm(&f.db, &req).is_err());
    f.build["commit"] = json!("b".repeat(40));
    f.repo.build(f.build.clone());
    f.selection.target.ledger_digest = digest(&f.db, "main");
    assert!(f.view()["current"].is_null());
    assert_eq!(f.counts(), [0, 0, 0, 1]);
}

#[test]
fn rejects_ambiguous_missing_skipped_or_inconsistent_assertions_and_unsafe_sources() {
    let mut f = Fixture::new();
    let manifest = f.manifest.clone();
    for (pointer, value) in [
        ("/artifactAssertions", json!([])),
        ("/artifactAssertions", json!(["missing"])),
        (
            "/artifactAssertions",
            json!(["smoke launch", "smoke launch"]),
        ),
        ("/reportFile", json!("../results.json")),
        ("/artifact/name", json!("other.exe")),
        ("/artifact/bytes", json!(0)),
        ("/artifact/sha256", json!("0".repeat(64))),
        ("/buildId", json!("b2")),
        ("/commit", json!("f".repeat(40))),
    ] {
        f.manifest = manifest.clone();
        *f.manifest.pointer_mut(pointer).unwrap() = value;
        f.write();
        assert!(preview(&f.db, &f.selection).is_err(), "{pointer}");
    }
    f.manifest = manifest;
    let report = f.report.clone();
    for (pointer, value) in [
        ("/numPassedTests", json!(3)),
        ("/testResults", json!([])),
        (
            "/testResults/0/assertionResults/1/fullName",
            json!("smoke launch"),
        ),
        ("/testResults/0/assertionResults/0/status", json!("unknown")),
    ] {
        f.report = report.clone();
        *f.report.pointer_mut(pointer).unwrap() = value;
        f.write();
        assert!(preview(&f.db, &f.selection).is_err(), "{pointer}");
    }
    f.report = report.clone();
    f.report["numPendingTests"] = json!(1);
    f.report["numPassedTests"] = json!(1);
    f.report["testResults"][0]["assertionResults"][0]["status"] = json!("pending");
    f.write();
    assert!(preview(&f.db, &f.selection).is_err());
    f.report = report;
    f.write();
    for name in [
        "../test-reports/smoke",
        "..\\test-reports\\smoke",
        "smoke/.",
        ".",
        "..",
    ] {
        let mut selection = f.selection.clone();
        selection.source_name = name.into();
        assert!(preview(&f.db, &selection).is_err(), "{name}");
    }
    let path = f.dir().join("test-reports/smoke/results.json");
    fs::write(
        &path,
        format!("{}{}", f.report, " ".repeat(2 * 1024 * 1024)),
    )
    .unwrap();
    assert!(preview(&f.db, &f.selection).is_err());
    fs::remove_file(&path).unwrap();
    fs::create_dir(&path).unwrap();
    assert!(preview(&f.db, &f.selection).is_err());
    assert_eq!(f.counts(), [0, 0, 0, 1]);
}

#[test]
fn snapshot_errors_and_inconsistent_suite_counts_never_pass() {
    let mut f = Fixture::new();
    let report = f.report.clone();
    for key in ["numTotalTestSuites", "numPassedTestSuites"] {
        f.report = report.clone();
        f.report[key] = json!(0);
        f.write();
        assert!(preview(&f.db, &f.selection).is_err(), "{key}");
    }
    f.report["numTotalTestSuites"] = json!(0);
    f.write();
    assert!(preview(&f.db, &f.selection).is_err());
    f.report = report;
    f.report["snapshot"] = json!({"failure":true});
    f.write();
    let p = preview(&f.db, &f.selection).unwrap();
    assert_eq!(p.snapshot.report.verdict, "incomplete");
    assert_eq!(f.counts(), [0, 0, 0, 1]);
}

#[test]
fn requires_explicit_success_and_zero_exit_for_a_passing_verdict() {
    let mut f = Fixture::new();
    for (success, exit_code) in [(Some(true), 1), (Some(false), 0), (None, 0)] {
        f.manifest["exitCode"] = json!(exit_code);
        if let Some(value) = success {
            f.report["success"] = json!(value);
        } else {
            f.report.as_object_mut().unwrap().remove("success");
        }
        f.write();
        match preview(&f.db, &f.selection) {
            Ok(p) => assert_eq!(json!(p)["snapshot"]["report"]["verdict"], "incomplete"),
            Err(e) => assert!(success.is_none(), "{e}"),
        }
    }
}

#[path = "artifact_tests/failure_bugs.rs"]
mod failure_bugs;

#[path = "artifact_tests/feature_review.rs"]
mod feature_review;
