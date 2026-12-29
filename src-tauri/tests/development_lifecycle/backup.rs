use super::{delivery, setup, Db};
use serde_json::Value;
use sha2::{Digest, Sha256};
use std::{
    fs,
    path::{Path, PathBuf},
};
use task_dock_lib::commands::{
    backup::{write_bundle, BackupKind, BackupSources},
    restore::{restore_bundle, RestoreOptions, RestoreState},
};

const TABLES: &[&str] = &[
    "collab_issue_feature_links",
    "collab_issue_task_links",
    "development_lifecycle_operations",
    "development_lifecycle_import_items",
    "development_feature_reviews",
    "development_schedules",
    "development_dependencies",
    "development_releases",
    "development_release_events",
    "development_release_retros",
];
struct Scratch(PathBuf);
impl Drop for Scratch {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.0);
    }
}

fn rows(db: &Db) -> Vec<Vec<String>> {
    db.with_read(|c| {
        assert_eq!(
            c.query_row("SELECT count(*) FROM pragma_foreign_key_check", [], |r| r
                .get::<_, i64>(
                0
            ))?,
            0
        );
        let mut out = Vec::new();
        for table in TABLES {
            let mut stmt = c.prepare(&format!("SELECT * FROM {table} ORDER BY rowid"))?;
            let cols = stmt.column_count();
            let values = stmt
                .query_map([], |row| {
                    let fields = (0..cols)
                        .map(|i| {
                            row.get_ref(i)
                                .map(task_dock_lib::commands::backup::value_to_json)
                        })
                        .collect::<Result<Vec<_>, _>>()?;
                    Ok(serde_json::to_string(&fields).unwrap())
                })?
                .collect::<Result<Vec<_>, _>>()?;
            out.push(values);
        }
        Ok(out)
    })
    .unwrap()
}
fn legacy(path: &Path, out: &Path) {
    let mut lines = fs::read_to_string(path)
        .unwrap()
        .lines()
        .map(|l| serde_json::from_str::<Value>(l).unwrap())
        .collect::<Vec<_>>();
    let mut footer = lines.pop().unwrap();
    lines[0]["registry"]
        .as_array_mut()
        .unwrap()
        .retain(|r| !TABLES.contains(&r["table"].as_str().unwrap_or("")));
    for table in TABLES {
        lines[0]["totals"].as_object_mut().unwrap().remove(*table);
        footer["counts"].as_object_mut().unwrap().remove(*table);
    }
    lines.retain(|r| !TABLES.contains(&r["table"].as_str().unwrap_or("")));
    let mut content = String::new();
    for line in lines {
        content += &serde_json::to_string(&line).unwrap();
        content.push('\n');
    }
    footer["sha256"] = Value::String(format!("{:x}", Sha256::digest(content.as_bytes())));
    content += &footer.to_string();
    content.push('\n');
    fs::write(out, content).unwrap();
}

#[test]
fn populated_lifecycle_full_quick_and_legacy_backups_restore_through_normal_service() {
    let source = setup();
    delivery::seed(&source);
    super::schedule::save_task_pair(&source);
    source.with_transaction(|db| {
        db.execute_batch(
            "INSERT INTO browser_groups(id,name,created_at,updated_at) VALUES ('reference','参考资料','before','before');
             INSERT INTO navigation_targets(id,display_name,target_type,app_key,url,created_at,updated_at,browser_group_id,browser_sort_order)
             VALUES ('reference-url','研发资料','url','docs','https://example.org','before','before','reference',3);
             INSERT INTO workspace_projects(id,name,kind,status,created_at,updated_at)
             VALUES ('book','作品','novel','active','before','before');
             INSERT INTO novel_chapters(id,project_id,title,created_at,updated_at) VALUES ('chapter','book','第一章','before','before');
             INSERT INTO novel_chapter_source_provenance(id,project_id,chapter_id,relative_path,section_key,last_imported_source_hash,last_synced_chapter_hash,imported_at,created_at,updated_at)
             VALUES ('origin','book','chapter','first.md','1','source','chapter','before','before','before');
             INSERT INTO novel_source_root_settings(id,project_id,folder_path,created_at,updated_at)
             VALUES ('local-source','book','C:/example/fixture','before','before');"
        )?;
        Ok(())
    }).unwrap();
    delivery::accept(&source, delivery::review(&source)).unwrap();
    let release = delivery::write(&source, "a", delivery::draft()).unwrap();
    delivery::write(&source, "a", delivery::publish(&release, 1)).unwrap();
    delivery::write(&source, "a", delivery::feedback(&release, 2)).unwrap();
    let expected = rows(&source);
    assert!(expected.iter().all(|v| !v.is_empty()));
    let scratch =
        Scratch(std::env::temp_dir().join(format!("td-lifecycle-backup-{}", uuid::Uuid::new_v4())));
    fs::create_dir(&scratch.0).unwrap();
    for kind in [BackupKind::Full, BackupKind::Quick] {
        let path = scratch.0.join(format!("{}.jsonl", kind.as_str()));
        write_bundle(&source, BackupSources::default(), &path, kind).unwrap();
        let root = scratch.0.join(kind.as_str());
        fs::create_dir(&root).unwrap();
        let target = Db::open(&root.join("restore.db")).unwrap();
        let result = restore_bundle(
            &root,
            &target,
            &path,
            &RestoreOptions {
                allow_partial: kind == BackupKind::Quick,
                ..Default::default()
            },
        )
        .unwrap();
        assert_eq!(result.state, RestoreState::Completed);
        assert_eq!(rows(&target), expected);
        target.with_read(|db| {
            let group: (String, i64) = db.query_row(
                "SELECT g.name,t.browser_sort_order FROM navigation_targets t JOIN browser_groups g ON g.id=t.browser_group_id WHERE t.id='reference-url'",
                [], |row| Ok((row.get(0)?, row.get(1)?)),
            )?;
            assert_eq!(group, ("参考资料".into(), 3));
            let source: String = db.query_row(
                "SELECT relative_path FROM novel_chapter_source_provenance WHERE chapter_id='chapter'", [], |row| row.get(0),
            )?;
            assert_eq!(source, "first.md");
            let local: i64 = db.query_row("SELECT count(*) FROM novel_source_root_settings", [], |row| row.get(0))?;
            assert_eq!(local, 0);
            Ok(())
        }).unwrap();
        if kind == BackupKind::Full {
            let old = scratch.0.join("legacy.jsonl");
            legacy(&path, &old);
            // Restore onto a populated target to exercise reverse-order cleanup and FK guards.
            let result = restore_bundle(&root, &target, &old, &RestoreOptions::default()).unwrap();
            assert_eq!(result.state, RestoreState::Completed);
            assert!(rows(&target).iter().all(Vec::is_empty));
            assert!(super::get_object(&target, &super::object("feature", "f1")).is_ok());
        }
    }
}
