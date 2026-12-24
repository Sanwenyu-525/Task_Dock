//! 右键菜单直达浮层面板：直接打开指定面板（已打开同一面板时仅聚焦）。

use tauri::AppHandle;

use crate::desktop_shell::{self, DesktopShellStatus};
use crate::error::{AppError, AppResult};

use super::{assert_allowed, ISLAND_WINDOWS};

/// 右键菜单等入口直接打开指定浮层面板（已打开同一面板时仅聚焦）。
#[tauri::command]
pub async fn desktop_shell_open_panel(
    app: AppHandle,
    window: tauri::Window,
    panel: String,
) -> AppResult<DesktopShellStatus> {
    assert_allowed(&window, ISLAND_WINDOWS)?;
    let kind = desktop_shell::PanelKind::parse(&panel)
        .ok_or_else(|| AppError::Unavailable(format!("未知的桌面壳层面板：{panel}")))?;
    desktop_shell::open_panel_from(&app, kind, false, "ui", Some(window.label()))
        .map_err(AppError::Unavailable)?;
    Ok(desktop_shell::status(&app))
}