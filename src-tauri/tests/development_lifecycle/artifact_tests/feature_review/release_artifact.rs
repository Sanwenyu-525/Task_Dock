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

    // 在同一项目继续走发布后回流，验证返工后的版本能直接进入下一轮分诊。
    use task_dock_lib::commands::development_lifecycle_actions::write_issue_for_lifecycle;
    use task_dock_lib::development_lifecycle::LifecycleOrigin;
    let mut feedback = crate::delivery::feedback(&id, 3);
    feedback["issueKind"] = json!("bug");
    let bug = write(&f.db, "a", feedback.clone()).unwrap();
    assert_eq!(write(&f.db, "a", feedback).unwrap(), bug);
    let target = crate::object("issue", &bug);
    let opened = crate::get_object(&f.db, &target).unwrap();
    assert_eq!(opened.item.native_status.value, "open");
    let triaged = write_issue_for_lifecycle(
        &f.db,
        &serde_json::from_value(json!({
            "workspaceProjectId":"a","planningProjectId":"current","kind":"issue","id":bug
        }))
        .unwrap(),
        opened.item.native_revision.unwrap().as_i64().unwrap(),
        serde_json::from_value(json!({
            "kind":"recordTriage","priority":"P1","impact":"预览可读性","reason":"下一版修复"
        }))
        .unwrap(),
    )
    .unwrap();
    assert_eq!(triaged.status, "triaged");
    let detail = crate::get_object(&f.db, &target).unwrap();
    assert!(matches!(
        detail.origin,
        Some(LifecycleOrigin::Release { release_id, .. }) if release_id == id
    ));
    let published = releases::read(&f.db, "a").unwrap();
    let retros = &published.releases[0].retros;
    assert_eq!(retros.len(), 1);
    assert_eq!(retros[0].issue_id.as_deref(), Some(bug.as_str()));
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
fn completion_rechecks_artifact_and_keeps_the_original_review_publishable() {
    use task_dock_lib::commands::planning::update_feature_impl;
    let f = fixture();
    f.sql("UPDATE tasks SET status='completed' WHERE id='t1'");
    let run = save(&f);
    let review = accept(&f.db, input(&f, &run)).unwrap();
    let complete = || {
        update_feature_impl(
            &f.db,
            "f1".into(),
            serde_json::from_value(json!({"status":"completed"})).unwrap(),
        )
    };
    let path = f.dir().join("artifacts/app.exe");
    fs::write(&path, b"broken").unwrap();
    assert!(complete().is_err());
    fs::write(&path, b"binary").unwrap();
    let completed = complete().unwrap();
    assert_eq!(completed.status, "completed");
    let q = view(&f);
    assert_eq!(q["history"][0]["id"], review);
    assert_eq!(q["history"][0]["current"], true);
    let id = write(&f.db, "a", bound(&review)).unwrap();
    write(&f.db, "a", approved(&f, &id, 1)).unwrap();
    assert_eq!(release(&f)["status"], "published");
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

#[test]
fn local_channel_publishes_verified_bytes_rolls_back_and_recovers_from_failures() {
    use releases::local::{channel, execute};
    use task_dock_lib::commands::planning::update_feature_impl;
    let f = fixture();
    let base = f.repo.ledger().join("delivery-test");
    let local = |value: Value| execute(&f.db, "a", &base, serde_json::from_value(value).unwrap());
    let state = || channel(&f.db, "a", &base).unwrap();
    f.sql("UPDATE tasks SET status='completed' WHERE id='t1'");
    let review = accept(&f.db, input(&f, &save(&f))).unwrap();
    update_feature_impl(
        &f.db,
        "f1".into(),
        serde_json::from_value(json!({"status":"completed"})).unwrap(),
    )
    .unwrap();
    let make = |version: &str| {
        let mut v = bound(&review);
        v["version"] = json!(version);
        v["operationId"] = json!(format!("draft-{version}"));
        write(&f.db, "a", v).unwrap()
    };
    let publish_local = |id: &str, n: i64| json!({"operationId":format!("publish-{n}"),"releaseId":id,"expectedRevision":1,"expectedSequence":n,"confirmed":true,"rollback":false,"approval":{"confirmed":true,"files":[f.manifest["artifact"]]}});
    let rollback = |id: &str, n: i64| json!({"operationId":format!("rollback-{n}"),"releaseId":id,"expectedRevision":2,"expectedSequence":n,"confirmed":true,"rollback":true});
    let first = make("local-1");
    let p1 = publish_local(&first, 0);
    let mut bad = p1.clone();
    bad["confirmed"] = json!(false);
    assert!(local(bad).is_err());
    f.sql("CREATE TRIGGER fail_publish BEFORE INSERT ON development_lifecycle_operations WHEN NEW.action='local_publish' BEGIN SELECT RAISE(ABORT,'fail'); END");
    assert!(local(p1.clone()).is_err());
    assert!(state().active.is_none());
    assert_eq!(release(&f)["status"], "draft");
    f.sql("DROP TRIGGER fail_publish");
    let saved = local(p1.clone()).unwrap();
    assert_eq!(local(p1).unwrap().slot, saved.slot);
    let first_file = std::path::PathBuf::from(state().directory.unwrap()).join("app.exe");
    assert_eq!(fs::read(&first_file).unwrap(), b"binary");
    let restored = channel(&f.db, "a", &base.join("unrestored-device")).unwrap();
    assert!(restored.directory.is_none());
    assert!(restored.unavailable_reason.is_some());
    assert!(channel(&f.db, "b", &base).unwrap().active.is_none());
    let second = make("local-2");
    let mut stale = publish_local(&second, 0);
    stale["operationId"] = json!("different");
    assert!(local(stale).is_err());
    local(publish_local(&second, 1)).unwrap();
    assert_eq!(state().active.unwrap().release_id, second);
    assert_eq!(state().previous.unwrap().release_id, first);
    assert!(local(rollback(&first, 2)).is_err());
    let mut manual = publish(&second, 2);
    manual["kind"] = json!("withdraw");
    assert!(write(&f.db, "a", manual).is_err());
    fs::remove_file(f.dir().join("artifacts/app.exe")).unwrap();
    fs::write(&first_file, b"broken").unwrap();
    assert!(local(rollback(&second, 2)).is_err());
    assert_eq!(state().active.unwrap().release_id, second);
    fs::write(&first_file, b"binary").unwrap();
    local(rollback(&second, 2)).unwrap();
    local(rollback(&second, 2)).unwrap();
    assert_eq!(state().active.unwrap().release_id, first);
    assert_eq!(state().sequence, 3);
    local(rollback(&first, 3)).unwrap();
    assert!(state().active.is_none());
    assert!(first_file.is_file());
}

#[test]
fn remote_channel_switch_recovery_and_verified_rollback() {
    use releases::local::{
        execute,
        remote::{deploy, snapshot, Deployment},
    };
    use task_dock_lib::commands::planning::update_feature_impl;
    let f = fixture();
    let base = f.repo.ledger().join("remote-source");
    let target = f.repo.ledger().join("remote-share");
    fs::create_dir_all(&target).unwrap();
    f.sql("UPDATE tasks SET status='completed' WHERE id='t1'");
    let review = accept(&f.db, input(&f, &save(&f))).unwrap();
    update_feature_impl(
        &f.db,
        "f1".into(),
        serde_json::from_value(json!({"status":"completed"})).unwrap(),
    )
    .unwrap();
    let publish = |n: i64| {
        let mut draft = bound(&review);
        draft["version"] = json!(format!("remote-{n}"));
        draft["operationId"] = json!(format!("remote-draft-{n}"));
        let id = write(&f.db, "a", draft).unwrap();
        execute(&f.db,"a",&base,serde_json::from_value(json!({"operationId":format!("local-{n}"),
            "releaseId":id,"expectedRevision":1,"expectedSequence":n,"confirmed":true,"rollback":false,
            "approval":{"confirmed":true,"files":[f.manifest["artifact"]]}})).unwrap()).unwrap()
    };
    let read = || snapshot(&f.db, "a", &base, &target).unwrap();
    let run = |op: &str, id: &str, token: &str, rollback: bool, confirmed: bool| {
        deploy(
            &f.db,
            "a",
            &base,
            &target,
            Deployment {
                operation_id: op.into(),
                expected_token: token.into(),
                release_id: id.into(),
                rollback,
                confirmed,
            },
        )
    };
    let first = publish(0);
    let start = read();
    let pointer = start.directory.join("current.json");
    let send = || run("send", &first.release_id, &start.token, false, true);
    assert!(run("no", &first.release_id, &start.token, false, false).is_err());
    assert!(run("foreign", "wrong", &start.token, false, true).is_err());
    assert!(!pointer.exists());
    f.sql("CREATE TRIGGER fail_ack BEFORE INSERT ON development_lifecycle_operations WHEN NEW.action='remote_switched' BEGIN SELECT RAISE(ABORT,'fail'); END");
    assert!(send().is_err());
    assert!(pointer.exists());
    f.sql("DROP TRIGGER fail_ack");
    assert_eq!(read().current.unwrap().sequence, 1);
    assert_eq!(send().unwrap().sequence, 1);
    let file = start.directory.join(&first.slot).join("app.exe");
    assert_eq!(fs::read(&file).unwrap(), b"binary");
    assert!(snapshot(&f.db, "b", &base, &target)
        .unwrap()
        .current
        .is_none());
    let second = publish(1);
    assert!(run("stale", &second.release_id, &start.token, false, true).is_err());
    let token = read().token;
    let lock = fs::OpenOptions::new()
        .write(true)
        .open(start.directory.join("deployment.lock"))
        .unwrap();
    lock.try_lock().unwrap();
    assert!(run("locked", &second.release_id, &token, false, true).is_err());
    drop(lock);
    assert_eq!(
        run("next", &second.release_id, &token, false, true)
            .unwrap()
            .sequence,
        2
    );
    let previous = fs::read(&pointer).unwrap();
    let token = read().token;
    let rollback = || run("back", &second.release_id, &token, true, true);
    fs::write(&file, b"broken").unwrap();
    assert!(rollback().is_err());
    assert_eq!(fs::read(&pointer).unwrap(), previous);
    fs::write(&file, b"binary").unwrap();
    assert_eq!(
        rollback().unwrap().active.unwrap().release_id,
        first.release_id
    );
    assert_eq!(rollback().unwrap().sequence, 3);
    assert!(run("clear", &first.release_id, &read().token, true, true)
        .unwrap()
        .active
        .is_none());
    fs::write(&pointer, previous).unwrap();
    assert!(snapshot(&f.db, "a", &base, &target).is_err());
    f.sql("UPDATE workspace_projects SET status='archived' WHERE id='a'");
    assert!(send().is_err());
}
