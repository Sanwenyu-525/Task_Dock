use super::*;
use crate::commands::project_workspace::workspace_project_save_impl;

#[test]
fn faction_membership_full_and_quick_restore_preserve_ids_and_upgrade_only_missing_columns() {
    let source = memdb();
    let project = workspace_project_save_impl(
        &source,
        None,
        "势力备份".into(),
        "novel".into(),
        None,
        None,
        None,
    )
    .unwrap()
    .id;
    source.with_transaction(|conn| {
        for (id, name) in [("old", "改名势力"), ("new", "原名"), ("a", "同名"), ("b", "同名")] {
            conn.execute("INSERT INTO novel_worldview_entries(id,project_id,kind,name,created_at,updated_at)
                VALUES(?1,?2,'faction',?3,'t','t')", params![id, project, name])?;
        }
        for (id, text, target) in [("bound", "原名", Some("old")), ("unbound", "原名", None),
            ("historical", " 原名 ", None), ("ambiguous", "同名", None), ("free", "独行", None)] {
            conn.execute("INSERT INTO novel_characters(id,project_id,name,faction,faction_entry_id,created_at,updated_at)
                VALUES(?1,?2,?1,?3,?4,'t','t')", params![id, project, text, target])?;
        }
        Ok(())
    }).unwrap();
    for kind in [BackupKind::Full, BackupKind::Quick] {
        let (path, _read, root) = write_then_read(&source, kind);
        let old = root.join("mixed-versions.jsonl");
        rewrite_lines(&path, &old, |lines| {
            for line in lines
                .iter_mut()
                .filter(|line| line["table"] == "novel_characters")
            {
                for row in line["rows"].as_array_mut().unwrap() {
                    if matches!(
                        row["id"].as_str(),
                        Some("historical" | "ambiguous" | "free")
                    ) {
                        assert!(row
                            .as_object_mut()
                            .unwrap()
                            .remove("faction_entry_id")
                            .is_some());
                    }
                }
            }
        });
        let target_root = root.join("restored");
        std::fs::create_dir(&target_root).unwrap();
        let db_path = target_root.join("task-dock.db");
        let target = Db::open(&db_path).unwrap();
        let result = restore_bundle(
            &target_root,
            &target,
            &old,
            &RestoreOptions {
                allow_partial: kind == BackupKind::Quick,
                ..Default::default()
            },
        )
        .unwrap();
        assert_eq!(result.state, RestoreState::Completed);
        drop(target);
        let reopened = Db::open(&db_path).unwrap();
        reopened.with_read(|conn| {
            for (id, text, expected) in [("bound", "原名", Some("old")), ("unbound", "原名", None),
                ("historical", " 原名 ", Some("new")), ("ambiguous", "同名", None), ("free", "独行", None)] {
                let (raw, actual): (String, Option<String>) = conn.query_row(
                    "SELECT faction,faction_entry_id FROM novel_characters WHERE project_id=?1 AND id=?2",
                    params![project, id], |row| Ok((row.get(0)?, row.get(1)?)),
                )?;
                assert_eq!((raw.as_str(), actual.as_deref()), (text, expected), "{id}");
            }
            let errors: i64 = conn.query_row("SELECT COUNT(*) FROM pragma_foreign_key_check", [], |r| r.get(0))?;
            assert_eq!(errors, 0);
            Ok(())
        }).unwrap();
        drop(reopened);
        drop(_read);
        std::fs::remove_dir_all(root).unwrap();
    }
}
