//! 桌面壳层 v3：临时查看原生任务栏/托盘（隐藏三岛、显示 `Shell_TrayWnd` 与返回浮窗）。
//!
//! 与 `restore_native`（停用壳层）不同：预览只切换可见性，不写设置、不销毁壳层、
//! 仍保持工作区底部预留；宿主自愈在预览期间只校准工作区，不重新隐藏任务栏。

use serde_json::json;
use tauri::{AppHandle, Emitter, Manager};

use super::{lock_state, menu, native, secondary_watch, status, windows, DesktopShellStatus};

pub fn set_native_preview(app: &AppHandle, preview: bool) -> Result<DesktopShellStatus, String> {
    let enabled = lock_state().enabled;
    if !enabled {
        return Err("桌面壳层未启用".into());
    }
    if preview {
        // 在 OP_LOCK 内原子化置位预览标志、隐藏副屏任务栏并恢复原生副屏任务栏；
        // 同时避免宿主 1s 自愈与副屏协调器在预览期间重新隐藏任务栏。
        secondary_watch::enter_preview(app);
        // 进入原生预览：停止自动隐藏协调线程并恢复三岛显示（退出预览后按设置恢复协调）。
        super::autohide::stop_and_show(app);
        // 关闭浮层，避免预览时浮层残留/失焦逻辑干扰。
        let _ = menu::close_panel(app, "native-preview");
        // 收起 Dock 弹层内容并恢复鼠标穿透（弹层窗口常驻透明显示，不随三岛隐藏销毁）。
        windows::dismiss_dock_pop(app);
        for label in [windows::WEATHER_LABEL, windows::DOCK_LABEL, windows::TRAY_LABEL, windows::TASKVIEW_LABEL] {
            if let Some(window) = app.get_webview_window(label) {
                let _ = window.hide();
            }
        }
        // 进入原生预览立即收起通知横幅并清空待展示队列；轮询线程继续把新通知记为已见。
        super::notification_monitor::on_native_preview_changed(app, true);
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
        // 退出原生预览：若自动隐藏仍开启，恢复底部热区/离开延迟协调。
        super::autohide::resume_if_enabled(app);
        if let Err(error) = secondary_watch::exit_preview(app) {
            tracing::warn!("退出原生预览时协调副屏任务栏失败: {error}");
        }
    }
    let _ = app.emit(
        "desktop-shell://native-preview",
        json!({ "active": preview }),
    );
    Ok(status(app))
}