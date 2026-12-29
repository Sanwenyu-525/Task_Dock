use std::fs;
use std::path::{Path, PathBuf};

use rusqlite::params;

use super::*;
use crate::agent_access::{Principal, Source};
use crate::commands::novel_revisions::{
    content_hash, revision_create_impl, NovelManuscriptRevisionDraft,
};
use crate::commands::project_workspace::{
    novel_chapter_save_content_impl, novel_chapter_save_impl, novel_volume_save_impl,
    workspace_project_save_impl, workspace_project_set_status_impl,
};
use crate::db::Db;
use crate::error::{AppError, AppResult};

mod failures;
mod selection;

struct Scratch(PathBuf);
impl Scratch {
    fn new() -> Self {
        let path =
            std::env::temp_dir().join(format!("taskdock-novel-export-{}", uuid::Uuid::new_v4()));
        fs::create_dir(&path).unwrap();
        Self(path)
    }
}
impl Drop for Scratch {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.0);
    }
}

fn fixture() -> (Scratch, Db, String) {
    let dir = Scratch::new();
    let db = Db::open(&dir.0.join("isolated.db")).unwrap();
    let project =
        workspace_project_save_impl(&db, None, "雪原纪".into(), "novel".into(), None, None, None)
            .unwrap()
            .id;
    (dir, db, project)
}

fn actor() -> Principal {
    Principal::local(Source::Ui)
}

fn chapter(
    db: &Db,
    project: &str,
    volume: Option<&str>,
    title: &str,
    sort: i64,
    content: &str,
) -> String {
    let row = novel_chapter_save_impl(
        db,
        None,
        project.into(),
        volume.map(str::to_string),
        title.into(),
        Some(sort),
    )
    .unwrap();
    novel_chapter_save_content_impl(db, &row.id, content.into()).unwrap();
    row.id
}

fn count(db: &Db, table: &str) -> i64 {
    db.with_read(|conn| {
        Ok(conn.query_row(&format!("SELECT COUNT(*) FROM {table}"), [], |r| r.get(0))?)
    })
    .unwrap()
}

#[test]
fn utf8_export_uses_volume_order_and_preserves_body_bytes() {
    let (dir, db, project) = fixture();
    let first =
        novel_volume_save_impl(&db, None, project.clone(), "第一卷".into(), Some(10)).unwrap();
    let last =
        novel_volume_save_impl(&db, None, project.clone(), "第二卷".into(), Some(20)).unwrap();
    novel_volume_save_impl(&db, None, project.clone(), "空卷".into(), Some(0)).unwrap();
    let unfiled = chapter(&db, &project, None, "未分卷章", -100, "尾声");
    let c3 = chapter(&db, &project, Some(&last.id), "末章", 0, "");
    let c2 = chapter(&db, &project, Some(&first.id), "次章", 20, "第二章");
    let body = "  雪夜🙂\r\n\r\n留白\t \n";
    let c1 = chapter(&db, &project, Some(&first.id), "首章", 10, body);
    let export = create_export_impl(&db, &project, &actor()).unwrap();
    let text = fs::read(&export.record.file_path).unwrap();
    let expected = format!("雪原纪\n\n第一卷\n\n首章\n\n{body}\n\n次章\n\n第二章\n\n第二卷\n\n末章\n\n\n\n未分卷章\n\n尾声\n\n");
    assert_eq!(text, expected.as_bytes());
    assert_eq!(export.record.byte_count, text.len() as i64);
    assert_eq!(export.record.content_sha256, content_hash(&expected));
    assert_eq!(
        export
            .chapters
            .iter()
            .map(|c| &c.chapter_id)
            .collect::<Vec<_>>(),
        vec![&c1, &c2, &c3, &unfiled]
    );
    assert_eq!(export.chapters[0].content_sha256, content_hash(body));
    assert_eq!(export.record.encoding, "utf-8");
    assert_eq!(export.record.format, "txt");
    assert_eq!(export.record.scope_kind, "book");
    assert!(export.record.file_exists);
    assert!(fs::canonicalize(&export.record.file_path)
        .unwrap()
        .starts_with(fs::canonicalize(&dir.0).unwrap()));
    #[cfg(windows)]
    assert!(!export.record.file_path.starts_with(r"\\?\"));
    assert_eq!(
        export_file_path_impl(&db, &project, &export.record.id).unwrap(),
        PathBuf::from(&export.record.file_path)
    );
}

#[test]
fn repeated_exports_reuse_matching_body_revision_and_do_not_overwrite() {
    let (_dir, db, project) = fixture();
    let chapter = chapter(&db, &project, None, "首章", 0, "第一稿");
    let manual = revision_create_impl(
        &db,
        &project,
        &chapter,
        NovelManuscriptRevisionDraft {
            source: "manual".into(),
            note: String::new(),
        },
    )
    .unwrap();
    let first = create_export_impl(&db, &project, &actor()).unwrap();
    let second = create_export_impl(&db, &project, &actor()).unwrap();
    assert_eq!(first.chapters[0].revision_id, manual.id);
    assert_eq!(first.chapters, second.chapters);
    assert_ne!(first.record.file_path, second.record.file_path);
    assert_eq!(count(&db, "novel_manuscript_revisions"), 1);
    assert_eq!(
        fs::read(&first.record.file_path).unwrap(),
        fs::read(&second.record.file_path).unwrap()
    );
    novel_chapter_save_content_impl(&db, &chapter, "第二稿".into()).unwrap();
    let third = create_export_impl(&db, &project, &actor()).unwrap();
    assert_ne!(first.chapters[0].revision_id, third.chapters[0].revision_id);
    assert_eq!(third.chapters[0].revision_no, 2);
    assert_eq!(count(&db, "novel_manuscript_revisions"), 2);
    assert!(fs::read_to_string(&first.record.file_path)
        .unwrap()
        .contains("第一稿"));
}

#[test]
fn manifest_survives_rename_reorder_chapter_and_revision_deletion_and_database_reopen() {
    let (dir, db, project) = fixture();
    let id = chapter(&db, &project, None, "旧章名", 4, "交付正文");
    let export = create_export_impl(&db, &project, &actor()).unwrap();
    novel_chapter_save_impl(
        &db,
        Some(id.clone()),
        project.clone(),
        None,
        "新章名".into(),
        Some(-10),
    )
    .unwrap();
    novel_chapter_save_content_impl(&db, &id, "后来重写".into()).unwrap();
    db.with_transaction(|conn| {
        conn.execute(
            "DELETE FROM novel_manuscript_revisions WHERE chapter_id=?1",
            [&id],
        )?;
        conn.execute("DELETE FROM novel_chapters WHERE id=?1", [&id])?;
        Ok(())
    })
    .unwrap();
    drop(db);
    let db = Db::open(&dir.0.join("isolated.db")).unwrap();
    let historical = get_export_impl(&db, &project, &export.record.id).unwrap();
    assert_eq!(historical.chapters, export.chapters);
    assert_eq!(historical.chapters[0].chapter_title, "旧章名");
    assert_eq!(count(&db, "novel_manuscript_revisions"), 0);
    assert!(fs::read_to_string(&historical.record.file_path)
        .unwrap()
        .contains("交付正文"));
    assert!(!fs::read_to_string(&historical.record.file_path)
        .unwrap()
        .contains("后来重写"));
}

#[test]
fn local_request_replay_returns_original_after_current_body_changes() {
    let (_dir, db, project) = fixture();
    let id = chapter(&db, &project, None, "首章", 0, "旧正文");
    let run = || {
        let mut files = ExportFileGuard::default();
        let result = db
            .with_transaction(|conn| {
                create_export_in_conn(
                    conn,
                    db.path().unwrap(),
                    &project,
                    &actor(),
                    Some("local-export-1"),
                    &mut files,
                )
            })
            .unwrap();
        files.commit();
        result
    };
    let original = run();
    novel_chapter_save_content_impl(&db, &id, "新正文".into()).unwrap();
    let replay = run();
    assert_eq!(original.record.id, replay.record.id);
    assert_eq!(original.chapters, replay.chapters);
    assert_eq!(count(&db, "novel_exports"), 1);
    assert_eq!(count(&db, "novel_manuscript_revisions"), 1);
    workspace_project_set_status_impl(&db, &project, "archived".into()).unwrap();
    let mut files = ExportFileGuard::default();
    assert!(db
        .with_transaction(|conn| create_export_in_conn(
            conn,
            db.path().unwrap(),
            &project,
            &actor(),
            Some("local-export-1"),
            &mut files
        ))
        .is_err());
    assert_eq!(
        get_export_impl(&db, &project, &original.record.id)
            .unwrap()
            .record
            .id,
        original.record.id
    );
}

#[test]
fn list_is_project_scoped_paged_and_missing_file_does_not_erase_manifest() {
    let (_dir, db, project) = fixture();
    chapter(&db, &project, None, "首章", 0, "交付正文");
    let first = create_export_impl(&db, &project, &actor()).unwrap();
    create_export_impl(&db, &project, &actor()).unwrap();
    let page = list_exports_impl(&db, &project, Some(1), Some(0)).unwrap();
    assert_eq!(page.total, 2);
    assert_eq!(page.items.len(), 1);
    assert!(page.truncated);
    let other =
        workspace_project_save_impl(&db, None, "别的书".into(), "novel".into(), None, None, None)
            .unwrap()
            .id;
    assert!(list_exports_impl(&db, &other, None, None)
        .unwrap()
        .items
        .is_empty());
    assert!(get_export_impl(&db, &other, &first.record.id).is_err());
    fs::remove_file(&first.record.file_path).unwrap();
    let missing = get_export_impl(&db, &project, &first.record.id).unwrap();
    assert!(!missing.record.file_exists);
    assert_eq!(missing.chapters, first.chapters);
    assert!(export_file_path_impl(&db, &project, &first.record.id).is_err());
}

#[test]
fn export_includes_chapters_beyond_the_ui_list_page_limit() {
    let (_dir, db, project) = fixture();
    db.with_transaction(|conn| {
        conn.execute("WITH RECURSIVE seq(n) AS (SELECT 1 UNION ALL SELECT n+1 FROM seq WHERE n<5001)
            INSERT INTO novel_chapters (id,project_id,title,content,word_count,sort_order,created_at,updated_at)
            SELECT 'bulk-'||n,?1,'章'||n,'',0,n,'2026-12-06','2026-12-06' FROM seq", [&project])?;
        conn.execute("INSERT INTO novel_manuscript_revisions
            (id,project_id,chapter_id,revision_no,content,word_count,char_count,content_sha256,created_at)
            SELECT 'snapshot-'||id,project_id,id,1,'',0,0,?2,'2026-12-06' FROM novel_chapters WHERE project_id=?1",
            params![project,content_hash("")])?;
        Ok(())
    }).unwrap();
    let export = create_export_impl(&db, &project, &actor()).unwrap();
    assert_eq!(export.record.chapter_count, 5001);
    assert_eq!(export.chapters.last().unwrap().chapter_id, "bulk-5001");
    assert!(fs::read_to_string(&export.record.file_path)
        .unwrap()
        .ends_with("章5001\n\n\n\n"));
}

#[test]
fn desktop_history_reads_share_a_snapshot_when_another_connection_removes_a_batch() {
    let (_dir, db, project) = fixture();
    chapter(&db, &project, None, "Original chapter", 0, "original text");
    let export = create_export_impl(&db, &project, &actor()).unwrap();
    let path = db.path().unwrap();
    let id = export.record.id;
    // Separate SQLite writer on the fixture file, not the reader connection.
    // Commit a cascade after the reader has reached its first SELECT; the
    // desktop snapshot must still yield one coherent batch and child manifest.
    super::store::read_export_snapshot(&db, |conn| {
        assert!(!conn.is_autocommit());
        let first = list_exports_in_conn(conn, path, &project, Some(50), Some(0))?;
        assert_eq!(first.total, 1);
        assert_eq!(first.items[0].id, id);
        let writer = rusqlite::Connection::open(path)?;
        writer.pragma_update(None, "foreign_keys", "ON")?;
        assert_eq!(writer.execute("DELETE FROM novel_exports WHERE id=?1 AND project_id=?2", params![id, project])?, 1);
        let same = list_exports_in_conn(conn, path, &project, Some(50), Some(0))?;
        assert_eq!(same.total, 1);
        assert_eq!(same.items[0].id, id);
        let detail = get_export_in_conn(conn, path, &project, &id)?;
        assert_eq!(detail.record.chapter_count, 1);
        assert_eq!(detail.chapters, export.chapters);
        Ok(())
    }).unwrap();
    let current = list_exports_impl(&db, &project, Some(50), Some(0)).unwrap();
    assert_eq!(current.total, 0);
    assert!(current.items.is_empty());
    assert!(matches!(get_export_impl(&db, &project, &id), Err(AppError::NotFound(_))));
}