use super::*;

fn plan(db: &Db, name: &str) -> PlanningProject {
    create_project_impl(db, proj_input(name)).unwrap()
}

fn feature_for(db: &Db, plan: &PlanningProject, title: &str) -> PlanningFeature {
    create_feature_impl(db, plan.id.clone(), feat_input(title)).unwrap()
}

fn ws(plan: &PlanningProject) -> &str {
    plan.workspace_project_id
        .as_deref()
        .expect("新计划必须有项目根")
}

fn insert_task(db: &Db, id: &str) {
    db.with_conn(|conn| {
        conn.execute(
            "INSERT INTO tasks (id, title, created_at, updated_at)
             VALUES (?1, ?2, '2026-12-03T00:00:00Z', '2026-12-03T00:00:00Z')",
            rusqlite::params![id, format!("任务{id}")],
        )
        .map(|_| ())
        .map_err(AppError::from)
    })
    .unwrap();
}

fn link_task(db: &Db, workspace_project_id: &str, task_id: &str) {
    db.with_conn(|conn| {
        conn.execute(
            "INSERT INTO workspace_task_links (project_id, task_id, created_at)
             VALUES (?1, ?2, '2026-12-03T00:00:00Z')",
            rusqlite::params![workspace_project_id, task_id],
        )
        .map(|_| ())
        .map_err(AppError::from)
    })
    .unwrap();
}

fn link_count(db: &Db) -> i64 {
    count(db, "SELECT COUNT(*) FROM planning_feature_task_links")
}

#[test]
fn add_is_idempotent_and_returns_task_summary() {
    let db = memdb();
    let project = plan(&db, "项目");
    let feature = feature_for(&db, &project, "功能");
    insert_task(&db, "t1");
    link_task(&db, ws(&project), "t1");

    let first = add_feature_task_link_impl(&db, ws(&project), &feature.id, "t1", "implements", "test")
        .unwrap();
    assert_eq!(first.task_title, "任务t1");
    assert_eq!(first.task_status, "pending");

    let again =
        add_feature_task_link_impl(&db, ws(&project), &feature.id, "t1", "implements", "test")
            .unwrap();
    assert_eq!(again.id, first.id);
    assert_eq!(link_count(&db), 1);
}

#[test]
fn rejects_bad_relation_and_cross_project() {
    let db = memdb();
    let project = plan(&db, "项目");
    let feature = feature_for(&db, &project, "功能");
    insert_task(&db, "t1");
    link_task(&db, ws(&project), "t1");

    let err =
        add_feature_task_link_impl(&db, ws(&project), &feature.id, "t1", "blocks", "")
            .unwrap_err();
    assert!(matches!(err, AppError::Validation(_)));

    let other = plan(&db, "另一个项目");
    let other_feature = feature_for(&db, &other, "别的功能");
    insert_task(&db, "t2");
    link_task(&db, ws(&other), "t2");

    let err = add_feature_task_link_impl(&db, ws(&project), &other_feature.id, "t2", "implements", "")
        .unwrap_err();
    assert!(matches!(err, AppError::Forbidden(_)));
    assert_eq!(link_count(&db), 0);
}

#[test]
fn task_must_be_linked_to_project_first() {
    let db = memdb();
    let project = plan(&db, "项目");
    let feature = feature_for(&db, &project, "功能");
    insert_task(&db, "t9");

    let err = add_feature_task_link_impl(&db, ws(&project), &feature.id, "t9", "tests", "")
        .unwrap_err();
    assert!(matches!(err, AppError::Validation(_)));
    assert_eq!(link_count(&db), 0);

    link_task(&db, ws(&project), "t9");
    add_feature_task_link_impl(&db, ws(&project), &feature.id, "t9", "tests", "").unwrap();
    assert_eq!(link_count(&db), 1);
}

#[test]
fn archived_project_and_plan_are_read_only_but_readable() {
    let db = memdb();
    let project = plan(&db, "项目");
    let feature = feature_for(&db, &project, "功能");
    insert_task(&db, "t1");
    link_task(&db, ws(&project), "t1");
    add_feature_task_link_impl(&db, ws(&project), &feature.id, "t1", "implements", "").unwrap();

    db.with_conn(|conn| {
        conn.execute(
            "UPDATE workspace_projects SET status = 'archived' WHERE id = ?1",
            rusqlite::params![ws(&project)],
        )
        .map(|_| ())
        .map_err(AppError::from)
    })
    .unwrap();

    let err = add_feature_task_link_impl(&db, ws(&project), &feature.id, "t1", "tests", "")
        .unwrap_err();
    assert!(matches!(err, AppError::Validation(_)));
    assert_eq!(list_feature_task_links_impl(&db, ws(&project), &feature.id).unwrap().len(), 1);
    let err = remove_feature_task_link_impl(&db, ws(&project), &feature.id, "t1", "implements")
        .unwrap_err();
    assert!(matches!(err, AppError::Validation(_)));

    db.with_conn(|conn| {
        conn.execute(
            "UPDATE workspace_projects SET status = 'active' WHERE id = ?1",
            rusqlite::params![ws(&project)],
        )
        .map(|_| ())
        .map_err(AppError::from)
    })
    .unwrap();
    db.with_conn(|conn| {
        conn.execute(
            "UPDATE planning_projects SET archived = 1 WHERE id = ?1",
            rusqlite::params![project.id],
        )
        .map(|_| ())
        .map_err(AppError::from)
    })
    .unwrap();
    let err = add_feature_task_link_impl(&db, ws(&project), &feature.id, "t1", "tests", "")
        .unwrap_err();
    assert!(matches!(err, AppError::Validation(_)));
    assert_eq!(list_feature_task_links_impl(&db, ws(&project), &feature.id).unwrap().len(), 1);
}

#[test]
fn remove_link_keeps_entities() {
    let db = memdb();
    let project = plan(&db, "项目");
    let feature = feature_for(&db, &project, "功能");
    insert_task(&db, "t1");
    link_task(&db, ws(&project), "t1");
    add_feature_task_link_impl(&db, ws(&project), &feature.id, "t1", "supports", "").unwrap();

    remove_feature_task_link_impl(&db, ws(&project), &feature.id, "t1", "supports").unwrap();
    assert_eq!(link_count(&db), 0);
    assert_eq!(count(&db, "SELECT COUNT(*) FROM planning_features"), 1);
    assert_eq!(count(&db, "SELECT COUNT(*) FROM tasks"), 1);

    let err = remove_feature_task_link_impl(&db, ws(&project), &feature.id, "t1", "supports")
        .unwrap_err();
    assert!(matches!(err, AppError::NotFound(_)));
}

#[test]
fn deleting_feature_or_task_cascades_links() {
    let db = memdb();
    let project = plan(&db, "项目");
    let feature = feature_for(&db, &project, "功能");
    insert_task(&db, "t1");
    link_task(&db, ws(&project), "t1");
    add_feature_task_link_impl(&db, ws(&project), &feature.id, "t1", "implements", "").unwrap();

    delete_feature_impl(&db, feature.id.clone()).unwrap();
    assert_eq!(link_count(&db), 0);
    assert_eq!(count(&db, "SELECT COUNT(*) FROM tasks"), 1);

    let db = memdb();
    let project = plan(&db, "项目");
    let feature = feature_for(&db, &project, "功能");
    insert_task(&db, "t1");
    link_task(&db, ws(&project), "t1");
    add_feature_task_link_impl(&db, ws(&project), &feature.id, "t1", "tests", "").unwrap();
    db.with_conn(|conn| {
        conn.execute("DELETE FROM tasks WHERE id = 't1'", rusqlite::params![])
            .map(|_| ())
            .map_err(AppError::from)
    })
    .unwrap();
    assert_eq!(link_count(&db), 0);
    assert_eq!(count(&db, "SELECT COUNT(*) FROM planning_features"), 1);
}

#[test]
fn list_by_task_returns_feature_summary() {
    let db = memdb();
    let project = plan(&db, "项目");
    let first = feature_for(&db, &project, "第一个功能");
    let second = feature_for(&db, &project, "第二个功能");
    insert_task(&db, "t1");
    link_task(&db, ws(&project), "t1");
    add_feature_task_link_impl(&db, ws(&project), &first.id, "t1", "implements", "").unwrap();
    add_feature_task_link_impl(&db, ws(&project), &second.id, "t1", "tests", "").unwrap();

    let links = list_task_feature_links_impl(&db, ws(&project), "t1").unwrap();
    assert_eq!(links.len(), 2);
    let mut titles: Vec<&str> = links.iter().map(|link| link.feature_title.as_str()).collect();
    titles.sort_unstable();
    assert_eq!(titles, ["第一个功能", "第二个功能"]);
    assert!(links.iter().all(|link| link.project_name == "项目"));
}
