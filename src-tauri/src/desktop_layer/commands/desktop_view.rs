//! 桌面层视图设置、目录监听保活与图标 Shell 叠标命令。
//! 仅桌面层与桌面舱窗口可调；业务逻辑在 `desktop_files` 与 `badges` 模块。

use std::collections::HashMap;
use std::path::PathBuf;
use std::sync::Arc;

use tauri::{AppHandle, State};

use crate::db::Db;
use crate::desktop_layer::desktop_files::{self, DesktopFiles, DesktopViewPrefs};
use crate::error::{AppError, AppResult};

use super::{assert_allowed, CABIN_WINDOWS, LAYER_WINDOWS};

#[tauri::command]
pub async fn desktop_layer_view_prefs_set(
    app: AppHandle,
    window: tauri::Window,
    db: State<'_, Arc<Db>>,
    prefs: DesktopViewPrefs,
    expected_revision: Option<String>,
) -> AppResult<DesktopFiles> {
    assert_allowed(
        &window,
        &[CABIN_WINDOWS, LAYER_WINDOWS].concat(),
        "修改桌面视图设置",
    )?;
    let result = desktop_files::replace_view_prefs(db.inner(), prefs, expected_revision.as_deref()).await?;
    if result.changed { crate::desktop_layer::emit_settings_changed(&app, &[desktop_files::VIEW_PREFS_KEY]); }
    Ok(result.files)
}

#[tauri::command]
pub async fn desktop_layer_touch_desktop_watch(
    app: AppHandle,
    window: tauri::Window,
) -> AppResult<usize> {
    assert_allowed(
        &window,
        &[CABIN_WINDOWS, LAYER_WINDOWS].concat(),
        "监听桌面文件变化",
    )?;
    let (user_desktop, public_desktop) = desktop_files::resolve_desktop_roots().await;
    let mut watched = 0usize;
    for root in [user_desktop, public_desktop].into_iter().flatten() {
        if crate::file_workspace::watch::touch(&app, &root) {
            watched += 1;
        }
    }
    Ok(watched)
}

#[tauri::command]
pub async fn desktop_layer_shell_badges(
    window: tauri::Window,
    paths: Vec<String>,
    force: Option<bool>,
) -> AppResult<HashMap<String, String>> {
    assert_allowed(
        &window,
        &[CABIN_WINDOWS, LAYER_WINDOWS].concat(),
        "读取桌面图标角标",
    )?;
    if paths.is_empty() {
        return Ok(HashMap::new());
    }
    let (user_desktop, public_desktop) = desktop_files::resolve_desktop_roots().await;
    let roots: Vec<PathBuf> = [user_desktop, public_desktop]
        .into_iter()
        .flatten()
        .collect();
    tauri::async_runtime::spawn_blocking(move || {
        crate::desktop_layer::badges::collect_shell_badges(&paths, &roots, force.unwrap_or(false))
    })
    .await
    .map_err(|_| AppError::Agent("读取桌面图标角标失败".into()))?
}