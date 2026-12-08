use std::fs;
use std::path::PathBuf;

use super::*;
use crate::commands::novel_sources::{NovelImportSelection, NovelSourceRootDraft};
use crate::commands::project_workspace::{
    content_sha256, novel_chapter_save_content_impl, workspace_project_save_impl,
    workspace_project_set_status_impl,
};

mod cache;
mod large_directory;

struct Fixture {
    db: Db,
    project: String,
    source_dir: PathBuf,
    request: NovelImportPreviewRequest,
}

impl Fixture {
    fn new() -> Self {
        let db = Db::open_in_memory().unwrap();
        let project = workspace_project_save_impl(
            &db,
            None,
            "跨进程导入".into(),
            "novel".into(),
            None,
            None,
            None,
        )
        .unwrap()
        .id;
        let source_dir =
            std::env::temp_dir().join(format!("taskdock-cli-import-{}", uuid::Uuid::new_v4()));
        fs::create_dir_all(&source_dir).unwrap();
        let text = "第一章 雪夜\n\n源文件正文。\n";
        let file = source_dir.join("chapter.txt");
        fs::write(&file, text).unwrap();
        let root = super::super::root::save_root_impl(
            &db,
            &project,
            NovelSourceRootDraft {
                root_id: None,
                folder_path: source_dir.to_string_lossy().into_owned(),
                role: None,
                enabled: None,
                recursive: None,
                max_depth: None,
                include_hidden: None,
                include_extensions: None,
                exclude_patterns: None,
            },
        )
        .unwrap();
        let file_id = uuid::Uuid::new_v4().to_string();
        db.with_transaction(|conn| {
            conn.execute(
                "INSERT INTO novel_source_files
                 (id,project_id,root_id,relative_path,absolute_path,file_name,ext,size_bytes,
                  content_hash,parse_status,last_seen_at,first_seen_at,updated_at)
                 VALUES (?1,?2,?3,'chapter.txt',?4,'chapter.txt','txt',?5,?6,'parsed',?7,?7,?7)",
                params![
                    file_id,
                    project,
                    root.id,
                    file.to_string_lossy(),
                    text.len(),
                    content_sha256(text),
                    now_iso()
                ],
            )?;
            Ok(())
        })
        .unwrap();
        let request = NovelImportPreviewRequest {
            selections: vec![NovelImportSelection {
                file_id,
                section_keys: None,
            }],
            target_volume_id: None,
            mode: None,
        };
        Self {
            db,
            project,
            source_dir,
            request,
        }
    }

    fn preview(&self) -> NovelImportPlan {
        preview_cli_import_impl(&self.db, &self.project, self.request.clone()).unwrap()
    }

    fn prepare(&self, plan: &NovelImportPlan) -> AppResult<PreparedImport> {
        prepare_checked_cli_import(
            &self.db,
            &self.project,
            self.request.clone(),
            &plan.plan_id,
            &plan.plan_hash,
        )
    }

    fn chapter_count(&self) -> i64 {
        self.db
            .with_read(|conn| {
                Ok(conn.query_row(
                    "SELECT COUNT(*) FROM novel_chapters WHERE project_id=?1",
                    params![self.project],
                    |row| row.get(0),
                )?)
            })
            .unwrap()
    }
}

impl Drop for Fixture {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.source_dir);
    }
}

#[test]
fn cli_plan_applies_without_process_cache_and_joins_callers_transaction() {
    let fixture = Fixture::new();
    let plan = fixture.preview();
    {
        let cache = PLAN_CACHE.lock().unwrap();
        assert!(!cache.pending.contains_key(&plan.plan_id));
        assert!(!cache.receipts.contains_key(&plan.plan_id));
    }
    let prepared = fixture.prepare(&plan).unwrap();
    let rolled_back: AppResult<()> = fixture.db.with_transaction(|conn| {
        let result = prepared.apply_in_conn(conn, &fixture.project)?;
        assert_eq!(result.created, 1);
        Err(AppError::Conflict("模拟入口终态写入失败".into()))
    });
    assert!(rolled_back.is_err());
    assert_eq!(fixture.chapter_count(), 0);
    let result = fixture
        .db
        .with_transaction(|conn| prepared.apply_in_conn(conn, &fixture.project))
        .unwrap();
    assert_eq!(result.plan_id, plan.plan_id);
    assert_eq!(result.created, 1);
    assert_eq!(fixture.chapter_count(), 1);
}

#[test]
fn cli_hash_binds_local_content_even_when_action_stays_skip() {
    let fixture = Fixture::new();
    let plan = fixture.preview();
    let prepared = fixture.prepare(&plan).unwrap();
    let imported = fixture
        .db
        .with_transaction(|conn| prepared.apply_in_conn(conn, &fixture.project))
        .unwrap();
    let chapter = &imported.chapters[0].chapter_id;
    novel_chapter_save_content_impl(&fixture.db, chapter, "第一份本地稿".into()).unwrap();
    let first = fixture.preview();
    novel_chapter_save_content_impl(&fixture.db, chapter, "第二份本地稿".into()).unwrap();
    let second = fixture.preview();
    assert_eq!(first.items[0].action, "skip");
    assert_eq!(second.items[0].action, "skip");
    assert_ne!(first.plan_hash, second.plan_hash);
    assert!(matches!(
        fixture.prepare(&first),
        Err(AppError::Conflict(_))
    ));
}

#[test]
fn cli_apply_rechecks_database_after_preparation() {
    let fixture = Fixture::new();
    let plan = fixture.preview();
    let prepared = fixture.prepare(&plan).unwrap();
    fixture
        .db
        .with_transaction(|conn| {
            crate::commands::project_workspace::novel_chapter_save_in_conn(
                conn,
                None,
                fixture.project.clone(),
                None,
                plan.items[0].title.clone(),
                None,
            )?;
            Ok(())
        })
        .unwrap();
    let result = fixture
        .db
        .with_transaction(|conn| prepared.apply_in_conn(conn, &fixture.project));
    assert!(matches!(result, Err(AppError::Conflict(_))));
    assert_eq!(fixture.chapter_count(), 1);
}

#[test]
fn cli_apply_rechecks_source_and_archive_after_preparation() {
    let fixture = Fixture::new();
    let plan = fixture.preview();
    let prepared = fixture.prepare(&plan).unwrap();
    fs::write(
        fixture.source_dir.join("chapter.txt"),
        "第一章 雪夜\n\n新源正文。\n",
    )
    .unwrap();
    let result = fixture
        .db
        .with_transaction(|conn| prepared.apply_in_conn(conn, &fixture.project));
    assert!(matches!(result, Err(AppError::Conflict(_))));
    assert_eq!(fixture.chapter_count(), 0);
    workspace_project_set_status_impl(&fixture.db, &fixture.project, "archived".into()).unwrap();
    assert!(fixture
        .db
        .with_transaction(|conn| prepared.apply_in_conn(conn, &fixture.project))
        .is_err());
    assert_eq!(fixture.chapter_count(), 0);
}

#[test]
fn cli_plan_rejects_expired_or_future_confirmation_tokens() {
    let fixture = Fixture::new();
    let mut plan = fixture.preview();
    for timestamp in [
        chrono::Utc::now().timestamp_millis() - 601_000,
        chrono::Utc::now().timestamp_millis() + 60_000,
    ] {
        plan.plan_id = format!("cli-{timestamp}-{}", uuid::Uuid::new_v4());
        assert!(matches!(fixture.prepare(&plan), Err(AppError::Conflict(_))));
    }
    plan.plan_id = uuid::Uuid::new_v4().to_string();
    assert!(matches!(
        fixture.prepare(&plan),
        Err(AppError::Validation(_))
    ));
}
