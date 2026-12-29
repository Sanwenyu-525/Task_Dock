//! 桌面层快速抽屉窗口（`desktop-layer-drawer`）：普通置顶预览窗口，不挂到桌面壁纸层。
//!
//! 由左侧分区胶囊/暂存托盘胶囊悬停 170ms 触发显示，离开或点击胶囊立即隐藏；不抢焦点、
//! 不接收鼠标输入（click-through）。窗口只读展示分区标题、路径、数量与图标预览，
//! 数据由抽屉页面在打开时自行拉取。悬停/收起由前端状态机发起，后端只负责开合、
//! 定位与事件广播，生命周期随桌面层启停/隐身/开舱/退出统一清理。

use std::sync::{Mutex, MutexGuard};

use serde::Serialize;
use tauri::{
    AppHandle, Emitter, Manager, PhysicalPosition, PhysicalSize, WebviewUrl, WebviewWindowBuilder,
};

use super::geometry;
use super::windows;
use super::lock_state;

/// 快速抽屉窗口 label：普通置顶预览窗口，不进任务栏与 Alt+Tab。
pub const DRAWER_LABEL: &str = "desktop-layer-drawer";
const DRAWER_URL: &str = "desktop-layer-drawer.html";
/// 快速抽屉开合/分区切换事件（payload：`{ open, zone }`）。
pub const EVENT_DRAWER: &str = "desktop-layer://drawer";

/// 允许出现在左侧胶囊与抽屉里的分区/托盘标识。
pub const DRAWER_ZONES: &[&str] = &["dev", "docs", "apps", "inbox", "shelf"];

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct DrawerState {
    pub open: bool,
    pub zone: Option<String>,
}

static DRAWER_ZONE: Mutex<Option<String>> = Mutex::new(None);

fn lock_zone() -> MutexGuard<'static, Option<String>> {
    DRAWER_ZONE
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner())
}

pub fn is_valid_zone(zone: &str) -> bool {
    DRAWER_ZONES.contains(&zone)
}

fn state_from_zone(zone: Option<&str>) -> DrawerState {
    let zone = zone.map(str::to_string);
    DrawerState {
        open: zone.is_some(),
        zone,
    }
}

/// 当前快速抽屉状态（供抽屉页面挂载时补齐错过的开合事件）。
pub fn current_state() -> DrawerState {
    let zone = lock_zone();
    state_from_zone(zone.as_deref())
}

fn emit_drawer(app: &AppHandle, open: bool, zone: Option<&str>) {
    let _ = app.emit(
        EVENT_DRAWER,
        serde_json::json!({ "open": open, "zone": zone }),
    );
}

/// 创建隐藏的快速抽屉窗口（普通置顶、透明、无边框、不可聚焦、点击穿透）。
pub fn create_drawer_window(app: &AppHandle) -> Result<(), String> {
    let window = WebviewWindowBuilder::new(app, DRAWER_LABEL, WebviewUrl::App(DRAWER_URL.into()))
        .title("Task Dock · 快速抽屉")
        .decorations(false)
        .transparent(true)
        .shadow(false)
        .always_on_top(true)
        .skip_taskbar(true)
        .resizable(false)
        .maximizable(false)
        .minimizable(false)
        .closable(false)
        .focused(false)
        .visible(false)
        .inner_size(geometry::DRAWER_WIDTH, geometry::DRAWER_HEIGHT)
        .build()
        .map_err(|error| format!("创建快速抽屉窗口失败：{error}"))?;
    // 只读预览：不抢前台焦点、不拦截鼠标，悬停胶囊即可预览，移出立即隐藏。
    let _ = window.set_focusable(false);
    let _ = window.set_ignore_cursor_events(true);
    apply_drawer_frame(app);
    Ok(())
}

/// 按主屏工作区摆放快速抽屉（靠近左侧分区胶囊，固定逻辑尺寸，随工作区夹取）。
pub fn apply_drawer_frame(app: &AppHandle) -> bool {
    let Some(monitor) = app.primary_monitor().ok().flatten() else {
        return false;
    };
    let position = monitor.position();
    let size = monitor.size();
    let monitor_rect = [
        position.x,
        position.y,
        position.x + size.width as i32,
        position.y + size.height as i32,
    ];
    let rect = geometry::drawer_window_rect(
        monitor_rect,
        windows::primary_work_area(),
        monitor.scale_factor(),
    );
    let Some(window) = app.get_webview_window(DRAWER_LABEL) else {
        return false;
    };
    let _ = window.set_size(PhysicalSize::new(
        (rect[2] - rect[0]).max(1) as u32,
        (rect[3] - rect[1]).max(1) as u32,
    ));
    let _ = window.set_position(PhysicalPosition::new(rect[0], rect[1]));
    true
}

/// 悬停胶囊时显示快速抽屉并广播分区；桌面层未挂载/隐身/舱打开时静默忽略。
pub fn show_drawer(app: &AppHandle, db: &crate::db::Db, zone: &str) -> Result<(), String> {
    if !is_valid_zone(zone) {
        super::desktop_files::validate_live_partition(db, zone).map_err(|error| error.to_string())?;
    }
    {
        let state = lock_state();
        if !state.enabled || state.hidden || state.cabin_open {
            return Ok(());
        }
    }
    let Some(window) = app.get_webview_window(DRAWER_LABEL) else {
        return Err("快速抽屉窗口不存在".into());
    };
    {
        let mut current = lock_zone();
        if current.as_deref() == Some(zone) {
            apply_drawer_frame(app);
            let _ = window.show();
            return Ok(());
        }
        *current = Some(zone.to_string());
    }
    apply_drawer_frame(app);
    let _ = window.show();
    emit_drawer(app, true, Some(zone));
    Ok(())
}

/// 隐藏快速抽屉并清空当前分区；未打开时无操作（幂等）。
pub fn hide_drawer(app: &AppHandle, _reason: &str) -> Result<(), String> {
    let was_open = lock_zone().take().is_some();
    if let Some(window) = app.get_webview_window(DRAWER_LABEL) {
        let _ = window.hide();
    }
    if was_open {
        emit_drawer(app, false, None);
    }
    Ok(())
}

/// 销毁快速抽屉窗口并清空状态（停用/退出/重建时调用）。
pub fn destroy_drawer_window(app: &AppHandle) {
    let _ = lock_zone().take();
    if let Some(window) = app.get_webview_window(DRAWER_LABEL) {
        let _ = window.destroy();
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn accepts_only_known_zone_and_shelf_keys() {
        for zone in ["dev", "docs", "apps", "inbox", "shelf"] {
            assert!(is_valid_zone(zone));
        }
        assert!(!is_valid_zone(""));
        assert!(!is_valid_zone("settings"));
        assert!(!is_valid_zone("Dev"));
    }

    #[test]
    fn state_reflects_current_zone() {
        assert_eq!(
            state_from_zone(None),
            DrawerState {
                open: false,
                zone: None
            }
        );
        assert_eq!(
            state_from_zone(Some("docs")),
            DrawerState {
                open: true,
                zone: Some("docs".to_string())
            }
        );
    }
}