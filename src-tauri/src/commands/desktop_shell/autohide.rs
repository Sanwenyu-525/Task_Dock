//! 任务栏自动隐藏开关命令：读取与切换（设置页所属窗口 + 三岛）。

use std::sync::Arc;

use tauri::{AppHandle, State};

use crate::db::Db;
use crate::desktop_shell::{self, windows as shell_windows};
use crate::error::AppResult;

use super::assert_allowed;

/// 可切换任务栏自动隐藏的窗口：设置页所属窗口 + 三岛 + Dock 弹层（右键菜单在 Dock / 托盘 / 弹层内触发）。
const AUTO_HIDE_WINDOWS: &[&str] = &[
    "workspace",
    "main",
    shell_windows::DOCK_LABEL,
    shell_windows::WEATHER_LABEL,
    shell_windows::TRAY_LABEL,
    shell_windows::DOCKPOP_LABEL,
];

/// 读取任务栏自动隐藏开关当前值（设置 `desktop_shell_auto_hide`，默认关）。
#[tauri::command]
pub fn desktop_shell_auto_hide_get(window: tauri::Window) -> AppResult<bool> {
    assert_allowed(&window, AUTO_HIDE_WINDOWS)?;
    Ok(desktop_shell::autohide::is_enabled())
}

/// 切换任务栏自动隐藏：立即生效并持久化；开启且壳层运行时启动协调，关闭时恢复三岛显示。
#[tauri::command]
pub async fn desktop_shell_set_auto_hide(
    app: AppHandle,
    window: tauri::Window,
    db: State<'_, Arc<Db>>,
    enabled: bool,
) -> AppResult<bool> {
    assert_allowed(&window, AUTO_HIDE_WINDOWS)?;
    desktop_shell::autohide::apply_setting(&app, db.inner(), enabled)?;
    Ok(enabled)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn auto_hide_whitelist_is_least_privilege() {
        assert!(AUTO_HIDE_WINDOWS.contains(&shell_windows::DOCK_LABEL));
        assert!(AUTO_HIDE_WINDOWS.contains(&shell_windows::DOCKPOP_LABEL));
        assert!(!AUTO_HIDE_WINDOWS.contains(&shell_windows::MENU_LABEL));
    }
}