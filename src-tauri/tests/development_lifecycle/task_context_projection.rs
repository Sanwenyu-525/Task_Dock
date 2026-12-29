use super::*;
use serde_json::json;
use task_dock_lib::development_lifecycle::item_write;

fn task_context_fixture() -> Db {
    let db = setup();
    db.with_transaction(|conn| {
        conn.execute_batch(
            "INSERT INTO planning_milestones(id,project_id,name,kind,created_at,updated_at)
                VALUES ('task-scope-historical-phase','arch','History','phase','2026-12-05','2026-12-05');
             INSERT INTO tasks(id,title,status,created_at,updated_at)
                VALUES ('task-scope-direct','Root task with historical project relationship','pending','2026-12-05','2026-12-05'),
                       ('task-scope-history-only','Only archived source','pending','2026-12-05','2026-12-05'),
                       ('task-scope-active','Writable current source','pending','2026-12-05','2026-12-05'),
                       ('task-scope-mixed','Root task with mixed context','pending','2026-12-05','2026-12-05');
             INSERT INTO workspace_task_links(project_id,task_id,created_at)
                VALUES ('a','task-scope-direct','2026-12-05'),('a','task-scope-mixed','2026-12-05');
             INSERT INTO task_plan_links(id,task_id,project_id,phase_id,created_at)
                VALUES ('task-scope-direct-link','task-scope-direct','a','task-scope-historical-phase','2026-12-05'),
                       ('task-scope-history-link','task-scope-history-only','a','task-scope-historical-phase','2026-12-05'),
                       ('task-scope-active-link','task-scope-active','a','phase','2026-12-05'),
                       ('task-scope-mixed-archive','task-scope-mixed','a','task-scope-historical-phase','2026-12-05'),
                       ('task-scope-mixed-active','task-scope-mixed','a','phase','2026-12-05');"
        )?;
        Ok(())
    }).unwrap();
    db
}

fn patch_task_context(db: &Db, item: &WorkItem, title: &str) -> Result<(), AppError> {
    item_write::write(
        db,
        &item.r#ref,
        item.native_revision.as_ref().unwrap(),
        serde_json::from_value(json!({"kind":"task","patch":{"title":title}})).unwrap(),
    )
}

#[test]
fn root_task_with_archived_membership_remains_writable_from_project_list_and_detail() {
    let db = task_context_fixture();
    let page = list_items(&db, &request()).unwrap();
    let row = page
        .items
        .iter()
        .find(|item| item.r#ref.id == "task-scope-direct")
        .unwrap();
    assert!(!row.archived);
    assert_eq!(row.r#ref.planning_project_id, None);
    assert!(has_action(row, "completed"));
    let detail = get_object(
        &db,
        &LifecycleObjectRequest {
            r#ref: row.r#ref.clone(),
        },
    )
    .unwrap();
    assert!(!detail.item.archived);
    assert_eq!(detail.item.r#ref.planning_project_id, None);
    assert!(has_action(&detail.item, "completed"));
    assert_eq!(detail.item.native_revision, row.native_revision);
    assert_eq!(
        serde_json::to_value(detail.fields).unwrap()["writableSource"],
        true
    );
    patch_task_context(&db, &detail.item, "Root title updated").unwrap();
    let reread = get_object(&db, &object("task", "task-scope-direct")).unwrap();
    assert_eq!(reread.item.title, "Root title updated");
    assert!(matches!(
        patch_task_context(&db, &detail.item, "Stale title"),
        Err(AppError::Conflict(_))
    ));
    assert_eq!(
        get_object(&db, &object("task", "task-scope-direct"))
            .unwrap()
            .item
            .title,
        "Root title updated"
    );
}

#[test]
fn task_detail_context_preserves_explicit_archive_and_weak_sources_while_active_writes_work() {
    let db = task_context_fixture();
    for id in ["task-scope-direct", "task-scope-mixed"] {
        let mut historical = object("task", id);
        historical.r#ref.planning_project_id = Some("arch".into());
        let detail = get_object(&db, &historical).unwrap();
        assert!(detail.item.archived);
        assert!(detail.item.actions.is_empty());
        assert_eq!(
            detail.item.r#ref.planning_project_id.as_deref(),
            Some("arch")
        );
        assert!(matches!(
            patch_task_context(&db, &detail.item, "Must not write"),
            Err(AppError::Forbidden(_))
        ));
    }
    for id in ["task-scope-history-only", "manual"] {
        let detail = get_object(&db, &object("task", id)).unwrap();
        assert!(detail.item.actions.is_empty());
        assert_eq!(
            serde_json::to_value(&detail.fields).unwrap()["writableSource"],
            false
        );
        assert!(matches!(
            patch_task_context(&db, &detail.item, "Must not write"),
            Err(AppError::Forbidden(_))
        ));
    }
    for id in ["task-scope-active", "task-scope-mixed"] {
        let mut active = object("task", id);
        active.r#ref.planning_project_id = Some("current".into());
        let detail = get_object(&db, &active).unwrap();
        assert!(!detail.item.archived);
        assert_eq!(
            detail.item.r#ref.planning_project_id.as_deref(),
            Some("current")
        );
        patch_task_context(&db, &detail.item, "Writable current source").unwrap();
    }
    assert!(get_object(&db, &object("task", "foreign-task")).is_err());
    let mut wrong = object("task", "task-scope-direct");
    wrong.r#ref.planning_project_id = Some("foreign".into());
    assert!(matches!(
        get_object(&db, &wrong),
        Err(AppError::Forbidden(_))
    ));
    db.with_transaction(|conn| {
        conn.execute(
            "UPDATE workspace_projects SET status='archived' WHERE id='a'",
            [],
        )?;
        Ok(())
    })
    .unwrap();
    let archived = get_object(&db, &object("task", "task-scope-direct")).unwrap();
    assert!(archived.item.archived);
    assert!(archived.item.actions.is_empty());
    assert!(matches!(
        patch_task_context(&db, &archived.item, "Must not write"),
        Err(AppError::Validation(_))
    ));
}
