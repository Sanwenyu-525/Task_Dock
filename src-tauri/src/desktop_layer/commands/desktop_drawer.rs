//! 快速抽屉专用命令：只允许桌面层窗口触发显示/隐藏，抽屉窗口只能读取自己的开合状态。
//! 全部复用 `desktop_layer::drawer`，不写设置、不改数据库、不触碰其他窗口。

use tauri::{AppHandle, State};
use std::sync::Arc;
use crate::db::Db;

use crate::desktop_layer::drawer::{self, DrawerState, DRAWER_LABEL};
use crate::error::{AppError, AppResult};

use super::{assert_allowed, LAYER_WINDOWS};

const DRAWER_WINDOWS: &[&str] = &[DRAWER_LABEL];

/// 左侧胶囊悬停 170ms：显示快速抽屉并定位到指定分区/暂存托盘。
#[tauri::command]
pub fn desktop_layer_drawer_show(
    app: AppHandle,
    window: tauri::Window,
    zone: String,
    db: State<'_, Arc<Db>>,
) -> AppResult<()> {
    assert_allowed(&window, LAYER_WINDOWS, "显示快速抽屉")?;
    drawer::show_drawer(&app, db.inner(), &zone).map_err(AppError::Unavailable)
}

/// 离开/点击胶囊：收起快速抽屉（幂等）。
#[tauri::command]
pub fn desktop_layer_drawer_hide(app: AppHandle, window: tauri::Window) -> AppResult<()> {
    assert_allowed(&window, LAYER_WINDOWS, "收起快速抽屉")?;
    drawer::hide_drawer(&app, "layer").map_err(AppError::Unavailable)
}

/// 抽屉窗口挂载时同步当前开合状态，避免错过挂载前的事件。
#[tauri::command]
pub fn desktop_layer_drawer_state(window: tauri::Window) -> AppResult<DrawerState> {
    assert_allowed(&window, DRAWER_WINDOWS, "读取快速抽屉状态")?;
    Ok(drawer::current_state())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::desktop_layer::LAYER_LABEL;

    #[test]
    fn drawer_privileges_stay_separate_from_layer() {
        assert!(LAYER_WINDOWS.contains(&LAYER_LABEL));
        assert!(!LAYER_WINDOWS.contains(&DRAWER_LABEL));
        assert!(DRAWER_WINDOWS.contains(&DRAWER_LABEL));
        assert!(!DRAWER_WINDOWS.contains(&LAYER_LABEL));
    }
}