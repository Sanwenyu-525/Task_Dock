use super::*;
use serde_json::{json, Value};
use task_dock_lib::collab::{actor::Actor, model::VisualPatch, service::Core};
use task_dock_lib::development_lifecycle::feature_design as designs;
use task_dock_lib::error::AppResult;

fn execute(db: &Db, sql: &str) {
    db.with_transaction(|conn| Ok(conn.execute_batch(sql)?))
        .unwrap();
}

fn write(db: &Db, request: &Value) -> AppResult<Value> {
    let input = serde_json::from_value(request.clone()).unwrap();
    designs::write(db, &input).map(|result| serde_json::to_value(result).unwrap())
}

fn source() -> Value {
    json!({"workspaceProjectId":"a","planningProjectId":"old","featureId":"fold"})
}

fn create(kind: &str, operation_id: &str) -> Value {
    let mut request = source();
    request["expectedFeatureRevision"] = json!(1);
    request["operationId"] = json!(operation_id);
    request["action"] = json!({"kind":"create","documentKind":kind,"title":"导出设计","description":"核对导出路径"});
    request
}

fn link(doc: &str, plan: &str, operation_id: &str) -> Value {
    let mut request = create("prototype", operation_id);
    request["action"] = json!({"kind":"link","documentId":doc,"documentPlanningProjectId":plan,"expectedDocumentRevision":1});
    request
}

fn page(db: &Db, mode: &str, query: &str, page: i64, size: i64) -> Value {
    let mut request = source();
    request["mode"] = json!(mode);
    request["query"] = json!(query);
    request["page"] = json!(page);
    request["pageSize"] = json!(size);
    list(db, request)
}

fn exact(db: &Db, mode: &str, document_id: &str) -> Value {
    let mut request = source();
    request["mode"] = json!(mode);
    request["documentId"] = json!(document_id);
    request["pageSize"] = json!(1);
    list(db, request)
}

fn list(db: &Db, request: Value) -> Value {
    let input = serde_json::from_value(request).unwrap();
    serde_json::to_value(designs::list(db, &input).unwrap()).unwrap()
}

fn row_counts(db: &Db) -> [i64; 5] {
    [
        "collab_visual_docs",
        "collab_visual_versions",
        "collab_visual_links",
        "collab_audit",
        "development_lifecycle_operations",
    ]
    .map(|table| {
        db.with_read(|conn| {
            Ok(
                conn.query_row(&format!("SELECT count(*) FROM {table}"), [], |row| {
                    row.get(0)
                })?,
            )
        })
        .unwrap()
    })
}

fn existing(db: &Db, root: &str, plan: &str, title: &str) -> String {
    let input = serde_json::from_value(
        json!({"title":title,"kind":"flowchart","sourceFormat":"mermaid",
        "sourceContent":"graph LR\nA[确认] --> B[完成]"}),
    )
    .unwrap();
    db.with_transaction(|conn| {
        Core::new(conn).create_visual_in_workspace(&Actor::ui(), root, Some(plan), &input)
    })
    .unwrap()
    .id
}

#[test]
fn confirmed_canvases_keep_the_source_feature_and_reopen_the_edited_version() {
    let db = setup();
    execute(
        &db,
        "INSERT INTO collab_issue_feature_links VALUES
        ('design-requirement','a','i1','fold','implemented_by','human','2026-12-09')",
    );
    let before = get_object(&db, &object("feature", "fold")).unwrap();
    for kind in ["prototype", "flowchart", "architecture", "dataflow"] {
        let result = write(&db, &create(kind, kind)).unwrap();
        let doc = &result["document"];
        let doc_id = doc["id"].as_str().unwrap();
        assert_eq!(result["featureId"], "fold");
        assert_eq!(result["planningProjectId"], "old");
        assert_eq!(result["workspaceProjectId"], "a");
        assert_eq!(result["relation"], "illustrates");
        assert_eq!(doc["planningProjectId"], "old");
        assert_eq!(doc["kind"], kind);
        assert_eq!(doc["linkId"], result["linkId"]);
        let persisted = db
            .with_read(|conn| {
                let core = Core::new(conn);
                let links = core.visual_links(&Actor::ui(), doc_id)?;
                assert_eq!(links.len(), 1);
                assert_eq!(links[0].target_id, "fold");
                assert_eq!(links[0].target_kind, "planning_feature");
                assert_eq!(links[0].id, result["linkId"].as_str().unwrap());
                core.get_visual_in_workspace(&Actor::ui(), "a", doc_id)
            })
            .unwrap();
        assert_eq!(persisted.project_id, "old");
        assert_eq!(persisted.description, "核对导出路径");
        let edited_title = format!("已编辑的{kind}设计");
        let mut content: Value = serde_json::from_str(&persisted.source_content).unwrap();
        let marker = if kind == "prototype" {
            "/pages/0/name"
        } else {
            "/nodes/0/label"
        };
        *content
            .pointer_mut(marker)
            .expect("固定模板应提供可编辑的页面或节点") = json!("保存后的导出步骤");
        let edit = VisualPatch {
            title: Some(edited_title.clone()),
            source_content: Some(content.to_string()),
            ..Default::default()
        };
        let updated = db
            .with_transaction(|conn| {
                Core::new(conn).update_visual(
                    &Actor::ui(),
                    doc_id,
                    persisted.revision,
                    &edit,
                    "复核并保存设计",
                )
            })
            .unwrap();
        let reopened = page(&db, "linked", &edited_title, 1, 10);
        assert_eq!(reopened["items"][0]["id"], doc_id);
        assert_eq!(reopened["items"][0]["title"], edited_title);
        assert_eq!(reopened["items"][0]["revision"], updated.revision);
        assert_eq!(reopened["items"][0]["version"], updated.version);
        let saved = db
            .with_read(|conn| Core::new(conn).get_visual_in_workspace(&Actor::ui(), "a", doc_id))
            .unwrap();
        let saved_content: Value = serde_json::from_str(&saved.source_content).unwrap();
        assert_eq!(
            saved_content.pointer(marker),
            Some(&json!("保存后的导出步骤"))
        );
        assert_eq!(saved.version, 2);
    }
    let after = get_object(&db, &object("feature", "fold")).unwrap();
    assert_eq!(before.item.native_revision, after.item.native_revision);
    assert_eq!(
        before.item.native_status.value,
        after.item.native_status.value
    );
    assert_eq!(before.item.title, after.item.title);
    assert!(after
        .relations
        .iter()
        .any(|r| r.relation == "reverse:implemented_by" && r.r#ref.id == "i1"));
    assert_eq!(page(&db, "linked", "", 1, 10)["total"], 4);
}

#[test]
fn paged_candidates_disambiguate_two_plans_and_only_link_the_selected_existing_document() {
    let db = setup();
    let current = existing(&db, "a", "current", "同名草图");
    let old = existing(&db, "a", "old", "同名草图");
    let foreign = existing(&db, "b", "foreign", "同名草图");
    existing(&db, "a", "old", "其他草图");
    let first = page(&db, "candidates", "同名", 1, 1);
    let second = page(&db, "candidates", "同名", 2, 1);
    assert_eq!(first["total"], 2);
    assert_eq!(second["total"], 2);
    let seen = [first["items"][0].clone(), second["items"][0].clone()];
    for (id, plan, name) in [(&current, "current", "当前计划"), (&old, "old", "旧计划")] {
        let row = seen.iter().find(|row| row["id"] == id.as_str()).unwrap();
        assert_eq!(row["planningProjectId"], plan);
        assert_eq!(row["planningProjectName"], name);
        assert_eq!(row["linkId"], Value::Null);
    }
    let before = row_counts(&db);
    let request = link(&current, "current", "reuse");
    let first = write(&db, &request).unwrap();
    let after = row_counts(&db);
    assert_eq!(after[0..2], before[0..2]);
    assert_eq!(after[2], before[2] + 1);
    assert_eq!(first["document"]["id"], current);
    assert_eq!(first["planningProjectId"], "old");
    assert_eq!(first["document"]["planningProjectId"], "current");
    let replay = write(&db, &request).unwrap();
    assert_eq!(replay["replayed"], true);
    assert_eq!(replay["linkId"], first["linkId"]);
    assert_eq!(row_counts(&db), after);
    let duplicate = write(&db, &link(&current, "current", "reuse-again")).unwrap();
    assert_eq!(duplicate["linkId"], first["linkId"]);
    assert_eq!(row_counts(&db)[..4], after[..4]);
    assert_eq!(page(&db, "linked", "", 1, 10)["total"], 1);
    assert_eq!(
        exact(&db, "linked", &current)["items"][0]["linkId"],
        first["linkId"]
    );
    assert_eq!(exact(&db, "linked", &old)["total"], 0);
    assert_eq!(
        list(
            &db,
            json!({"workspaceProjectId":"a","planningProjectId":"current",
        "featureId":"f1","mode":"linked","documentId":current,"pageSize":1})
        )["total"],
        0
    );
    assert_eq!(exact(&db, "candidates", &foreign)["total"], 0);
    assert_eq!(exact(&db, "linked", "missing")["total"], 0);
    assert!(write(&db, &link(&foreign, "foreign", "forged-foreign")).is_err());
}

#[test]
fn replay_is_payload_bound_and_does_not_resurrect_a_removed_relation() {
    let db = setup();
    let request = create("architecture", "create-once");
    let first = write(&db, &request).unwrap();
    let after = row_counts(&db);
    execute(
        &db,
        "UPDATE planning_features SET revision=revision+1 WHERE id='fold'",
    );
    let replay = write(&db, &request).unwrap();
    assert_eq!(replay["replayed"], true);
    assert_eq!(replay["linkId"], first["linkId"]);
    assert_eq!(replay["document"]["id"], first["document"]["id"]);
    let mut changed = request.clone();
    changed["action"]["title"] = json!("不同内容");
    assert!(matches!(write(&db, &changed), Err(AppError::Conflict(_))));
    assert_eq!(row_counts(&db), after);
    execute(
        &db,
        "DELETE FROM collab_visual_links WHERE target_id='fold'",
    );
    let removed = row_counts(&db);
    assert!(write(&db, &request).is_err());
    assert_eq!(row_counts(&db), removed);
    assert_eq!(
        exact(&db, "linked", first["document"]["id"].as_str().unwrap())["total"],
        0
    );
}

#[test]
fn concurrent_confirmations_share_one_document_link_and_receipt() {
    let db = setup();
    let request = create("prototype", "one-concurrent-create");
    let barrier = std::sync::Barrier::new(2);
    let results = std::thread::scope(|scope| {
        let confirm = || {
            barrier.wait();
            write(&db, &request).unwrap()
        };
        let worker = scope.spawn(confirm);
        [confirm(), worker.join().unwrap()]
    });
    assert_eq!(results[0]["document"]["id"], results[1]["document"]["id"]);
    assert_eq!(results[0]["linkId"], results[1]["linkId"]);
    assert_ne!(results[0]["replayed"], results[1]["replayed"]);
    let counts = row_counts(&db);
    assert_eq!(counts[..3], [1, 1, 1]);
    assert_eq!(counts[4], 1);
}

#[test]
fn failure_after_document_or_relation_creation_rolls_back_audit_version_and_receipt_then_retries() {
    for failing_table in ["collab_visual_links", "development_lifecycle_operations"] {
        let db = setup();
        let request = create("flowchart", "retry-once");
        execute(
            &db,
            &format!(
                "CREATE TEMP TRIGGER reject_design BEFORE INSERT ON {failing_table}
            BEGIN SELECT RAISE(ABORT,'injected design failure'); END;"
            ),
        );
        let before = row_counts(&db);
        let error = write(&db, &request).unwrap_err();
        assert!(error.to_string().contains("injected design failure"));
        assert_eq!(row_counts(&db), before, "{failing_table}");
        execute(&db, "DROP TRIGGER reject_design");
        let saved = write(&db, &request).unwrap();
        assert_eq!(saved["replayed"], false);
        let after = row_counts(&db);
        assert_eq!(after[..3], [before[0] + 1, before[1] + 1, before[2] + 1]);
        assert_eq!(after[4], before[4] + 1);
    }
}

#[test]
fn wrong_scope_stale_revisions_and_archived_endpoints_reject_writes_without_side_effects() {
    let db = setup();
    let foreign = existing(&db, "b", "foreign", "旁项目设计");
    let valid = existing(&db, "a", "current", "唯一候选");
    let request = link(&valid, "current", "scope-test");
    let before = row_counts(&db);
    for (key, value) in [
        ("workspaceProjectId", json!("b")),
        ("planningProjectId", json!("current")),
        ("featureId", json!("f1")),
        ("expectedFeatureRevision", json!(2)),
    ] {
        let mut invalid = request.clone();
        invalid[key] = value;
        assert!(write(&db, &invalid).is_err(), "{key}");
    }
    for (key, value) in [
        ("documentId", json!(foreign)),
        ("documentPlanningProjectId", json!("old")),
        ("expectedDocumentRevision", json!(2)),
    ] {
        let mut invalid = request.clone();
        invalid["action"][key] = value;
        assert!(write(&db, &invalid).is_err(), "{key}");
    }
    for (change, revert) in [
        (
            "UPDATE collab_visual_docs SET status='archived' WHERE project_id='current'",
            "UPDATE collab_visual_docs SET status='draft' WHERE project_id='current'",
        ),
        (
            "UPDATE planning_projects SET archived=1 WHERE id='current'",
            "UPDATE planning_projects SET archived=0 WHERE id='current'",
        ),
        (
            "UPDATE planning_projects SET archived=1 WHERE id='old'",
            "UPDATE planning_projects SET archived=0 WHERE id='old'",
        ),
        (
            "UPDATE workspace_projects SET status='archived' WHERE id='a'",
            "UPDATE workspace_projects SET status='active' WHERE id='a'",
        ),
    ] {
        execute(&db, change);
        assert!(write(&db, &request).is_err(), "{change}");
        execute(&db, revert);
    }
    assert_eq!(row_counts(&db), before);
    write(&db, &request).unwrap();
    execute(
        &db,
        "UPDATE planning_projects SET archived=1 WHERE id='current'",
    );
    let historical = page(&db, "linked", "", 1, 5);
    assert_eq!(historical["items"][0]["id"], valid);
    assert_eq!(historical["items"][0]["readOnly"], true);
}

fn review_page(db: &Db, scope: &Value) -> Value {
    let scope = serde_json::from_value(scope.clone()).unwrap();
    json!(designs::review::read(db, &scope).unwrap())
}
fn decide(db: &Db, input: Value) -> AppResult<Value> {
    let input = serde_json::from_value(input).unwrap();
    Ok(json!(designs::review::write(db, &input)?))
}
fn decision(db: &Db, scope: &Value, action: &str, solution: &str, note: &str) -> Value {
    let p = review_page(db, scope);
    json!({"scope":scope,"scopeVersion":p["scopeVersion"],"expectedSequence":p["sequence"],
        "operationId":uuid::Uuid::new_v4().to_string(),"action":action,"solution":solution,"note":note})
}

#[test]
fn design_review_blocks_development_until_revised_and_approved_and_expires_on_change() {
    use task_dock_lib::commands::planning::update_feature_impl;
    let db = setup();
    let scope = source();
    let patch = |body: Value| {
        update_feature_impl(&db, "fold".into(), serde_json::from_value(body).unwrap())
    };
    assert_eq!(review_page(&db, &scope)["state"], "optional");
    let created = write(&db, &create("architecture", "new-design")).unwrap();
    assert_eq!(review_page(&db, &scope)["state"], "unsubmitted");
    assert!(patch(json!({"status":"in_progress"})).is_err());
    assert!(decide(&db, decision(&db, &scope, "approve", "", "")).is_err());
    let submit = decision(&db, &scope, "submit", "方案一", "");
    let pending = decide(&db, submit.clone()).unwrap();
    assert_eq!(pending["state"], "pending");
    assert_eq!(
        pending["documents"][0]["documentId"],
        created["document"]["id"]
    );
    assert_eq!(decide(&db, submit.clone()).unwrap(), pending);
    let stale = decision(&db, &scope, "approve", "", "");
    assert!(decide(&db, decision(&db, &scope, "reject", "", "  ")).is_err());
    decide(&db, decision(&db, &scope, "reject", "", "需要失败恢复")).unwrap();
    assert!(matches!(decide(&db, stale), Err(AppError::Conflict(_))));
    assert!(patch(json!({"status":"review"})).is_err());
    assert!(decide(&db, decision(&db, &scope, "submit", "方案一", "")).is_err());
    decide(
        &db,
        decision(&db, &scope, "submit", "方案二，增加失败恢复", ""),
    )
    .unwrap();
    decide(&db, decision(&db, &scope, "approve", "", "已逐项核对")).unwrap();
    assert_eq!(decide(&db, submit).unwrap(), pending);
    let final_page = review_page(&db, &scope);
    assert_eq!(final_page["state"], "approved");
    assert_eq!(final_page["history"].as_array().unwrap().len(), 4);
    assert_eq!(final_page["history"][2]["note"], "需要失败恢复");
    assert!(patch(json!({"status":"in_progress","description":"同时变更"})).is_err());
    patch(json!({"status":"in_progress"})).unwrap();
    assert_eq!(review_page(&db, &scope)["state"], "approved");
    execute(
        &db,
        "UPDATE collab_visual_docs SET version=version+1,revision=revision+1",
    );
    assert_eq!(review_page(&db, &scope)["state"], "stale");
    assert!(patch(json!({"status":"review"})).is_err());
    decide(
        &db,
        decision(&db, &scope, "submit", "方案二，增加失败恢复", ""),
    )
    .unwrap();
    execute(
        &db,
        "DELETE FROM collab_visual_links WHERE target_id='fold'",
    );
    assert_eq!(review_page(&db, &scope)["state"], "stale");
    assert!(patch(json!({"status":"review"})).is_err());
}

#[test]
fn technical_review_is_atomic_scoped_and_required_for_acceptance_and_release() {
    use crate::delivery;
    let db = setup();
    delivery::seed(&db);
    let scope = json!({"workspaceProjectId":"a","planningProjectId":"current","featureId":"f1"});
    let input = decision(&db, &scope, "submit", "导出接口和异常恢复", "");
    execute(&db,"CREATE TEMP TRIGGER fail_design BEFORE INSERT ON project_events WHEN NEW.kind='feature_design_review'
        BEGIN SELECT RAISE(ABORT,'fail'); END;");
    assert!(decide(&db, input.clone()).is_err());
    assert_eq!(review_page(&db, &scope)["sequence"], 0);
    execute(&db, "DROP TRIGGER fail_design");
    decide(&db, input.clone()).unwrap();
    let mut other = input.clone();
    other["scope"]["workspaceProjectId"] = json!("b");
    assert!(decide(&db, other).is_err());
    assert!(delivery::accept(&db, delivery::review(&db)).is_err());
    let draft = delivery::write(&db, "a", delivery::draft()).unwrap();
    assert!(delivery::write(&db, "a", delivery::publish(&draft, 1)).is_err());
    decide(&db, decision(&db, &scope, "approve", "", "已确认")).unwrap();
    delivery::accept(&db, delivery::review(&db)).unwrap();
    let q = || task_dock_lib::development_lifecycle::quality::read(&db, "a", "f1").unwrap();
    assert!(q().history[0].current);
    decide(&db, decision(&db, &scope, "submit", "修订技术方案", "")).unwrap();
    assert!(!q().history[0].current);
    let approve = decision(&db, &scope, "approve", "", "");
    execute(
        &db,
        "UPDATE planning_features SET description='新需求' WHERE id='f1'",
    );
    assert!(decide(&db, approve).is_err());
    assert_eq!(review_page(&db, &scope)["state"], "stale");
    execute(
        &db,
        "UPDATE planning_projects SET archived=1 WHERE id='current'",
    );
    assert_eq!(review_page(&db, &scope)["readOnly"], true);
    assert!(matches!(decide(&db, input), Err(AppError::Forbidden(_))));
}
