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
    let wiki_index = migrations
        .iter()
        .position(|(version, _)| *version == 157)
        .unwrap();
    assert_eq!(version, 161);
    assert_eq!(migrations[wiki_index - 1].0, 156);
    let predecessor_versions: Vec<_> = migrations[wiki_index..index]
        .iter()
        .map(|(version, _)| *version)
        .collect();
    assert_eq!(predecessor_versions, vec![157, 158, 159, 160]);
    let conn = rusqlite::Connection::open_in_memory().unwrap();
    conn.execute_batch("PRAGMA foreign_keys=ON").unwrap();
    crate::db::apply_migrations(&conn, 0, &migrations[..wiki_index]).unwrap();
    let legacy_version: i64 = conn
        .query_row("PRAGMA user_version", [], |row| row.get(0))
        .unwrap();
    assert_eq!(legacy_version, 156);
    let wiki_exists: bool = conn.query_row(
        "SELECT EXISTS(SELECT 1 FROM sqlite_master WHERE type='table' AND name='knowledge_pages')",
        [], |row| row.get(0),
    ).unwrap();
    assert!(!wiki_exists);
    conn.execute_batch(
        "INSERT INTO workspace_projects (id,name,kind,created_at,updated_at)
           VALUES ('history-upgrade','history','game','initial','initial'),
                  ('history-novel','novel history','novel','initial','initial');
         INSERT INTO game_content_objects (id,project_id,object_type,name,created_at,updated_at)
           VALUES ('history-object','history-upgrade','system','history','initial','initial');
         INSERT INTO game_test_cases (id,project_id,object_id,title,created_at,updated_at)
           VALUES ('history-case','history-upgrade','history-object','history','initial','initial');
         INSERT INTO game_test_runs
           (id,project_id,case_id,case_revision,case_snapshot_json,build_id,result,executed_at,created_at)
           VALUES ('history-run','history-upgrade','history-case',1,'{}','history-build','passed','initial','initial');
         INSERT INTO novel_chapters (id,project_id,title,content,created_at,updated_at)
           VALUES ('history-chapter','history-novel','original chapter','original prose','initial','initial');
         INSERT INTO novel_worldview_entries (id,project_id,kind,name,created_at,updated_at)
           VALUES ('history-faction','history-novel','faction','unique faction','initial','initial');
         INSERT INTO novel_characters (id,project_id,name,faction,created_at,updated_at)
           VALUES ('history-character','history-novel','original character','unique faction','initial','initial');",
    ).unwrap();
    crate::db::apply_migrations(&conn, legacy_version, &migrations[..wiki_index + 1]).unwrap();
    let wiki_version: i64 = conn
        .query_row("PRAGMA user_version", [], |row| row.get(0))
        .unwrap();
    assert_eq!(wiki_version, 157);
    conn.execute_batch(
        "INSERT INTO knowledge_bases (id,name,created_at,updated_at)
           VALUES ('history-kb','history wiki','initial','initial');
         INSERT INTO knowledge_pages
           (id,kb_id,page_type,slug,title,content,revision,content_hash,created_at,updated_at)
           VALUES ('history-page','history-kb','source','history','original title',
             'original wiki content',3,'original-hash','initial','initial');",
    )
    .unwrap();
    crate::db::apply_migrations(&conn, wiki_version, &migrations[..wiki_index + 2]).unwrap();
    let goal_version: i64 = conn
        .query_row("PRAGMA user_version", [], |row| row.get(0))
        .unwrap();
    assert_eq!(goal_version, 158);
    conn.execute_batch(
        "UPDATE novel_chapters SET target_words=2400,goal_revision=3 WHERE id='history-chapter';",
    )
    .unwrap();
    crate::db::apply_migrations(&conn, goal_version, &migrations[..wiki_index + 3]).unwrap();
    let recovery_version: i64 = conn
        .query_row("PRAGMA user_version", [], |row| row.get(0))
        .unwrap();
    assert_eq!(recovery_version, 159);
    conn.execute_batch(
        "INSERT INTO novel_manuscript_recovery_drafts
           (id,project_id,chapter_id,sequence,base_sha256,content_sha256,content,content_bytes,
            selection_start,selection_end,scroll_top,updated_at)
           VALUES ('history-draft','history-novel','history-chapter',2,
             lower(hex(zeroblob(32))),lower(hex(zeroblob(32))),'local recovery',14,1,4,12.5,'initial');",
    )
    .unwrap();
    crate::db::apply_migrations(&conn, recovery_version, &migrations[..index]).unwrap();
    let previous: i64 = conn
        .query_row("PRAGMA user_version", [], |row| row.get(0))
        .unwrap();
    assert_eq!(previous, 160);
    let membership: String = conn
        .query_row(
            "SELECT faction_entry_id FROM novel_characters WHERE id='history-character'",
            [],
            |row| row.get(0),
        )
        .unwrap();
    assert_eq!(membership, "history-faction");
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
    let installed_version: i64 = conn
        .query_row("PRAGMA user_version", [], |row| row.get(0))
        .unwrap();
    assert_eq!(installed_version, migrations.last().unwrap().0);
    crate::db::apply_migrations(&conn, installed_version, migrations).unwrap();
    let wiki: (String, String, i64, String) = conn.query_row(
        "SELECT title,content,revision,content_hash FROM knowledge_pages WHERE id='history-page'",
        [], |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?, row.get(3)?)),
    ).unwrap();
    assert_eq!(
        wiki,
        (
            "original title".into(),
            "original wiki content".into(),
            3,
            "original-hash".into(),
        )
    );
    let chapter: (String, String, i64, i64) = conn.query_row(
        "SELECT title,content,target_words,goal_revision FROM novel_chapters WHERE id='history-chapter'",
        [], |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?, row.get(3)?)),
    ).unwrap();
    assert_eq!(
        chapter,
        ("original chapter".into(), "original prose".into(), 2400, 3)
    );
    let recovery: (String, i64, i64, i64, f64) = conn
        .query_row(
            "SELECT content,sequence,selection_start,selection_end,scroll_top
           FROM novel_manuscript_recovery_drafts WHERE id='history-draft'",
            [],
            |row| {
                Ok((
                    row.get(0)?,
                    row.get(1)?,
                    row.get(2)?,
                    row.get(3)?,
                    row.get(4)?,
                ))
            },
        )
        .unwrap();
    assert_eq!(recovery, ("local recovery".into(), 2, 1, 4, 12.5));
    let character: (String, String, String) = conn.query_row(
        "SELECT name,faction,faction_entry_id FROM novel_characters WHERE id='history-character'",
        [], |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?)),
    ).unwrap();
    assert_eq!(
        character,
        (
            "original character".into(),
            "unique faction".into(),
            membership
        )
    );
    conn.execute_batch(
        "INSERT INTO game_test_cases (id,project_id,object_id,title,created_at,updated_at)
           VALUES ('unused-case','history-upgrade','history-object','unused','initial','initial');
         DELETE FROM game_test_cases WHERE id='unused-case';",
    )
    .unwrap();
    assert!(conn
        .execute("DELETE FROM game_test_cases WHERE id='history-case'", [])
        .unwrap_err()
        .to_string()
        .contains("execution history"));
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
