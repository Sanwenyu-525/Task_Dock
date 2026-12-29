//! 外部资料接入测试：扫描、预览、导入、冲突与归档只读。

use std::fs;
use std::path::{Path, PathBuf};
use std::sync::atomic::AtomicBool;
use std::sync::Arc;

use rusqlite::params;

use crate::agents::now_iso;
use crate::commands::project_workspace::{
    novel_chapter_list_impl, novel_chapter_save_content_impl, workspace_project_save_impl,
    workspace_project_set_status_impl,
};
use crate::db::Db;

use super::*;

mod chapter_files;
mod conflict_lifecycle;
mod duplicate_content;
mod duplicate_updates;
mod material_kinds;
mod source_identity;
mod source_identity_sections;
mod source_overwrite_history;

struct TempDir(PathBuf);

impl TempDir {
    fn new() -> Self {
        let path =
            std::env::temp_dir().join(format!("task-dock-novel-source-{}", uuid::Uuid::new_v4()));
        fs::create_dir_all(&path).unwrap();
        Self(path)
    }

    fn path(&self) -> &Path {
        &self.0
    }

    fn write(&self, relative: &str, bytes: &[u8]) -> PathBuf {
        let path = self.0.join(relative);
        if let Some(parent) = path.parent() {
            fs::create_dir_all(parent).unwrap();
        }
        fs::write(&path, bytes).unwrap();
        path
    }
}

impl Drop for TempDir {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.0);
    }
}

fn memdb() -> Arc<Db> {
    Arc::new(Db::open_in_memory().unwrap())
}

fn novel_project(db: &Db) -> String {
    workspace_project_save_impl(
        db,
        None,
        "外部资料测试".into(),
        "novel".into(),
        None,
        None,
        None,
    )
    .unwrap()
    .id
}

fn add_root(db: &Db, project_id: &str, path: &Path) -> String {
    root::save_root_impl(
        db,
        project_id,
        NovelSourceRootDraft {
            root_id: None,
            folder_path: path.to_string_lossy().to_string(),
            role: Some("source".into()),
            enabled: Some(true),
            recursive: Some(true),
            max_depth: Some(8),
            include_hidden: Some(false),
            include_extensions: Some(vec!["txt".into(), "md".into()]),
            exclude_patterns: None,
        },
    )
    .unwrap()
    .id
}

fn run_scan(db: &Arc<Db>, project_id: &str, root_id: &str, mode: &str) -> NovelSourceScanRun {
    let scan_id = uuid::Uuid::new_v4().to_string();
    let now = now_iso();
    db.with_transaction(|conn| {
        conn.execute(
            "INSERT INTO novel_source_scan_runs
             (id, project_id, root_id, mode, status, started_at, finished_at,
              files_seen, files_parsed, files_skipped, files_failed, files_new,
              files_changed, files_unchanged, files_missing, files_duplicate,
              bytes_read, budget_exceeded, error_code, error_message)
             VALUES (?1, ?2, ?3, ?4, 'queued', ?5, NULL,
                     0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, NULL, NULL)",
            params![scan_id, project_id, root_id, mode, now],
        )?;
        Ok::<_, crate::error::AppError>(())
    })
    .unwrap();
    scan::run_scan_worker(
        Arc::clone(db),
        project_id.to_string(),
        root_id.to_string(),
        scan_id.clone(),
        Arc::new(AtomicBool::new(false)),
    );
    db.with_read(|conn| scan_lifecycle::read_scan_in_conn(conn, project_id, &scan_id))
        .unwrap()
}

fn preview(db: &Db, project_id: &str, files: Vec<(&str, Option<Vec<&str>>)>) -> NovelImportPlan {
    import::preview_import_impl(
        db,
        project_id,
        NovelImportPreviewRequest {
            selections: files
                .into_iter()
                .map(|(file_id, keys)| NovelImportSelection {
                    file_id: file_id.to_string(),
                    section_keys: keys.map(|keys| keys.into_iter().map(str::to_string).collect()),
                })
                .collect(),
            target_volume_id: None,
            mode: Some("new_chapters".into()),
        },
    )
    .unwrap()
}

fn first_file_id(db: &Db, project_id: &str) -> String {
    let files = files::list_files_impl(db, project_id, None, None, None, None, None)
        .unwrap()
        .items;
    files
        .into_iter()
        .find(|file| file.parse_status != "duplicate")
        .expect("至少一个可导入文件")
        .id
}

#[test]
fn scan_skips_unsupported_hidden_and_marks_duplicates() {
    let db = memdb();
    let project_id = novel_project(&db);
    let dir = TempDir::new();
    dir.write("a/第一章.txt", "第一章 雪夜\n\n沈砚推门。\n".as_bytes());
    dir.write("b/副本.txt", "第一章 雪夜\n\n沈砚推门。\n".as_bytes());
    dir.write("c.md", "# 第一章\n正文\n\n# 第二章\n正文二\n".as_bytes());
    dir.write(".hidden.txt", b"hidden");
    dir.write("skip.pdf", b"pdf");
    let root_id = add_root(&db, &project_id, dir.path());
    let scan = run_scan(&db, &project_id, &root_id, "full");
    assert_eq!(scan.status, "succeeded");
    assert_eq!(scan.files_seen, 3);
    assert!(scan.files_duplicate >= 1);

    let list =
        files::list_files_impl(&db, &project_id, Some(&root_id), None, None, None, None).unwrap();
    assert_eq!(list.total, 3);
    assert!(list
        .items
        .iter()
        .any(|file| file.parse_status == "duplicate"));
    assert!(list
        .items
        .iter()
        .all(|file| !file.relative_path.contains(".hidden")));
}

#[test]
fn preview_splits_markdown_and_import_creates_chapters() {
    let db = memdb();
    let project_id = novel_project(&db);
    let dir = TempDir::new();
    dir.write(
        "book.md",
        "# 第一章 雪夜\n\n沈砚推门而入。\n\n## 小节\n\n细节。\n\n# 第二章 来客\n\n苏晚抬头。\n"
            .as_bytes(),
    );
    let root_id = add_root(&db, &project_id, dir.path());
    run_scan(&db, &project_id, &root_id, "full");
    let file_id = first_file_id(&db, &project_id);
    let preview_dto = files::preview_file_impl(&db, &project_id, &file_id).unwrap();
    assert_eq!(preview_dto.sections.len(), 2);
    assert_eq!(preview_dto.sections[0].title, "第一章 雪夜");
    assert_eq!(preview_dto.sections[1].title, "第二章 来客");

    let plan = preview(&db, &project_id, vec![(&file_id, None)]);
    assert_eq!(plan.summary.create, 2);
    let result = import::apply_import_impl(&db, &project_id, &plan.plan_id).unwrap();
    assert_eq!(result.created, 2);
    let chapters = novel_chapter_list_impl(&db, &project_id).unwrap();
    assert_eq!(chapters.len(), 2);
    assert!(chapters[0].word_count > 0);

    let second = preview(&db, &project_id, vec![(&file_id, None)]);
    assert_eq!(second.summary.skip, 2);
    let replay = import::apply_import_impl(&db, &project_id, &plan.plan_id).unwrap();
    assert_eq!(replay.created, 2, "同一计划重放返回已应用结果");
}

#[test]
fn source_change_updates_safe_when_local_unchanged() {
    let db = memdb();
    let project_id = novel_project(&db);
    let dir = TempDir::new();
    dir.write("chapter.txt", "第一章 雪夜\n\n旧正文。\n".as_bytes());
    let root_id = add_root(&db, &project_id, dir.path());
    run_scan(&db, &project_id, &root_id, "full");
    let file_id = first_file_id(&db, &project_id);
    let plan = preview(&db, &project_id, vec![(&file_id, None)]);
    import::apply_import_impl(&db, &project_id, &plan.plan_id).unwrap();

    dir.write(
        "chapter.txt",
        "第一章 雪夜\n\n新正文，明显更长一些。\n".as_bytes(),
    );
    run_scan(&db, &project_id, &root_id, "incremental");
    let plan = preview(&db, &project_id, vec![(&file_id, None)]);
    assert_eq!(plan.summary.update, 1);
    let result = import::apply_import_impl(&db, &project_id, &plan.plan_id).unwrap();
    assert_eq!(result.updated, 1);
    let chapters = novel_chapter_list_impl(&db, &project_id).unwrap();
    let chapter =
        crate::commands::project_workspace::novel_chapter_get_impl(&db, &chapters[0].id).unwrap();
    assert!(chapter.content.contains("新正文"));
}

#[test]
fn both_changed_enters_conflict_and_keep_local_resolves() {
    let db = memdb();
    let project_id = novel_project(&db);
    let dir = TempDir::new();
    dir.write("chapter.txt", "第一章 雪夜\n\n基线正文。\n".as_bytes());
    let root_id = add_root(&db, &project_id, dir.path());
    run_scan(&db, &project_id, &root_id, "full");
    let file_id = first_file_id(&db, &project_id);
    let plan = preview(&db, &project_id, vec![(&file_id, None)]);
    let imported = import::apply_import_impl(&db, &project_id, &plan.plan_id).unwrap();
    let chapter_id = imported.chapters[0].chapter_id.clone();

    novel_chapter_save_content_impl(&db, &chapter_id, "第一章 雪夜\n\n本地改过的正文。".into())
        .unwrap();
    dir.write(
        "chapter.txt",
        "第一章 雪夜\n\n源头也改过的正文，更长。\n".as_bytes(),
    );
    run_scan(&db, &project_id, &root_id, "incremental");

    let plan = preview(&db, &project_id, vec![(&file_id, None)]);
    assert_eq!(plan.summary.conflict, 1);
    let result = import::apply_import_impl(&db, &project_id, &plan.plan_id).unwrap();
    assert_eq!(result.conflicts, 1);
    let conflicts = conflict::list_conflicts_impl(&db, &project_id, Some("open"), None).unwrap();
    assert_eq!(conflicts.items.len(), 1);
    let resolved =
        conflict::resolve_conflict_impl(&db, &project_id, &conflicts.items[0].id, "keep_local")
            .unwrap();
    assert_eq!(resolved.action, "keep_local");
    let chapter =
        crate::commands::project_workspace::novel_chapter_get_impl(&db, &chapter_id).unwrap();
    assert!(chapter.content.contains("本地改过"));
}

#[test]
fn moved_file_rebinds_provenance_without_touching_chapter() {
    let db = memdb();
    let project_id = novel_project(&db);
    let dir = TempDir::new();
    dir.write("old.txt", "第一章 雪夜\n\n正文。\n".as_bytes());
    let root_id = add_root(&db, &project_id, dir.path());
    run_scan(&db, &project_id, &root_id, "full");
    let file_id = first_file_id(&db, &project_id);
    let plan = preview(&db, &project_id, vec![(&file_id, None)]);
    import::apply_import_impl(&db, &project_id, &plan.plan_id).unwrap();

    fs::rename(dir.path().join("old.txt"), dir.path().join("renamed.txt")).unwrap();
    run_scan(&db, &project_id, &root_id, "incremental");

    let (relative_path, source_file_id): (String, String) = db
        .with_read(|conn| {
            Ok(conn.query_row(
                "SELECT relative_path, source_file_id FROM novel_chapter_source_provenance
                 WHERE project_id = ?1",
                params![project_id],
                |row| Ok((row.get(0)?, row.get(1)?)),
            )?)
        })
        .unwrap();
    assert_eq!(relative_path, "renamed.txt");
    let new_file_id: String = db
        .with_read(|conn| {
            Ok(conn.query_row(
                "SELECT id FROM novel_source_files WHERE root_id = ?1 AND relative_path = 'renamed.txt'",
                params![root_id],
                |row| row.get(0),
            )?)
        })
        .unwrap();
    assert_eq!(source_file_id, new_file_id);
    let counts = db
        .with_read(|conn| {
            Ok(conn.query_row(
                "SELECT old.imported_chapter_count, new.imported_chapter_count
             FROM novel_source_files old JOIN novel_source_files new ON new.id=?2
             WHERE old.id=?1",
                params![file_id, new_file_id],
                |row| Ok((row.get::<_, i64>(0)?, row.get::<_, i64>(1)?)),
            )?)
        })
        .unwrap();
    assert_eq!(counts, (0, 1), "溯源已转移，原路径已导入数必须归零");
    let plan = preview(&db, &project_id, vec![(&new_file_id, None)]);
    assert_eq!(plan.summary.skip, 1);
    assert_eq!(
        plan.summary.update + plan.summary.create + plan.summary.link,
        0
    );
    let chapters = novel_chapter_list_impl(&db, &project_id).unwrap();
    assert_eq!(chapters.len(), 1);
    let chapter =
        crate::commands::project_workspace::novel_chapter_get_impl(&db, &chapters[0].id).unwrap();
    assert!(chapter.content.contains("正文。"));
}

#[test]
fn archived_project_reads_but_rejects_import_apply() {
    let db = memdb();
    let project_id = novel_project(&db);
    let dir = TempDir::new();
    dir.write("chapter.txt", "第一章 雪夜\n\n正文。\n".as_bytes());
    let root_id = add_root(&db, &project_id, dir.path());
    run_scan(&db, &project_id, &root_id, "full");
    let file_id = first_file_id(&db, &project_id);
    let plan = preview(&db, &project_id, vec![(&file_id, None)]);

    workspace_project_set_status_impl(&db, &project_id, "archived".into()).unwrap();
    assert!(root::list_roots_impl(&db, &project_id).is_ok());
    assert!(files::preview_file_impl(&db, &project_id, &file_id).is_ok());
    let error = import::apply_import_impl(&db, &project_id, &plan.plan_id).unwrap_err();
    assert!(error.to_string().contains("归档"));
}

#[test]
fn invalid_encoding_is_marked_unreadable_and_never_imported() {
    let db = memdb();
    let project_id = novel_project(&db);
    let dir = TempDir::new();
    dir.write("binary.txt", &[0x61, 0x62, 0xFF]);
    let root_id = add_root(&db, &project_id, dir.path());
    run_scan(&db, &project_id, &root_id, "full");
    let list = files::list_files_impl(&db, &project_id, None, None, None, None, None).unwrap();
    assert_eq!(list.items[0].parse_status, "unreadable");
    assert!(files::preview_file_impl(&db, &project_id, &list.items[0].id).is_err());
    assert!(novel_chapter_list_impl(&db, &project_id)
        .unwrap()
        .is_empty());
}
#[test]
fn source_tables_have_explicit_backup_policy() {
    use crate::commands::backup::{is_local_transient_table, BACKUP_TABLES};

    for table in [
        "novel_chapter_source_provenance",
        "novel_import_conflicts",
        "novel_source_root_settings",
        "novel_source_scan_runs",
        "novel_source_files",
        "novel_source_file_sections",
    ] {
        assert!(
            BACKUP_TABLES.iter().any(|rule| rule.table == table),
            "外部资料表 {table} 未登记备份策略"
        );
    }
    for table in [
        "novel_source_root_settings",
        "novel_source_scan_runs",
        "novel_source_files",
        "novel_source_file_sections",
    ] {
        assert!(
            is_local_transient_table(table),
            "{table} 应为路径相关瞬时表"
        );
    }
    assert!(!is_local_transient_table("novel_chapter_source_provenance"));
    assert!(!is_local_transient_table("novel_import_conflicts"));
}
