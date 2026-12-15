use super::{accept, confirm, fixture, fs, input, json, save, sha256_bytes, view, Fixture, Value};
use crate::{
    build_commit::digest,
    delivery::{draft, publish, write},
    AppError,
};
use task_dock_lib::development_lifecycle::releases;

fn bound(review: &str) -> Value {
    let mut v = draft();
    v["items"] = json!([{"kind":"feature","id":"f1","reviewId":review},{"kind":"build","id":"d1"}]);
    v
}

fn approved(f: &Fixture, id: &str, revision: i64) -> Value {
    let mut v = publish(id, revision);
    v["approval"] = json!({"confirmed":true,"files":[f.manifest["artifact"]]});
    v
}

fn release(f: &Fixture) -> Value {
    let page = releases::read(&f.db, "a").unwrap();
    assert_eq!(page.releases.len(), 1);
    json!(page.releases[0])
}

fn edit(mut v: Value, id: &str) -> Value {
    v["kind"] = json!("edit");
    v["operationId"] = json!("edit-op");
    v["releaseId"] = json!(id);
    v["expectedRevision"] = json!(1);
    v
}

#[test]
fn exact_approval_is_atomic_and_frozen_even_after_source_removal() {
    let f = fixture();
    let run = save(&f);
    let mut request = input(&f, &run);
    request["results"][1]["note"] = json!("已核对第二页");
    let review = accept(&f.db, request).unwrap();
    let id = write(&f.db, "a", bound(&review)).unwrap();
    assert_eq!(write(&f.db, "a", bound(&review)).unwrap(), id);
    assert!(matches!(
        write(&f.db, "a", bound("other")),
        Err(AppError::Conflict(_))
    ));
    let initial = release(&f);
    let item = &initial["items"][0];
    let history = &view(&f)["history"][0];
    assert_eq!(item["requiresArtifact"], true);
    assert_eq!(
        item["review"],
        json!({
            "reviewId":review,"featureRevision":history["featureRevision"],
            "reviewedAt":history["at"],"reviewer":history["actor"],
            "criteriaVersion":history["criteriaVersion"],"artifact":history["artifact"],
            "criteria":[
                {"criterion":"打开预览","assertionName":"smoke launch","note":""},
                {"criterion":"显示下一页","assertionName":"smoke launch","note":"已核对第二页"}
            ]
        })
    );
    let valid = approved(&f, &id, 1);
    let file = &f.manifest["artifact"];
    assert!(write(&f.db, "a", publish(&id, 1)).is_err());
    for (path, value) in [
        ("/approval/confirmed", json!(false)),
        ("/approval/files", json!([])),
        ("/approval/files", json!([file, file])),
        (
            "/approval/files",
            json!([file,{"name":"other.exe","bytes":6,"sha256":file["sha256"]}]),
        ),
        ("/approval/files/0/name", json!("App.exe")),
        ("/approval/files/0/bytes", json!(7)),
        ("/approval/files/0/sha256", json!("0".repeat(64))),
    ] {
        let mut bad = valid.clone();
        *bad.pointer_mut(path).unwrap() = value;
        assert!(write(&f.db, "a", bad).is_err(), "{path}");
    }
    f.sql(
        "CREATE TRIGGER deny_release BEFORE INSERT ON development_lifecycle_operations
        WHEN NEW.action='release' BEGIN SELECT RAISE(ABORT,'rollback'); END",
    );
    assert!(write(&f.db, "a", valid.clone()).is_err());
    assert_eq!(release(&f), initial);
    f.sql("DROP TRIGGER deny_release");
    assert_eq!(write(&f.db, "a", valid.clone()).unwrap(), id);
    fs::remove_file(f.dir().join("artifacts/app.exe")).unwrap();
    fs::remove_file(f.dir().join("test-reports/smoke/results.json")).unwrap();
    assert_eq!(write(&f.db, "a", valid.clone()).unwrap(), id);
    let mut conflict = valid;
    conflict["approval"]["files"][0]["bytes"] = json!(7);
    assert!(matches!(
        write(&f.db, "a", conflict),
        Err(AppError::Conflict(_))
    ));
    let published = release(&f);
    assert_eq!(published["items"], initial["items"]);
    assert_eq!(published["status"], "published");
    assert_eq!(published["events"].as_array().unwrap().len(), 1);
    f.db.with_read(|conn| {
        let (count, raw): (i64, String) = conn.query_row(
            "SELECT COUNT(*), payload_json FROM project_events
             WHERE project_id='a' AND kind='development_release_artifacts_confirmed'",
            [],
            |row| Ok((row.get(0)?, row.get(1)?)),
        )?;
        assert_eq!(count, 1);
        let audit: Value = serde_json::from_str(&raw)?;
        assert_eq!(audit["releaseId"], id);
        assert_eq!(audit["files"], json!([file]));
        Ok(())
    })
    .unwrap();
    let mut withdraw = publish(&id, 2);
    withdraw["kind"] = json!("withdraw");
    withdraw["operationId"] = json!("withdraw-op");
    write(&f.db, "a", withdraw).unwrap();
    let withdrawn = release(&f);
    assert_eq!(withdrawn["status"], "withdrawn");
    assert_eq!(withdrawn["items"], initial["items"]);
}

#[test]
fn only_latest_all_pass_review_can_replace_a_draft_binding() {
    let f = fixture();
    let run = save(&f);
    let first = accept(&f.db, input(&f, &run)).unwrap();
    let id = write(&f.db, "a", bound(&first)).unwrap();
    let initial = release(&f);
    for verdict in ["blocked", "fail", "waived"] {
        let mut v = input(&f, &run);
        v["results"][1]["verdict"] = json!(verdict);
        v["results"][1]["note"] = json!("未完成核对");
        v["results"][1]
            .as_object_mut()
            .unwrap()
            .remove("assertionName");
        let latest = accept(&f.db, v).unwrap();
        assert!(
            write(&f.db, "a", edit(bound(&latest), &id)).is_err(),
            "{verdict}"
        );
        assert!(write(&f.db, "a", edit(bound(&first), &id)).is_err());
        assert!(write(&f.db, "a", approved(&f, &id, 1)).is_err());
    }
    let new = accept(&f.db, input(&f, &run)).unwrap();
    assert!(write(&f.db, "a", edit(bound(&first), &id)).is_err());
    assert_eq!(release(&f), initial);
    write(&f.db, "a", edit(bound(&new), &id)).unwrap();
    assert_eq!(release(&f)["items"][0]["review"]["reviewId"], new);
    assert!(write(&f.db, "a", approved(&f, &id, 1)).is_err());
    write(&f.db, "a", approved(&f, &id, 2)).unwrap();
}

#[test]
fn matching_build_number_or_an_unbound_feature_does_not_authorize_publication() {
    let f = fixture();
    f.sql("UPDATE dws_task_links SET build_id='b1',dev_project_id='main' WHERE id='d2'");
    let review = accept(&f.db, input(&f, &save(&f))).unwrap();
    let mut v = bound(&review);
    v["items"][1]["reviewId"] = json!(review);
    assert!(write(&f.db, "a", v).is_err());
    let mut unbound = draft();
    unbound["items"] = json!([{"kind":"feature","id":"f1"}]);
    let id = write(&f.db, "a", unbound).unwrap();
    let row = &release(&f)["items"][0];
    assert_eq!(row["requiresArtifact"], true);
    assert!(row["review"].is_null());
    assert!(write(&f.db, "a", publish(&id, 1)).is_err());
    assert!(write(&f.db, "a", approved(&f, &id, 1)).is_err());
    let mut wrong = bound(&review);
    wrong["items"][1]["id"] = json!("d2");
    let mut alone = bound(&review);
    alone["items"].as_array_mut().unwrap().remove(0);
    for (revision, items) in [(1, alone), (2, wrong), (3, bound(&review))] {
        let mut change = edit(items, &id);
        change["expectedRevision"] = json!(revision);
        change["operationId"] = json!(format!("edit-{revision}"));
        write(&f.db, "a", change).unwrap();
        let result = write(&f.db, "a", approved(&f, &id, revision + 1));
        assert_eq!(result.is_ok(), revision == 3, "{result:?}");
    }
}

#[test]
fn existing_non_artifact_release_still_publishes_without_approval() {
    let f = fixture();
    let mut v = draft();
    v["items"][0]["id"] = json!("fold");
    let id = write(&f.db, "a", v).unwrap();
    write(&f.db, "a", publish(&id, 1)).unwrap();
    let saved = release(&f);
    assert_eq!(saved["status"], "published");
    assert!(saved["items"][0]["review"].is_null());
}

#[test]
fn foreign_review_archived_project_and_changed_feature_reject_binding_and_publish() {
    let f = fixture();
    let review = accept(&f.db, input(&f, &save(&f))).unwrap();
    let mut other = bound(&review);
    other["items"] = json!([{"kind":"feature","id":"fold","reviewId":review}]);
    assert!(write(&f.db, "a", other).is_err());
    assert!(write(&f.db, "b", bound(&review)).is_err());
    let id = write(&f.db, "a", bound(&review)).unwrap();
    assert!(write(&f.db, "b", approved(&f, &id, 1)).is_err());
    assert!(releases::read(&f.db, "b").unwrap().releases.is_empty());
    for (change, restore) in [
        (
            "UPDATE planning_features SET revision=revision+1 WHERE id='f1'",
            "UPDATE planning_features SET revision=revision-1 WHERE id='f1'",
        ),
        (
            "UPDATE planning_features SET acceptance_criteria='新标准' WHERE id='f1'",
            "UPDATE planning_features SET acceptance_criteria='打开预览\n显示下一页' WHERE id='f1'",
        ),
        (
            "UPDATE workspace_projects SET status='archived' WHERE id='a'",
            "UPDATE workspace_projects SET status='active' WHERE id='a'",
        ),
    ] {
        f.sql(change);
        assert!(
            write(&f.db, "a", edit(bound(&review), &id)).is_err(),
            "{change}"
        );
        assert!(write(&f.db, "a", approved(&f, &id, 1)).is_err(), "{change}");
        f.sql(restore);
    }
    write(&f.db, "a", approved(&f, &id, 1)).unwrap();
}

#[test]
fn binding_and_publish_recheck_report_and_last_byte_beyond_digest_buffer() {
    let mut f = fixture();
    let mut data = vec![0u8; 64 * 1024 + 1];
    let path = f.dir().join("artifacts/app.exe");
    fs::write(&path, &data).unwrap();
    f.manifest["artifact"]["bytes"] = json!(data.len());
    f.manifest["artifact"]["sha256"] = json!(sha256_bytes(&data));
    f.build["artifacts"][0] = f.manifest["artifact"].clone();
    f.build["artifacts"][0]["kind"] = json!("file");
    f.repo.build(f.build.clone());
    f.selection.target.ledger_digest = digest(&f.db, "main");
    f.write();
    confirm(&f.db, &f.request()).unwrap();
    let review = accept(&f.db, input(&f, &view(&f)["artifactRuns"][0])).unwrap();
    let id = write(&f.db, "a", bound(&review)).unwrap();
    let initial = release(&f);
    let reject = || {
        assert!(write(&f.db, "a", edit(bound(&review), &id)).is_err());
        assert!(write(&f.db, "a", approved(&f, &id, 1)).is_err());
        assert_eq!(release(&f), initial);
    };
    let report = f.dir().join("test-reports/smoke/results.json");
    let mut changed = f.report.clone();
    changed["testResults"][0]["assertionResults"][1]["fullName"] = json!("another test");
    fs::write(&report, changed.to_string()).unwrap();
    reject();
    f.write();
    *data.last_mut().unwrap() = 1;
    fs::write(&path, &data).unwrap();
    reject();
    *data.last_mut().unwrap() = 0;
    fs::write(&path, &data).unwrap();
    write(&f.db, "a", approved(&f, &id, 1)).unwrap();
}
