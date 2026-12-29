// Regression against actual migrated SQLite and the real public readers/writer.
use super::*;
use crate::development_lifecycle::{quality_queue, LifecycleRequest};
use sha2::{Digest, Sha256};

const STAMP: &str = "2026-12-25T12:34:56Z";
const CRITERION: &str = "Verified condition";

fn fixture() -> Db {
    let db = Db::open_in_memory().unwrap();
    db.with_transaction(|conn| {
        for root in ["root", "other-root"] {
            conn.execute(
                "INSERT INTO workspace_projects(id,name,kind,status,created_at,updated_at)
                 VALUES (?1,?1,'development','active',?2,?2)",
                params![root, STAMP],
            )?;
        }
        for (plan, root) in [
            ("plan", "root"),
            ("other-plan", "root"),
            ("outside-plan", "other-root"),
        ] {
            conn.execute(
                "INSERT INTO planning_projects(id,name,workspace_project_id,created_at,updated_at)
                 VALUES (?1,?1,?2,?3,?3)",
                params![plan, root, STAMP],
            )?;
        }
        for (feature, plan) in [
            ("a", "plan"),
            ("b", "plan"),
            ("c", "other-plan"),
            ("d", "outside-plan"),
        ] {
            conn.execute(
                "INSERT INTO planning_features(id,project_id,title,description,acceptance_criteria,created_at,updated_at)
                 VALUES (?1,?2,'Identical','desc',?3,?4,?4)",
                params![feature, plan, CRITERION, STAMP],
            )?;
        }
        Ok(())
    })
    .unwrap();
    db
}

fn request(scope: &Quality, operation: &str) -> AcceptanceInput {
    AcceptanceInput {
        operation_id: operation.into(),
        expected_revision: scope.revision,
        criteria_version: scope.criteria_version.clone(),
        scope_version: scope.scope_version.clone(),
        code_snapshot: "manual check".into(),
        results: vec![CriterionResult {
            criterion: CRITERION.into(),
            verdict: "blocked".into(),
            evidence_kind: String::new(),
            evidence_id: String::new(),
            note: "Human check required".into(),
            assertion_name: None,
        }],
        artifact: None,
    }
}

fn queue_state(db: &Db, root: &str, feature: &str) -> &'static str {
    quality_queue::read(
        db,
        &LifecycleRequest {
            workspace_project_id: root.into(),
            ..Default::default()
        },
    )
    .unwrap()
    .features
    .iter()
    .find(|entry| entry.r#ref.id == feature)
    .expect("fixture feature is visible in queue")
    .quality_state
}

fn stored_rows(db: &Db) -> Vec<Vec<Vec<rusqlite::types::Value>>> {
    db.with_read(|conn| {
        let mut stored = Vec::new();
        for table in [
            "development_feature_reviews",
            "development_lifecycle_operations",
        ] {
            let mut stmt = conn.prepare(&format!("SELECT * FROM {table} ORDER BY rowid"))?;
            let columns = stmt.column_count();
            let rows = stmt.query_map([], |row| {
                (0..columns)
                    .map(|i| row.get(i))
                    .collect::<rusqlite::Result<Vec<rusqlite::types::Value>>>()
            })?;
            stored.push(rows.collect::<rusqlite::Result<Vec<_>>>()?);
        }
        Ok(stored)
    })
    .unwrap()
}

#[test]
fn feature_scope_is_identity_bound_in_detail_queue_and_acceptance() {
    let db = fixture();
    let a = read(&db, "root", "a").unwrap();
    assert!(a.unavailable_sources.is_empty());
    let empty = stored_rows(&db);
    for (root, feature) in [("root", "b"), ("root", "c"), ("other-root", "d")] {
        let other = read(&db, root, feature).unwrap();
        assert_eq!(other.revision, a.revision);
        assert_eq!(other.criteria_version, a.criteria_version);
        assert_ne!(other.scope_version, a.scope_version);
        assert!(matches!(
            accept(
                &db,
                root,
                feature,
                &request(&a, &format!("wrong-{feature}"))
            ),
            Err(AppError::Conflict(_))
        ));
        assert_eq!(stored_rows(&db), empty);
        assert_eq!(queue_state(&db, root, feature), "unrecorded");
    }
    let b = read(&db, "root", "b").unwrap();
    let versions = db
        .with_read(|conn| quality_queue::versions(conn, "root", &["b".into(), "a".into()]))
        .unwrap();
    assert_eq!(versions.hashes.get("a"), Some(&a.scope_version));
    assert_eq!(versions.hashes.get("b"), Some(&b.scope_version));

    let input = request(&a, "valid-a");
    let a_id = accept(&db, "root", "a", &input).unwrap();
    let original = stored_rows(&db);
    assert_eq!(accept(&db, "root", "a", &input).unwrap(), a_id);
    assert!(matches!(
        accept(&db, "root", "b", &input),
        Err(AppError::Conflict(_))
    ));
    let mut changed = request(&a, "valid-a");
    changed.results[0].note = "Different submission".into();
    assert!(matches!(
        accept(&db, "root", "a", &changed),
        Err(AppError::Conflict(_))
    ));
    assert_eq!(stored_rows(&db), original);
    let b_id = accept(&db, "root", "b", &request(&b, "valid-b")).unwrap();
    assert_ne!(a_id, b_id);
    assert_eq!(queue_state(&db, "root", "a"), "current");
    assert_eq!(queue_state(&db, "root", "b"), "current");
    assert!(read(&db, "root", "a").unwrap().history[0].current);
    assert!(read(&db, "root", "b").unwrap().history[0].current);
}

#[test]
fn legacy_feature_scope_history_stays_readable_but_needs_new_review() {
    let db = fixture();
    let a = read(&db, "root", "a").unwrap();
    // Reconstruct the exact old content-only row input. This fixture has no
    // linked entities, repository probe or steps, so that was the entire hash.
    let legacy = db
        .with_read(|conn| {
            let (plan, payload): (String, String) = conn.query_row(
                "SELECT f.project_id,json_array(f.title,f.description,f.status,f.priority,f.milestone_id,f.target_date)
                 FROM planning_features f WHERE f.id='a'",
                [],
                |r| Ok((r.get(0)?, r.get(1)?)),
            )?;
            let mut old = Sha256::new();
            for field in ["feature", plan.as_str(), payload.as_str()] {
                old.update((field.len() as u64).to_be_bytes());
                old.update(field.as_bytes());
            }
            Ok(format!("{:x}", old.finalize()))
        })
        .unwrap();
    assert_ne!(legacy, a.scope_version);
    let mut old_input = request(&a, "legacy-op");
    old_input.scope_version = legacy;
    let actor = Actor::ui();
    let digest = links::request_digest(&("a", &old_input)).unwrap();
    let saved = vec![SavedCriterion {
        result: old_input.results[0].clone(),
        evidence_title: None,
        evidence_detail: None,
        evidence_at: None,
        assertion_status: None,
        artifact: None,
    }];
    db.with_transaction(|conn| {
        conn.execute(
            "INSERT INTO development_feature_reviews(id,workspace_project_id,feature_id,feature_revision,criteria_version,scope_version,code_snapshot,observed_head,results_json,actor,created_at)
             VALUES ('legacy','root','a',?1,?2,?3,?4,NULL,?5,?6,'2026-12-24T00:00:00Z')",
            params![
                old_input.expected_revision,
                old_input.criteria_version,
                old_input.scope_version,
                old_input.code_snapshot,
                serde_json::to_string(&saved)?,
                actor.id,
            ],
        )?;
        links::record_operation(conn, &actor, "root", &old_input.operation_id, "accept", &digest, &"legacy")?;
        Ok(())
    })
    .unwrap();
    let before = stored_rows(&db);
    let view = read(&db, "root", "a").unwrap();
    assert_eq!(view.history.len(), 1);
    assert_eq!(view.history[0].id, "legacy");
    assert_eq!(
        view.history[0].results[0].result.note,
        "Human check required"
    );
    assert!(!view.history[0].current);
    assert!(view.history[0].stale_reason.is_some());
    assert_eq!(queue_state(&db, "root", "a"), "stale");
    assert_eq!(accept(&db, "root", "a", &old_input).unwrap(), "legacy");
    let mut stale = request(&a, "fresh-op-old-token");
    stale.scope_version = old_input.scope_version.clone();
    assert!(matches!(
        accept(&db, "root", "a", &stale),
        Err(AppError::Conflict(_))
    ));
    assert_eq!(stored_rows(&db), before);

    let new_input = request(&view, "new-review");
    let current = accept(&db, "root", "a", &new_input).unwrap();
    assert_eq!(queue_state(&db, "root", "a"), "current");
    let updated = read(&db, "root", "a").unwrap();
    assert_eq!(updated.history.len(), 2);
    assert!(updated.history[0].current);
    assert_eq!(updated.history[0].id, current);
    assert_eq!(updated.history[1].id, "legacy");
    assert_eq!(stored_rows(&db)[0][0], before[0][0]);
    assert_eq!(stored_rows(&db)[1][0], before[1][0]);

    // Same-revision direct content change still invalidates the previous scope.
    db.with_transaction(|conn| {
        conn.execute(
            "UPDATE planning_features SET title='Changed' WHERE id='a'",
            [],
        )?;
        Ok(())
    })
    .unwrap();
    let changed = read(&db, "root", "a").unwrap();
    assert_eq!(changed.revision, view.revision);
    assert_ne!(changed.scope_version, view.scope_version);
    assert_eq!(queue_state(&db, "root", "a"), "stale");
    let rows = stored_rows(&db);
    assert_eq!(accept(&db, "root", "a", &new_input).unwrap(), current);
    assert!(matches!(
        accept(&db, "root", "a", &request(&view, "stale-new-op")),
        Err(AppError::Conflict(_))
    ));
    assert_eq!(stored_rows(&db), rows);
    accept(&db, "root", "a", &request(&changed, "newly-checked")).unwrap();
    assert_eq!(queue_state(&db, "root", "a"), "current");
}
