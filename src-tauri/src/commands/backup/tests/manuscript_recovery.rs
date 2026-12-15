//! 恢复检查点只留本机；Full/Quick 和恢复均不携带未确认正文。
use super::*;
use crate::commands::{
    novel_manuscript_recovery::{store, RecoveryWrite},
    project_workspace as workspace,
};

fn seed_recovery() -> (Db, String, String, RecoveryWrite) {
    let source = memdb();
    let project = workspace::workspace_project_save_impl(
        &source,
        None,
        "私有检查点".into(),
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
    workspace::novel_chapter_save_content_impl(&source, &chapter, "正式正文".into()).unwrap();
    let input = RecoveryWrite {
        project_id: project.clone(),
        chapter_id: chapter.clone(),
        id: uuid::Uuid::new_v4().to_string(),
        sequence: 1,
        base_sha256: workspace::content_sha256("正式正文"),
        content: "RECOVERY_PRIVATE_TEXT_DO_NOT_EXPORT".into(),
        selection_start: 0,
        selection_end: 0,
        scroll_top: 0.0,
    };
    source
        .with_transaction(|conn| store::write_in_conn(conn, &input))
        .unwrap();
    (source, project, chapter, input)
}

#[test]
fn recovery_drafts_are_empty_in_full_and_quick_and_never_restored() {
    let (source, project, chapter, input) = seed_recovery();
    assert!(EXTENDED_TABLES.contains(&"novel_manuscript_recovery_drafts"));
    assert!(is_local_transient_table("novel_manuscript_recovery_drafts"));
    for kind in [BackupKind::Full, BackupKind::Quick] {
        let (path, read, root) = write_then_read(&source, kind);
        assert!(spilled_rows(&read, "novel_manuscript_recovery_drafts").is_empty());
        assert!(!std::fs::read_to_string(&path)
            .unwrap()
            .contains(&input.content));
        let target = memdb();
        import_read(&target, &read).unwrap();
        assert_eq!(
            workspace::novel_chapter_get_impl(&target, &chapter)
                .unwrap()
                .content,
            "正式正文"
        );
        assert!(target
            .with_read(|conn| store::list_in_conn(conn, &project, &chapter))
            .unwrap()
            .is_empty());
        target
            .with_transaction(|conn| store::write_in_conn(conn, &input))
            .unwrap();
        import_read(&target, &read).unwrap();
        assert!(target
            .with_read(|conn| store::list_in_conn(conn, &project, &chapter))
            .unwrap()
            .is_empty());
        std::fs::remove_dir_all(root).unwrap();
    }
}

#[test]
fn pre_recovery_full_and_quick_bundles_restore_without_the_new_table() {
    const TABLE: &str = "novel_manuscript_recovery_drafts";
    let (source, project, chapter, input) = seed_recovery();
    for kind in [BackupKind::Full, BackupKind::Quick] {
        let (path, _, root) = write_then_read(&source, kind);
        for version in [1, 2, 3] {
            let legacy = root.join(format!("pre-v159-manifest-{version}.jsonl"));
            rewrite_lines(&path, &legacy, |lines| {
                lines.retain(|line| line["table"] != TABLE);
                let header = lines
                    .iter_mut()
                    .find(|line| line["record"] == "header")
                    .unwrap();
                header["manifest_version"] = json!(version);
                header["registry"]
                    .as_array_mut()
                    .unwrap()
                    .retain(|rule| rule["table"] != TABLE);
                for line in lines
                    .iter_mut()
                    .filter(|line| line["record"] == "integrity")
                {
                    line["counts"].as_object_mut().unwrap().remove(TABLE);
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
            assert_eq!(
                workspace::novel_chapter_get_impl(&target, &chapter)
                    .unwrap()
                    .content,
                "正式正文"
            );
            assert!(target
                .with_read(|conn| store::list_in_conn(conn, &project, &chapter))
                .unwrap()
                .is_empty());
            target
                .with_transaction(|conn| store::write_in_conn(conn, &input))
                .unwrap();
            assert_eq!(
                restore_bundle(&target_root, &target, &legacy, &options)
                    .unwrap()
                    .state,
                RestoreState::Completed
            );
            drop(target);
            let reopened = Db::open(&target_path).unwrap();
            assert_eq!(
                workspace::novel_chapter_get_impl(&reopened, &chapter)
                    .unwrap()
                    .content,
                "正式正文"
            );
            assert!(reopened
                .with_read(|conn| store::list_in_conn(conn, &project, &chapter))
                .unwrap()
                .is_empty());
            drop(reopened);
        }
        std::fs::remove_dir_all(root).unwrap();
    }
}

#[test]
fn declared_recovery_section_is_required_even_when_it_is_empty() {
    let (source, _, _, _) = seed_recovery();
    for kind in [BackupKind::Full, BackupKind::Quick] {
        let (path, _, root) = write_then_read(&source, kind);
        let broken = root.join("missing-declared-recovery-section.jsonl");
        rewrite_lines(&path, &broken, |lines| {
            lines.retain(|line| line["table"] != "novel_manuscript_recovery_drafts")
        });
        let error = read_bundle(&broken, &root.join("broken-staging"))
            .err()
            .expect("声明的空section缺失也必须拒绝");
        assert!(error
            .to_string()
            .contains("novel_manuscript_recovery_drafts"));
        std::fs::remove_dir_all(root).unwrap();
    }
}
