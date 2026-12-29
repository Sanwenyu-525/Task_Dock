//! Direct plan operation regression tests. Root archive is a write boundary;
//! archive/restore semantics and deliberate plan deletion on active roots stay intact.

use super::*;
use crate::commands::planning;

fn fixture(db: &Db) -> (ProjectSummary, String, String) {
    let root = create_project_root(
        db,
        CreateProjectRootInput {
            name: "Root".into(),
            kind: "general".into(),
            description: "Project description".into(),
            goal: String::new(),
            target_date: None,
            root_path: None,
            dev_project_id: None,
            note: None,
            template_id: None,
            plan_name: None,
            plan_description: None,
            plan_status: None,
            plan_sort_order: None,
        },
    )
    .unwrap();
    let current = root.active_plan_id.clone().unwrap();
    let historical = create_project_plan(
        db,
        CreatePlanInput {
            project_id: root.id.clone(),
            name: None,
            description: None,
            status: None,
            target_date: None,
            template_id: None,
            make_active: false,
        },
    )
    .unwrap();
    (root, current, historical)
}

fn plan(db: &Db, id: &str) -> ProjectPlanSummary {
    db.with_read(|conn| load_plan_summary(conn, id)).unwrap()
}

fn patch(expected: i64) -> planning::PlanPatch {
    planning::PlanPatch {
        execution_status: Some("completed".into()),
        sort_order: Some(8),
        expected_plan_revision: Some(expected),
    }
}

/// Captures the real migrated data including the weak references a plan delete
/// would detach, project pointer, revisions, timestamps and history.
fn snapshot(db: &Db) -> Vec<Vec<Vec<rusqlite::types::Value>>> {
    db.with_read(|conn| {
        let mut tables = Vec::new();
        for (table, order) in [
            ("workspace_projects", "id"),
            ("planning_projects", "id"),
            ("planning_milestones", "id"),
            ("planning_features", "id"),
            ("planning_feature_steps", "id"),
            ("planning_activity", "id"),
            ("tasks", "id"),
            ("task_plan_links", "id"),
            ("workspace_task_links", "project_id,task_id"),
            ("project_capability_requirements", "id"),
            ("project_deliverables", "id"),
            ("plan_dependencies", "id"),
            ("plan_versions", "id"),
            ("project_events", "id"),
        ] {
            let mut stmt = conn.prepare(&format!("SELECT * FROM {table} ORDER BY {order}"))?;
            let columns = stmt.column_count();
            let rows = stmt.query_map([], |row| {
                (0..columns)
                    .map(|i| row.get(i))
                    .collect::<rusqlite::Result<Vec<rusqlite::types::Value>>>()
            })?;
            tables.push(rows.collect::<rusqlite::Result<Vec<_>>>()?);
        }
        Ok(tables)
    })
    .unwrap()
}

fn assert_archive_rejected<T: std::fmt::Debug>(
    db: &Db,
    before: &[Vec<Vec<rusqlite::types::Value>>],
    result: AppResult<T>,
) {
    assert!(
        matches!(&result, Err(AppError::Validation(message)) if message == "已归档项目的计划只读"),
        "expected existing root archive error, got {result:?}"
    );
    assert_eq!(snapshot(db).as_slice(), before);
}

#[test]
fn archived_root_blocks_current_and_history_plan_updates_with_current_revisions() {
    let db = Db::open_in_memory().unwrap();
    let (root, current, historical) = fixture(&db);
    archive_plan(&db, &historical, true).unwrap();
    archive_project(&db, &root.id, true).unwrap();
    let before = snapshot(&db);
    for id in [&current, &historical] {
        let actual = plan(&db, id);
        let result = planning::update_plan_impl(&db, id.clone(), patch(actual.revision));
        assert_archive_rejected(&db, &before, result);
        // The same transaction entry point is used by REST/MCP and combined saves.
        let result =
            db.with_transaction(|conn| planning::update_plan_tx(conn, id, patch(actual.revision)));
        assert_archive_rejected(&db, &before, result);
    }
    let reopened = list_project_plan_containers(&db, &root.id).unwrap();
    assert_eq!(reopened.len(), 2, "read-only overview remains available");
    assert!(reopened.iter().any(|p| p.id == historical && p.archived));

    let root_revision = get_project(&db, &root.id).unwrap().revision;
    let result = planning::update_project_and_plan_impl(
        &db,
        historical.clone(),
        ProjectRootPatch {
            name: Some("Must not be partially saved".into()),
            expected_project_revision: Some(root_revision),
            ..Default::default()
        },
        patch(plan(&db, &historical).revision),
    );
    assert!(result.is_err());
    assert_eq!(
        snapshot(&db),
        before,
        "a rejected combined plan edit must roll back root fields too"
    );
}

fn phase(db: &Db, plan_id: &str, name: &str) -> String {
    planning::create_milestone_impl(
        db,
        plan_id.into(),
        planning::MilestoneInput {
            name: name.into(),
            description: String::new(),
            target_date: None,
            kind: Some("phase".into()),
            phase_id: None,
            start_date: None,
        },
    )
    .unwrap()
    .id
}

fn seed_history(db: &Db, root: &str, historical: &str) {
    let phase_a = phase(db, historical, "Phase A");
    let phase_b = phase(db, historical, "Phase B");
    let milestone = planning::create_milestone_impl(
        db,
        historical.into(),
        planning::MilestoneInput {
            name: "Milestone".into(),
            description: String::new(),
            target_date: None,
            kind: Some("milestone".into()),
            phase_id: Some(phase_a.clone()),
            start_date: None,
        },
    )
    .unwrap();
    let f = planning::create_feature_impl(
        db,
        historical.into(),
        planning::FeatureInput {
            title: "Feature".into(),
            description: String::new(),
            acceptance_criteria: String::new(),
            status: None,
            priority: None,
            milestone_id: Some(milestone.id.clone()),
            target_date: None,
        },
    )
    .unwrap();
    planning::add_step_impl(db, f.id.clone(), "Step".into(), Some(f.revision)).unwrap();
    planning::add_note_impl(db, historical.into(), Some(f.id), "Notes".into()).unwrap();

    db.with_transaction(|conn| {
        conn.execute("INSERT INTO tasks(id,title,created_at,updated_at) VALUES('task-r12','Task','t0','t0')", [])?;
        conn.execute("INSERT INTO task_plan_links(id,task_id,project_id,phase_id,milestone_id,created_at) VALUES('link-r12','task-r12',?1,?2,?3,'t0')", params![root,phase_a,milestone.id])?;
        conn.execute("INSERT INTO project_capabilities(id,name,created_at,updated_at) VALUES('cap-r12','Skill R12','t0','t0')", [])?;
        conn.execute("INSERT INTO project_capability_requirements(id,project_id,capability_id,phase_id,created_at,updated_at) VALUES('req-r12',?1,'cap-r12',?2,'t0','t0')", params![root,phase_a])?;
        conn.execute("INSERT INTO project_deliverables(id,project_id,phase_id,title,created_at,updated_at) VALUES('del-r12',?1,?2,'Deliverable','t0','t0')", params![root,phase_a])?;
        conn.execute("INSERT INTO plan_dependencies(id,project_id,phase_id,depends_on_phase_id,created_at) VALUES('dep-r12',?1,?2,?3,'t0')", params![root,phase_a,phase_b])?;
        conn.execute("INSERT INTO plan_versions(id,project_id,plan_id,version_no,snapshot_json,created_at) VALUES('version-r12',?1,?2,999,'{}','t0')", params![root,historical])?;
        Ok(())
    }).unwrap();
}

#[test]
fn archived_root_blocks_current_history_and_shared_deletes_but_active_history_cleanup_survives() {
    let db = Db::open_in_memory().unwrap();
    let (root, current, historical) = fixture(&db);
    seed_history(&db, &root.id, &historical);
    archive_plan(&db, &historical, true).unwrap();
    archive_project(&db, &root.id, true).unwrap();
    let before = snapshot(&db);

    for id in [&current, &historical] {
        // Compatibility IPC and service are separate public entry points; both
        // use the same actual delete transaction and must reject before cleanup.
        assert_archive_rejected(&db, &before, planning::delete_project_impl(&db, id.clone()));
        assert_archive_rejected(&db, &before, delete_plan(&db, id));
    }
    assert_archive_rejected(
        &db,
        &before,
        planning::archive_project_impl(&db, historical.clone(), false),
    );
    assert_archive_rejected(
        &db,
        &before,
        planning::archive_project_impl(&db, current.clone(), true),
    );
    // Repeated archive is the already-committed read-only no-op.
    assert!(
        planning::archive_project_impl(&db, historical.clone(), true)
            .unwrap()
            .archived
    );
    assert_eq!(snapshot(&db), before);

    archive_project(&db, &root.id, false).unwrap();
    assert!(
        !planning::archive_project_impl(&db, historical.clone(), false)
            .unwrap()
            .archived
    );
    assert_eq!(
        get_project(&db, &root.id)
            .unwrap()
            .active_plan_id
            .as_deref(),
        Some(current.as_str())
    );
    archive_plan(&db, &historical, true).unwrap();
    planning::delete_project_impl(&db, historical.clone()).unwrap();
    assert_eq!(
        get_project(&db, &root.id)
            .unwrap()
            .active_plan_id
            .as_deref(),
        Some(current.as_str())
    );
    db.with_read(|conn| {
        for table in ["planning_milestones","planning_features","planning_activity"] {
            let sql = format!("SELECT COUNT(*) FROM {table} WHERE project_id = ?1");
            assert_eq!(conn.query_row(&sql,[&historical],|r|r.get::<_,i64>(0))?,0);
        }
        assert_eq!(conn.query_row("SELECT COUNT(*) FROM planning_feature_steps WHERE title='Step'",[],|r|r.get::<_,i64>(0))?,0);
        assert_eq!(conn.query_row("SELECT COUNT(*) FROM task_plan_links WHERE id='link-r12'",[],|r|r.get::<_,i64>(0))?,0);
        assert_eq!(conn.query_row("SELECT COUNT(*) FROM plan_dependencies WHERE id='dep-r12'",[],|r|r.get::<_,i64>(0))?,0);
        assert_eq!(conn.query_row("SELECT COUNT(*) FROM workspace_task_links WHERE project_id=?1 AND task_id='task-r12'",[&root.id],|r|r.get::<_,i64>(0))?,1);
        assert_eq!(conn.query_row("SELECT COUNT(*) FROM tasks WHERE id='task-r12'",[],|r|r.get::<_,i64>(0))?,1);
        assert_eq!(conn.query_row("SELECT phase_id FROM project_capability_requirements WHERE id='req-r12'",[],|r|r.get::<_,Option<String>>(0))?,None);
        assert_eq!(conn.query_row("SELECT phase_id FROM project_deliverables WHERE id='del-r12'",[],|r|r.get::<_,Option<String>>(0))?,None);
        assert_eq!(conn.query_row("SELECT plan_id FROM plan_versions WHERE id='version-r12'",[],|r|r.get::<_,String>(0))?,historical);
        assert_eq!(conn.query_row("SELECT COUNT(*) FROM project_events WHERE project_id=?1 AND kind='plan_deleted'",[&root.id],|r|r.get::<_,i64>(0))?,1);
        Ok(())
    }).unwrap();
}

#[test]
fn active_plan_update_keeps_revision_identity_and_successor_delete_contract() {
    let db = Db::open_in_memory().unwrap();
    let (root, current, next) = fixture(&db);
    let rev = plan(&db, &current).revision;
    let before = snapshot(&db);
    assert!(matches!(
        planning::update_plan_impl(&db, root.id.clone(), patch(rev)),
        Err(AppError::Validation(_))
    ));
    assert!(matches!(
        planning::update_plan_impl(&db, current.clone(), patch(rev + 1)),
        Err(AppError::Conflict(_))
    ));
    assert_eq!(snapshot(&db), before);

    let edited = planning::update_plan_impl(&db, current.clone(), patch(rev)).unwrap();
    assert_eq!(edited.status, "completed");
    assert_eq!(edited.sort_order, 8);
    assert_eq!(edited.revision, rev + 1);
    assert_eq!(
        snapshot(&db)[0],
        before[0],
        "do not mutate root fields or revision"
    );
    archive_plan(&db, &next, true).unwrap();
    let before = snapshot(&db);
    assert!(matches!(
        delete_plan(&db, &current),
        Err(AppError::Conflict(_))
    ));
    assert_eq!(snapshot(&db), before);
    archive_plan(&db, &next, false).unwrap();
    delete_plan(&db, &current).unwrap();
    assert_eq!(
        get_project(&db, &root.id)
            .unwrap()
            .active_plan_id
            .as_deref(),
        Some(next.as_str())
    );
    let before = snapshot(&db);
    assert!(matches!(
        delete_plan(&db, &next),
        Err(AppError::Conflict(_))
    ));
    assert_eq!(snapshot(&db), before);
}

#[test]
fn dangling_explicit_plan_owner_fails_closed_without_removing_standalone_compatibility() {
    let db = Db::open_in_memory().unwrap();
    let (_, _, historical) = fixture(&db);
    db.with_transaction(|conn| {
        conn.execute(
            "UPDATE planning_projects SET workspace_project_id='missing-root-r12' WHERE id=?1",
            [&historical],
        )?;
        Ok(())
    })
    .unwrap();
    let before = snapshot(&db);
    assert!(matches!(
        planning::update_plan_impl(
            &db,
            historical.clone(),
            patch(plan(&db, &historical).revision)
        ),
        Err(AppError::NotFound(_))
    ));
    assert!(matches!(
        planning::delete_project_impl(&db, historical.clone()),
        Err(AppError::NotFound(_))
    ));
    assert!(matches!(
        delete_plan(&db, &historical),
        Err(AppError::NotFound(_))
    ));
    assert_eq!(snapshot(&db), before);

    db.with_transaction(|conn| {
        conn.execute("INSERT INTO planning_projects(id,name,created_at,updated_at) VALUES('standalone-r12','Standalone','t0','t0')",[])?;
        Ok(())
    }).unwrap();
    archive_plan(&db, "standalone-r12", true).unwrap();
    delete_plan(&db, "standalone-r12").unwrap();
    assert_eq!(
        snapshot(&db),
        before,
        "standalone deletion must not touch unrelated roots or plans"
    );
}

#[test]
fn archived_history_blocks_regular_plan_edit_but_preserves_root_metadata_and_restore_delete() {
    let db = Db::open_in_memory().unwrap();
    let (root, current, historical) = fixture(&db);
    archive_plan(&db, &historical, true).unwrap();
    let archived = plan(&db, &historical);
    let before = snapshot(&db);
    assert!(archived.archived);
    for result in [
        planning::update_plan_impl(&db, historical.clone(), patch(archived.revision)),
        db.with_transaction(|conn| {
            planning::update_plan_tx(conn, &historical, patch(archived.revision))
        }),
    ] {
        assert!(
            matches!(
                &result,
                Err(AppError::Forbidden(message)) if message == "归档计划的计划执行信息为只读"
            ),
            "historical execution edit must be rejected: {result:?}"
        );
        assert_eq!(snapshot(&db), before);
    }

    let root_revision = get_project(&db, &root.id).unwrap().revision;
    let combined = planning::update_project_and_plan_impl(
        &db,
        historical.clone(),
        ProjectRootPatch {
            name: Some("Must roll back".into()),
            expected_project_revision: Some(root_revision),
            ..Default::default()
        },
        patch(archived.revision),
    );
    assert!(matches!(
        &combined,
        Err(AppError::Forbidden(message)) if message == "归档计划的计划执行信息为只读"
    ));
    assert_eq!(snapshot(&db), before, "no partial root write");

    // Root metadata is its own aggregate. Its legitimate mirror update must
    // not be mistaken for changing the archived plan's execution metadata.
    let renamed = planning::update_project_and_plan_impl(
        &db,
        historical.clone(),
        ProjectRootPatch {
            name: Some("Renamed active root".into()),
            expected_project_revision: Some(root_revision),
            ..Default::default()
        },
        planning::PlanPatch {
            execution_status: None,
            sort_order: None,
            expected_plan_revision: None,
        },
    )
    .unwrap();
    assert_eq!(renamed.project.name, "Renamed active root");
    assert_eq!(renamed.project.revision, root_revision + 1);
    assert!(renamed.plan.archived);
    assert_eq!(renamed.plan.status, archived.status);
    assert_eq!(renamed.plan.revision, archived.revision);
    let historical_before_restore = plan(&db, &historical);
    assert_eq!(historical_before_restore.revision, archived.revision);
    let restored = planning::archive_project_impl(&db, historical.clone(), false).unwrap();
    assert!(!restored.archived);
    let old_root = get_project(&db, &root.id).unwrap();
    let edited =
        planning::update_plan_impl(&db, historical.clone(), patch(restored.revision)).unwrap();
    assert_eq!(edited.status, "completed");
    assert_eq!(edited.sort_order, 8);
    assert_eq!(edited.revision, restored.revision + 1);
    assert_eq!(
        get_project(&db, &root.id).unwrap().revision,
        old_root.revision
    );
    assert!(get_project(&db, &root.id)
        .unwrap()
        .active_plan_id
        .is_some_and(|id| id == current));
    assert!(archive_plan(&db, &historical, true).is_ok());
    delete_plan(&db, &historical).unwrap();
    let remaining = list_project_plan_containers(&db, &root.id).unwrap();
    assert_eq!(remaining.len(), 1);
    assert_eq!(remaining[0].id, current);
}
