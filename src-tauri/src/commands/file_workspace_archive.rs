use std::sync::Arc;
use std::time::{Duration, Instant};

use tauri::{AppHandle, State};
use tokio::sync::Semaphore;

use super::file_workspace::protected_dirs;
use crate::error::{AppError, AppResult};
use crate::file_workspace::{archive, validate_abs_path};
use crate::fsops::{self, JobRegistry, JobSnapshot};

// 慢盘上的同步读可能在调用方超时后才返回。工作线程退出时才归还名额。
static PREVIEW_SLOTS: Semaphore = Semaphore::const_new(2);
const PREVIEW_TIMEOUT: Duration = Duration::from_secs(30);

#[tauri::command]
pub async fn fs_archive_preview(
    app: AppHandle,
    path: String,
) -> AppResult<archive::FsArchivePreview> {
    let path = validate_abs_path(&path)?;
    let protected = protected_dirs(&app);
    let slot = PREVIEW_SLOTS
        .try_acquire()
        .map_err(|_| AppError::Overloaded("正在读取其他 ZIP 的目录".into()))?;
    let deadline = Instant::now() + PREVIEW_TIMEOUT;
    let worker = tauri::async_runtime::spawn_blocking(move || {
        let _slot = slot;
        archive::preview_zip(&path, &protected, &|| Instant::now() >= deadline)
    });
    let result = tokio::time::timeout(PREVIEW_TIMEOUT, worker).await;
    match result {
        Err(_) => Err(AppError::Unavailable(
            "读取 ZIP 目录超时，请检查磁盘后重试".into(),
        )),
        Ok(Err(error)) => Err(AppError::Agent(format!("ZIP 预览任务中断：{error}"))),
        Ok(Ok(Err(AppError::Conflict(_)))) if Instant::now() >= deadline => Err(
            AppError::Unavailable("读取 ZIP 目录超时，请检查磁盘后重试".into()),
        ),
        Ok(Ok(result)) => result,
    }
}

#[tauri::command]
pub fn fs_compress_job_start(
    app: AppHandle,
    paths: Vec<String>,
    operation_id: Option<String>,
) -> AppResult<JobSnapshot> {
    fsops::start_compress(&app, paths, protected_dirs(&app), operation_id)
}

#[tauri::command]
pub fn fs_extract_job_start(
    app: AppHandle,
    path: String,
    target_parent: Option<String>,
    expected_version: String,
    operation_id: Option<String>,
) -> AppResult<JobSnapshot> {
    fsops::start_extract(
        &app,
        path,
        target_parent,
        expected_version,
        protected_dirs(&app),
        operation_id,
    )
}

#[tauri::command]
pub fn fs_archive_job_result(
    registry: State<'_, Arc<JobRegistry>>,
    job_id: String,
) -> AppResult<Option<archive::FsArchiveResult>> {
    let job = registry
        .get(&job_id)
        .ok_or_else(|| AppError::NotFound("任务不存在或已过期".into()))?;
    Ok(job.archive_result())
}
