//! 章节目标和本机恢复草稿的独立迁移兼容检查。
use super::*;

const RECOVERY_TABLE: &str = "novel_manuscript_recovery_drafts";
const PRIVATE_TEXT: &str = "RECOVERY_PRIVATE_TEXT_DO_NOT_EXPORT";

fn seed_schema_rows(db: &Db) {
    db.with_conn(|conn| {
        conn.execute_batch(
            "INSERT INTO workspace_projects(id,name,kind,created_at,updated_at)
               VALUES ('migration-project','迁移备份','novel','initial','initial');
             INSERT INTO novel_chapters(id,project_id,title,content,target_words,goal_revision,created_at,updated_at)
               VALUES ('migration-chapter','migration-project','章','正式正文',3000,3,'initial','initial');",
        )?;
        conn.execute(
            "INSERT INTO novel_manuscript_recovery_drafts
              (id,project_id,chapter_id,sequence,base_sha256,content_sha256,content,content_bytes,
               selection_start,selection_end,scroll_top,updated_at)
             VALUES ('local-recovery','migration-project','migration-chapter',1,?1,?1,?2,?3,0,0,0,'initial')",
            params!["0".repeat(64), PRIVATE_TEXT, PRIVATE_TEXT.len() as i64],
        )?;
        Ok(())
    })
    .unwrap();
}

fn assert_restored(db: &Db, legacy_goal: bool) {
    db.with_read(|conn| {
        let row: (String, Option<i64>, i64) = conn.query_row(
            "SELECT content,target_words,goal_revision FROM novel_chapters WHERE id='migration-chapter'",
            [],
            |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?)),
        )?;
        assert_eq!(row.0, "正式正文");
        assert_eq!((row.1, row.2), if legacy_goal { (None, 0) } else { (Some(3000), 3) });
        let drafts: i64 = conn.query_row(
            "SELECT COUNT(*) FROM novel_manuscript_recovery_drafts", [], |row| row.get(0),
        )?;
        assert_eq!(drafts, 0);
        let foreign_keys: i64 = conn.query_row(
            "SELECT COUNT(*) FROM pragma_foreign_key_check", [], |row| row.get(0),
        )?;
        assert_eq!(foreign_keys, 0);
        Ok(())
    })
    .unwrap();
}

#[test]
fn chapter_goal_columns_roundtrip_full_quick_and_default_for_legacy_rows() {
    let source = memdb();
    seed_schema_rows(&source);
    for kind in [BackupKind::Full, BackupKind::Quick] {
        let (path, read, root) = write_then_read(&source, kind);
        let rows = spilled_rows(&read, "novel_chapters");
        assert_eq!(rows[0]["target_words"], 3000);
        assert_eq!(rows[0]["goal_revision"], 3);
        assert!(spilled_rows(&read, RECOVERY_TABLE).is_empty());
        assert!(!std::fs::read_to_string(&path)
            .unwrap()
            .contains(PRIVATE_TEXT));
        for legacy in [false, true] {
            let input = if legacy {
                let old = root.join("old-chapter-columns.jsonl");
                rewrite_lines(&path, &old, |lines| {
                    for section in lines
                        .iter_mut()
                        .filter(|line| line["table"] == "novel_chapters")
                    {
                        for row in section["rows"].as_array_mut().unwrap() {
                            let row = row.as_object_mut().unwrap();
                            assert!(row.remove("target_words").is_some());
                            assert!(row.remove("goal_revision").is_some());
                        }
                    }
                });
                old
            } else {
                path.clone()
            };
            let target_root = root.join(if legacy {
                "legacy-target"
            } else {
                "current-target"
            });
            std::fs::create_dir(&target_root).unwrap();
            let target_path = target_root.join("target.db");
            let target = Db::open(&target_path).unwrap();
            seed_schema_rows(&target);
            let options = RestoreOptions {
                allow_partial: kind == BackupKind::Quick,
                ..Default::default()
            };
            assert_eq!(
                restore_bundle(&target_root, &target, &input, &options)
                    .unwrap()
                    .state,
                RestoreState::Completed
            );
            assert_restored(&target, legacy);
            drop(target);
            let reopened = Db::open(&target_path).unwrap();
            assert_restored(&reopened, legacy);
            drop(reopened);
        }
        drop(read);
        std::fs::remove_dir_all(root).unwrap();
    }
}

#[test]
fn pre_recovery_full_quick_backups_clear_local_drafts_without_the_new_section() {
    let source = memdb();
    seed_schema_rows(&source);
    for kind in [BackupKind::Full, BackupKind::Quick] {
        let (path, read, root) = write_then_read(&source, kind);
        for version in [1, 2, 3] {
            let old = root.join(format!("pre-recovery-{version}.jsonl"));
            rewrite_lines(&path, &old, |lines| {
                lines.retain(|line| line["table"] != RECOVERY_TABLE);
                let header = lines
                    .iter_mut()
                    .find(|line| line["record"] == "header")
                    .unwrap();
                header["manifest_version"] = json!(version);
                header["registry"]
                    .as_array_mut()
                    .unwrap()
                    .retain(|rule| rule["table"] != RECOVERY_TABLE);
                header["totals"]
                    .as_object_mut()
                    .unwrap()
                    .remove(RECOVERY_TABLE);
                for record in lines
                    .iter_mut()
                    .filter(|line| line["record"] == "integrity")
                {
                    record["counts"]
                        .as_object_mut()
                        .unwrap()
                        .remove(RECOVERY_TABLE);
                }
            });
            let target_root = root.join(format!("old-target-{version}"));
            std::fs::create_dir(&target_root).unwrap();
            let target_path = target_root.join("target.db");
            let target = Db::open(&target_path).unwrap();
            seed_schema_rows(&target);
            assert_eq!(
                restore_bundle(
                    &target_root,
                    &target,
                    &old,
                    &RestoreOptions {
                        allow_partial: kind == BackupKind::Quick,
                        ..Default::default()
                    }
                )
                .unwrap()
                .state,
                RestoreState::Completed
            );
            assert_restored(&target, false);
            drop(target);
            let reopened = Db::open(&target_path).unwrap();
            assert_restored(&reopened, false);
            drop(reopened);
        }
        drop(read);
        std::fs::remove_dir_all(root).unwrap();
    }
}

#[test]
fn declared_recovery_section_missing_rejects_before_restore() {
    let source = memdb();
    seed_schema_rows(&source);
    for kind in [BackupKind::Full, BackupKind::Quick] {
        let (path, read, root) = write_then_read(&source, kind);
        let broken = root.join("missing-declared-recovery.jsonl");
        rewrite_lines(&path, &broken, |lines| {
            lines.retain(|line| line["table"] != RECOVERY_TABLE);
        });
        let error = read_bundle(&broken, &root.join("broken-staging"))
            .err()
            .expect("声明的空 section 缺失必须拒绝");
        assert!(error.to_string().contains(RECOVERY_TABLE));
        drop(read);
        std::fs::remove_dir_all(root).unwrap();
    }
}
