use super::{confirm, json, sha256_bytes, AppError, Fixture, Value};
use task_dock_lib::{
    collab::model::IssueInput,
    commands::development_lifecycle_actions::{
        create_issue_for_lifecycle as ordinary_create,
        preview_issue_for_lifecycle as ordinary_preview, write_issue_for_lifecycle,
        LifecycleIssueAction, LifecycleIssueConfirmation, LifecycleIssuePreview,
    },
    development_lifecycle::artifact_tests::failure_bugs::{
        create, link, preview, read, sources, FailureRef, LinkRequest,
    },
};

fn fixture() -> Fixture {
    let mut f = Fixture::new();
    f.sql(
        "INSERT INTO collab_issues(id,project_id,kind,title,status,created_at,updated_at)
        VALUES ('launch','current','bug','启动失败','open','2026','2026'),
               ('hidden','current','bug','已归档','archived','2026','2026'),
               ('outside','foreign','bug','外项目','open','2026','2026'),
               ('past','arch','bug','历史','open','2026','2026')",
    );
    f.manifest["artifactAssertions"] = json!(["smoke launch", "smoke close", "skipped"]);
    f.report["numTotalTests"] = json!(3);
    f.report["numPendingTests"] = json!(1);
    f.report["testResults"][0]["assertionResults"] = json!([
        {"fullName":"smoke launch","status":"failed"},
        {"fullName":"smoke close","status":"passed"},
        {"fullName":"skipped","status":"pending"}
    ]);
    f.manifest["exitCode"] = json!(1);
    f.report["success"] = json!(false);
    f.report["numPassedTests"] = json!(1);
    f.report["numFailedTests"] = json!(1);
    f
}

fn save(f: &Fixture) -> FailureRef {
    f.write();
    let run = confirm(&f.db, &f.request()).unwrap();
    FailureRef {
        workspace_project_id: "a".into(),
        run_id: run.operation_id,
        assertion_name: "smoke launch".into(),
    }
}

fn request(failure: &FailureRef) -> LinkRequest {
    LinkRequest {
        failure: failure.clone(),
        planning_project_id: "current".into(),
        bug_id: "launch".into(),
        expected_revision: 1,
        operation_id: uuid::Uuid::new_v4().to_string(),
        confirmed: true,
    }
}

fn input() -> IssueInput {
    IssueInput {
        kind: "bug".into(),
        title: "启动失败".into(),
        client_request_id: Some("failure-create".into()),
        ..Default::default()
    }
}

fn signed(p: LifecycleIssuePreview) -> LifecycleIssueConfirmation {
    LifecycleIssueConfirmation {
        preview_token: p.preview_token,
        confirmed: true,
    }
}

fn bugs(f: &Fixture, failure: &FailureRef) -> Value {
    json!(read(&f.db, failure).unwrap())["bugs"].clone()
}

fn counts(f: &Fixture) -> [i64; 6] {
    f.db.with_read(|c| Ok(c.query_row("SELECT
        (SELECT count(*) FROM collab_issues),
        (SELECT count(*) FROM collab_audit),
        (SELECT count(*) FROM development_lifecycle_operations),
        (SELECT count(*) FROM project_events),
        (SELECT count(*) FROM development_lifecycle_operations WHERE action='artifact_failure_bug_link'),
        (SELECT count(*) FROM project_events WHERE kind='artifact_failure_bug_link')",
        [], |r| Ok([r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?, r.get(4)?, r.get(5)?]))?)).unwrap()
}

#[test]
fn requires_saved_exact_failed_assertion_and_writable_bug_in_plan() {
    let f = fixture();
    let failure = save(&f);
    let before = counts(&f);
    for (root, run, name) in [
        ("b", failure.run_id.as_str(), "smoke launch"),
        ("a", "missing", "smoke launch"),
        ("a", &failure.run_id, "smoke close"),
        ("a", &failure.run_id, "skipped"),
        ("a", &failure.run_id, "smoke launch "),
        ("a", &failure.run_id, "Smoke launch"),
        ("a", &failure.run_id, "smoke"),
    ] {
        let bad = FailureRef {
            workspace_project_id: root.into(),
            run_id: run.into(),
            assertion_name: name.into(),
        };
        assert!(read(&f.db, &bad).is_err(), "{bad:?}");
        assert!(link(&f.db, &request(&bad)).is_err(), "{bad:?}");
        assert!(
            preview(&f.db, &bad, "current", &input()).is_err(),
            "{bad:?}"
        );
    }
    for (plan, id) in [
        ("current", "i1"),
        ("current", "hidden"),
        ("current", "outside"),
        ("foreign", "outside"),
        ("arch", "past"),
        ("old", "launch"),
    ] {
        let bad = LinkRequest {
            planning_project_id: plan.into(),
            bug_id: id.into(),
            ..request(&failure)
        };
        assert!(link(&f.db, &bad).is_err(), "{bad:?}");
    }
    assert!(link(
        &f.db,
        &LinkRequest {
            confirmed: false,
            ..request(&failure)
        }
    )
    .is_err());
    assert!(matches!(
        link(
            &f.db,
            &LinkRequest {
                expected_revision: 2,
                ..request(&failure)
            }
        ),
        Err(AppError::Conflict(_))
    ));
    let confirmation = signed(preview(&f.db, &failure, "current", &input()).unwrap());
    f.sql("UPDATE workspace_projects SET status='archived' WHERE id='a'");
    assert!(link(&f.db, &request(&failure)).is_err());
    assert!(create(&f.db, &failure, "current", &input(), &confirmation).is_err());
    assert_eq!(counts(&f), before);
}

#[test]
fn same_assertion_in_two_runs_keeps_independent_sources_and_live_verification() {
    let mut f = fixture();
    let first = save(&f);
    let digest = sha256_bytes(f.report.to_string().as_bytes());
    f.report["testResults"][0]["assertionResults"][0]["failureMessages"] = json!(["retry failed"]);
    let second = save(&f);
    let req = request(&first);
    let receipt = json!(link(&f.db, &req).unwrap());
    assert_eq!(receipt["failure"], json!(first));
    assert_eq!(receipt["bugId"], "launch");
    assert_eq!(receipt["planningProjectId"], "current");
    assert!(receipt["linkedAt"].is_string());
    assert_eq!(json!(link(&f.db, &req).unwrap()), receipt);
    assert!(matches!(
        link(&f.db, &request(&first)),
        Err(AppError::Conflict(_))
    ));
    assert!(link(
        &f.db,
        &LinkRequest {
            failure: second.clone(),
            ..req.clone()
        }
    )
    .is_err());
    assert_eq!(bugs(&f, &second), json!([]));
    assert_eq!(
        f.view()["failureBugCounts"],
        json!([{
            "runId": first.run_id, "assertionName": "smoke launch", "count": 1
        }])
    );
    assert_eq!(&counts(&f)[4..], &[1, 1]);
    let first_bug = &bugs(&f, &first)[0];
    assert_eq!(first_bug["title"], "启动失败");
    assert_eq!(first_bug["status"], "open");
    assert_eq!(first_bug["linkedAt"], receipt["linkedAt"]);
    assert!(first_bug["verification"].is_null());
    let other = LinkRequest {
        expected_revision: first_bug["revision"].as_i64().unwrap(),
        ..request(&second)
    };
    link(&f.db, &other).unwrap();
    assert!(sources(&f.db, "b", "launch").is_err());
    let page = json!(sources(&f.db, "a", "launch").unwrap());
    let rows = page["sources"].as_array().unwrap();
    assert_eq!(rows.len(), 2);
    for (failure, report) in [
        (&first, digest),
        (&second, sha256_bytes(f.report.to_string().as_bytes())),
    ] {
        let row = rows
            .iter()
            .find(|r| r["failure"] == json!(failure))
            .unwrap();
        assert_eq!(row["commit"], f.repo.sha);
        assert_eq!(row["buildId"], "b1");
        assert_eq!(row["artifactSha256"], f.manifest["artifact"]["sha256"]);
        assert_eq!(row["reportSha256"], report);
    }

    let target = serde_json::from_value(json!({
        "workspaceProjectId":"a","planningProjectId":"current","kind":"issue","id":"launch"
    }))
    .unwrap();
    let rev = bugs(&f, &first)[0]["revision"].as_i64().unwrap();
    let fixed = write_issue_for_lifecycle(
        &f.db,
        &target,
        rev,
        LifecycleIssueAction::Resolve {
            resolution: "修复启动顺序".into(),
        },
    )
    .unwrap();
    f.sql("INSERT INTO collab_evidence (id,project_id,subject_kind,subject_id,kind,title,path,sha256,size_bytes,created_at)
        VALUES ('proof','current','issue','launch','test','启动复测','test.txt','sha',1,'2026-12-05')");
    let verified = write_issue_for_lifecycle(
        &f.db,
        &target,
        fixed.revision,
        LifecycleIssueAction::Verify {
            evidence_id: "proof".into(),
        },
    )
    .unwrap();
    for failure in [&first, &second] {
        let bug = &bugs(&f, failure)[0];
        assert_eq!(bug["status"], "verified");
        assert_eq!(bug["revision"], verified.revision);
        assert_eq!(bug["resolution"], verified.resolution);
        assert_eq!(bug["verification"]["evidenceId"], "proof");
        assert_eq!(bug["verification"]["title"], "启动复测");
        assert!(bug["verification"]["verifiedAt"].is_string());
    }
    assert_eq!(json!(link(&f.db, &req).unwrap()), receipt);
    write_issue_for_lifecycle(
        &f.db,
        &target,
        verified.revision,
        LifecycleIssueAction::Reopen {
            reason: "再次复现".into(),
        },
    )
    .unwrap();
    assert!(bugs(&f, &first)[0]["verification"].is_null());
    f.sql("UPDATE planning_projects SET archived=1 WHERE id='current'");
    assert!(link(&f.db, &req).is_err());
    assert_eq!(bugs(&f, &second)[0]["status"], "open");
}

#[test]
fn signed_creation_binds_failure_candidates_and_request_across_both_entry_points() {
    let mut f = fixture();
    let first = save(&f);
    f.report["testResults"][0]["assertionResults"][0]["failureMessages"] = json!(["different run"]);
    let second = save(&f);
    let before = counts(&f);
    let data = input();
    let p = preview(&f.db, &first, "current", &data).unwrap();
    assert!(p.candidates.iter().any(|item| item.id == "launch"));
    let mut token = signed(p);
    let ordinary = signed(ordinary_preview(&f.db, "a", "current", &data).unwrap());
    let add = |failure: &FailureRef, confirmation: &LifecycleIssueConfirmation| {
        create(&f.db, failure, "current", &data, confirmation)
    };
    assert!(preview(
        &f.db,
        &first,
        "current",
        &IssueInput {
            kind: "feature".into(),
            ..input()
        }
    )
    .is_err());
    assert!(add(&second, &token).is_err());
    assert!(add(&first, &ordinary).is_err());
    assert!(ordinary_create(&f.db, "a", "current", &data, Some(&token)).is_err());
    token.confirmed = false;
    assert!(add(&first, &token).is_err());
    token.confirmed = true;
    assert!(create(
        &f.db,
        &first,
        "current",
        &IssueInput {
            title: "替换标题".into(),
            ..input()
        },
        &token
    )
    .is_err());
    assert_eq!(counts(&f), before);
    f.sql("UPDATE collab_issues SET revision=revision+1 WHERE id='launch'");
    assert!(add(&first, &token).is_err());
    assert_eq!(counts(&f), before);

    let token = signed(preview(&f.db, &first, "current", &data).unwrap());
    let created = add(&first, &token).unwrap();
    assert!(!created.idempotent_replay);
    assert_eq!(created.issue.kind, "bug");
    assert_ne!(created.issue.id, "launch");
    assert_eq!(bugs(&f, &first)[0]["bugId"], created.issue.id);
    let after = counts(&f);
    assert_eq!(after[0], before[0] + 1);
    let replay = add(&first, &token).unwrap();
    assert!(replay.idempotent_replay);
    assert_eq!(replay.issue.id, created.issue.id);
    assert!(add(&second, &token).is_err());
    assert!(ordinary_create(&f.db, "a", "current", &data, Some(&ordinary)).is_err());
    assert_eq!(bugs(&f, &second), json!([]));
    assert_eq!(counts(&f), after);
}

#[test]
fn ordinary_issue_receipt_cannot_be_replayed_as_failure_creation() {
    let f = fixture();
    let failure = save(&f);
    let data = input();
    let token = signed(preview(&f.db, &failure, "current", &data).unwrap());
    let ordinary = signed(ordinary_preview(&f.db, "a", "current", &data).unwrap());
    ordinary_create(&f.db, "a", "current", &data, Some(&ordinary)).unwrap();
    let before = counts(&f);
    assert!(create(&f.db, &failure, "current", &data, &token).is_err());
    assert_eq!(counts(&f), before);
    assert_eq!(bugs(&f, &failure), json!([]));
}

#[test]
fn removed_plan_and_detached_repository_leave_other_links_readable() {
    let mut f = fixture();
    let main = save(&f);
    link(&f.db, &request(&main)).unwrap();
    let historical = LinkRequest {
        bug_id: "b1".into(),
        planning_project_id: "old".into(),
        ..request(&main)
    };
    link(&f.db, &historical).unwrap();
    assert_eq!(f.view()["failureBugCounts"][0]["count"], 2);
    f.sql("DELETE FROM planning_projects WHERE id='old'");
    assert_eq!(f.view()["failureBugCounts"][0]["count"], 1);
    assert_eq!(bugs(&f, &main)[0]["bugId"], "launch");

    let second = super::Repo::new(&f.db, "second");
    let _original = std::mem::replace(&mut f.repo, second);
    std::fs::create_dir_all(f.dir().join("test-reports/smoke")).unwrap();
    std::fs::create_dir(f.dir().join("artifacts")).unwrap();
    std::fs::write(f.dir().join("artifacts/app.exe"), b"binary").unwrap();
    f.build["commit"] = json!(f.repo.sha);
    f.manifest["commit"] = json!(f.repo.sha);
    f.repo.build(f.build.clone());
    f.selection.target.dev_project_id = "second".into();
    f.selection.target.ledger_digest = super::digest(&f.db, "second");
    let other = save(&f);
    link(&f.db, &request(&other)).unwrap();
    assert_eq!(sources(&f.db, "a", "launch").unwrap().sources.len(), 2);
    f.sql("DELETE FROM dws_task_links WHERE id='d2'");
    let page = sources(&f.db, "a", "launch").unwrap();
    assert_eq!(page.unavailable, 1);
    assert_eq!(page.sources.len(), 1);
    assert_eq!(page.sources[0].failure, main);
    assert!(preview(&f.db, &other, "current", &input()).is_err());
}

#[test]
fn event_failure_rolls_back_link_and_creation_including_receipts() {
    let f = fixture();
    let failure = save(&f);
    let data = input();
    let req = request(&failure);
    let token = signed(preview(&f.db, &failure, "current", &data).unwrap());
    let before = counts(&f);
    f.sql(
        "CREATE TRIGGER deny_link BEFORE INSERT ON project_events
        WHEN NEW.kind='artifact_failure_bug_link' BEGIN SELECT RAISE(ABORT,'rollback'); END",
    );
    assert!(link(&f.db, &req).is_err());
    assert_eq!(counts(&f), before);
    assert_eq!(bugs(&f, &failure), json!([]));
    assert!(create(&f.db, &failure, "current", &data, &token).is_err());
    assert_eq!(counts(&f), before);
    assert_eq!(bugs(&f, &failure), json!([]));
    f.sql("DROP TRIGGER deny_link");
    let created = create(&f.db, &failure, "current", &data, &token).unwrap();
    assert!(!created.idempotent_replay);
    link(&f.db, &req).unwrap();
    assert_eq!(bugs(&f, &failure).as_array().unwrap().len(), 2);
    assert_eq!(&counts(&f)[4..], &[2, 2]);
}
