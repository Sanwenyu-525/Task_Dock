use super::*;
use serde_json::{json, Value};
use task_dock_lib::commands::{planning, tasks};
use task_dock_lib::development_lifecycle::feature_task_create::{create, CreatedFeatureTask};
use task_dock_lib::error::AppResult;

fn request() -> Value {
    json!({
        "workspaceProjectId":"a", "planningProjectId":"old", "featureId":"fold",
        "expectedFeatureRevision":1, "operationId":"create-export-test",
        "title":"测试导出", "description":"验证空文件导出", "priority":2, "relation":"tests"
    })
}

fn submit(db: &Db, input: &Value) -> AppResult<CreatedFeatureTask> {
    create(db, &serde_json::from_value(input.clone()).unwrap())
}

fn counts(db: &Db) -> [i64; 5] {
    db.with_read(|conn| {
        Ok(conn.query_row(
            "SELECT (SELECT count(*) FROM tasks),
                    (SELECT count(*) FROM workspace_task_links),
                    (SELECT count(*) FROM planning_feature_task_links),
                    (SELECT count(*) FROM development_lifecycle_operations),
                    (SELECT count(*) FROM project_events WHERE project_id='a' AND kind='feature_task_link')",
            [],
            |row| Ok([row.get(0)?, row.get(1)?, row.get(2)?, row.get(3)?, row.get(4)?]),
        )?)
    })
    .unwrap()
}

#[test]
fn creates_one_real_task_in_the_selected_non_active_plan_without_modifying_the_feature() {
    let db = setup();
    let before = get_object(&db, &object("feature", "fold")).unwrap().item;
    let expected = counts(&db).map(|n| n + 1);
    let created = submit(&db, &request()).unwrap();
    assert!(!created.replayed);
    assert_eq!(counts(&db), expected);
    let task = tasks::get_task(&db, &created.task_id).unwrap();
    assert_eq!(task.title, "测试导出");
    assert_eq!(task.description, "验证空文件导出");
    assert_eq!(task.priority, 2);
    assert_eq!(task.status, "pending");
    let links = planning::list_feature_task_links_impl(&db, "a", "fold").unwrap();
    assert_eq!(links.len(), 1);
    assert_eq!(links[0].id, created.link_id);
    assert_eq!(links[0].task_id, task.id);
    assert_eq!(links[0].relation, "tests");
    let detail = get_object(&db, &object("task", &task.id)).unwrap();
    assert!(detail
        .relations
        .iter()
        .any(|r| r.r#ref.id == "fold" && r.relation == "tests"));
    let after = get_object(&db, &object("feature", "fold")).unwrap();
    assert_eq!(before.title, after.item.title);
    assert_eq!(before.native_revision, after.item.native_revision);
    assert_eq!(before.native_status.value, after.item.native_status.value);
    assert!(after
        .relations
        .iter()
        .any(|r| r.r#ref.id == task.id && r.relation == "tests"));

    let mut another = request();
    another["operationId"] = json!("second-export-test");
    let second = submit(&db, &another).unwrap();
    assert!(!second.replayed);
    assert_ne!(second.task_id, task.id);
    assert_ne!(second.link_id, created.link_id);
    assert_eq!(
        tasks::get_task(&db, &second.task_id).unwrap().title,
        task.title
    );
    assert_eq!(counts(&db), expected.map(|n| n + 1));
}

#[test]
fn replay_does_not_duplicate_or_restore_removed_links_and_rejects_changed_input() {
    let db = setup();
    let input = request();
    let first = submit(&db, &input).unwrap();
    let written = counts(&db);
    db.with_transaction(|conn| {
        Ok(conn.execute_batch("UPDATE planning_features SET revision=revision+1 WHERE id='fold'")?)
    })
    .unwrap();
    let retry = submit(&db, &input).unwrap();
    assert!(retry.replayed);
    assert_eq!(retry.task_id, first.task_id);
    assert_eq!(retry.link_id, first.link_id);
    let mut changed = input.clone();
    changed["description"] = json!("改成另一个场景");
    assert!(matches!(submit(&db, &changed), Err(AppError::Conflict(_))));
    assert_eq!(counts(&db), written);

    planning::remove_feature_task_link_impl(&db, "a", "fold", &first.task_id, "tests").unwrap();
    let removed = counts(&db);
    assert!(matches!(submit(&db, &input), Err(AppError::Conflict(_))));
    assert_eq!(counts(&db), removed);
    assert!(planning::list_feature_task_links_impl(&db, "a", "fold")
        .unwrap()
        .is_empty());
    assert!(tasks::get_task(&db, &first.task_id).is_ok());
    let replacement =
        planning::add_feature_task_link_impl(&db, "a", "fold", &first.task_id, "tests", "human")
            .unwrap();
    assert_ne!(replacement.id, first.link_id);
    let reconnected = counts(&db);
    assert!(matches!(submit(&db, &input), Err(AppError::Conflict(_))));
    assert_eq!(counts(&db), reconnected);
}

#[test]
fn invalid_scope_revision_and_archived_sources_leave_no_partial_writes() {
    let db = setup();
    let before = counts(&db);
    for (key, value) in [
        ("workspaceProjectId", json!("b")),
        ("planningProjectId", json!("current")),
        ("featureId", json!("f1")),
        ("expectedFeatureRevision", json!(2)),
        ("operationId", json!(" ")),
        ("title", json!("  ")),
        ("priority", json!(4)),
        ("relation", json!("unknown")),
    ] {
        let mut input = request();
        input[key] = value;
        assert!(submit(&db, &input).is_err(), "{key}");
        assert_eq!(counts(&db), before, "{key}");
    }
    let mut archived = request();
    archived["planningProjectId"] = json!("arch");
    archived["featureId"] = json!("farch");
    assert!(submit(&db, &archived).is_err());
    db.with_transaction(|conn| {
        Ok(conn.execute_batch("UPDATE workspace_projects SET status='archived' WHERE id='a'")?)
    })
    .unwrap();
    assert!(submit(&db, &request()).is_err());
    assert_eq!(counts(&db), before);
}

#[test]
fn late_write_failure_rolls_back_the_task_both_links_and_operation_id() {
    let db = setup();
    let before = counts(&db);
    db.with_transaction(|conn| {
        Ok(conn.execute_batch(
            "CREATE TRIGGER prevent_receipt BEFORE INSERT ON development_lifecycle_operations
             BEGIN SELECT RAISE(ABORT, 'receipt unavailable'); END;",
        )?)
    })
    .unwrap();
    assert!(submit(&db, &request()).is_err());
    assert_eq!(counts(&db), before);
    db.with_transaction(|conn| Ok(conn.execute_batch("DROP TRIGGER prevent_receipt")?))
        .unwrap();
    assert!(!submit(&db, &request()).unwrap().replayed);
    assert_eq!(counts(&db), before.map(|n| n + 1));
}
