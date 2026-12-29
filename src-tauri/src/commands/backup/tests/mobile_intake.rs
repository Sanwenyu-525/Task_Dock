//! 手机小说批注（v175）：收到的批注随 Full/Quick 保全，提交所有权映射只留本机。
use super::*;
use crate::commands::project_workspace as workspace;

const INTAKE: &str = "novel_mobile_intake";
const OWNERS: &str = "novel_mobile_submission_owners";
const SUBMISSION_ID: &str = "0b0f6a1e-8f2d-4c3b-9a57-1d2e3f4a5b6c";
const OWNER_DEVICE: &str = "OWNER_DEVICE_LOCAL_ONLY";

fn insert_owner(c: &rusqlite::Connection, device: &str) -> AppResult<()> {
    c.execute(
        "INSERT INTO novel_mobile_submission_owners
           (submission_kind, submission_id, device_id, payload_hash, accepted_at)
         VALUES ('excerpt', ?1, ?2, 'hash-local', '2026-12-27T08:00:00.000Z')",
        params![SUBMISSION_ID, device],
    )?;
    Ok(())
}

fn seed_intake() -> Db {
    let source = memdb();
    let project = workspace::workspace_project_save_impl(
        &source,
        None,
        "批注来源".into(),
        "novel".into(),
        None,
        None,
        None,
    )
    .unwrap()
    .id;
    let chapter =
        workspace::novel_chapter_save_impl(&source, None, project.clone(), None, "章".into(), None)
            .unwrap()
            .id;
    source
        .with_transaction(|c| {
            c.execute(
                "INSERT INTO novel_mobile_intake
                   (id, kind, snapshot_hash, project_id, chapter_id, paragraph_index,
                    excerpt_text, idea_text, client_saved_at, client_sent_at, received_at)
                 VALUES (?1, 'excerpt', 'hash-local', ?2, ?3, 4,
                         '灯塔眨了三下', '这里埋伏笔', 1, 2, '2026-12-27T08:00:00.000Z')",
                params![SUBMISSION_ID, project, chapter],
            )?;
            insert_owner(c, OWNER_DEVICE)
        })
        .unwrap();
    source
}

fn counts(db: &Db) -> (i64, i64) {
    db.with_conn(|c| {
        let intake: i64 =
            c.query_row("SELECT COUNT(*) FROM novel_mobile_intake", [], |r| r.get(0))?;
        let owners: i64 = c.query_row(
            "SELECT COUNT(*) FROM novel_mobile_submission_owners",
            [],
            |r| r.get(0),
        )?;
        Ok((intake, owners))
    })
    .unwrap()
}

#[test]
fn intake_is_portable_while_owners_stay_local_in_full_and_quick() {
    let source = seed_intake();
    assert!(EXTENDED_TABLES.contains(&INTAKE) && EXTENDED_TABLES.contains(&OWNERS));
    assert!(!is_local_transient_table(INTAKE));
    assert!(is_local_transient_table(OWNERS));
    for kind in [BackupKind::Full, BackupKind::Quick] {
        let (path, read, root) = write_then_read(&source, kind);
        let rows = spilled_rows(&read, INTAKE);
        assert_eq!(rows.len(), 1, "收到的批注必须随备份保全");
        assert_eq!(rows[0]["excerpt_text"], "灯塔眨了三下");
        assert!(
            spilled_rows(&read, OWNERS).is_empty(),
            "所有权映射不得进入备份"
        );
        assert!(!std::fs::read_to_string(&path)
            .unwrap()
            .contains(OWNER_DEVICE));

        let target = memdb();
        import_read(&target, &read).unwrap();
        assert_eq!(counts(&target), (1, 0));

        // 恢复成功不迁移设备授权：目标机原有所有权不被备份里的批注认领。
        target
            .with_transaction(|c| insert_owner(c, "target-local-device"))
            .unwrap();
        import_read(&target, &read).unwrap();
        assert_eq!(counts(&target), (1, 0));
        std::fs::remove_dir_all(root).unwrap();
    }
}

#[test]
fn pre_v175_full_and_quick_bundles_restore_without_the_intake_tables() {
    let source = seed_intake();
    for kind in [BackupKind::Full, BackupKind::Quick] {
        let (path, _, root) = write_then_read(&source, kind);
        for version in [1, 2, 3] {
            let legacy = root.join(format!("pre-v175-manifest-{version}.jsonl"));
            rewrite_lines(&path, &legacy, |lines| {
                lines.retain(|line| line["table"] != INTAKE && line["table"] != OWNERS);
                let header = lines
                    .iter_mut()
                    .find(|line| line["record"] == "header")
                    .unwrap();
                header["manifest_version"] = json!(version);
                header["registry"]
                    .as_array_mut()
                    .unwrap()
                    .retain(|rule| rule["table"] != INTAKE && rule["table"] != OWNERS);
                for line in lines
                    .iter_mut()
                    .filter(|line| line["record"] == "integrity")
                {
                    let table_counts = line["counts"].as_object_mut().unwrap();
                    table_counts.remove(INTAKE);
                    table_counts.remove(OWNERS);
                }
            });
            let target_root = root.join(format!("target-{version}"));
            std::fs::create_dir(&target_root).unwrap();
            let target_path = target_root.join("target.db");
            let target = Db::open(&target_path).unwrap();
            let options = RestoreOptions {
                allow_partial: kind == BackupKind::Quick,
                ..Default::default()
            };
            assert_eq!(
                restore_bundle(&target_root, &target, &legacy, &options)
                    .unwrap()
                    .state,
                RestoreState::Completed
            );
            assert_eq!(counts(&target), (0, 0));

            target
                .with_transaction(|c| {
                    c.execute(
                        "INSERT INTO novel_mobile_intake
                           (id, kind, snapshot_hash, project_id, chapter_id, excerpt_text,
                            client_saved_at, client_sent_at, received_at)
                         VALUES ('local-intake', 'excerpt', 'h', 'p', 'c', '本机批注',
                                 1, 2, '2026-12-27T08:00:00.000Z')",
                        [],
                    )?;
                    c.execute(
                        "INSERT INTO novel_mobile_submission_owners
                           (submission_kind, submission_id, device_id, payload_hash, accepted_at)
                         VALUES ('excerpt', 'local-intake', 'target-local-device', 'h',
                                 '2026-12-27T08:00:00.000Z')",
                        [],
                    )?;
                    Ok(())
                })
                .unwrap();
            assert_eq!(
                restore_bundle(&target_root, &target, &legacy, &options)
                    .unwrap()
                    .state,
                RestoreState::Completed
            );
            drop(target);
            let reopened = Db::open(&target_path).unwrap();
            // 旧包没有这两张表：正常成功恢复后本机行与所有权都不保留。
            assert_eq!(counts(&reopened), (0, 0));
        }
        std::fs::remove_dir_all(root).unwrap();
    }
}

#[test]
fn declared_empty_owner_section_is_required() {
    let source = seed_intake();
    for kind in [BackupKind::Full, BackupKind::Quick] {
        let (path, _, root) = write_then_read(&source, kind);
        let broken = root.join("missing-declared-owner-section.jsonl");
        rewrite_lines(&path, &broken, |lines| {
            lines.retain(|line| line["table"] != OWNERS)
        });
        let error = read_bundle(&broken, &root.join("broken-staging"))
            .err()
            .expect("声明的空 section 缺失也必须拒绝");
        assert!(error.to_string().contains(OWNERS));
        std::fs::remove_dir_all(root).unwrap();
    }
}
