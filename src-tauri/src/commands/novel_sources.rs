//! 小说外部资料来源接入（Phase 1）。
//!
//! ## 归属
//! 本模块为小说线独占：来源根登记、扫描、严格解码/切章、导入预览与应用、冲突列表。
//! `commands/mod.rs`、`lib.rs`、`db/migrations.rs`、`commands/backup/schema.rs`
//! 的登记由集成负责人统一维护；本模块不直接改这些共享清单。
//!
//! ## 边界
//! - 只支持本机绝对路径下的 TXT / Markdown，不接 PDF/DOCX/EPUB/网页；
//! - 扫描不建章；导入必须经预览计划（planId + 文件哈希复核）；
//! - 写入统一走 `ensure_novel_project(require_active=true)`，归档项目只读；
//! - 来源表含绝对路径，备份时写空 section；provenance / conflicts 正常备份。

use std::sync::Arc;

use rusqlite::params;
use tauri::State;

use crate::db::Db;
use crate::error::{AppError, AppResult};

mod auto_scan;
mod chapter_files;
mod classify;
pub(crate) mod conflict;
mod decode;
pub(crate) mod files;
mod gate;
pub(crate) mod guarded_read;
pub(crate) mod import;
mod material_kind;
mod read;
pub(crate) mod root;
mod scan;
pub(crate) mod scan_lifecycle;
mod scan_registry;
mod schema;
mod splitter;
mod types;

pub use auto_scan::{
    __cmd__novel_source_auto_scan_activate, __cmd__novel_source_auto_scan_deactivate,
    __tauri_command_name_novel_source_auto_scan_activate,
    __tauri_command_name_novel_source_auto_scan_deactivate, novel_source_auto_scan_activate,
    novel_source_auto_scan_deactivate,
};
pub use schema::{MIGRATION_127, MIGRATION_169};
pub use types::*;

const SCAN_SELECT: &str = "
SELECT id, project_id, root_id, mode, status, started_at, finished_at, files_seen,
       files_parsed, files_skipped, files_failed, files_new, files_changed,
       files_unchanged, files_missing, files_duplicate, bytes_read, budget_exceeded,
       error_code, error_message
FROM novel_source_scan_runs
";

#[tauri::command]
pub fn novel_source_limits() -> NovelSourceLimits {
    NovelSourceLimits::default()
}

#[tauri::command]
pub fn novel_source_root_list(
    db: State<'_, Arc<Db>>,
    project_id: String,
) -> AppResult<NovelSourceRootList> {
    root::list_roots_impl(&db, &project_id)
}

#[tauri::command]
pub fn novel_source_root_save(
    db: State<'_, Arc<Db>>,
    project_id: String,
    draft: NovelSourceRootDraft,
) -> AppResult<NovelSourceRoot> {
    let saved = root::save_root_impl(&db, &project_id, draft)?;
    auto_scan::roots_changed(db.inner(), &project_id);
    Ok(saved)
}

#[tauri::command]
pub fn novel_source_root_delete(
    db: State<'_, Arc<Db>>,
    project_id: String,
    root_id: String,
) -> AppResult<bool> {
    let deleted = root::delete_root_impl(&db, &project_id, &root_id)?;
    auto_scan::roots_changed(db.inner(), &project_id);
    Ok(deleted)
}

#[tauri::command]
pub fn novel_source_scan_start(
    app: tauri::AppHandle,
    db: State<'_, Arc<Db>>,
    project_id: String,
    root_id: String,
    mode: Option<String>,
) -> AppResult<NovelSourceScanStart> {
    let scan_id = uuid::Uuid::new_v4().to_string();
    let db_ref = db.inner();
    db_ref.with_transaction(|conn| {
        scan_lifecycle::queue_scan_in_conn(conn, &project_id, &root_id, mode.as_deref(), &scan_id)
    })?;

    let cancel = scan_registry::register(&scan_id);
    let db_for_worker = Arc::clone(db_ref);
    let project_for_worker = project_id.clone();
    let root_for_worker = root_id.clone();
    let scan_for_worker = scan_id.clone();
    let app_for_worker = app.clone();
    let project_for_event = project_id.clone();
    let root_for_event = root_id.clone();
    let scan_for_event = scan_id.clone();
    auto_scan::emit_manual_scan_started(&app, &project_id, &root_id, &scan_id);
    if let Err(error) = std::thread::Builder::new()
        .name("novel-source-scan".into())
        .spawn(move || {
            scan::run_scan_worker(
                db_for_worker,
                project_for_worker,
                root_for_worker,
                scan_for_worker,
                cancel,
            );
            auto_scan::emit_manual_scan_settled(
                &app_for_worker,
                &project_for_event,
                &root_for_event,
                &scan_for_event,
            );
        })
    {
        scan_registry::remove(&scan_id);
        db_ref.with_transaction(|conn| {
            conn.execute(
                "UPDATE novel_source_scan_runs
                 SET status = 'failed', finished_at = ?2, error_code = 'scan_spawn_failed',
                     error_message = ?3
                 WHERE id = ?1",
                params![scan_id, crate::agents::now_iso(), error.to_string()],
            )?;
            Ok(())
        })?;
        auto_scan::emit_manual_scan_settled(&app, &project_id, &root_id, &scan_id);
        return Err(AppError::Validation(format!("扫描任务启动失败：{error}")));
    }
    let scan =
        db_ref.with_read(|conn| scan_lifecycle::read_scan_in_conn(conn, &project_id, &scan_id))?;
    Ok(NovelSourceScanStart { scan })
}

#[tauri::command]
pub fn novel_source_scan_status(
    db: State<'_, Arc<Db>>,
    project_id: String,
    scan_id: String,
) -> AppResult<NovelSourceScanRun> {
    db.with_read(|conn| scan_lifecycle::read_scan_in_conn(conn, &project_id, &scan_id))
}

#[tauri::command]
pub fn novel_source_scan_list(
    db: State<'_, Arc<Db>>,
    project_id: String,
    limit: Option<u32>,
) -> AppResult<NovelSourceScanList> {
    db.with_read(|conn| scan_lifecycle::list_scans_in_conn(conn, &project_id, limit))
}

#[tauri::command]
pub fn novel_source_scan_cancel(
    db: State<'_, Arc<Db>>,
    project_id: String,
    scan_id: String,
) -> AppResult<NovelSourceScanRun> {
    let scan = db.with_transaction(|conn| {
        scan_lifecycle::cancel_scan_in_conn(conn, &project_id, &scan_id)
    })?;
    if scan.status == "cancelled" {
        scan_registry::cancel(&scan_id);
    }
    Ok(scan)
}

#[tauri::command]
pub fn novel_source_file_list(
    db: State<'_, Arc<Db>>,
    project_id: String,
    root_id: Option<String>,
    status: Option<String>,
    kind: Option<String>,
    query: Option<String>,
    limit: Option<u32>,
    offset: Option<u32>,
) -> AppResult<NovelSourceFileList> {
    files::list_files_kind_impl(
        &db,
        &project_id,
        root_id.as_deref(),
        status.as_deref(),
        kind.as_deref(),
        query.as_deref(),
        limit,
        offset,
    )
}

#[tauri::command]
pub fn novel_source_file_preview(
    db: State<'_, Arc<Db>>,
    project_id: String,
    file_id: String,
) -> AppResult<NovelSourceFilePreview> {
    files::preview_file_impl(&db, &project_id, &file_id)
}

#[tauri::command]
pub fn novel_source_file_set_kind(
    db: State<'_, Arc<Db>>,
    project_id: String,
    file_id: String,
    kind: Option<String>,
) -> AppResult<NovelSourceFile> {
    material_kind::set_file_kind_impl(&db, &project_id, &file_id, kind.as_deref())
}

#[tauri::command]
pub fn novel_source_section_set_kind(
    db: State<'_, Arc<Db>>,
    project_id: String,
    file_id: String,
    section_key: String,
    kind: Option<String>,
) -> AppResult<NovelSourceSectionKindResult> {
    material_kind::set_section_kind_impl(
        &db,
        &project_id,
        &file_id,
        &section_key,
        kind.as_deref(),
    )
}

#[tauri::command]
pub fn novel_source_default_section_keys(
    db: State<'_, Arc<Db>>,
    project_id: String,
    file_ids: Vec<String>,
) -> AppResult<Vec<NovelSourceDefaultSections>> {
    material_kind::default_chapter_sections_impl(&db, &project_id, &file_ids)
}

#[tauri::command]
pub fn novel_import_preview(
    db: State<'_, Arc<Db>>,
    project_id: String,
    request: NovelImportPreviewRequest,
) -> AppResult<NovelImportPlan> {
    import::preview_import_impl(&db, &project_id, request)
}

#[tauri::command]
pub fn novel_import_apply(
    db: State<'_, Arc<Db>>,
    project_id: String,
    plan_id: String,
) -> AppResult<NovelImportResult> {
    import::apply_import_impl(&db, &project_id, &plan_id)
}

#[tauri::command]
pub fn novel_import_conflict_list(
    db: State<'_, Arc<Db>>,
    project_id: String,
    status: Option<String>,
    limit: Option<u32>,
) -> AppResult<NovelImportConflictList> {
    conflict::list_conflicts_impl(&db, &project_id, status.as_deref(), limit)
}

#[tauri::command]
pub fn novel_import_conflict_resolve(
    db: State<'_, Arc<Db>>,
    project_id: String,
    conflict_id: String,
    resolution: String,
) -> AppResult<NovelImportConflictResolveResult> {
    conflict::resolve_conflict_impl(&db, &project_id, &conflict_id, &resolution)
}

#[cfg(test)]
mod tests;
