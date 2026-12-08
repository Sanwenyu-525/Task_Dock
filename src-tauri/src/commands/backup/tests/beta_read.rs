//! 试读交付身份随 Full/Quick 恢复；正文快照不依赖旧数据目录中的受管 TXT。
use super::*;
use crate::agent_access::{Principal, Source};
use crate::commands::{
    novel_beta_read as beta, novel_exports as exports, novel_revisions as review,
    project_workspace as workspace,
};

const ORIGINAL: &str = "  交付时的第一章😀\n第二段。\n";
const DELETED: &str = "后来删除的原第二章\n\n原第一章\n\n嵌入同名标题。";

struct Scratch(PathBuf);
impl Drop for Scratch {
    fn drop(&mut self) {
        let _ = std::fs::remove_dir_all(&self.0);
    }
}

struct Fixture {
    db: Db,
    project: String,
    first: String,
    deleted: String,
    round: String,
    issue: String,
    export: exports::NovelExportDetail,
    root: Scratch,
}

fn fixture() -> Fixture {
    let root = Scratch(temp_dir("beta-read"));
    let source_root = root.0.join("source");
    std::fs::create_dir(&source_root).unwrap();
    let db = Db::open(&source_root.join("source.db")).unwrap();
    let project = workspace::workspace_project_save_impl(
        &db,
        None,
        "试读备份作品".into(),
        "novel".into(),
        None,
        None,
        None,
    )
    .unwrap()
    .id;
    let mut chapters = Vec::new();
    for (title, body) in [("原第一章", ORIGINAL), ("原第二章", DELETED)] {
        let chapter = workspace::novel_chapter_save_impl(
            &db,
            None,
            project.clone(),
            None,
            title.into(),
            None,
        )
        .unwrap();
        workspace::novel_chapter_save_content_impl(&db, &chapter.id, body.into()).unwrap();
        chapters.push(chapter.id);
    }
    let first = chapters.remove(0);
    let deleted = chapters.remove(0);
    let export = exports::create_export_impl(&db, &project, &Principal::local(Source::Ui)).unwrap();
    let round = beta::round_create_impl(&db, &project, &export.record.id, "原读者")
        .unwrap()
        .id;
    let mut feedback = Vec::new();
    for chapter in [&first, &deleted] {
        feedback.push(
            beta::feedback_create_impl(
                &db,
                &project,
                &round,
                Some(chapter),
                "原反馈",
                "请核对原交付正文。",
            )
            .unwrap()
            .id,
        );
    }
    let review_round = review::review_round_save_impl(
        &db,
        &project,
        None,
        serde_json::from_value(json!({"name":"试读审校", "scopeKind":"book"})).unwrap(),
    )
    .unwrap()
    .id;
    let issue = beta::feedback_convert_impl(&db, &project, &feedback[0], &review_round)
        .unwrap()
        .issue_id;
    workspace::novel_chapter_save_impl(
        &db,
        Some(first.clone()),
        project.clone(),
        None,
        "改名后的第一章".into(),
        None,
    )
    .unwrap();
    workspace::novel_chapter_save_content_impl(&db, &first, "恢复时的现行正文".into()).unwrap();
    db.with_conn(|conn| {
        conn.execute("DELETE FROM novel_chapters WHERE id=?1", [&deleted])?;
        Ok(())
    })
    .unwrap();
    Fixture {
        db,
        project,
        first,
        deleted,
        round,
        issue,
        export,
        root,
    }
}

fn assert_restored_originals(db: &Db, f: &Fixture) {
    let snapshot = beta::snapshot_impl(db, &f.project).unwrap();
    assert_eq!(snapshot.rounds.len(), 1);
    assert_eq!(snapshot.rounds[0].id, f.round);
    assert_eq!(snapshot.rounds[0].export_id, f.export.record.id);
    assert_eq!(snapshot.feedback.len(), 2);
    assert!(snapshot
        .feedback
        .iter()
        .any(|row| row.chapter_id.as_deref() == Some(&f.deleted)));
    let original = beta::original_get_impl(db, &f.project, &f.round, &f.first).unwrap();
    let manifest = f
        .export
        .chapters
        .iter()
        .find(|chapter| chapter.chapter_id == f.first)
        .unwrap();
    assert_eq!(original.content.as_deref(), Some(ORIGINAL));
    assert_eq!(original.read_from.as_deref(), Some("snapshot"));
    assert_eq!(original.chapter_title, "原第一章");
    assert_eq!(
        original.current_chapter_title.as_deref(),
        Some("改名后的第一章")
    );
    assert_eq!(original.revision_id, manifest.revision_id);
    assert_eq!(original.revision_no, manifest.revision_no);
    assert_eq!(original.content_sha256, manifest.content_sha256);
    assert!(original.unavailable_reason.is_none());
    let unavailable = beta::original_get_impl(db, &f.project, &f.round, &f.deleted).unwrap();
    assert_eq!(unavailable.chapter_state, "deleted");
    assert_eq!(unavailable.chapter_title, "原第二章");
    assert!(unavailable.content.is_none());
    assert!(unavailable.read_from.is_none());
    assert!(unavailable.unavailable_reason.is_some());
    let source = beta::issue_source_impl(db, &f.project, &f.issue)
        .unwrap()
        .unwrap();
    assert_eq!(source.round_id, f.round);
    assert_eq!(source.chapter_id.as_deref(), Some(f.first.as_str()));
    assert_eq!(
        source.revision_id.as_deref(),
        Some(manifest.revision_id.as_str())
    );
    assert_eq!(
        source.content_sha256.as_deref(),
        Some(manifest.content_sha256.as_str())
    );
}

#[test]
fn beta_read_originals_survive_full_and_quick_file_restore_and_reopen_without_old_file_lookup() {
    let f = fixture();
    // 源文件仍然可读，恢复后若错误串读旧目录就会暴露删除章正文。
    let source_deleted = beta::original_get_impl(&f.db, &f.project, &f.round, &f.deleted).unwrap();
    assert_eq!(source_deleted.content.as_deref(), Some(DELETED));
    assert_eq!(source_deleted.read_from.as_deref(), Some("export_file"));
    for kind in [BackupKind::Full, BackupKind::Quick] {
        let bundle = f.root.0.join(format!("{}.jsonl", kind.as_str()));
        write_bundle(&f.db, BackupSources::default(), &bundle, kind).unwrap();
        let target_root = f.root.0.join(kind.as_str());
        std::fs::create_dir(&target_root).unwrap();
        let target_path = target_root.join("restored.db");
        let target = Db::open(&target_path).unwrap();
        let outcome = restore_bundle(
            &target_root,
            &target,
            &bundle,
            &RestoreOptions {
                allow_partial: kind == BackupKind::Quick,
                ..Default::default()
            },
        )
        .unwrap();
        assert_eq!(outcome.state, RestoreState::Completed);
        assert!(!target_root.join(&f.export.record.relative_path).exists());
        assert!(std::path::Path::new(&f.export.record.file_path).is_file());
        assert_restored_originals(&target, &f);
        drop(target);
        let reopened = Db::open(&target_path).unwrap();
        assert_restored_originals(&reopened, &f);
    }
}

#[test]
fn beta_read_full_and_quick_in_memory_import_reads_original_snapshot_without_database_path() {
    let f = fixture();
    for kind in [BackupKind::Full, BackupKind::Quick] {
        let (_, read, root) = write_then_read(&f.db, kind);
        let target = memdb();
        import_read(&target, &read).unwrap();
        assert!(target.path().is_none());
        assert_restored_originals(&target, &f);
        std::fs::remove_dir_all(root).unwrap();
    }
}
