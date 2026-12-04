use task_dock_lib::commands::{planning, project_workspace};
use task_dock_lib::db::Db;
use task_dock_lib::error::AppError;

fn seed_project(db: &Db, label: &str) -> (String, String, String) {
    let plan = planning::create_project_impl(
        db,
        planning::ProjectInput {
            name: label.into(),
            description: String::new(),
            status: None,
            target_date: None,
        },
    )
    .unwrap();
    let feature = planning::create_feature_impl(
        db,
        plan.id.clone(),
        planning::FeatureInput {
            title: format!("{label} Feature"),
            description: String::new(),
            acceptance_criteria: String::new(),
            status: None,
            priority: None,
            milestone_id: None,
            target_date: None,
        },
    )
    .unwrap();
    let root = plan.workspace_project_id.unwrap();
    assert_ne!(root, plan.id);
    (root, plan.id, feature.id)
}

#[test]
fn scoped_bidirectional_feature_trace_accepts_plan_only_tasks_and_checks_archive() {
    let db = Db::open_in_memory().unwrap();
    let (root_a, plan_a, feature_a) = seed_project(&db, "Root A");
    let (root_b, _, _) = seed_project(&db, "Root B");
    db.with_conn(|conn| {
        for id in ["plan-only", "ordinary", "unbound"] {
            conn.execute(
                "INSERT INTO tasks (id,title,created_at,updated_at) VALUES (?1,?1,'2026-12-04','2026-12-04')",
                [id],
            )?;
        }
        conn.execute(
            "INSERT INTO task_plan_links (id,project_id,task_id,phase_id,milestone_id,created_at)
             VALUES ('source',?1,'plan-only','','','2026-12-04')",
            [&root_a],
        )?;
        Ok(())
    }).unwrap();
    project_workspace::workspace_task_link_add_impl(&db, &root_a, "ordinary").unwrap();
    let add = |root: &str, task: &str, relation: &str| {
        planning::add_feature_task_link_impl(&db, root, &feature_a, task, relation, "test")
    };
    let first = add(&root_a, "plan-only", "implements").unwrap();
    assert_eq!(
        add(&root_a, "plan-only", "implements").unwrap().id,
        first.id
    );
    for relation in ["tests", "supports"] {
        add(&root_a, "plan-only", relation).unwrap();
    }
    add(&root_a, "ordinary", "implements").unwrap();
    assert!(matches!(
        add(&root_a, "unbound", "implements"),
        Err(AppError::Validation(_))
    ));
    assert!(matches!(
        add(&root_b, "plan-only", "implements"),
        Err(AppError::Forbidden(_))
    ));
    assert_eq!(
        planning::list_feature_task_links_impl(&db, &root_a, &feature_a)
            .unwrap()
            .len(),
        4
    );
    let reverse = planning::list_task_feature_links_impl(&db, &root_a, "plan-only").unwrap();
    assert_eq!(reverse.len(), 3);
    assert!(reverse
        .iter()
        .all(|row| row.workspace_project_id == root_a && row.project_id == plan_a));
    assert!(
        planning::list_task_feature_links_impl(&db, &root_b, "plan-only")
            .unwrap()
            .is_empty()
    );

    assert!(
        project_workspace::workspace_task_unlink_impl(&db, &root_a, "ordinary")
            .unwrap_err()
            .to_string()
            .contains("先解除对应功能关联")
    );
    planning::remove_feature_task_link_impl(&db, &root_a, &feature_a, "ordinary", "implements")
        .unwrap();
    project_workspace::workspace_task_unlink_impl(&db, &root_a, "ordinary").unwrap();
    project_workspace::workspace_task_link_add_impl(&db, &root_a, "ordinary").unwrap();
    db.with_conn(|conn| {
        conn.execute(
            "UPDATE workspace_projects SET status='archived' WHERE id=?1",
            [&root_a],
        )?;
        Ok(())
    })
    .unwrap();
    assert!(matches!(
        project_workspace::workspace_task_link_add_impl(&db, &root_a, "unbound"),
        Err(AppError::Validation(_))
    ));
    assert!(matches!(
        project_workspace::workspace_task_unlink_impl(&db, &root_a, "ordinary"),
        Err(AppError::Validation(_))
    ));
    assert!(matches!(
        add(&root_a, "ordinary", "tests"),
        Err(AppError::Validation(_))
    ));
    assert_eq!(
        project_workspace::workspace_task_link_list_impl(&db, &root_a)
            .unwrap()
            .len(),
        1
    );
    assert_eq!(
        planning::list_feature_task_links_impl(&db, &root_a, &feature_a)
            .unwrap()
            .len(),
        3
    );
}
