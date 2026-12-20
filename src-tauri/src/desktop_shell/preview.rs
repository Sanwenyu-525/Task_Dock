//! 桌面壳层 v3：临时查看原生任务栏/托盘（隐藏三岛、显示 `Shell_TrayWnd` 与返回浮窗）。
//!
//! 与 `restore_native`（停用壳层）不同：预览只切换可见性，不写设置、不销毁壳层、
//! 仍保持工作区底部预留；宿主自愈在预览期间只校准工作区，不重新隐藏任务栏。

use serde_json::json;
use tauri::{AppHandle, Emitter, Manager};

use super::{lock_state, menu, native, secondary, status, windows, DesktopShellStatus};

pub fn set_native_preview(app: &AppHandle, preview: bool) -> Result<DesktopShellStatus, String> {
    let enabled = lock_state().enabled;
    if !enabled {
        return Err("桌面壳层未启用".into());
    }
    if preview {
        // 先置预览标志，避免宿主 1s 自愈在显示任务栏后立刻把它重新隐藏。
        lock_state().native_preview = true;
        // 关闭浮层，避免预览时浮层残留/失焦逻辑干扰。
        let _ = menu::close_panel(app, "native-preview");
        for label in [windows::WEATHER_LABEL, windows::DOCK_LABEL, windows::TRAY_LABEL] {
            if let Some(window) = app.get_webview_window(label) {
                let _ = window.hide();
            }
        }
        let secondary_setups = lock_state().secondary.clone();
        windows::set_secondary_windows_visible(app, &secondary_setups, false);
        secondary::restore_native(&secondary_setups);
        native::show_primary_taskbar();
        if let Some(window) = app.get_webview_window(windows::NATIVE_RETURN_LABEL) {
            let _ = window.show();
        }
    } else {
        if let Some(window) = app.get_webview_window(windows::NATIVE_RETURN_LABEL) {
            let _ = window.hide();
        }
        let _ = native::hide_primary_taskbar();
        for label in [windows::WEATHER_LABEL, windows::DOCK_LABEL, windows::TRAY_LABEL] {
            if let Some(window) = app.get_webview_window(label) {
                let _ = window.show();
            }
        }
        let secondary_setups = lock_state().secondary.clone();
        secondary::hide_native(&secondary_setups);
        windows::set_secondary_windows_visible(app, &secondary_setups, true);
        lock_state().native_preview = false;
    }
    let _ = app.emit(
        "desktop-shell://native-preview",
        json!({ "active": preview }),
    );
    Ok(status(app))
}