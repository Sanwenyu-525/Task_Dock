//! Direct planning command regressions: an archived plan or its archived project
//! may still be read/restored, but its content must never be mutated.

use super::*;

struct Content {
    plan: String,
    first: PlanningFeature,
    second: PlanningFeature,
}

fn seed_content(db: &Db, plan: &str) -> Content {
    let first = create_feature_impl(db, plan.into(), feat_input("First")).unwrap();
    let first = add_step_impl(db, first.id.clone(), "Step A".into(), Some(first.revision)).unwrap();
    let first = add_step_impl(db, first.id.clone(), "Step B".into(), Some(first.revision)).unwrap();
    let second = create_feature_impl(db, plan.into(), feat_input("Second")).unwrap();
    Content {
        plan: plan.into(),
        first,
        second,
    }
}

fn update_patch(revision: i64) -> FeaturePatch {
    FeaturePatch {
        title: Some("Changed".into()),
        description: None,
        status: Some("review".into()),
        acceptance_criteria: None,
        priority: None,
        milestone_id: None,
        target_date: None,
        sort_order: None,
        expected_revision: Some(revision),
    }
}

/// Capture actual persisted columns, including activity, order, revisions and
/// timestamps. A rejected write must leave every one intact.
fn snapshot(db: &Db) -> Vec<Vec<Vec<rusqlite::types::Value>>> {
    db.with_read(|conn| {
        let mut tables = Vec::new();
        for table in [
            "workspace_projects",
            "planning_projects",
            "planning_features",
            "planning_feature_steps",
            "planning_activity",
        ] {
            let mut stmt = conn.prepare(&format!("SELECT * FROM {table} ORDER BY id"))?;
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

fn assert_content_read_only(db: &Db, c: &Content, missing_owner: bool) {
    let before = snapshot(db);
    let assert_rejected = |name, result: AppResult<()>| {
        let denied = if missing_owner {
            matches!(result, Err(AppError::NotFound(_)))
        } else {
            matches!(result, Err(AppError::Forbidden(_)))
        };
        assert!(denied, "{name}: expected exact scope error, got {result:?}");
        assert_eq!(snapshot(db), before, "{name} changed persisted data");
    };
    assert_rejected(
        "create feature",
        create_feature_impl(db, c.plan.clone(), feat_input("Forbidden")).map(|_| ()),
    );
    assert_rejected(
        "update feature",
        update_feature_impl(db, c.first.id.clone(), update_patch(c.first.revision)).map(|_| ()),
    );
    assert_rejected(
        "delete feature",
        delete_feature_impl(db, c.first.id.clone()),
    );
    assert_rejected(
        "reorder features",
        reorder_features_impl(
            db,
            c.plan.clone(),
            vec![c.second.id.clone(), c.first.id.clone()],
        ),
    );
    assert_rejected(
        "add step",
        add_step_impl(
            db,
            c.first.id.clone(),
            "Forbidden".into(),
            Some(c.first.revision),
        )
        .map(|_| ()),
    );
    assert_rejected(
        "update step",
        update_step_impl(
            db,
            c.first.steps[0].id.clone(),
            StepPatch {
                title: None,
                done: Some(true),
                expected_revision: Some(c.first.revision),
            },
        )
        .map(|_| ()),
    );
    assert_rejected(
        "delete step",
        delete_step_impl(db, c.first.steps[0].id.clone()).map(|_| ()),
    );
    assert_rejected(
        "reorder steps",
        reorder_steps_impl(
            db,
            c.first.id.clone(),
            vec![c.first.steps[1].id.clone(), c.first.steps[0].id.clone()],
        )
        .map(|_| ()),
    );
    assert_rejected(
        "append plan note",
        add_note_impl(db, c.plan.clone(), None, "Forbidden plan note".into()).map(|_| ()),
    );
    assert_rejected(
        "append feature note in transaction",
        db.with_transaction(|conn| {
            add_note_tx(
                conn,
                c.plan.clone(),
                Some(c.first.id.clone()),
                "Forbidden feature note".into(),
            )
            .map(|_| ())
        }),
    );
    // Higher-level workflows and MCP use these exact transaction entry points.
    assert_rejected(
        "transaction feature update",
        db.with_transaction(|conn| {
            update_feature_tx(conn, c.first.id.clone(), update_patch(c.first.revision)).map(|_| ())
        }),
    );
    assert_rejected(
        "transaction step update",
        db.with_transaction(|conn| {
            update_step_tx(
                conn,
                c.first.steps[0].id.clone(),
                StepPatch {
                    title: None,
                    done: Some(true),
                    expected_revision: Some(c.first.revision),
                },
            )
            .map(|_| ())
        }),
    );
    // The ordinary read API still exposes the unmodified historical content.
    let visible = list_features_impl(db, c.plan.clone()).unwrap();
    assert_eq!(visible.len(), 2);
    assert_eq!(visible[0].id, c.first.id);
    assert_eq!(visible[0].revision, c.first.revision);
    assert_eq!(visible[0].steps.len(), 2);
    assert_eq!(visible[0].steps[0].id, c.first.steps[0].id);
    assert!(!visible[0].steps[0].done);
}

/// The same eight paths must still work with an ordinary writable plan.
fn assert_content_writable(db: &Db, c: &Content) {
    let plan_note = add_note_impl(db, c.plan.clone(), None, "Plan note".into()).unwrap();
    let feature_note = add_note_impl(
        db,
        c.plan.clone(),
        Some(c.first.id.clone()),
        "Feature note".into(),
    )
    .unwrap();
    let notes = activity_page_impl(db, c.plan.clone(), None, Some(100), None).unwrap();
    assert!(notes
        .items
        .iter()
        .any(|a| a.id == plan_note.id && a.feature_id.is_none()));
    assert!(notes
        .items
        .iter()
        .any(|a| a.id == feature_note.id && a.feature_id.as_ref() == Some(&c.first.id)));
    let created = create_feature_impl(db, c.plan.clone(), feat_input("New")).unwrap();
    let edited =
        update_feature_impl(db, c.first.id.clone(), update_patch(c.first.revision)).unwrap();
    assert_eq!(edited.status, "review");
    assert_eq!(edited.revision, c.first.revision + 1);
    reorder_features_impl(
        db,
        c.plan.clone(),
        vec![c.second.id.clone(), c.first.id.clone(), created.id.clone()],
    )
    .unwrap();
    let rows = list_features_impl(db, c.plan.clone()).unwrap();
    assert_eq!(rows[0].id, c.second.id);
    let added = add_step_impl(
        db,
        c.first.id.clone(),
        "Step C".into(),
        Some(edited.revision),
    )
    .unwrap();
    assert_eq!(added.revision, edited.revision + 1);
    let changed = update_step_impl(
        db,
        added.steps[0].id.clone(),
        StepPatch {
            title: None,
            done: Some(true),
            expected_revision: Some(added.revision),
        },
    )
    .unwrap();
    assert!(changed.steps[0].done);
    assert_eq!(changed.revision, added.revision + 1);
    let reordered = reorder_steps_impl(
        db,
        c.first.id.clone(),
        vec![
            changed.steps[2].id.clone(),
            changed.steps[0].id.clone(),
            changed.steps[1].id.clone(),
        ],
    )
    .unwrap();
    assert_eq!(reordered.steps[0].id, changed.steps[2].id);
    // A changed step order is itself a successful aggregate content write.
    assert_eq!(reordered.revision, changed.revision + 1);
    let after_delete = delete_step_impl(db, reordered.steps[1].id.clone()).unwrap();
    assert_eq!(after_delete.steps.len(), 2);
    assert_eq!(after_delete.revision, reordered.revision + 1);
    delete_feature_impl(db, created.id.clone()).unwrap();
    assert_eq!(list_features_impl(db, c.plan.clone()).unwrap().len(), 2);
}

#[test]
fn archived_plan_content_is_read_only_and_restores_without_activation() {
    let db = memdb();
    let plan = create_project_impl(&db, proj_input("Project")).unwrap();
    let root = plan
        .workspace_project_id
        .clone()
        .expect("new plan has a root");
    let c = seed_content(&db, &plan.id);
    let successor = crate::project_hub::service::create_project_plan(
        &db,
        crate::project_hub::service::CreatePlanInput {
            project_id: root.clone(),
            name: None,
            description: None,
            target_date: None,
            status: None,
            template_id: None,
            make_active: false,
        },
    )
    .unwrap();
    assert!(
        archive_project_impl(&db, plan.id.clone(), true)
            .unwrap()
            .archived
    );
    assert_content_read_only(&db, &c, false);
    // Shared milestone gate must retain its existing diagnostic and semantics.
    let denied = create_milestone_impl(&db, plan.id.clone(), milestone_input()).unwrap_err();
    assert!(
        matches!(denied, AppError::Forbidden(message) if message == "归档计划的阶段和里程碑为只读")
    );
    assert!(
        !archive_project_impl(&db, plan.id.clone(), false)
            .unwrap()
            .archived
    );
    let active: String = db
        .with_read(|conn| {
            conn.query_row(
                "SELECT active_plan_id FROM workspace_projects WHERE id = ?1",
                [&root],
                |r| r.get(0),
            )
            .map_err(AppError::from)
        })
        .unwrap();
    assert_eq!(
        active, successor,
        "restore does not activate the historical plan"
    );
    assert_content_writable(&db, &c);
}

#[test]
fn archived_root_content_is_read_only_until_real_root_restore() {
    let db = memdb();
    let plan = create_project_impl(&db, proj_input("Project")).unwrap();
    let root = plan
        .workspace_project_id
        .clone()
        .expect("new plan has a root");
    let c = seed_content(&db, &plan.id);
    crate::project_hub::service::archive_project(&db, &root, true).unwrap();
    assert_content_read_only(&db, &c, false);
    let denied = create_milestone_impl(&db, plan.id.clone(), milestone_input()).unwrap_err();
    assert!(
        matches!(denied, AppError::Forbidden(message) if message == "归档项目的阶段和里程碑为只读")
    );
    crate::project_hub::service::archive_project(&db, &root, false).unwrap();
    assert_content_writable(&db, &c);
}

fn milestone_input() -> MilestoneInput {
    MilestoneInput {
        name: "Milestone".into(),
        description: String::new(),
        target_date: None,
        kind: None,
        phase_id: None,
        start_date: None,
    }
}

/// Real migrated database: explicit owner may be absent in old records. Legacy
/// same-ID roots must be honored; an explicit dangling owner must not silently
/// fall back to whichever unrelated root has the same ID.
#[test]
fn standalone_legacy_and_explicit_owner_content_scope_remains_precise() {
    for (id, owner, root_id) in [
        ("standalone", None, None),
        ("standalone-empty", Some(""), None),
        ("legacy", None, Some("legacy")),
        ("legacy-empty", Some(""), Some("legacy-empty")),
        ("different-plan", Some("actual-root"), Some("actual-root")),
    ] {
        let db = memdb();
        db.with_transaction(|conn| {
            if let Some(root) = root_id {
                conn.execute("INSERT INTO workspace_projects(id,name,kind,status,created_at,updated_at) VALUES (?1,'Root','development','active','t0','t0')", [root])?;
            }
            conn.execute("INSERT INTO planning_projects(id,name,workspace_project_id,created_at,updated_at) VALUES (?1,'Plan',?2,'t0','t0')", rusqlite::params![id,owner])?;
            Ok(())
        }).unwrap();
        let c = seed_content(&db, id);
        if let Some(root) = root_id {
            db.with_transaction(|conn| {
                conn.execute(
                    "UPDATE workspace_projects SET status='archived' WHERE id=?1",
                    [root],
                )?;
                Ok(())
            })
            .unwrap();
            assert_content_read_only(&db, &c, false);
            db.with_transaction(|conn| {
                conn.execute(
                    "UPDATE workspace_projects SET status='active' WHERE id=?1",
                    [root],
                )?;
                Ok(())
            })
            .unwrap();
        }
        assert_content_writable(&db, &c);
    }

    let db = memdb();
    db.with_transaction(|conn| {
        conn.execute("INSERT INTO workspace_projects(id,name,kind,status,created_at,updated_at) VALUES ('collision','Other Root','development','active','t0','t0')", [])?;
        conn.execute("INSERT INTO planning_projects(id,name,workspace_project_id,created_at,updated_at) VALUES ('collision','Legacy','collision','t0','t0')", [])?;
        Ok(())
    }).unwrap();
    let c = seed_content(&db, "collision");
    db.with_transaction(|conn| {
        conn.execute("UPDATE planning_projects SET workspace_project_id='missing-owner' WHERE id='collision'", [])?;
        Ok(())
    }).unwrap();
    assert_content_read_only(&db, &c, true);
}

#[test]
fn active_content_preserves_revision_and_cross_plan_sort_atomicity() {
    let db = memdb();
    let a = create_project_impl(&db, proj_input("A")).unwrap();
    let b = create_project_impl(&db, proj_input("B")).unwrap();
    let a_content = seed_content(&db, &a.id);
    let b_content = seed_content(&db, &b.id);
    let before = snapshot(&db);
    assert!(matches!(
        update_feature_impl(
            &db,
            a_content.first.id.clone(),
            update_patch(a_content.first.revision + 1)
        ),
        Err(AppError::Conflict(_))
    ));
    assert!(matches!(
        update_step_impl(
            &db,
            a_content.first.steps[0].id.clone(),
            StepPatch {
                title: None,
                done: Some(true),
                expected_revision: Some(a_content.first.revision + 1)
            }
        ),
        Err(AppError::Conflict(_))
    ));
    // First ID would be moved before discovering the foreign one. The entire
    // transaction must roll back instead of partially reordering the plan.
    assert!(matches!(
        reorder_features_impl(
            &db,
            a.id.clone(),
            vec![a_content.second.id.clone(), b_content.first.id.clone()]
        ),
        Err(AppError::Validation(_))
    ));
    assert!(matches!(
        reorder_steps_impl(
            &db,
            a_content.first.id.clone(),
            vec![
                a_content.first.steps[1].id.clone(),
                b_content.first.steps[0].id.clone()
            ]
        ),
        Err(AppError::Validation(_))
    ));
    assert_eq!(snapshot(&db), before);
}

#[test]
fn archived_progress_notes_are_read_only_and_resume_after_restore() {
    let db = memdb();
    let plan = create_project_impl(&db, proj_input("Project")).unwrap();
    let root = plan
        .workspace_project_id
        .clone()
        .expect("new plan has a root");
    let c = seed_content(&db, &plan.id);
    let plan_note = add_note_impl(&db, plan.id.clone(), None, "Before archive".into()).unwrap();
    let feature_note = add_note_impl(
        &db,
        plan.id.clone(),
        Some(c.first.id.clone()),
        "Before archive feature note".into(),
    )
    .unwrap();
    let _ = crate::project_hub::service::create_project_plan(
        &db,
        crate::project_hub::service::CreatePlanInput {
            project_id: root.clone(),
            name: None,
            description: None,
            target_date: None,
            status: None,
            template_id: None,
            make_active: false,
        },
    )
    .unwrap();

    for root_archive in [false, true] {
        if root_archive {
            crate::project_hub::service::archive_project(&db, &root, true).unwrap();
        } else {
            archive_project_impl(&db, plan.id.clone(), true).unwrap();
        }
        let before = snapshot(&db);
        assert!(matches!(
            add_note_impl(&db, plan.id.clone(), None, "Blocked".into()),
            Err(AppError::Forbidden(_))
        ));
        assert!(matches!(
            db.with_transaction(|conn| {
                add_note_tx(
                    conn,
                    plan.id.clone(),
                    Some(c.first.id.clone()),
                    "Blocked feature note".into(),
                )
            }),
            Err(AppError::Forbidden(_))
        ));
        assert_eq!(snapshot(&db), before);
        let history = activity_page_impl(&db, plan.id.clone(), None, Some(100), None).unwrap();
        assert!(history.items.iter().any(|a| a.id == plan_note.id));
        let feature_history = activity_page_impl(
            &db,
            plan.id.clone(),
            Some(c.first.id.clone()),
            Some(100),
            None,
        )
        .unwrap();
        assert!(feature_history
            .items
            .iter()
            .any(|a| a.id == feature_note.id));
        if root_archive {
            crate::project_hub::service::archive_project(&db, &root, false).unwrap();
        } else {
            archive_project_impl(&db, plan.id.clone(), false).unwrap();
        }
        let recovered = add_note_impl(&db, plan.id.clone(), None, "After restore".into()).unwrap();
        let history = activity_page_impl(&db, plan.id.clone(), None, Some(100), None).unwrap();
        assert!(history.items.iter().any(|a| a.id == recovered.id));
        assert!(history.items.iter().any(|a| a.id == plan_note.id));
        assert!(history.items.iter().any(|a| a.id == feature_note.id));
    }
}
