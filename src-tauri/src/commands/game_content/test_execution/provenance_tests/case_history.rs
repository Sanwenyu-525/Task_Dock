use super::integrity_restore::{execution_facts_snapshot, integrity_history_snapshot};
use super::*;

const HISTORY_GUARD: &str = include_str!("../schema_case_history.sql");

#[test]
fn existing_case_history_is_protected_without_blocking_project_cascade() {
    let f = Fixture::new();
    let request = f.request("protected-case-history");
    let run = game_test_execution_run_impl(&f.db, &f.project, &request.request_id)
        .unwrap()
        .receipt
        .unwrap()
        .run_id;
    recheck_artifact_evidence(&f.db, &f.project, &run).unwrap();
    let facts = execution_facts_snapshot(&f.db, &f.project, &run);
    let history = integrity_history_snapshot(&f.db, &f.project, &run);
    f.db.with_conn(|conn| {
        let error = conn
            .execute(
                "DELETE FROM game_test_cases WHERE project_id=?1 AND id=?2",
                params![f.project, f.case],
            )
            .unwrap_err();
        assert!(error.to_string().contains("execution history"));
        Ok(())
    })
    .unwrap();
    assert_eq!(execution_facts_snapshot(&f.db, &f.project, &run), facts);
    assert_eq!(integrity_history_snapshot(&f.db, &f.project, &run), history);
    crate::commands::project_workspace::workspace_project_delete_impl(&f.db, &f.project).unwrap();
    f.db.with_read(|conn| {
        for table in [
            "game_test_cases",
            "game_test_runs",
            "game_test_execution_requests",
            "game_test_execution_receipts",
        ] {
            let count: i64 = conn.query_row(
                &format!("SELECT COUNT(*) FROM {table} WHERE project_id=?1"),
                [&f.project],
                |row| row.get(0),
            )?;
            assert_eq!(count, 0, "project cascade must still remove {table}");
        }
        let violations: i64 =
            conn.query_row("SELECT COUNT(*) FROM pragma_foreign_key_check", [], |row| {
                row.get(0)
            })?;
        assert_eq!(violations, 0);
        Ok(())
    })
    .unwrap();
}

#[test]
fn guard_migration_preserves_legacy_rows_and_rolls_back_failed_installation() {
    let migrations = crate::db::migrations_for_test();
    let index = migrations
        .iter()
        .position(|(_, sql)| *sql == HISTORY_GUARD)
        .unwrap();
    let version = migrations[index].0;
    let conn = rusqlite::Connection::open_in_memory().unwrap();
    conn.execute_batch("PRAGMA foreign_keys=ON").unwrap();
    crate::db::apply_migrations(&conn, 0, &migrations[..index]).unwrap();
    let previous: i64 = conn
        .query_row("PRAGMA user_version", [], |row| row.get(0))
        .unwrap();
    conn.execute_batch(
        "INSERT INTO workspace_projects (id,name,kind,created_at,updated_at)
           VALUES ('history-upgrade','history','game','initial','initial');
         INSERT INTO game_content_objects (id,project_id,object_type,name,created_at,updated_at)
           VALUES ('history-object','history-upgrade','system','history','initial','initial');
         INSERT INTO game_test_cases (id,project_id,object_id,title,created_at,updated_at)
           VALUES ('history-case','history-upgrade','history-object','history','initial','initial');
         INSERT INTO game_test_runs
           (id,project_id,case_id,case_revision,case_snapshot_json,build_id,result,executed_at,created_at)
           VALUES ('history-run','history-upgrade','history-case',1,'{}','history-build','passed','initial','initial');",
    ).unwrap();
    let broken =
        format!("{HISTORY_GUARD}\nINSERT INTO missing_guard_installation_table VALUES (1);");
    assert!(crate::db::apply_migrations(&conn, previous, &[(version, broken.as_str())]).is_err());
    let after: i64 = conn
        .query_row("PRAGMA user_version", [], |row| row.get(0))
        .unwrap();
    assert_eq!(after, previous);
    let exists: bool = conn.query_row(
        "SELECT EXISTS(SELECT 1 FROM sqlite_master WHERE type='trigger' AND name='game_test_cases_preserve_run_history')",
        [], |row| row.get(0),
    ).unwrap();
    assert!(!exists, "failed migration must roll back the new guard");
    crate::db::apply_migrations(&conn, previous, migrations).unwrap();
    conn.execute_batch(
        "INSERT INTO game_test_cases (id,project_id,object_id,title,created_at,updated_at)
           VALUES ('unused-case','history-upgrade','history-object','unused','initial','initial');
         DELETE FROM game_test_cases WHERE id='unused-case';",
    )
    .unwrap();
    assert!(conn
        .execute("DELETE FROM game_test_cases WHERE id='history-case'", [])
        .is_err());
    let remaining: i64 = conn
        .query_row(
            "SELECT COUNT(*) FROM game_test_runs WHERE id='history-run'",
            [],
            |row| row.get(0),
        )
        .unwrap();
    assert_eq!(remaining, 1);
    conn.execute_batch(
        "DELETE FROM game_test_runs WHERE project_id='history-upgrade';
         DELETE FROM game_test_cases WHERE project_id='history-upgrade';",
    )
    .unwrap();
    let violations: i64 = conn
        .query_row("SELECT COUNT(*) FROM pragma_foreign_key_check", [], |row| {
            row.get(0)
        })
        .unwrap();
    assert_eq!(violations, 0);
}
