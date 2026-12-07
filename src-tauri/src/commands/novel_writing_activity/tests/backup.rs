use super::*;
use crate::commands::backup::{self, BackupKind, BackupSources};
use crate::commands::restore::{restore_bundle, RestoreOptions, RestoreState};
use std::path::PathBuf;

struct ScratchDir(PathBuf);
impl ScratchDir {
    fn new() -> Self {
        let root =
            std::env::temp_dir().join(format!("td-writing-activity-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir(&root).unwrap();
        Self(root)
    }
}
impl Drop for ScratchDir {
    fn drop(&mut self) {
        let _ = std::fs::remove_dir_all(&self.0);
    }
}

#[test]
fn full_and_quick_backup_restore_settings_and_deleted_chapter_activity() {
    let (db, project, chapter) = fixture();
    configure(&db, &project, true, "+00:00");
    chapters::novel_chapter_save_content_impl(&db, &chapter, "备份中的活动".into()).unwrap();
    chapters::novel_chapter_delete_impl(&db, &chapter).unwrap();
    db.with_transaction(|conn| {
        conn.execute(
            "INSERT INTO novel_writing_activity_cli_requests VALUES ('request',?1,'hash','{}',9999999999)",
            [&project],
        )?;
        Ok(())
    }).unwrap();
    let expected = serde_json::to_value(snapshot(&db, &project)).unwrap();
    let scratch = ScratchDir::new();
    for kind in [BackupKind::Full, BackupKind::Quick] {
        let path = scratch.0.join(format!("{}.jsonl", kind.as_str()));
        let written = backup::write_bundle(&db, BackupSources::default(), &path, kind).unwrap();
        assert_eq!(written.counts["novel_writing_activity_settings"], 1);
        assert_eq!(written.counts["novel_writing_activity_events"], 1);
        assert_eq!(written.counts["novel_writing_activity_cli_requests"], 0);
        let target_root = scratch.0.join(kind.as_str());
        std::fs::create_dir(&target_root).unwrap();
        let target = Db::open(&target_root.join("restore.db")).unwrap();
        let outcome = restore_bundle(
            &target_root,
            &target,
            &path,
            &RestoreOptions {
                allow_partial: kind == BackupKind::Quick,
                ..Default::default()
            },
        )
        .unwrap();
        assert_eq!(outcome.state, RestoreState::Completed);
        assert_eq!(
            serde_json::to_value(snapshot(&target, &project)).unwrap(),
            expected
        );
        assert_eq!(event_count(&target, &project), 1);
        target
            .with_read(|conn| {
                let count: i64 = conn.query_row(
                    "SELECT COUNT(*) FROM novel_writing_activity_cli_requests",
                    [],
                    |row| row.get(0),
                )?;
                assert_eq!(count, 0);
                Ok(())
            })
            .unwrap();
        assert!(chapters::novel_chapter_get_impl(&target, &chapter).is_err());
    }
}
