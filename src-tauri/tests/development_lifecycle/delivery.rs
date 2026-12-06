use super::*;
use serde_json::{json, Value};
use task_dock_lib::development_lifecycle::{feature_task, quality_queue};
use task_dock_lib::development_lifecycle::{quality, releases, roadmap};
use task_dock_lib::error::AppResult;

#[test]
fn feature_task_link_replay_does_not_remove_a_newer_relationship() {
    let db = setup();
    let mut action = feature_task::FeatureTaskRequest {
        workspace_project_id: "a".into(),
        feature_id: "f1".into(),
        task_id: "t2".into(),
        relation: "tests".into(),
        expected_feature_revision: 1,
        expected_task_revision: "2026-12-05".into(),
        operation_id: "add-first".into(),
        remove_link_id: None,
    };
    let first = feature_task::write(&db, &action).unwrap();
    assert_eq!(feature_task::write(&db, &action).unwrap(), first);
    action.remove_link_id = Some(first.clone());
    action.operation_id = "remove-first".into();
    assert_eq!(feature_task::write(&db, &action).unwrap(), first);
    action.remove_link_id = None;
    action.operation_id = "add-second".into();
    let second = feature_task::write(&db, &action).unwrap();
    assert_ne!(first, second);
    action.remove_link_id = Some(first);
    action.operation_id = "obsolete-remove".into();
    assert!(matches!(
        feature_task::write(&db, &action),
        Err(AppError::Conflict(_))
    ));
    action.remove_link_id = Some(second.clone());
    action.workspace_project_id = "b".into();
    assert!(feature_task::write(&db, &action).is_err());
    action.workspace_project_id = "a".into();
    assert_eq!(feature_task::write(&db, &action).unwrap(), second);
}

#[test]
fn quality_queue_filters_and_a_partial_evidence_source_preserve_scoped_results() {
    let db = setup();
    seed(&db);
    db.with_transaction(|conn| {
        conn.execute(
            "UPDATE planning_features SET status='review',priority='P0' WHERE id='f1'",
            [],
        )?;
        conn.execute(
            "ALTER TABLE dev_handoff_packs RENAME TO unavailable_handoffs",
            [],
        )?;
        Ok(())
    })
    .unwrap();
    let mut filter = LifecycleRequest {
        query: Some("预览".into()),
        status_filter: Some("feature:review".into()),
        priority_filter: Some("feature:P0".into()),
        ..request()
    };
    let page = quality_queue::read(&db, &filter).unwrap();
    assert_eq!(page.total, 1);
    assert_eq!(page.features[0].r#ref.id, "f1");
    filter.status_filter = Some("issue:review".into());
    assert_eq!(quality_queue::read(&db, &filter).unwrap().total, 0);
    let q = quality::read(&db, "a", "f1").unwrap();
    assert_eq!(q.unavailable_sources, vec!["任务交接"]);
    assert!(q
        .evidence
        .iter()
        .any(|e| e.id == "manual-record" && e.available));
    accept(&db, review(&db)).unwrap();
    let saved = quality::read(&db, "a", "f1").unwrap();
    assert_eq!(
        saved.history[0].results[0].evidence_title.as_deref(),
        Some("人工核对两条预览标准")
    );
}

pub(super) fn seed(db: &Db) {
    db.with_transaction(|c|{
        c.execute_batch("UPDATE planning_features SET acceptance_criteria='打开预览\n显示下一页',target_date='2026-12-17' WHERE id='f1';
          UPDATE planning_milestones SET start_date='2026-12-10',target_date='2026-12-18' WHERE id='phase';
          INSERT INTO collab_issue_feature_links VALUES('if','a','i1','f1','implemented_by','local-user','2026-12-05');
          INSERT INTO collab_issue_task_links VALUES('it','a','b1','t1','fixed_by','local-user','2026-12-05');
          INSERT INTO development_lifecycle_import_items VALUES('im','a','i1','清单',1,'预览','import','local-user','2026-12-05');
          INSERT INTO dev_acceptance_records(id,subject_kind,subject_id,verdict,summary,created_at)
            VALUES('manual-record','task','t1','pass','人工核对两条预览标准','2026-12-05');
          INSERT INTO project_deliverables(id,project_id,title,status,evidence,created_at,updated_at)
            VALUES('artifact','a','预览构建产物','accepted','build-001/report','2026-12-05','2026-12-05');")?;
        Ok(())
    }).unwrap();
}
pub(super) fn review(db: &Db) -> Value {
    let q = quality::read(db, "a", "f1").unwrap();
    let results = ["打开预览", "显示下一页"].map(|criterion| {
        json!({"criterion": criterion, "verdict": "pass", "evidenceKind": "acceptance",
               "evidenceId": "manual-record", "note": ""})
    });
    json!({"operationId":"review-op","expectedRevision":q.revision,"criteriaVersion":q.criteria_version,"scopeVersion":q.scope_version,"codeSnapshot":"snapshot/unit-1",
      "results": results})
}
pub(super) fn accept(db: &Db, v: Value) -> AppResult<String> {
    quality::accept(db, "a", "f1", &serde_json::from_value(v).unwrap())
}
pub(super) fn write(db: &Db, root: &str, v: Value) -> AppResult<String> {
    releases::write(db, root, &serde_json::from_value(v).unwrap())
}
pub(super) fn draft() -> Value {
    json!({"kind":"create","operationId":"version-op","version":"1.0","targetDate":"2026-12-17","notes":"改进预览","knownIssues":"旧文档需回归",
   "items":[{"kind":"feature","id":"f1"},{"kind":"bug","id":"b1"},{"kind":"deliverable","id":"artifact"}]})
}
pub(super) fn publish(id: &str, revision: i64) -> Value {
    json!({"kind":"publish","operationId":"publish-op","releaseId":id,"expectedRevision":revision,
   "target":"隔离测试环境","method":"手工登记","evidence":"build-001 签收记录"})
}

#[test]
fn old_release_remains_reachable_by_scoped_id_and_stable_cursor() {
    let db = setup();
    db.with_transaction(|c| {
        c.execute_batch("WITH RECURSIVE n(v) AS (SELECT 1 UNION ALL SELECT v+1 FROM n WHERE v<22)
            INSERT INTO development_releases(id,workspace_project_id,version,notes,known_issues,items_json,actor,created_at)
            SELECT 'a-r'||v,'a','version-'||v,'','','[]','human','same time' FROM n")?;
        Ok(())
    }).unwrap();
    let first = releases::read(&db, "a").unwrap();
    assert_eq!(first.releases.len(), 20);
    let next = first.next_before_id.unwrap();
    db.with_transaction(|c| {
        c.execute("INSERT INTO development_releases(id,workspace_project_id,version,notes,known_issues,items_json,actor,created_at)
            VALUES ('new','a','new','','','[]','human','same time')", [])?;
        Ok(())
    }).unwrap();
    let second = releases::read_page(&db, "a", None, Some(&next)).unwrap();
    assert_eq!(second.releases.len(), 2);
    assert!(second.next_before_id.is_none());
    let oldest = releases::read_page(&db, "a", Some("a-r1"), None).unwrap();
    assert_eq!(oldest.releases[0].version, "version-1");
    assert!(releases::read_page(&db, "b", Some("a-r1"), None)
        .unwrap()
        .releases
        .is_empty());
}
pub(super) fn feedback(id: &str, revision: i64) -> Value {
    json!({"kind":"feedback","operationId":"feedback-op","releaseId":id,"expectedRevision":revision,
   "planningProjectId":"current","problem":"预览字号过小","cause":"默认字号不足","action":"增加可读性检查","issueKind":"improvement"})
}

#[test]
fn roadmap_exposes_real_dates_and_phase_dependencies() {
    let db = setup();
    seed(&db);
    db.with_transaction(|c|{c.execute_batch("INSERT INTO planning_milestones(id,project_id,name,kind,created_at,updated_at) VALUES('previous','current','设计','phase','a','a');
       INSERT INTO plan_dependencies VALUES('d','a','phase','previous','2026-12-05');")?;Ok(())}).unwrap();
    let result = roadmap::read(&db, &request()).unwrap();
    let phase = result.rows.iter().find(|r| r.id == "phase").unwrap();
    assert_eq!(phase.start_at.as_deref(), Some("2026-12-10"));
    assert_eq!(phase.depends_on[0].id, "previous");
    assert!(result.rows.iter().any(|r| r.id == "f1"
        && r.start_at.is_none()
        && r.due_at.as_deref() == Some("2026-12-17")));
    assert!(result
        .rows
        .iter()
        .any(|r| r.id == "t1" && r.start_at.is_none() && r.due_at.is_none()));
    let page = roadmap::read(
        &db,
        &LifecycleRequest {
            limit: Some(1),
            ..request()
        },
    )
    .unwrap();
    assert!(page.truncated && page.total == result.total && page.rows.len() == 1);
}

#[test]
fn manual_review_keeps_history_rejects_stale_scope_and_foreign_evidence() {
    let db = setup();
    seed(&db);
    let input = review(&db);
    assert!(quality::read(&db, "b", "f1").is_err());
    let mut foreign = input.clone();
    foreign["results"][0]["evidenceId"] = json!("unrelated");
    assert!(accept(&db, foreign).is_err());
    let id = accept(&db, input.clone()).unwrap();
    assert_eq!(accept(&db, input.clone()).unwrap(), id);
    let mut other = input.clone();
    other["codeSnapshot"] = json!("new");
    assert!(matches!(accept(&db, other), Err(AppError::Conflict(_))));
    assert!(quality::read(&db, "a", "f1").unwrap().history[0].current);
    db.with_transaction(|c| {
        c.execute(
            "UPDATE collab_issues SET revision=revision+1 WHERE id='i1'",
            [],
        )?;
        Ok(())
    })
    .unwrap();
    let mut old = input;
    old["operationId"] = json!("retry-old");
    assert!(matches!(accept(&db, old), Err(AppError::Conflict(_))));
    let q = quality::read(&db, "a", "f1").unwrap();
    assert_eq!(q.history.len(), 1);
    assert!(!q.history[0].current);
    let mut after = review(&db);
    after["operationId"] = json!("second");
    accept(&db, after).unwrap();
    db.with_transaction(|c|{c.execute("INSERT INTO dws_workspace_probes(id,project_id,probed_at,head_sha,dirty_count) VALUES ('p','a','2026-12-06','newhead',0)",[])?;Ok(())}).unwrap();
    assert!(quality::read(&db, "a", "f1")
        .unwrap()
        .history
        .iter()
        .all(|h| !h.current));
}

#[test]
fn release_snapshot_feedback_withdrawal_scope_and_idempotency() {
    let db = setup();
    seed(&db);
    accept(&db, review(&db)).unwrap();
    let id = write(&db, "a", draft()).unwrap();
    assert_eq!(write(&db, "a", draft()).unwrap(), id);
    assert!(write(&db, "b", publish(&id, 1)).is_err());
    write(&db, "a", publish(&id, 1)).unwrap();
    let issue = write(&db, "a", feedback(&id, 2)).unwrap();
    assert_eq!(write(&db, "a", feedback(&id, 2)).unwrap(), issue);
    let mut withdraw = publish(&id, 3);
    withdraw["kind"] = json!("withdraw");
    withdraw["operationId"] = json!("withdraw");
    write(&db, "a", withdraw).unwrap();
    let releases = releases::read(&db, "a").unwrap();
    let rel = &releases.releases[0];
    assert_eq!(rel.status, "withdrawn");
    assert_eq!(rel.events.len(), 2);
    assert_eq!(rel.retros[0].issue_id.as_deref(), Some(issue.as_str()));
    assert!(rel.items[0]
        .trace
        .iter()
        .any(|r| r.kind == "requirement" && r.id == "i1"));
    assert!(rel.items[0]
        .trace
        .iter()
        .any(|r| r.kind == "review" && r.detail.contains("manual-record")));
    assert!(rel.items[1]
        .trace
        .iter()
        .any(|r| r.kind == "task" && r.id == "t1"));
    assert!(rel.items[2].detail.contains("build-001/report"));
    assert!(releases::read(&db, "b").unwrap().releases.is_empty());
    let detail = get_object(&db, &object("issue", &issue)).unwrap();
    assert_eq!(detail.item.native_status.value, "open");
    db.with_transaction(|c| {
        c.execute("DELETE FROM collab_issues WHERE id=?1", [issue])?;
        Ok(())
    })
    .unwrap();
    assert!(releases::read(&db, "a").unwrap().releases[0].retros[0]
        .issue_id
        .is_none());
}

#[test]
fn resampling_dirty_files_invalidates_coverage_and_a_clean_head_can_be_resampled() {
    let db = setup();
    seed(&db);
    let probe = |id: &str, dirty: i64| {
        db.with_transaction(|c| {
            c.execute(
                "INSERT INTO dws_workspace_probes(id,project_id,probed_at,head_sha,dirty_count)
                   VALUES (?1,'a',?1,'git-unit-sha',?2)",
                rusqlite::params![id, dirty],
            )?;
            Ok(())
        })
        .unwrap()
    };
    let check = |expected: bool| {
        let feature = quality::read(&db, "a", "f1").unwrap();
        assert_eq!(feature.history[0].current, expected);
        let queue = quality_queue::read(&db, &request()).unwrap();
        assert_eq!(
            queue
                .features
                .iter()
                .find(|f| f.r#ref.id == "f1")
                .unwrap()
                .quality_state,
            if expected { "current" } else { "stale" }
        );
    };
    probe("1", 1);
    accept(&db, review(&db)).unwrap();
    check(true);
    probe("2", 1);
    check(false);
    probe("3", 0);
    let mut input = review(&db);
    input["operationId"] = json!("historical-code");
    accept(&db, input.clone()).unwrap();
    check(false);
    input["operationId"] = json!("clean-commit");
    input["codeSnapshot"] = json!("git-unit-sha");
    accept(&db, input).unwrap();
    probe("4", 0);
    check(true);
}

#[test]
fn stale_manifest_requires_refresh_and_published_snapshot_survives_hard_delete() {
    let db = setup();
    seed(&db);
    let id = write(&db, "a", draft()).unwrap();
    db.with_transaction(|c| {
        c.execute(
            "UPDATE project_deliverables SET evidence='updated record' WHERE id='artifact'",
            [],
        )?;
        Ok(())
    })
    .unwrap();
    assert!(matches!(
        write(&db, "a", publish(&id, 1)),
        Err(AppError::Conflict(_))
    ));
    let mut edit = draft();
    edit["kind"] = json!("edit");
    edit["operationId"] = json!("edit");
    edit["releaseId"] = json!(id);
    edit["expectedRevision"] = json!(1);
    write(&db, "a", edit).unwrap();
    write(&db, "a", publish(&id, 2)).unwrap();
    db.with_transaction(|c| {
        c.execute("DELETE FROM collab_issues WHERE id='i1'", [])?;
        c.execute("DELETE FROM project_deliverables WHERE id='artifact'", [])?;
        Ok(())
    })
    .unwrap();
    let release = releases::read(&db, "a").unwrap().releases.remove(0);
    assert!(release.items[0].trace.iter().any(|r| r.id == "i1"));
    assert!(release.items[2].detail.contains("updated record"));
}
