use super::*;
use std::sync::{Arc, Barrier};

struct TempPlanDb(std::path::PathBuf);

impl TempPlanDb {
    fn new() -> Self {
        let dir = std::env::temp_dir().join(format!("td-plan-containers-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir(&dir).unwrap();
        Self(dir)
    }

    fn path(&self) -> std::path::PathBuf {
        self.0.join("plan.sqlite3")
    }
}

impl Drop for TempPlanDb {
    fn drop(&mut self) {
        // Remove only this test's SQLite files, never walk temporary directories.
        for filename in [
            "plan.sqlite3",
            "plan.sqlite3-wal",
            "plan.sqlite3-shm",
            "plan.sqlite3-journal",
        ] {
            let _ = std::fs::remove_file(self.0.join(filename));
        }
        let _ = std::fs::remove_dir(&self.0);
    }
}

fn root(db: &Db, name: &str) -> ProjectSummary {
    create_project_root(
        db,
        CreateProjectRootInput {
            name: name.into(),
            kind: "general".into(),
            description: "plan test".into(),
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
    .unwrap()
}

fn receipt_count(db: &Db, id: &str) -> i64 {
    db.with_conn(|conn| {
        Ok(conn.query_row(
            "SELECT COUNT(*) FROM project_events WHERE project_id=?1 AND kind='plan_created'",
            params![id],
            |row| row.get(0),
        )?)
    })
    .unwrap()
}

#[test]
fn create_replays_the_committed_plan_without_revision_changes() {
    let db = Db::open_in_memory().unwrap();
    let project = root(&db, "create");
    let created = create_active_project_plan(&db, &project.id, project.revision, "same").unwrap();
    assert_eq!(created.name, project.name);
    assert!(created.is_active);
    let after = get_project(&db, &project.id).unwrap();
    assert_eq!(after.revision, project.revision + 1);
    assert_eq!(after.active_plan_id, Some(created.id.clone()));
    assert_ne!(project.active_plan_id, after.active_plan_id);
    let replay = create_active_project_plan(&db, &project.id, project.revision, "same").unwrap();
    assert_eq!(replay.id, created.id);
    assert_eq!(replay.revision, created.revision);
    assert_eq!(
        get_project(&db, &project.id).unwrap().revision,
        after.revision
    );
    assert_eq!(receipt_count(&db, &project.id), 1);
    assert_eq!(
        list_project_plan_containers(&db, &project.id)
            .unwrap()
            .len(),
        2
    );
}

#[test]
fn simultaneous_calls_on_separate_sqlite_connections_create_only_once() {
    let temp = TempPlanDb::new();
    let path = temp.path();
    let first_db = Db::open(&path).unwrap();
    let project = root(&first_db, "concurrent");
    let second_db = Db::open(&path).unwrap();
    let barrier = Arc::new(Barrier::new(2));
    let concurrent = |db: Db| {
        let (barrier, project) = (barrier.clone(), project.clone());
        std::thread::spawn(move || {
            barrier.wait();
            create_active_project_plan(&db, &project.id, project.revision, "parallel").unwrap()
        })
    };
    let first = concurrent(first_db);
    let second = concurrent(second_db);
    assert_eq!(first.join().unwrap().id, second.join().unwrap().id);
    let db = Db::open(&path).unwrap();
    assert_eq!(receipt_count(&db, &project.id), 1);
    assert_eq!(
        list_project_plan_containers(&db, &project.id)
            .unwrap()
            .len(),
        2
    );
    assert_eq!(
        get_project(&db, &project.id).unwrap().revision,
        project.revision + 1
    );
}

#[test]
fn lost_response_is_reconciled_after_reopening_without_reactivating_old_plan() {
    let temp = TempPlanDb::new();
    let path = temp.path();
    let db = Db::open(&path).unwrap();
    let project = root(&db, "reopen");
    assert!(matches!(
        find_created_project_plan(&db, &project.id, "lost").unwrap(),
        ProjectPlanCreateReceipt::NotCreated
    ));
    let lost = create_active_project_plan(&db, &project.id, project.revision, "lost")
        .unwrap()
        .id;
    let revision = get_project(&db, &project.id).unwrap().revision;
    let current = create_active_project_plan(&db, &project.id, revision, "different").unwrap();
    assert_ne!(lost, current.id);
    drop(db);
    let db = Db::open(&path).unwrap();
    let receipt = find_created_project_plan(&db, &project.id, "lost").unwrap();
    let json = serde_json::to_value(&receipt).unwrap();
    assert_eq!(json["status"], "created");
    assert_eq!(json["plan"]["projectId"].as_str(), Some(project.id.as_str()));
    let ProjectPlanCreateReceipt::Created { plan: recovered } = receipt else {
        panic!("expected a committed receipt");
    };
    assert_eq!(recovered.id, lost);
    assert!(!recovered.is_active);
    assert_eq!(
        create_active_project_plan(&db, &project.id, project.revision, "lost")
            .unwrap()
            .id,
        lost
    );
    assert_eq!(
        get_project(&db, &project.id).unwrap().active_plan_id,
        Some(current.id)
    );
    assert_eq!(receipt_count(&db, &project.id), 2);
    assert_eq!(
        list_project_plan_containers(&db, &project.id)
            .unwrap()
            .len(),
        3
    );
    delete_plan(&db, &lost).unwrap();
    let terminal = find_created_project_plan(&db, &project.id, "lost").unwrap();
    assert!(matches!(&terminal, ProjectPlanCreateReceipt::CreatedButDeleted));
    assert_eq!(
        serde_json::to_value(&terminal).unwrap(),
        serde_json::json!({"status": "created_but_deleted"})
    );
    assert!(matches!(
        create_active_project_plan(&db, &project.id, revision, "lost"),
        Err(AppError::Conflict(_))
    ));
    assert_eq!(receipt_count(&db, &project.id), 2);
}

#[test]
fn conflict_and_transaction_failure_leave_no_receipt_or_plan() {
    let db = Db::open_in_memory().unwrap();
    let project = root(&db, "rollback");
    assert!(matches!(
        create_active_project_plan(&db, &project.id, project.revision + 1, "retry"),
        Err(AppError::Conflict(_))
    ));
    db.with_conn(|conn| {
        conn.execute_batch(
            "CREATE TEMP TRIGGER reject_plan_receipt BEFORE INSERT ON project_events
             WHEN NEW.kind='plan_created' BEGIN SELECT RAISE(ABORT,'test-write-failure'); END;",
        )?;
        Ok(())
    })
    .unwrap();
    assert!(create_active_project_plan(&db, &project.id, project.revision, "retry").is_err());
    assert!(matches!(
        find_created_project_plan(&db, &project.id, "retry").unwrap(),
        ProjectPlanCreateReceipt::NotCreated
    ));
    let after = get_project(&db, &project.id).unwrap();
    assert_eq!(after.active_plan_id, project.active_plan_id);
    assert_eq!(after.revision, project.revision);
    assert_eq!(
        list_project_plan_containers(&db, &project.id)
            .unwrap()
            .len(),
        1
    );
    assert_eq!(receipt_count(&db, &project.id), 0);
    db.with_conn(|conn| Ok(conn.execute_batch("DROP TRIGGER reject_plan_receipt;")?))
        .unwrap();
    let created = create_active_project_plan(&db, &project.id, after.revision, "retry").unwrap();
    assert!(created.is_active);
    assert_eq!(receipt_count(&db, &project.id), 1);
}

#[test]
fn deferred_commit_failure_rolls_back_plan_activation_and_receipt() {
    let db = Db::open_in_memory().unwrap();
    let project = root(&db, "commit-failure");
    db.with_conn(|conn| {
        conn.execute_batch(
            "CREATE TEMP TABLE test_receipt_parent (id INTEGER PRIMARY KEY);
             CREATE TEMP TABLE test_receipt_child (
                id INTEGER REFERENCES test_receipt_parent(id) DEFERRABLE INITIALLY DEFERRED
             );
             CREATE TEMP TRIGGER fail_receipt_commit AFTER INSERT ON main.project_events
             WHEN NEW.kind='plan_created' BEGIN
                INSERT INTO test_receipt_child (id) VALUES (1);
             END;",
        )?;
        Ok(())
    })
    .unwrap();
    let err = create_active_project_plan(&db, &project.id, project.revision, "commit")
        .expect_err("deferred foreign key must reject commit");
    assert!(matches!(
        err,
        AppError::Db(rusqlite::Error::SqliteFailure(error, _))
            if error.extended_code == rusqlite::ffi::SQLITE_CONSTRAINT_FOREIGNKEY
    ));
    let after = get_project(&db, &project.id).unwrap();
    assert_eq!(after.revision, project.revision);
    assert_eq!(after.active_plan_id, project.active_plan_id);
    assert_eq!(
        list_project_plan_containers(&db, &project.id)
            .unwrap()
            .len(),
        1
    );
    assert_eq!(receipt_count(&db, &project.id), 0);
    let lookup = find_created_project_plan(&db, &project.id, "commit").unwrap();
    assert_eq!(
        serde_json::to_value(&lookup).unwrap(),
        serde_json::json!({"status": "not_created"})
    );
    db.with_conn(|conn| Ok(conn.execute_batch("DROP TRIGGER fail_receipt_commit;")?))
        .unwrap();
    create_active_project_plan(&db, &project.id, project.revision, "commit").unwrap();
    assert_eq!(receipt_count(&db, &project.id), 1);
}

#[test]
fn archive_rejects_new_create_and_receipt_cannot_resolve_another_project_plan() {
    let db = Db::open_in_memory().unwrap();
    let project = root(&db, "owned");
    let other = root(&db, "foreign");
    let created =
        create_active_project_plan(&db, &project.id, project.revision, "owned-token").unwrap();
    let archived = archive_project(&db, &project.id, true).unwrap();
    assert!(matches!(
        create_active_project_plan(&db, &project.id, archived.revision, "new"),
        Err(AppError::Validation(_))
    ));
    assert_eq!(receipt_count(&db, &project.id), 1);
    assert_eq!(
        create_active_project_plan(&db, &project.id, project.revision, "owned-token")
            .unwrap()
            .id,
        created.id,
        "archived-project replay is read-only"
    );
    let foreign_plan = other.active_plan_id.unwrap();
    db.with_conn(|conn| {
        conn.execute(
            "UPDATE project_events SET payload_json=?1 WHERE id=?2",
            params![
                serde_json::json!({"planId": foreign_plan}).to_string(),
                plan_creation_receipt_key(&project.id, "owned-token")?
            ],
        )?;
        Ok(())
    })
    .unwrap();
    assert!(matches!(
        find_created_project_plan(&db, &project.id, "owned-token"),
        Err(AppError::Validation(_))
    ));
    assert!(matches!(
        create_active_project_plan(&db, &project.id, archived.revision, "owned-token"),
        Err(AppError::Validation(_))
    ));
    assert_eq!(receipt_count(&db, &other.id), 0);
}

#[test]
fn restore_respects_ownership_archive_gate_and_explicit_activation() {
    let db = Db::open_in_memory().unwrap();
    let project = root(&db, "restore");
    let other = root(&db, "other");
    let old_id = project.active_plan_id.clone().unwrap();
    let current =
        create_active_project_plan(&db, &project.id, project.revision, "restore-token").unwrap();
    archive_plan(&db, &old_id, true).unwrap();
    assert!(matches!(
        find_created_project_plan(&db, &other.id, "restore-token").unwrap(),
        ProjectPlanCreateReceipt::NotCreated
    ));
    assert!(matches!(
        restore_project_plan(&db, &other.id, &old_id, other.revision, true),
        Err(AppError::Validation(_))
    ));
    assert!(matches!(
        select_project_plan(&db, &other.id, &old_id, other.revision),
        Err(AppError::Validation(_))
    ));
    let after = get_project(&db, &project.id).unwrap();
    let archived = list_project_plan_containers(&db, &project.id)
        .unwrap()
        .into_iter()
        .find(|plan| plan.id == old_id)
        .unwrap();
    assert!(archived.archived);
    let restored = restore_project_plan(&db, &project.id, &old_id, after.revision, false).unwrap();
    assert!(!restored.archived && !restored.is_active);
    assert_eq!(restored.revision, archived.revision + 1);
    let root_after = get_project(&db, &project.id).unwrap();
    assert_eq!(root_after.active_plan_id, Some(current.id.clone()));
    assert_eq!(root_after.revision, after.revision);

    archive_plan(&db, &old_id, true).unwrap();
    let activated = restore_project_plan(&db, &project.id, &old_id, after.revision, true).unwrap();
    assert!(!activated.archived && activated.is_active);
    let root_after = get_project(&db, &project.id).unwrap();
    assert_eq!(root_after.active_plan_id, Some(old_id));
    assert_eq!(root_after.revision, after.revision + 1);

    archive_plan(&db, &current.id, true).unwrap();
    let archived_root = archive_project(&db, &project.id, true).unwrap();
    assert!(matches!(
        archive_plan(&db, &current.id, false), // Compatibility planning entry shares the gate.
        Err(AppError::Validation(_))
    ));
    assert!(matches!(
        restore_project_plan(
            &db,
            &project.id,
            &activated.id,
            archived_root.revision,
            true
        ),
        Err(AppError::Validation(_))
    ));
}

fn whole_plan_detach_fixture() -> Db {
    let db = Db::open_in_memory().unwrap();
    db.with_transaction(|conn| {
        conn.execute_batch(
            "INSERT INTO workspace_projects(id,name,kind,status,created_at,updated_at)
                 VALUES ('detach-root','Dev','development','active','t0','t0'),('detach-other','Other','development','active','t0','t0');
             INSERT INTO planning_projects(id,name,workspace_project_id,archived,is_active,created_at,updated_at)
                 VALUES ('detach-old','History','detach-root',1,0,'t0','t0'),('detach-current','Current','detach-root',0,1,'t0','t0'),
                        ('detach-external','Outside','detach-other',0,1,'t0','t0');
             UPDATE workspace_projects SET active_plan_id='detach-current' WHERE id='detach-root';
             UPDATE workspace_projects SET active_plan_id='detach-external' WHERE id='detach-other';
             INSERT INTO planning_milestones(id,project_id,name,kind,created_at,updated_at)
                 VALUES ('detach-phase','detach-old','Old phase','phase','t0','t0'),
                        ('detach-keep','detach-current','Current phase','phase','t0','t0'),
                        ('detach-x-phase','detach-external','Other phase','phase','t0','t0');
             INSERT INTO project_capabilities(id,name,created_at,updated_at)
                 VALUES ('detach-cap','Capability','t0','t0'),('detach-cap-bad','Legacy','t0','t0'),('detach-cap-keep','Keep','t0','t0');
             INSERT INTO project_capability_requirements(id,project_id,capability_id,phase_id,status,impact,created_at,updated_at,revision)
                 VALUES ('detach-req','detach-root','detach-cap','detach-phase','open','Original','t0','t0',3),
                        ('detach-req-bad','detach-root','detach-cap-bad','missing-phase','open','Legacy','t0','t0',11),
                        ('detach-req-keep','detach-root','detach-cap-keep','detach-keep','open','Keep','t0','t0',7),
                        ('detach-req-external','detach-other','detach-cap','detach-x-phase','open','Outside','t0','t0',5);
             INSERT INTO project_deliverables(id,project_id,phase_id,title,target_path,status,evidence,produced_at,accepted_at,created_at,updated_at,revision,submitted_at,review_note)
                 VALUES ('detach-del','detach-root','detach-phase','Editable','artifact','planned','Original',NULL,NULL,'t0','t0',4,NULL,''),
                        ('detach-accepted','detach-root','detach-phase','Accepted','proof','accepted','Proof','t0','t0','t0','t0',8,'t0','Reviewer note'),
                        ('detach-del-bad','detach-root','missing-phase','Legacy','legacy','planned','Legacy',NULL,NULL,'t0','t0',12,NULL,''),
                        ('detach-del-keep','detach-root','detach-keep','Keep','keep','planned','Keep',NULL,NULL,'t0','t0',6,NULL,''),
                        ('detach-del-external','detach-other','detach-x-phase','Outside','outside','planned','Outside',NULL,NULL,'t0','t0',9,NULL,'');
             INSERT INTO project_events(id,project_id,kind,summary,payload_json,created_at)
                 VALUES ('detach-history','detach-root','deliverable_accepted','Accepted proof','{}','t0');"
        )?;
        Ok(())
    }).unwrap();
    db
}

fn whole_plan_detach_snapshot(db: &Db) -> Vec<Vec<Vec<rusqlite::types::Value>>> {
    db.with_read(|conn| {
        let mut snapshot = Vec::new();
        for table in [
            "workspace_projects",
            "planning_projects",
            "planning_milestones",
            "project_capabilities",
            "project_capability_requirements",
            "project_deliverables",
            "project_events",
            "task_plan_links",
            "workspace_task_links",
            "plan_dependencies",
        ] {
            let mut stmt = conn.prepare(&format!("SELECT * FROM {table} ORDER BY 1,2"))?;
            let n = stmt.column_count();
            let rows = stmt.query_map([], |row| {
                (0..n)
                    .map(|i| row.get(i))
                    .collect::<rusqlite::Result<Vec<rusqlite::types::Value>>>()
            })?;
            snapshot.push(rows.collect::<rusqlite::Result<Vec<_>>>()?);
        }
        Ok(snapshot)
    })
    .unwrap()
}

fn detach_phase_and_revision(db: &Db, table: &str, id: &str) -> (Option<String>, i64) {
    db.with_read(|conn| {
        Ok(conn.query_row(
            &format!("SELECT phase_id,revision FROM {table} WHERE id=?1"),
            [id],
            |row| Ok((row.get(0)?, row.get(1)?)),
        )?)
    })
    .unwrap()
}

#[test]
fn whole_plan_delete_invalidates_stale_detached_requirement_and_deliverable_edits() {
    let db = whole_plan_detach_fixture();
    delete_plan(&db, "detach-old").unwrap();

    let stale_req = CapabilityRequirementPatch {
        expected_revision: 3,
        necessity: None,
        target_level: None,
        assessment_level: None,
        status: None,
        impact: Some("Stale impact".into()),
        alternative: None,
        phase_id: Some(Some("detach-keep".into())),
        sort_order: None,
    };
    let stale_del = DeliverablePatch {
        expected_revision: 4,
        title: Some("Stale title".into()),
        kind: None,
        phase_id: Some(Some("detach-keep".into())),
        target_path: None,
        external_url: None,
        evidence: None,
        sort_order: None,
    };
    let before = whole_plan_detach_snapshot(&db);
    assert!(matches!(
        db.with_transaction(|conn| update_capability_requirement_tx(
            conn,
            "detach-root",
            "detach-req",
            &stale_req
        )),
        Err(AppError::Conflict(_))
    ));
    assert!(matches!(
        db.with_transaction(|conn| update_deliverable_tx(
            conn,
            "detach-root",
            "detach-del",
            &stale_del
        )),
        Err(AppError::Conflict(_))
    ));
    assert_eq!(before, whole_plan_detach_snapshot(&db));
    for (table, id, phase, rev) in [
        ("project_capability_requirements", "detach-req", None, 4),
        (
            "project_capability_requirements",
            "detach-req-bad",
            None,
            12,
        ),
        (
            "project_capability_requirements",
            "detach-req-keep",
            Some("detach-keep"),
            7,
        ),
        (
            "project_capability_requirements",
            "detach-req-external",
            Some("detach-x-phase"),
            5,
        ),
        ("project_deliverables", "detach-del", None, 5),
        ("project_deliverables", "detach-accepted", None, 9),
        ("project_deliverables", "detach-del-bad", None, 13),
        (
            "project_deliverables",
            "detach-del-keep",
            Some("detach-keep"),
            6,
        ),
        (
            "project_deliverables",
            "detach-del-external",
            Some("detach-x-phase"),
            9,
        ),
    ] {
        assert_eq!(
            detach_phase_and_revision(&db, table, id),
            (phase.map(str::to_string), rev)
        );
    }
    let accepted=db.with_read(|conn| {
        conn.query_row(
            "SELECT status,evidence,review_note FROM project_deliverables WHERE id='detach-accepted'",
            [],
            |row|Ok((row.get::<_,String>(0)?,row.get::<_,String>(1)?,row.get::<_,String>(2)?))
        ).map_err(AppError::from)
    }).unwrap();
    assert_eq!(
        accepted,
        ("accepted".into(), "Proof".into(), "Reviewer note".into())
    );
    let current = db
        .with_read(|conn| {
            Ok(conn.query_row(
                "SELECT active_plan_id FROM workspace_projects WHERE id='detach-root'",
                [],
                |row| row.get::<_, String>(0),
            )?)
        })
        .unwrap();
    assert_eq!(current, "detach-current");

    let fresh_req = CapabilityRequirementPatch {
        expected_revision: 4,
        ..stale_req
    };
    let fresh_del = DeliverablePatch {
        expected_revision: 5,
        ..stale_del
    };
    let req = db
        .with_transaction(|conn| {
            update_capability_requirement_tx(conn, "detach-root", "detach-req", &fresh_req)
        })
        .unwrap();
    let del = db
        .with_transaction(|conn| {
            update_deliverable_tx(conn, "detach-root", "detach-del", &fresh_del)
        })
        .unwrap();
    assert_eq!(req.phase_id.as_deref(), Some("detach-keep"));
    assert_eq!(del.phase_id.as_deref(), Some("detach-keep"));
}

#[test]
fn whole_plan_delete_rolls_back_detach_revisions_on_final_failure() {
    let db = whole_plan_detach_fixture();
    db.with_transaction(|conn| {
        conn.execute_batch(
            "CREATE TRIGGER reject_detach_delete BEFORE DELETE ON planning_projects
            WHEN OLD.id='detach-old' BEGIN SELECT RAISE(ABORT,'Injected deletion failure'); END;",
        )?;
        Ok(())
    })
    .unwrap();
    let before = whole_plan_detach_snapshot(&db);
    assert!(delete_plan(&db, "detach-old").is_err());
    assert_eq!(before, whole_plan_detach_snapshot(&db));
}
