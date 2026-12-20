//! 壳层运行态快照与实时状态回读。

use serde::Serialize;
use tauri::AppHandle;

use super::{geometry, lock_state, native, windows};

/// 壳层运行态快照（不含 HWND/PID 等易变身份，可安全展示给前端）。
#[derive(Debug, Clone, Serialize)]
pub struct DesktopShellStatus {
    pub supported: bool,
    pub enabled: bool,
    /// 用户期望状态（设置 `desktop_shell_enabled`）。
    pub desired: bool,
    pub appbar_registered: bool,
    /// 主屏任务栏当前是否已被隐藏（Win32 `IsWindowVisible` 实时回读）。
    pub taskbar_hidden: bool,
    /// 底边预留的高度（物理像素，随主屏 DPI 换算）。
    pub reserved_height_px: u32,
    pub hook_active: bool,
    pub menu_open: bool,
    /// 当前共享浮层面板名（`menu` / `quick` / `cal` / `tray` / `bt` / `sysmon` / `weather`）。
    pub active_panel: Option<String>,
    pub win_key_enabled: bool,
    pub last_error: Option<String>,
    pub crash_recovered: bool,
    /// v3：当前是否处于「临时查看原生任务栏/托盘」预览。
    pub native_preview: bool,
}

/// 当前运行态快照（实时回读任务栏可见性）。
pub fn status(app: &AppHandle) -> DesktopShellStatus {
    let state = lock_state();
    let probe = native::probe_taskbar();
    let reserved_height_px = windows::primary_monitor_info(app)
        .map(|(_, scale)| geometry::scale_px(geometry::RESERVED_HEIGHT, scale) as u32)
        .unwrap_or(0);
    let appbar_alive = state
        .appbar
        .as_ref()
        .map(|host| host.is_alive())
        .unwrap_or(false);
    DesktopShellStatus {
        supported: native::supported(),
        enabled: state.enabled,
        desired: state.desired,
        appbar_registered: state.appbar_registered && appbar_alive,
        taskbar_hidden: probe.found && !probe.visible,
        reserved_height_px,
        hook_active: state.hook_active,
        menu_open: state.menu_open,
        active_panel: state.panel.map(|kind| kind.as_str().to_string()),
        win_key_enabled: state.win_key_enabled,
        last_error: state.last_error.clone(),
        crash_recovered: state.crash_recovered,
        native_preview: state.native_preview,
    }
}
