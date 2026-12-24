use rusqlite::params;
use task_dock_lib::db::Db;
use task_dock_lib::error::AppError;
use task_dock_lib::project_hub::service::{
    create_active_project_plan, list_project_plan_containers, select_project_plan,
};

fn setup() -> Db {
    let db = Db::open_in_memory().unwrap();
    db.with_transaction(|conn| {
        for id in ["root-a", "root-b", "root-archived"] {
            conn.execute(
                "INSERT INTO workspace_projects(id,name,kind,status,description,goal,created_at,updated_at)
                 VALUES (?1,?1,'general',?2,'','',?3,?3)",
                params![id,if id=="root-archived" {"archived"} else {"active"},"2026-12-04T00:00:00Z"],
            )?;
        }
        Ok(())
    }).unwrap();
    db
}
fn root(db: &Db, id: &str) -> (Option<String>, i64) {
    db.with_conn(|conn| {
        Ok(conn.query_row(
            "SELECT active_plan_id,revision FROM workspace_projects WHERE id=?1",
            [id],
            |row| Ok((row.get(0)?, row.get(1)?)),
        )?)
    })
    .unwrap()
}

#[test]
fn creates_and_activates_atomic_same_root_plan_and_preserves_other_plans() {
    let db = setup();
    let (initial, r) = root(&db, "root-a");
    assert!(initial.is_none());
    let first = create_active_project_plan(&db, "root-a", r, "req-first").unwrap();
    assert_ne!(first.id, first.project_id);
    assert_eq!(root(&db, "root-a"), (Some(first.id.clone()), r + 1));
    assert!(first.is_active);
    let foreign = create_active_project_plan(&db, "root-b", root(&db, "root-b").1, "req-foreign").unwrap();
    assert!(matches!(
        select_project_plan(&db, "root-a", &foreign.id, r + 1),
        Err(AppError::Validation(_))
    ));
    assert!(matches!(
        create_active_project_plan(&db, "root-a", r, "req-stale"),
        Err(AppError::Conflict(_))
    ));
    let second = create_active_project_plan(&db, "root-a", r + 1, "req-second").unwrap();
    let list = list_project_plan_containers(&db, "root-a").unwrap();
    assert_eq!(list.len(), 2);
    assert_eq!(list.iter().filter(|p| p.is_active).count(), 1);
    assert_eq!(list[0].id, second.id);
    assert_eq!(
        select_project_plan(&db, "root-a", &first.id, r + 2)
            .unwrap()
            .id,
        first.id
    );
    assert_eq!(root(&db, "root-a"), (Some(first.id), r + 3));
    assert_eq!(root(&db, "root-b").0, Some(foreign.id));
}

#[test]
fn repairs_missing_pointer_without_overwriting_valid_plan_revision_or_archived_roots() {
    let db = setup();
    let r = root(&db, "root-a").1;
    let first = create_active_project_plan(&db, "root-a", r, "req-repair").unwrap();
    db.with_conn(|conn| {
        conn.execute(
            "UPDATE workspace_projects SET active_plan_id=NULL WHERE id='root-a'",
            [],
        )?;
        Ok(())
    })
    .unwrap();
    assert!(root(&db, "root-a").0.is_none());
    let repaired = select_project_plan(&db, "root-a", &first.id, r + 1).unwrap();
    assert_eq!(repaired.revision, first.revision);
    assert_eq!(root(&db, "root-a"), (Some(first.id), r + 2));
    let r = root(&db, "root-archived").1;
    assert!(matches!(
        create_active_project_plan(&db, "root-archived", r, "req-archived"),
        Err(AppError::Validation(_))
    ));
    assert_eq!(root(&db, "root-archived"), (None, r));
    assert!(list_project_plan_containers(&db, "root-archived")
        .unwrap()
        .is_empty());
}
