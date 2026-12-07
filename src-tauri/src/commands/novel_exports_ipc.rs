//! 小说 TXT 导出 IPC；耗时文件写入在阻塞工作线程执行，复用 CLI 的业务核心。
use std::sync::Arc;

use tauri::State;

use crate::agent_access::{Principal, Source};
use crate::db::Db;
use crate::error::{AppError, AppResult};

use super::novel_exports::{self as business, NovelExportDetail, NovelExportList};

#[tauri::command]
pub async fn novel_export_create(
    db: State<'_, Arc<Db>>,
    project_id: String,
    chapter_ids: Option<Vec<String>>,
) -> AppResult<NovelExportDetail> {
    let db = Arc::clone(db.inner());
    tauri::async_runtime::spawn_blocking(move || {
        business::create_export_scoped_impl(
            &db,
            &project_id,
            &Principal::local(Source::Ui),
            chapter_ids.as_deref(),
        )
    })
    .await
    .map_err(|_| AppError::Validation("导出任务未能完成，请检查导出历史".into()))?
}

#[tauri::command]
pub async fn novel_export_list(
    db: State<'_, Arc<Db>>,
    project_id: String,
    limit: Option<u32>,
    offset: Option<u32>,
) -> AppResult<NovelExportList> {
    let db = Arc::clone(db.inner());
    tauri::async_runtime::spawn_blocking(move || {
        business::list_exports_impl(&db, &project_id, limit, offset)
    })
    .await
    .map_err(|_| AppError::Validation("导出历史读取未能完成".into()))?
}

#[tauri::command]
pub async fn novel_export_get(
    db: State<'_, Arc<Db>>,
    project_id: String,
    export_id: String,
) -> AppResult<NovelExportDetail> {
    let db = Arc::clone(db.inner());
    tauri::async_runtime::spawn_blocking(move || {
        business::get_export_impl(&db, &project_id, &export_id)
    })
    .await
    .map_err(|_| AppError::Validation("导出记录读取未能完成".into()))?
}

#[tauri::command]
pub async fn novel_export_open(
    app: tauri::AppHandle,
    db: State<'_, Arc<Db>>,
    project_id: String,
    export_id: String,
) -> AppResult<()> {
    use tauri_plugin_opener::OpenerExt;

    let db = Arc::clone(db.inner());
    tauri::async_runtime::spawn_blocking(move || {
        let path = business::export_file_path_impl(&db, &project_id, &export_id)?;
        app.opener()
            .open_path(path.to_string_lossy(), None::<&str>)
            .map_err(|_| AppError::Validation("无法打开导出文件，请检查默认文本编辑器".into()))
    })
    .await
    .map_err(|_| AppError::Validation("打开导出文件未能完成".into()))?
}
