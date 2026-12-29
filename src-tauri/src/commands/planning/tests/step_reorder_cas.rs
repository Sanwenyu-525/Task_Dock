use super::*;

fn setup() -> Db {
    let db = memdb();
    db.with_transaction(|conn| {
        conn.execute_batch(
            "INSERT INTO workspace_projects(id,name,kind,status,created_at,updated_at)
               VALUES ('step-root','Dev','development','active','t0','t0'),
                      ('step-other-root','Other','development','active','t0','t0');
             INSERT INTO planning_projects(id,name,workspace_project_id,created_at,updated_at)
               VALUES ('step-plan','Plan','step-root','t0','t0'),
                      ('step-other-plan','Other plan','step-other-root','t0','t0');
             INSERT INTO planning_features(id,project_id,title,created_at,updated_at,revision)
               VALUES ('step-f','step-plan','Ordered','t0','t0',3),
                      ('step-gap','step-plan','Gapped order','t0','t0',5),
                      ('step-empty','step-plan','Empty','t0','t0',7),
                      ('step-foreign','step-other-plan','Other feature','t0','t0',11);
             INSERT INTO planning_feature_steps(id,feature_id,title,done,sort_order,created_at,updated_at)
               VALUES ('a','step-f','First',0,0,'t0','t0'),
                      ('b','step-f','Second',0,1,'t0','t0'),
                      ('c','step-f','Third',0,2,'t0','t0'),
                      ('ga','step-gap','Gap first',0,3,'t0','t0'),
                      ('gb','step-gap','Gap second',0,8,'t0','t0'),
                      ('foreign-step','step-foreign','Foreign',0,0,'t0','t0');",
        )?;
        Ok(())
    })
    .unwrap();
    db
}

fn feature(db: &Db, id: &str) -> PlanningFeature {
    db.with_read(|conn| load_feature_tx(conn, id)).unwrap()
}

fn ids(values: &[&str]) -> Vec<String> {
    values.iter().map(|id| id.to_string()).collect()
}

fn order(feature: &PlanningFeature) -> Vec<String> {
    feature.steps.iter().map(|step| step.id.clone()).collect()
}

fn snapshot(db: &Db) -> Vec<Vec<Vec<rusqlite::types::Value>>> {
    db.with_read(|conn| {
        let mut tables = Vec::new();
        for table in ["workspace_projects", "planning_projects", "planning_features", "planning_feature_steps", "planning_activity"] {
            let mut stmt = conn.prepare(&format!("SELECT * FROM {table} ORDER BY 1,2"))?;
            let n = stmt.column_count();
            tables.push(stmt.query_map([], |row| {
                (0..n).map(|i| row.get(i)).collect::<rusqlite::Result<Vec<rusqlite::types::Value>>>()
            })?.collect::<rusqlite::Result<Vec<_>>>()?);
        }
        Ok(tables)
    })
    .unwrap()
}

fn patch(revision: i64, title: &str) -> StepPatch {
    StepPatch {
        title: Some(title.to_string()),
        done: Some(true),
        expected_revision: Some(revision),
    }
}

#[test]
fn reordered_step_aggregate_invalidates_actual_stale_step_patch() {
    let db = setup();
    let before = feature(&db, "step-f");
    let reordered = reorder_steps_impl(&db, "step-f".into(), ids(&["c", "a", "b"])).unwrap();
    let frozen = snapshot(&db);
    let stale = update_step_impl(&db, "a".into(), patch(before.revision, "Stale title"));
    println!("before revision={}, after reorder revision={}, actual stale patch={stale:?}, unchanged={}", before.revision, reordered.revision, frozen == snapshot(&db));
    assert!(matches!(stale, Err(AppError::Conflict(_))));
    assert_eq!(snapshot(&db), frozen);
    assert_eq!(reordered.revision, before.revision + 1);
    assert_eq!(order(&reordered), ids(&["c", "a", "b"]));
    assert_ne!(reordered.updated_at, before.updated_at);
}

#[test]
fn fresh_step_write_after_reorder_still_updates_step_and_activity() {
    let db = setup();
    let reordered = reorder_steps_impl(&db, "step-f".into(), ids(&["c", "a", "b"])).unwrap();
    let next = update_step_impl(&db, "a".into(), patch(reordered.revision, "Fresh title")).unwrap();
    assert_eq!(next.revision, reordered.revision + 1);
    assert_eq!(order(&next), order(&reordered));
    let changed = next.steps.iter().find(|step| step.id == "a").unwrap();
    assert_eq!(changed.title, "Fresh title");
    assert!(changed.done);
    db.with_read(|conn| {
        let events: i64 = conn.query_row("SELECT count(*) FROM planning_activity WHERE feature_id='step-f' AND kind='step_done'", [], |row| row.get(0))?;
        assert_eq!(events, 1);
        Ok(())
    }).unwrap();
}

#[test]
fn same_order_same_values_and_empty_order_are_true_noops() {
    let db = setup();
    let before = snapshot(&db);
    let original = feature(&db, "step-f");
    let equal = reorder_steps_impl(&db, "step-f".into(), order(&original)).unwrap();
    assert_eq!(equal.revision, original.revision);
    assert_eq!(equal.updated_at, original.updated_at);
    assert_eq!(snapshot(&db), before);
    let empty = feature(&db, "step-empty");
    let empty_after = reorder_steps_impl(&db, "step-empty".into(), vec![]).unwrap();
    assert_eq!(empty_after.revision, empty.revision);
    assert_eq!(snapshot(&db), before);
}

#[test]
fn same_visible_order_normalizes_gapped_values_and_bumps_once() {
    let db = setup();
    let before = feature(&db, "step-gap");
    assert_eq!(before.steps.iter().map(|s|s.sort_order).collect::<Vec<_>>(), vec![3, 8]);
    let normalized = reorder_steps_impl(&db, "step-gap".into(), order(&before)).unwrap();
    assert_eq!(order(&normalized), order(&before));
    assert_eq!(normalized.steps.iter().map(|s|s.sort_order).collect::<Vec<_>>(), vec![0, 1]);
    assert_eq!(normalized.revision, before.revision + 1);
    let frozen = snapshot(&db);
    let no_op = reorder_steps_impl(&db, "step-gap".into(), order(&normalized)).unwrap();
    assert_eq!(no_op.revision, normalized.revision);
    assert_eq!(snapshot(&db), frozen);
}

#[test]
fn invalid_duplicate_foreign_missing_and_incomplete_step_orders_leave_all_state_intact() {
    let db = setup();
    let before = snapshot(&db);
    for bad in [ids(&["b", "b", "a"]), ids(&["a", "foreign-step", "c"]), ids(&["a", "b", "missing"])] {
        assert!(matches!(reorder_steps_impl(&db, "step-f".into(), bad), Err(AppError::Validation(_))));
        assert_eq!(snapshot(&db), before);
    }
    for bad in [ids(&["b", "a"]), vec![]] {
        assert!(matches!(reorder_steps_impl(&db, "step-f".into(), bad), Err(AppError::Conflict(_))));
        assert_eq!(snapshot(&db), before);
    }
    assert!(matches!(reorder_steps_impl(&db, "missing-feature".into(), vec![]), Err(AppError::Validation(_))));
    assert_eq!(snapshot(&db), before);
}

#[test]
fn archived_root_or_plan_blocks_even_equal_reorder_and_preserves_state() {
    for (table, command) in [("root", "UPDATE workspace_projects SET status='archived' WHERE id='step-root'"), ("plan", "UPDATE planning_projects SET archived=1 WHERE id='step-plan'")] {
        let db = setup();
        db.with_transaction(|conn| {conn.execute(command, [])?; Ok(())}).unwrap();
        let before = snapshot(&db);
        for requested in [ids(&["a", "b", "c"]), ids(&["c", "a", "b"])] {
            let result = reorder_steps_impl(&db, "step-f".into(), requested);
            assert!(matches!(result, Err(AppError::Forbidden(_))), "{table}: {result:?}");
            assert_eq!(snapshot(&db), before);
        }
    }
}

#[test]
fn feature_bump_failure_rolls_back_every_step_and_aggregate_row() {
    let db = setup();
    db.with_transaction(|conn| {
        conn.execute_batch("CREATE TRIGGER step_reorder_failure BEFORE UPDATE ON planning_features WHEN OLD.id='step-f' BEGIN SELECT RAISE(ABORT,'fixture aggregate update failed'); END;")?;
        Ok(())
    }).unwrap();
    let frozen = snapshot(&db);
    assert!(reorder_steps_impl(&db, "step-f".into(), ids(&["c", "a", "b"])).is_err());
    assert_eq!(snapshot(&db), frozen);
}

#[test]
fn add_update_and_delete_step_keep_existing_revision_behavior_and_foreign_feature() {
    let db = setup();
    let before = feature(&db, "step-f");
    let foreign = feature(&db, "step-foreign");
    let added = add_step_impl(&db, before.id.clone(), "Fourth".into(), Some(before.revision)).unwrap();
    assert_eq!(added.revision, before.revision + 1);
    let new_id = added.steps.last().unwrap().id.clone();
    let edited = update_step_impl(&db, new_id.clone(), patch(added.revision, "Edited")).unwrap();
    assert_eq!(edited.revision, added.revision + 1);
    let deleted = delete_step_impl(&db, new_id).unwrap();
    assert_eq!(deleted.revision, edited.revision + 1);
    assert_eq!(order(&deleted), order(&before));
    let other_after = feature(&db, "step-foreign");
    assert_eq!(other_after.revision, foreign.revision);
    assert_eq!(order(&other_after), order(&foreign));
    assert_eq!(other_after.updated_at, foreign.updated_at);
}
