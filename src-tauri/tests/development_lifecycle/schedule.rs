use super::*;
use task_dock_lib::development_lifecycle::roadmap::{read, save, ScheduleInput};

fn task(id: &str, pred: &[&str]) -> ScheduleInput {
    ScheduleInput {
        workspace_project_id: "a".into(),
        kind: "task".into(),
        id: id.into(),
        expected_revision: 0,
        expected_due_at: None,
        start_at: Some("2026-12-12T09:30:00+08:00".into()),
        predecessor_ids: pred.iter().map(|s| s.to_string()).collect(),
    }
}

pub(super) fn save_task_pair(db: &Db) {
    save(db, &task("t1", &["t2"])).unwrap();
}

#[test]
fn schedule_round_trips_checks_cycles_revision_and_preserves_shared_task() {
    let db = setup();
    save_task_pair(&db);
    assert!(matches!(
        save(&db, &task("t1", &[])),
        Err(AppError::Conflict(_))
    ));
    assert!(save(&db, &task("t2", &["t1"])).is_err());
    assert!(save(&db, &task("t2", &["t2"])).is_err());
    let page = read(&db, &request()).unwrap();
    let row = page.rows.iter().find(|r| r.id == "t1").unwrap();
    assert_eq!(row.schedule_revision, Some(1));
    assert_eq!(row.start_at.as_deref(), Some("2026-12-12T09:30:00+08:00"));
    assert_eq!(row.depends_on[0].id, "t2");
    assert!(row.depends_on[0].warning.is_none());
    assert!(page
        .rows
        .iter()
        .find(|r| r.id == "t2")
        .unwrap()
        .start_at
        .is_none());
    db.with_transaction(|c|{
        c.execute_batch("INSERT INTO workspace_task_links(project_id,task_id,created_at) VALUES ('b','t1','now');
          UPDATE tasks SET status='pending',due_at='2026-12-12T02:00:00Z' WHERE id='t2'")?;
        Ok(())
    }).unwrap();
    let other = read(
        &db,
        &LifecycleRequest {
            workspace_project_id: "b".into(),
            ..Default::default()
        },
    )
    .unwrap();
    let shared = other.rows.iter().find(|r| r.id == "t1").unwrap();
    assert!(shared.start_at.is_none() && shared.depends_on.is_empty());
    let filtered = read(
        &db,
        &LifecycleRequest {
            query: Some("实现预览".into()),
            ..request()
        },
    )
    .unwrap();
    let warning = filtered
        .rows
        .iter()
        .find(|r| r.id == "t1")
        .unwrap()
        .depends_on[0]
        .warning
        .as_deref()
        .unwrap();
    assert!(warning.contains("前置未完成") && warning.contains("晚于"));
    let mut clear = task("t1", &[]);
    clear.expected_revision = 1;
    clear.start_at = None;
    save(&db, &clear).unwrap();
    let page = read(&db, &request()).unwrap();
    let cleared = page.rows.iter().find(|r| r.id == "t1").unwrap();
    assert!(cleared.start_at.is_none() && cleared.depends_on.is_empty());
    assert_eq!(cleared.schedule_revision, Some(2));
}

#[test]
fn schedule_rejects_foreign_weak_archived_and_invalid_dates() {
    let db = setup();
    for id in ["foreign-task", "manual", "unlinked"] {
        assert!(save(&db, &task(id, &[])).is_err());
        assert!(save(&db, &task("t1", &[id])).is_err());
    }
    db.with_transaction(|c|{
        c.execute_batch("UPDATE tasks SET due_at='2026-12-12T01:00:00Z' WHERE id='t1';
          UPDATE planning_features SET target_date='2026-12-10' WHERE id='f1';
          INSERT INTO planning_features(id,project_id,title,created_at,updated_at) VALUES('f2','current','准备','a','a')")?;
        Ok(())
    }).unwrap();
    let mut t = task("t1", &[]);
    assert!(matches!(save(&db, &t), Err(AppError::Conflict(_))));
    t.expected_due_at = Some("2026-12-12T01:00:00Z".into());
    assert!(matches!(save(&db, &t), Err(AppError::Validation(_))));
    let mut f = ScheduleInput {
        kind: "feature".into(),
        expected_due_at: Some("2026-12-10".into()),
        ..task("f1", &["fold"])
    };
    f.start_at = Some("2026-12-08".into());
    assert!(matches!(save(&db, &f), Err(AppError::Forbidden(_))));
    f.predecessor_ids = vec!["f2".into()];
    for date in ["2026-02-30", "2026-12-11"] {
        f.start_at = Some(date.into());
        assert!(matches!(save(&db, &f), Err(AppError::Validation(_))));
    }
    f.start_at = Some("2026-12-10".into());
    save(&db, &f).unwrap();
    let page = read(&db, &request()).unwrap();
    assert_eq!(
        page.rows.iter().find(|r| r.id == "f1").unwrap().depends_on[0].title,
        "准备"
    );
    db.with_transaction(|c| {
        c.execute_batch(
            "DELETE FROM planning_features WHERE id='f2';
            UPDATE workspace_projects SET status='archived' WHERE id='a'",
        )?;
        Ok(())
    })
    .unwrap();
    assert!(matches!(save(&db, &f), Err(AppError::Forbidden(_))));
    let page = read(&db, &request()).unwrap();
    assert!(page.rows.iter().all(|r| r.schedule_revision.is_none()));
    assert!(page
        .rows
        .iter()
        .find(|r| r.id == "f1")
        .unwrap()
        .depends_on
        .is_empty());
}

#[test]
fn impact_reads_complete_scoped_component_and_detects_lost_membership() {
    use task_dock_lib::development_lifecycle::roadmap::impact;
    let db = setup();
    db.with_transaction(|c|{
        c.execute_batch("INSERT INTO tasks(id,title,status,created_at,updated_at) VALUES ('end','发布','pending','old','old');
            INSERT INTO workspace_task_links(project_id,task_id,created_at) VALUES ('a','end','old');
            UPDATE tasks SET status='pending' WHERE id='t2'")?;
        Ok(())
    }).unwrap();
    save_task_pair(&db);
    save(&db, &task("end", &["t1", "t2"])).unwrap();
    let rows = impact::read(&db, "a", "task", "t1").unwrap();
    assert_eq!(rows.len(), 3);
    assert_eq!(
        rows.iter().find(|r| r.id == "end").unwrap().predecessors,
        ["t1", "t2"]
    );
    assert!(impact::read(&db, "b", "task", "end").is_err());
    assert!(impact::read(&db, "a", "feature", "end").is_err());
    db.with_transaction(|c| {
        c.execute_batch(
            "DELETE FROM workspace_task_links WHERE project_id='a' AND task_id='t2';
            UPDATE workspace_projects SET status='archived' WHERE id='a'",
        )?;
        Ok(())
    })
    .unwrap();
    let rows = impact::read(&db, "a", "task", "end").unwrap();
    assert_eq!(rows.len(), 2);
    assert!(rows.iter().all(|r| r.missing == 1));
}

#[test]
fn impact_reads_feature_and_phase_dates_without_inventing_phase_status() {
    use task_dock_lib::development_lifecycle::roadmap::impact;
    let db = setup();
    super::delivery::seed(&db);
    db.with_transaction(|c|{
        c.execute_batch("INSERT INTO planning_milestones(id,project_id,name,kind,created_at,updated_at) VALUES('prev','current','设计','phase','a','a');
            INSERT INTO plan_dependencies VALUES('edge','a','phase','prev','now')")?;
        Ok(())
    }).unwrap();
    let rows = impact::read(&db, "a", "phase", "phase").unwrap();
    assert_eq!(rows.len(), 2);
    let phase = rows.iter().find(|r| r.id == "phase").unwrap();
    assert!(phase.status.is_none());
    assert_eq!(phase.start_at.as_deref(), Some("2026-12-10"));
    assert_eq!(phase.predecessors, ["prev"]);
    let feature = impact::read(&db, "a", "feature", "f1").unwrap();
    assert_eq!(feature.len(), 1);
    assert_eq!(feature[0].due_at.as_deref(), Some("2026-12-17"));
}
