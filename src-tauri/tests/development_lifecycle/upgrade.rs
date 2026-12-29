use rusqlite::Connection;
use task_dock_lib::db::{apply_migrations, migrations_for_test};

#[test]
fn a_populated_v125_database_applies_all_five_registered_migrations_in_order() {
    let db = Connection::open_in_memory().unwrap();
    db.execute_batch("PRAGMA foreign_keys=ON").unwrap();
    let migrations = migrations_for_test();
    let first = migrations.iter().position(|(v, _)| *v == 126).unwrap();
    let last = migrations.iter().position(|(v, _)| *v == 130).unwrap();
    assert_eq!(migrations[first - 1].0, 125);
    let versions: Vec<_> = migrations[first..=last].iter().map(|(v, _)| *v).collect();
    assert_eq!(versions, [126, 127, 128, 129, 130]);

    apply_migrations(&db, 0, &migrations[..first]).unwrap();
    db.execute_batch(
        "INSERT INTO workspace_projects(id,name,kind,status,created_at,updated_at)
         VALUES ('upgrade-project','历史开发项目','development','active','before','before');
         INSERT INTO project_goals(id,project_id,title,created_at,updated_at)
         VALUES ('upgrade-goal','upgrade-project','保留目标','before','before');
         INSERT INTO navigation_targets(id,display_name,target_type,app_key,url,created_at,updated_at)
         VALUES ('upgrade-url','关联资料','url','project','https://example.org','before','before');",
    )
    .unwrap();

    apply_migrations(&db, 125, &migrations[..=last]).unwrap();
    apply_migrations(&db, 130, &migrations[..=last]).unwrap();
    assert_eq!(
        db.pragma_query_value(None, "user_version", |r| r.get::<_, i64>(0))
            .unwrap(),
        130
    );
    let goal: (String, i64) = db
        .query_row(
            "SELECT title, revision FROM project_goals WHERE id='upgrade-goal'",
            [],
            |r| Ok((r.get(0)?, r.get(1)?)),
        )
        .unwrap();
    assert_eq!(goal, ("保留目标".into(), 1));
    let url: (Option<String>, i64) = db.query_row(
        "SELECT browser_group_id, browser_sort_order FROM navigation_targets WHERE id='upgrade-url'",
        [], |r| Ok((r.get(0)?, r.get(1)?)),
    ).unwrap();
    assert_eq!(url, (None, 0));
    for table in [
        "novel_import_conflicts",
        "browser_groups",
        "collab_issue_feature_links",
        "development_releases",
    ] {
        let exists: bool = db
            .query_row(
                "SELECT EXISTS(SELECT 1 FROM sqlite_master WHERE type='table' AND name=?1)",
                [table],
                |r| r.get(0),
            )
            .unwrap();
        assert!(exists, "missing migration table {table}");
    }
    assert_eq!(
        db.query_row("SELECT count(*) FROM pragma_foreign_key_check", [], |r| r
            .get::<_, i64>(
            0
        ))
        .unwrap(),
        0
    );
}

#[test]
fn v174_adds_empty_project_schedules_without_changing_existing_task_dates() {
    let db = Connection::open_in_memory().unwrap();
    db.execute_batch("PRAGMA foreign_keys=ON").unwrap();
    let migrations = migrations_for_test();
    let cut = migrations.iter().position(|(v, _)| *v == 174).unwrap();
    assert_eq!(migrations[cut - 1].0, 173);
    apply_migrations(&db, 0, &migrations[..cut]).unwrap();
    db.execute_batch(
        "INSERT INTO tasks(id,title,status,due_at,created_at,updated_at)
        VALUES('existing','共享任务','pending','2026-12-27T04:00:00Z','old','old')",
    )
    .unwrap();
    apply_migrations(&db, 173, &migrations[..=cut]).unwrap();
    apply_migrations(&db, 174, &migrations[..=cut]).unwrap();
    let state: (String, String, i64, i64) = db
        .query_row(
            "SELECT due_at,updated_at,(SELECT count(*) FROM development_schedules),
         (SELECT count(*) FROM development_dependencies) FROM tasks WHERE id='existing'",
            [],
            |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?)),
        )
        .unwrap();
    assert_eq!(state, ("2026-12-27T04:00:00Z".into(), "old".into(), 0, 0));
    assert_eq!(
        db.pragma_query_value(None, "user_version", |r| r.get::<_, i64>(0))
            .unwrap(),
        174
    );
}
