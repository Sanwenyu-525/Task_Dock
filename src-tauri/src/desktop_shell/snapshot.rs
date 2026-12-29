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
    /// Confirmed free Dock pillar width (CSS px), excluding shadow padding.
    /// Null when actual monitor/neighbour frame geometry is unknown/changing.
    pub dock_width_budget_css: Option<f64>,
    pub hook_active: bool,
    pub menu_open: bool,
    /// 当前共享浮层面板名（`menu` / `quick` / `cal` / `tray` / `bt` / `sysmon` / `weather`）。
    pub active_panel: Option<String>,
    /// 共享浮层当前会话及单调转移序号（十进制字符串，防止 JS 精度丢失）。
    pub active_panel_session: Option<String>,
    pub panel_transition_seq: String,
    pub win_key_enabled: bool,
    pub last_error: Option<String>,
    pub crash_recovered: bool,
    /// v3：当前是否处于「临时查看原生任务栏/托盘」预览。
    pub native_preview: bool,
    /// 任务栏自动隐藏开关（设置 `desktop_shell_auto_hide`，默认关）。
    pub auto_hide_enabled: bool,
}

/// Record a meaningful budget transition. Unknown and zero are distinct, and
/// re-observing the same value does not invalidate clients on every resize.
pub(super) fn mark_dock_budget_notice(previous: &mut Option<Option<f64>>, budget: Option<f64>) -> bool {
    if *previous == Some(budget) {
        return false;
    }
    *previous = Some(budget);
    true
}

#[cfg(test)]
mod dock_budget_notice_tests {
    use super::mark_dock_budget_notice;

    #[test]
    fn dock_budget_notices_deduplicate_and_distinguish_unknown_from_zero() {
        let mut previous = None;
        for (budget, changed) in [
            (None, true), (None, false), (Some(800.0), true), (Some(800.0), false),
            (Some(360.0), true), (None, true), (None, false), (Some(0.0), true),
            (Some(0.0), false), (Some(360.0), true),
        ] {
            assert_eq!(mark_dock_budget_notice(&mut previous, budget), changed);
        }
    }
}

/// 当前运行态快照（实时回读任务栏可见性）。
pub fn status(app: &AppHandle) -> DesktopShellStatus {
    // 先在锁内拷贝需要的运行态字段并立即释放；任务栏探测、显示器枚举等
    // 跨进程/运行时调用不要持有 `STATE` 锁，避免与其它线程抢锁形成锁序反转。
    let (
        enabled,
        desired,
        appbar_registered,
        hook_active,
        menu_open,
        panel,
        panel_stamp,
        win_key_enabled,
        last_error,
        crash_recovered,
        native_preview,
        auto_hide,
        appbar_alive,
    ) = {
        let state = lock_state();
        (
            state.enabled,
            state.desired,
            state.appbar_registered,
            state.hook_active,
            state.menu_open,
            state.panel,
            state.current_panel_stamp(),
            state.win_key_enabled,
            state.last_error.clone(),
            state.crash_recovered,
            state.native_preview,
            state.auto_hide,
            state.appbar.as_ref().map(|host| host.is_alive()).unwrap_or(false),
        )
    };
    let probe = native::probe_taskbar();
    let reserved_height_px = windows::primary_monitor_info(app)
        .map(|(_, scale)| geometry::scale_px(geometry::RESERVED_HEIGHT, scale) as u32)
        .unwrap_or(0);
    DesktopShellStatus {
        supported: native::supported(),
        enabled,
        desired,
        appbar_registered: appbar_registered && appbar_alive,
        taskbar_hidden: probe.found && !probe.visible,
        reserved_height_px,
        dock_width_budget_css: windows::dock_width_budget_css(app),
        hook_active,
        menu_open,
        active_panel: panel.map(|kind| kind.as_str().to_string()),
        active_panel_session: panel_stamp.session_wire(),
        panel_transition_seq: panel_stamp.transition_wire(),
        win_key_enabled,
        last_error,
        crash_recovered,
        native_preview,
        auto_hide_enabled: auto_hide,
    }
}
