//! 桌面壳层外观设置命令：壳层与设置页可读，仅设置页可写（落库后广播同步各壳层窗口）。

use std::sync::Arc;

use tauri::{AppHandle, State};

use crate::db::Db;
use crate::desktop_shell::{appearance as appearance_prefs, windows as shell_windows};
use crate::error::{AppError, AppResult};

use super::{assert_allowed, label_allowed, SETTINGS_WINDOWS};

/// 可读取外观设置（玻璃 / 圆角 / 波浪）的壳层窗口；设置页所属窗口另在白名单外放行。
const APPEARANCE_GET_WINDOWS: &[&str] = &[
    shell_windows::DOCK_LABEL,
    shell_windows::MENU_LABEL,
    shell_windows::WEATHER_LABEL,
    shell_windows::TRAY_LABEL,
    shell_windows::NATIVE_RETURN_LABEL,
    shell_windows::BANNER_LABEL,
    shell_windows::DOCKPOP_LABEL,
];

/// 读取当前外观设置（玻璃透明度 / 模糊 / 圆角 / Dock 波浪）；壳层各窗口与设置页可读。
#[tauri::command]
pub fn desktop_shell_appearance_get(
    window: tauri::Window,
    db: State<'_, Arc<Db>>,
) -> AppResult<appearance_prefs::ShellAppearance> {
    let label = window.label();
    if !SETTINGS_WINDOWS.contains(&label) && !label_allowed(label, APPEARANCE_GET_WINDOWS) {
        return Err(AppError::Forbidden(format!(
            "窗口 {label} 无权读取桌面壳层外观设置"
        )));
    }
    Ok(appearance_prefs::load(db.inner()))
}

/// 保存外观设置；仅设置页所属窗口可写。落库后广播 `desktop-shell://appearance` 同步各壳层窗口。
#[tauri::command]
pub fn desktop_shell_set_appearance(
    app: AppHandle,
    window: tauri::Window,
    db: State<'_, Arc<Db>>,
    appearance: appearance_prefs::ShellAppearance,
) -> AppResult<appearance_prefs::ShellAppearance> {
    assert_allowed(&window, SETTINGS_WINDOWS)?;
    let saved = appearance_prefs::save(db.inner(), appearance)?;
    // Dock 位置属于外观参数：保存后立即按新位置重排 Dock 与弹层窗口（壳层未启用时为空操作）。
    shell_windows::refresh_dock_position(&app);
    let _ = tauri::Emitter::emit(&app, "desktop-shell://appearance", saved.encode());
    Ok(saved)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn appearance_whitelist_is_least_privilege() {
        assert!(APPEARANCE_GET_WINDOWS.contains(&shell_windows::DOCK_LABEL));
        assert!(APPEARANCE_GET_WINDOWS.contains(&shell_windows::BANNER_LABEL));
        assert!(APPEARANCE_GET_WINDOWS.contains(&shell_windows::DOCKPOP_LABEL));
        assert!(!APPEARANCE_GET_WINDOWS.contains(&"workspace"));
    }
}