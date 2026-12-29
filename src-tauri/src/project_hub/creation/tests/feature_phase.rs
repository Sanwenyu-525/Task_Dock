use super::*;
use crate::project_hub::service::create_project;
use serde_json::json;

#[test]
fn initial_unphased_feature_and_task_commit_once_and_read_back_without_a_phase() {
    let db = Db::open_in_memory().unwrap();
    let input: CreateProjectInput = serde_json::from_value(json!({
        "name": "initial-unphased", "kind": "development", "clientRequestId": "r56-d1",
        "features": [{"title":"unassigned feature","acceptance":"criterion","priority":"P1"}],
        "tasks":[{"title":"unassigned task","priority":2}]
    }))
    .unwrap();

    let first = create_project(&db, input.clone()).unwrap();
    let replay = create_project(&db, input).unwrap();
    assert_eq!(first.project.id, replay.project.id);
    assert_eq!(first.plan_id, replay.plan_id);
    assert!(first.phases.is_empty());
    assert_eq!(first.features.len(), 1);
    assert_eq!(first.tasks.len(), 1);
    assert_eq!(first.features[0].milestone_id, None);
    assert_eq!(first.features[0].acceptance_criteria, "criterion");
    assert_eq!(first.tasks[0].phase_id, None);
    assert_eq!(replay.features.len(), 1);
    assert_eq!(replay.tasks.len(), 1);
    assert_eq!(first.features[0].id, replay.features[0].id);
    assert_eq!(first.tasks[0].id, replay.tasks[0].id);
    db.with_read(|conn| {
        let stored: Option<String> = conn.query_row(
            "SELECT milestone_id FROM planning_features WHERE id=?1 AND project_id=?2",
            params![first.features[0].id, first.plan_id],
            |r| r.get(0),
        )?;
        assert_eq!(stored, None);
        assert!(!conn.prepare("PRAGMA foreign_key_check")?.exists([])?);
        Ok(())
    })
    .unwrap();
}

#[test]
fn optional_phase_in_a_mixed_draft_preserves_real_foreign_keys() {
    let db = Db::open_in_memory().unwrap();
    let input: CreateProjectInput = serde_json::from_value(json!({
        "name":"mixed phases","kind":"development","clientRequestId":"r56-d1-mixed",
        "phases":[{"name":"phase one"}],
        "features":[{"title":"with phase","phaseIndex":0},{"title":"without phase"}]
    }))
    .unwrap();
    let snapshot = create_project(&db, input).unwrap();
    assert_eq!(snapshot.phases.len(), 1);
    assert_eq!(snapshot.features.len(), 2);
    let assigned = snapshot
        .features
        .iter()
        .find(|f| f.title == "with phase")
        .unwrap();
    let unassigned = snapshot
        .features
        .iter()
        .find(|f| f.title == "without phase")
        .unwrap();
    assert_eq!(
        assigned.milestone_id.as_deref(),
        Some(snapshot.phases[0].id.as_str())
    );
    assert_eq!(unassigned.milestone_id, None);
    assert_eq!(snapshot.phases[0].feature_count, 1);
}
