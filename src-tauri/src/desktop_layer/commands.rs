//! 桌面层 IPC 命令层：按调用窗口白名单校验，业务逻辑在 `desktop_layer` 模块。
//! 启停只走本文件的专用命令；通用设置写入只允许保存期望值。

use std::sync::Arc;

use tauri::{AppHandle, State};

use crate::db::Db;
use crate::desktop_layer::{self, DesktopLayerStatus, LAYER_LABEL};
use crate::error::{AppError, AppResult};

/// 设置页所属窗口：可读状态、启停、隐身。
const SETTINGS_WINDOWS: &[&str] = &["workspace", "main"];
/// 桌面层窗口：可读状态、隐身/恢复（拉手）。
const LAYER_WINDOWS: &[&str] = &[LAYER_LABEL];

fn assert_allowed(window: &tauri::Window, allowed: &[&str], action: &str) -> AppResult<()> {
    let label = window.label();
    if allowed.contains(&label) {
        Ok(())
    } else {
        Err(AppError::Forbidden(format!("窗口 {label} 无权{action}")))
    }
}

#[tauri::command]
pub async fn desktop_layer_status(
    app: AppHandle,
    window: tauri::Window,
) -> AppResult<DesktopLayerStatus> {
    assert_allowed(
        &window,
        &[SETTINGS_WINDOWS, LAYER_WINDOWS].concat(),
        "读取桌面层状态",
    )?;
    Ok(desktop_layer::status(&app))
}

#[tauri::command]
pub async fn desktop_layer_set_enabled(
    app: AppHandle,
    window: tauri::Window,
    db: State<'_, Arc<Db>>,
    enabled: bool,
) -> AppResult<DesktopLayerStatus> {
    assert_allowed(&window, SETTINGS_WINDOWS, "启停桌面层")?;
    desktop_layer::set_enabled(app, db.inner().clone(), enabled).await
}

#[tauri::command]
pub async fn desktop_layer_set_hidden(
    app: AppHandle,
    window: tauri::Window,
    hidden: bool,
) -> AppResult<DesktopLayerStatus> {
    assert_allowed(
        &window,
        &[SETTINGS_WINDOWS, LAYER_WINDOWS].concat(),
        "隐身或恢复桌面层",
    )?;
    desktop_layer::set_hidden(app, hidden).await
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_settings_and_layer_windows_are_whitelisted() {
        let all = [SETTINGS_WINDOWS, LAYER_WINDOWS].concat();
        for label in ["workspace", "main", LAYER_LABEL] {
            assert!(all.contains(&label));
        }
        assert!(SETTINGS_WINDOWS.contains(&"workspace"));
        assert!(!SETTINGS_WINDOWS.contains(&LAYER_LABEL));
        assert!(!all.contains(&"desktop-layer-unknown"));
    }
}
