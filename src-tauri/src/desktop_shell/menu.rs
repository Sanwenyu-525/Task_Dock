//! 共享浮层（桌面壳层 `desktop-shell-menu` 窗口）开合、面板状态与窗口度量上报。
//!
//! 首版只有开始菜单；v2 起同一窗口承载 7 种面板（开始菜单 / 快速设置 / 日历通知 /
//! 托盘面板 / 蓝牙设备 / 系统资源 / 天气），按面板锚点（中 / 左 / 右）动态重排窗口。
//! 状态与运行态共享父模块的全局 `STATE`（子模块可访问父模块私有项）；
//! 失焦收起由浮层窗口 `WindowEvent::Focused(false)` 触发，带 260ms 宽限避免瞬态误收。

use std::time::{Duration, Instant};

use tauri::{AppHandle, Emitter, Manager};

use super::geometry::{self, FlyoutAnchor};
use super::windows;
use super::STATE;

/// 浮层打开后忽略失焦事件的宽限窗口（避免 show→focus 之间的瞬态失焦误收）。
const MENU_FOCUS_GRACE_MS: u64 = 260;

/// Dock 指标上报的容差（CSS px）：实测宽高在该余量内视为未变化，避免前端测量值
/// 浮点抖动触发重复的 DB 外观读取、几何重算与 OS 窗口定位。
const DOCK_METRICS_EPSILON: f64 = 1e-3;

/// 浮层可承载的面板种类。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum PanelKind {
    Menu,
    Quick,
    Cal,
    Tray,
    Bt,
    Sysmon,
    Weather,
    Ime,
    Search,
}

impl PanelKind {
    pub fn parse(value: &str) -> Option<Self> {
        match value {
            "menu" => Some(Self::Menu),
            "quick" => Some(Self::Quick),
            "cal" => Some(Self::Cal),
            "tray" => Some(Self::Tray),
            "bt" => Some(Self::Bt),
            "sysmon" => Some(Self::Sysmon),
            "weather" => Some(Self::Weather),
            "ime" => Some(Self::Ime),
            "search" => Some(Self::Search),
            _ => None,
        }
    }

    pub fn as_str(self) -> &'static str {
        match self {
            Self::Menu => "menu",
            Self::Quick => "quick",
            Self::Cal => "cal",
            Self::Tray => "tray",
            Self::Bt => "bt",
            Self::Sysmon => "sysmon",
            Self::Weather => "weather",
            Self::Ime => "ime",
            Self::Search => "search",
        }
    }

    /// 面板锚点：开始菜单与独立搜索面板居中、天气左锚、其余托盘面板右锚。
    pub fn anchor(self) -> FlyoutAnchor {
        match self {
            Self::Menu | Self::Search => FlyoutAnchor::Center,
            Self::Weather => FlyoutAnchor::Left,
            _ => FlyoutAnchor::Right,
        }
    }

    /// 浮层默认尺寸（宽, 高，CSS px）；开始菜单宽度恒为 620。
    pub fn default_size(self) -> (f64, f64) {
        match self {
            Self::Menu => (geometry::MENU_WIDTH, 420.0),
            Self::Quick => geometry::QUICK_PANEL_SIZE,
            Self::Cal => geometry::CAL_PANEL_SIZE,
            Self::Tray => geometry::TRAY_PANEL_SIZE,
            Self::Bt => geometry::BT_PANEL_SIZE,
            Self::Sysmon => geometry::SYSMON_PANEL_SIZE,
            Self::Weather => geometry::WEATHER_PANEL_SIZE,
            Self::Ime => geometry::IME_PANEL_SIZE,
            Self::Search => geometry::SEARCH_PANEL_SIZE,
        }
    }
}

/// 把浮层窗口置前并聚焦。
///
/// 注意：Win32 窗口操作必须在主线程执行（调用方已通过 `run_on_main_thread` 调度）；
/// 历史版本曾在此对「当前前台窗口所属线程」做 `AttachThreadInput` 以绕过前台锁，
/// 但跨进程附加会把两个消息队列耦合在一起，对方消息泵异常时本线程会同步阻塞，
/// 是开始菜单链路主线程卡死（AppHang）的可疑来源。现移除附加输入，仅保留
/// `ShowWindow` / `BringWindowToTop` / `SetForegroundWindow` / `SetFocus`；
/// 若前台锁未能让浮层获得焦点，由前台轮询兜底收起，不留不可输入的面板。
#[cfg(windows)]
fn force_menu_foreground(hwnd_raw: isize) {
    use windows_sys::Win32::Foundation::HWND;
    use windows_sys::Win32::UI::Input::KeyboardAndMouse::SetFocus;
    use windows_sys::Win32::UI::WindowsAndMessaging::{
        BringWindowToTop, SetForegroundWindow, ShowWindow, SW_SHOW,
    };
    let hwnd = hwnd_raw as HWND;
    unsafe {
        ShowWindow(hwnd, SW_SHOW);
        BringWindowToTop(hwnd);
        SetForegroundWindow(hwnd);
        SetFocus(hwnd);
    }
}

/// 前台窗口轮询兜底：Tauri 的 `Focused(false)` 在 WebView2 子窗口/受限前台场景下
/// 可能不触发，导致点击其他应用或桌面后浮层残留。这里每 120ms 比较前台窗口是否为
/// 浮层自身（或其根窗口），不是则收起；浮层关闭后线程自动退出。
#[cfg(windows)]
fn spawn_foreground_watch(app: &AppHandle) {
    use std::sync::atomic::{AtomicBool, Ordering};
    static RUNNING: AtomicBool = AtomicBool::new(false);
    if RUNNING.swap(true, Ordering::SeqCst) {
        return;
    }
    let app = app.clone();
    let spawned = std::thread::Builder::new()
        .name("taskdock-menu-foreground".into())
        .spawn(move || {
            use windows_sys::Win32::UI::WindowsAndMessaging::{
                GetAncestor, GetForegroundWindow, GA_ROOT,
            };
            let mut seen_foreground = false;
            loop {
                std::thread::sleep(Duration::from_millis(120));
                let (active, opened_at) = {
                    let state = super::lock_state();
                    (state.panel.is_some(), state.panel_opened_at)
                };
                if !active {
                    break;
                }
                let Some(opened_at) = opened_at else {
                    continue;
                };
                if opened_at.elapsed() < Duration::from_millis(MENU_FOCUS_GRACE_MS) {
                    continue;
                }
                let Some(menu) = app.get_webview_window(windows::MENU_LABEL) else {
                    break;
                };
                let Ok(menu_hwnd) = menu.hwnd() else {
                    continue;
                };
                let menu_isize = menu_hwnd.0 as isize;
                let is_self = unsafe {
                    let fg = GetForegroundWindow();
                    if fg.is_null() {
                        continue;
                    }
                    let root = GetAncestor(fg, GA_ROOT);
                    fg as isize == menu_isize || (!root.is_null() && root as isize == menu_isize)
                };
                if is_self {
                    seen_foreground = true;
                    continue;
                }
                // 尚未观察到浮层成为前台时多等一会（前台切换可能慢于宽限期）；
                // 超过 1.2s 仍从未获得前台，同样收起避免残留一个不可输入的面板。
                if seen_foreground || opened_at.elapsed() >= Duration::from_millis(1200) {
                    let _ = close_panel(&app, "foreground");
                }
            }
            RUNNING.store(false, Ordering::SeqCst);
        });
    if spawned.is_err() {
        RUNNING.store(false, Ordering::SeqCst);
    }
}

fn emit_panel_state(app: &AppHandle, open: bool, panel: Option<PanelKind>, reason: &str, focus_search: bool) {
    let panel_name = panel.map(|kind| kind.as_str());
    let _ = app.emit(
        "desktop-shell://panel",
        serde_json::json!({
            "panel": panel_name,
            "open": open,
            "reason": reason,
            "focusSearch": focus_search,
        }),
    );
    if panel == Some(PanelKind::Menu) || !open {
        // 兼容首版事件：菜单开合（close 时一并通知，StartMenuApp 旧监听可安全收起）。
        let _ = app.emit(
            "desktop-shell://menu-visibility",
            serde_json::json!({
                "open": open && panel == Some(PanelKind::Menu),
                "reason": reason,
                "focusSearch": focus_search,
            }),
        );
    }
}

/// 打开指定面板（已打开同一面板时仅聚焦/移动到来源显示器）。
/// `source_label` 为触发浮层的壳层窗口 label：副屏任务栏打开时把浮层锚定到对应副屏；
/// 传 `None` 表示主屏（Win 键钩子等无窗口来源）。
pub fn open_panel_from(
    app: &AppHandle,
    kind: PanelKind,
    focus_search: bool,
    reason: &str,
    source_label: Option<&str>,
) -> Result<(), String> {
    let Some(flyout) = app.get_webview_window(windows::MENU_LABEL) else {
        return Err("桌面壳层浮层窗口不存在".into());
    };
    let target_monitor = source_label.and_then(|label| windows::monitor_info_for_label(app, label));
    let (previous, menu_height, reopened_size) = {
        // 浮层会抢走前台焦点；先记住此前的应用窗口，供输入法面板读取/切换其输入法。
        let foreground_before = crate::navigation::window_manager::foreground_window();
        let mut state = super::lock_state();
        if !state.enabled {
            return Err("桌面壳层未启用".into());
        }
        if state.panel == Some(kind) {
            state.flyout_monitor = target_monitor;
            let size = if kind == PanelKind::Menu {
                (geometry::MENU_WIDTH, state.menu_height_css)
            } else {
                state.panel_size
            };
            drop(state);
            windows::apply_flyout_frame_on(app, size.0, size.1, kind.anchor(), target_monitor);
            let _ = flyout.set_focus();
            return Ok(());
        }
        let previous = state.panel;
        if foreground_before != 0 && !super::ime::is_current_process_window(foreground_before) {
            state.panel_return_hwnd = foreground_before;
        }
        state.panel = Some(kind);
        state.flyout_monitor = target_monitor;
        state.menu_open = kind == PanelKind::Menu;
        state.panel_opened_at = Some(Instant::now());
        let menu_height = state.menu_height_css;
        if kind != PanelKind::Menu {
            // 非菜单面板每次打开先回到该面板默认尺寸，等待前端上报真实内容尺寸。
            state.panel_size = kind.default_size();
        }
        (previous, menu_height, state.panel_size)
    };
    let (width, height) = if kind == PanelKind::Menu {
        (geometry::MENU_WIDTH, menu_height)
    } else {
        reopened_size
    };
    windows::apply_flyout_frame_on(app, width, height, kind.anchor(), target_monitor);
    let _ = flyout.show();
    let _ = flyout.set_focus();
    #[cfg(windows)]
    {
        // Win32 置前/聚焦操作调度回主线程执行，避免在 async 命令线程上跨线程操作窗口。
        if let Ok(hwnd) = flyout.hwnd() {
            let hwnd_raw = hwnd.0 as isize;
            let _ = app.run_on_main_thread(move || force_menu_foreground(hwnd_raw));
        }
        spawn_foreground_watch(app);
    }
    if previous == Some(PanelKind::Menu) && kind != PanelKind::Menu {
        // 从开始菜单直接切到其他面板：通知 Dock 收起开始按钮的展开态。
        let _ = app.emit(
            "desktop-shell://menu-visibility",
            serde_json::json!({ "open": false, "reason": reason }),
        );
    }
    emit_panel_state(app, true, Some(kind), reason, focus_search);
    Ok(())
}

/// 打开指定面板（默认锚定主屏；已打开同一面板时仅聚焦）。
pub fn open_panel(
    app: &AppHandle,
    kind: PanelKind,
    focus_search: bool,
    reason: &str,
) -> Result<(), String> {
    open_panel_from(app, kind, focus_search, reason, None)
}

/// 收起当前浮层（隐藏窗口并广播状态）。
pub fn close_panel(app: &AppHandle, reason: &str) -> Result<(), String> {
    let was = {
        let mut state = super::lock_state();
        let was = state.panel;
        if was.is_none() {
            return Ok(());
        }
        state.panel = None;
        state.flyout_monitor = None;
        state.menu_open = false;
        state.panel_opened_at = None;
        was
    };
    if let Some(flyout) = app.get_webview_window(windows::MENU_LABEL) {
        // 窗口隐藏调度回主线程执行：本函数会被 async 命令线程、前台轮询线程以及
        // 主线程失焦回调复用，非主线程直接 hide 属于跨线程 Win32 操作。
        let _ = app.run_on_main_thread(move || {
            let _ = flyout.hide();
        });
    }
    emit_panel_state(app, false, was, reason, false);
    Ok(())
}

/// 兼容首版：打开开始菜单并聚焦搜索框。
pub fn open_menu(app: &AppHandle, focus_search: bool, reason: &str) -> Result<(), String> {
    open_panel(app, PanelKind::Menu, focus_search, reason)
}

/// 从指定壳层窗口（主屏三岛或副屏任务栏）打开开始菜单，浮层锚定到来源显示器。
pub fn open_menu_from(
    app: &AppHandle,
    focus_search: bool,
    reason: &str,
    source_label: &str,
) -> Result<(), String> {
    open_panel_from(
        app,
        PanelKind::Menu,
        focus_search,
        reason,
        Some(source_label),
    )
}

/// 兼容首版：收起当前浮层。
pub fn close_menu(app: &AppHandle, reason: &str) -> Result<(), String> {
    close_panel(app, reason)
}

/// 切换指定面板：同一面板已打开则收起，否则打开（默认锚定主屏）。
pub fn toggle_panel(app: &AppHandle, name: &str, reason: &str) -> Result<(), String> {
    let kind = PanelKind::parse(name).ok_or_else(|| format!("未知的桌面壳层面板：{name}"))?;
    if super::lock_state().panel == Some(kind) {
        close_panel(app, "toggle")
    } else {
        open_panel(app, kind, kind == PanelKind::Menu, reason)
    }
}

/// 从指定壳层窗口切换面板：浮层锚定到来源显示器。
pub fn toggle_panel_from(
    app: &AppHandle,
    name: &str,
    reason: &str,
    source_label: &str,
) -> Result<(), String> {
    let kind = PanelKind::parse(name).ok_or_else(|| format!("未知的桌面壳层面板：{name}"))?;
    if super::lock_state().panel == Some(kind) {
        close_panel(app, "toggle")
    } else {
        open_panel_from(app, kind, kind == PanelKind::Menu, reason, Some(source_label))
    }
}

/// 浮层窗口失焦（Tauri `WindowEvent::Focused(false)`）→ 收起。
pub fn on_menu_blur(app: &AppHandle) {
    let should_close = {
        let state = super::lock_state();
        state.panel.is_some()
            && state
                .panel_opened_at
                .map(|opened| opened.elapsed() >= Duration::from_millis(MENU_FOCUS_GRACE_MS))
                .unwrap_or(true)
    };
    if should_close {
        let _ = close_panel(app, "blur");
    }
}

/// 前端上报 Dock 胶囊尺寸（CSS px）→ 更新窗口位置/大小。
pub fn set_dock_metrics(app: &AppHandle, width_css: f64, height_css: f64) -> bool {
    if !width_css.is_finite() || !height_css.is_finite() {
        return false;
    }
    let width = width_css.clamp(160.0, 1400.0);
    // Dock 舞台在悬停预览 / 右键菜单展开时会临时高于胶囊本身，但底边始终锚定胶囊。
    let height = height_css.clamp(32.0, geometry::DOCK_STAGE_MAX_HEIGHT);
    {
        let state = super::lock_state();
        let (prev_w, prev_h) = state.dock_pill;
        if (prev_w - width).abs() <= DOCK_METRICS_EPSILON
            && (prev_h - height).abs() <= DOCK_METRICS_EPSILON
        {
            // 矩形未变化：不重复读取 DB 外观、不重算几何、不触发 place_window 的 OS 定位。
            return true;
        }
    }
    if let Ok(mut state) = STATE.lock() {
        state.dock_pill = (width, height);
    }
    // 弹层窗口始终跟随胶囊宽度与中心；固定高度与贴胶囊顶边的定位保证它不遮挡胶囊点击。
    windows::apply_dock_pop_frame(app, width);
    windows::apply_dock_frame(app, width, height)
}

/// 记录 Dock 弹层（溢出菜单等）是否处于打开状态；自动隐藏协调据此保持任务栏可见。
pub fn set_dock_pop_open(open: bool) {
    if let Ok(mut state) = STATE.lock() {
        state.dock_pop_open = open;
    }
}

/// 前端上报三岛窗口自身内容尺寸（CSS px），按窗口 label 更新对应窗口与状态。
pub fn set_island_metrics(app: &AppHandle, label: &str, width_css: f64, height_css: f64) -> bool {
    if !width_css.is_finite() || !height_css.is_finite() {
        return false;
    }
    let width = width_css.clamp(96.0, geometry::TRAY_MAX_WIDTH);
    let height = height_css.clamp(32.0, geometry::DOCK_STAGE_MAX_HEIGHT);
    match label {
        windows::DOCK_LABEL => {
            let dock_height = height_css.clamp(32.0, geometry::DOCK_STAGE_MAX_HEIGHT);
            if let Ok(mut state) = STATE.lock() {
                state.dock_pill = (width, dock_height);
            }
            windows::apply_dock_frame(app, width, dock_height)
        }
        windows::WEATHER_LABEL => {
            // 与 Dock / 托盘一致允许舞台向上临时扩展（悬停提示气泡计入舞台高度）。
            if let Ok(mut state) = STATE.lock() {
                state.weather_size = (width, height);
            }
            let ok = windows::apply_weather_frame(app, width, height);
            // Dock 靠左时跟随天气岛右缘，宽度 / 舞台变化后同步重排。
            windows::refresh_dock_position(app);
            ok
        }
        windows::TRAY_LABEL => {
            if let Ok(mut state) = STATE.lock() {
                state.tray_size = (width, height);
            }
            let ok = windows::apply_tray_frame(app, width, height);
            // Dock 靠右时贴托盘岛左缘，宽度变化后同步重排。
            windows::refresh_dock_position(app);
            ok
        }
        _ => false,
    }
}

/// 浮层内容上报尺寸（CSS px）→ 按当前面板锚点重排窗口。
pub fn set_flyout_metrics(app: &AppHandle, width_css: f64, height_css: f64) -> bool {
    if !width_css.is_finite() || !height_css.is_finite() {
        return false;
    }
    let Some((kind, flyout_monitor)) = ({
        let state = super::lock_state();
        state.panel.map(|kind| (kind, state.flyout_monitor))
    }) else {
        return false;
    };
    if kind == PanelKind::Menu {
        let height = height_css.clamp(
            geometry::MENU_MIN_WINDOW_HEIGHT,
            geometry::MENU_MAX_WINDOW_HEIGHT,
        );
        if let Ok(mut state) = STATE.lock() {
            state.menu_height_css = height;
        }
        return windows::apply_menu_frame_on(app, height, flyout_monitor);
    }
    let width = width_css.clamp(200.0, 760.0);
    let height = height_css.clamp(120.0, 1200.0);
    if let Ok(mut state) = STATE.lock() {
        state.panel_size = (width, height);
    }
    windows::apply_flyout_frame_on(app, width, height, kind.anchor(), flyout_monitor)
}

/// 兼容首版：前端上报菜单窗口内容高度（CSS px）→ 保持底边不动。
pub fn set_menu_height(app: &AppHandle, height_css: f64) -> bool {
    set_flyout_metrics(app, geometry::MENU_WIDTH, height_css)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn panel_kind_parse_roundtrip() {
        for kind in [
            PanelKind::Menu,
            PanelKind::Quick,
            PanelKind::Cal,
            PanelKind::Tray,
            PanelKind::Bt,
            PanelKind::Sysmon,
            PanelKind::Weather,
            PanelKind::Ime,
            PanelKind::Search,
        ] {
            assert_eq!(PanelKind::parse(kind.as_str()), Some(kind));
        }
        assert_eq!(PanelKind::parse("search"), Some(PanelKind::Search));
        assert_eq!(PanelKind::parse("unknown"), None);
    }

    #[test]
    fn search_panel_anchors_center_with_default_size() {
        assert_eq!(PanelKind::Search.anchor(), FlyoutAnchor::Center);
        assert_eq!(PanelKind::Search.default_size(), geometry::SEARCH_PANEL_SIZE);
    }
}