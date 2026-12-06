//! 独立文件编辑器命令；完整字节读写与防覆盖校验归核心层。

use tauri::AppHandle;
use tokio::sync::Semaphore;

use crate::error::{AppError, AppResult};
use crate::file_workspace::editor::{self, EditorFileRead, EditorFileSaved};

// 无队列准入，避免多个窗口同时读入大 DOCX 耗尽阻塞线程和内存。
static EDITOR_IO: Semaphore = Semaphore::const_new(2);

#[tauri::command]
pub async fn fs_editor_read(app: AppHandle, path: String) -> AppResult<EditorFileRead> {
    let permit = EDITOR_IO
        .try_acquire()
        .map_err(|_| AppError::Overloaded("文件编辑器正在读写，请稍后重试".into()))?;
    let protected = super::file_workspace::protected_dirs(&app);
    let result = tauri::async_runtime::spawn_blocking(move || {
        let _permit = permit;
        editor::read_file(&path, &protected)
    })
    .await
    .map_err(|_| AppError::Agent("文件编辑器读取任务失败".into()))?;
    result
}

#[tauri::command]
pub async fn fs_editor_save(
    app: AppHandle,
    path: String,
    base64: String,
    expected_revision: String,
) -> AppResult<EditorFileSaved> {
    let permit = EDITOR_IO
        .try_acquire()
        .map_err(|_| AppError::Overloaded("文件编辑器正在读写，请稍后重试".into()))?;
    let protected = super::file_workspace::protected_dirs(&app);
    let result = tauri::async_runtime::spawn_blocking(move || {
        let _permit = permit;
        editor::save_file(&path, &base64, &expected_revision, &protected)
    })
    .await
    .map_err(|_| AppError::Agent("文件编辑器保存任务失败".into()))?;
    result
}
