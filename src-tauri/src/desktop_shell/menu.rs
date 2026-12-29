//! 共享浮层（桌面壳层 `desktop-shell-menu` 窗口）开合、面板状态与窗口度量上报。
//!
//! 首版只有开始菜单；v2 起同一窗口承载 7 种面板（开始菜单 / 快速设置 / 日历通知 /
//! 托盘面板 / 蓝牙设备 / 系统资源 / 天气），按面板锚点（中 / 左 / 右）动态重排窗口。
//! 状态与运行态共享父模块的全局 `STATE`（子模块可访问父模块私有项）；
//! 失焦收起由浮层窗口 `WindowEvent::Focused(false)` 触发，带 260ms 宽限避免瞬态误收。

use std::time::{Duration, Instant};

use tauri::{AppHandle, Emitter, Manager};

use super::geometry::{self, FlyoutAnchor};
use super::panel_session::{
    CloseIntent, MenuVisibilityEvent, PanelEvent, PanelOpening, PanelSessionId, PanelStamp,
};
use super::windows;
use super::STATE;

/// 浮层打开后忽略失焦事件的宽限窗口（避免 show→focus 之间的瞬态失焦误收）。
const MENU_FOCUS_GRACE_MS: u64 = 260;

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

    /// 搜索使用宿主窗口尺寸，禁止内容观测重新缩小窗口。
    fn accepts_content_metrics(self) -> bool {
        self != Self::Search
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
            let mut observed_session = None;
            loop {
                std::thread::sleep(Duration::from_millis(120));
                let (session, opened_at) = {
                    let state = super::lock_state();
                    (state.current_panel_session(), state.panel_opened_at)
                };
                let Some(session) = session else {
                    break;
                };
                if observed_session != Some(session) {
                    observed_session = Some(session);
                    seen_foreground = false;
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
                    let _ = close_panel_for_session(&app, "foreground", session);
                }
            }
            RUNNING.store(false, Ordering::SeqCst);
        });
    if spawned.is_err() {
        RUNNING.store(false, Ordering::SeqCst);
    }
}

fn emit_panel_state(
    app: &AppHandle,
    open: bool,
    panel: Option<PanelKind>,
    reason: &str,
    focus_search: bool,
    stamp: PanelStamp,
) {
    let _ = app.emit(
        "desktop-shell://panel",
        PanelEvent::new(panel, open, reason, focus_search, stamp),
    );
    if panel == Some(PanelKind::Menu) || !open {
        let _ = app.emit(
            "desktop-shell://menu-visibility",
            MenuVisibilityEvent::new(
                open && panel == Some(PanelKind::Menu),
                reason,
                focus_search,
                stamp,
            ),
        );
    }
}

fn open_effect_is_current(stamp: PanelStamp) -> bool {
    super::lock_state().panel_open_effect_is_current(stamp)
}

fn close_effect_is_current(stamp: PanelStamp) -> bool {
    super::lock_state().panel_close_effect_is_current(stamp)
}

/// 停用后直接释放旧窗口，兼容事件仍使用清理前取得的不可复用会话/转移序号。
pub(super) fn emit_disabled_panel_state(app: &AppHandle, stamp: PanelStamp) {
    if close_effect_is_current(stamp) {
        emit_panel_state(app, false, None, "disable", false, stamp);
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
    // None 与明确主屏同义；外部显示器/前台窗口探测在 STATE 锁之外。
    let primary_monitor = windows::primary_monitor_info(app);
    let foreground_before = crate::navigation::window_manager::foreground_window();
    let return_hwnd = (foreground_before != 0
        && !super::ime::is_current_process_window(foreground_before))
    .then_some(foreground_before);
    let opening = super::lock_state().begin_panel_open(
        kind,
        target_monitor,
        primary_monitor,
        return_hwnd,
        Instant::now(),
    )?;
    if !open_effect_is_current(opening.stamp) {
        return Ok(());
    }
    windows::apply_flyout_frame_on(
        app,
        opening.size.0,
        opening.size.1,
        kind.anchor(),
        target_monitor,
    );
    if !open_effect_is_current(opening.stamp) {
        return Ok(());
    }
    if opening.action == PanelOpening::FocusOnly {
        let _ = flyout.set_focus();
        return Ok(());
    }
    let _ = flyout.show();
    let _ = flyout.set_focus();
    #[cfg(windows)]
    {
        // 同一主线程置前请求在执行时再次确认原会话；迟到置前不得重开新面板/已关闭窗口。
        if let Ok(hwnd) = flyout.hwnd() {
            let hwnd_raw = hwnd.0 as isize;
            let stamp = opening.stamp;
            let _ = app.run_on_main_thread(move || {
                if open_effect_is_current(stamp) {
                    force_menu_foreground(hwnd_raw);
                }
            });
        }
        spawn_foreground_watch(app);
    }
    if !open_effect_is_current(opening.stamp) {
        return Ok(());
    }
    if opening.previous == Some(PanelKind::Menu) && kind != PanelKind::Menu {
        // 从开始菜单直接切到其他面板，兼容菜单关闭事件标识被替换的会话。
        let _ = app.emit(
            "desktop-shell://menu-visibility",
            MenuVisibilityEvent::new(
                false,
                reason,
                false,
                opening.stamp.with_session(opening.previous_session),
            ),
        );
    }
    emit_panel_state(app, true, Some(kind), reason, focus_search, opening.stamp);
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

/// 收起当前浮层（仅供明确即时关闭）。异步回执必须走条件关闭。
pub fn close_panel(app: &AppHandle, reason: &str) -> Result<(), String> {
    close_panel_matching(app, reason, None)
}

pub(super) fn close_panel_for_session(
    app: &AppHandle,
    reason: &str,
    session: PanelSessionId,
) -> Result<(), String> {
    close_panel_matching(app, reason, Some(session))
}

fn close_panel_matching(
    app: &AppHandle,
    reason: &str,
    expected: Option<PanelSessionId>,
) -> Result<(), String> {
    // 会话核验与清空状态在一次 STATE 锁内完成；不持锁执行窗口调用。
    let Some(closed) = super::lock_state().begin_panel_close(expected) else {
        return Ok(());
    };
    if let Some(flyout) = app.get_webview_window(windows::MENU_LABEL) {
        // 旧 hide 已入主线程队列时，用户可能已经重新打开；真正执行时再核对关闭代。
        let _ = app.run_on_main_thread(move || {
            if close_effect_is_current(closed.stamp) {
                let _ = flyout.hide();
            }
        });
    }
    if close_effect_is_current(closed.stamp) {
        emit_panel_state(app, false, closed.previous, reason, false, closed.stamp);
    }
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

/// 可选 token 用于异步打开内容/网页等结果。非法/过期 token 是安全 no-op，绝不降级为无参关闭。
pub fn close_menu_expected(
    app: &AppHandle,
    reason: &str,
    expected: Option<&str>,
) -> Result<(), String> {
    match CloseIntent::from_wire(expected) {
        CloseIntent::Manual => close_menu(app, reason),
        CloseIntent::Session(session) => close_panel_for_session(app, reason, session),
        CloseIntent::Ignore => Ok(()),
    }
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
    let session = {
        let state = super::lock_state();
        state.current_panel_session().filter(|_| {
            state
                .panel_opened_at
                .map(|opened| opened.elapsed() >= Duration::from_millis(MENU_FOCUS_GRACE_MS))
                .unwrap_or(true)
        })
    };
    if let Some(session) = session {
        let _ = close_panel_for_session(app, "blur", session);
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
    let Some(ticket) = super::lock_state().dock_frame.request((width, height)) else {
        return false;
    };
    // Always reconcile actual windows, even for an identical report. place_window
    // already avoids a redundant native move when the live rect actually matches.
    windows::reconcile_dock_position(app) == Some(ticket)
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
    if label == windows::DOCK_LABEL {
        return set_dock_metrics(app, width_css, height_css);
    }
    let width = width_css.clamp(96.0, geometry::TRAY_MAX_WIDTH);
    let height = height_css.clamp(32.0, geometry::DOCK_STAGE_MAX_HEIGHT);
    match label {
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
    let Some((kind, flyout_monitor, stamp)) = ({
        let state = super::lock_state();
        state.panel.map(|kind| (kind, state.flyout_monitor, state.current_panel_stamp()))
    }) else {
        return false;
    };
    // Search 的布局以已由显示器边界约束的宿主窗口为准；旧面板迟到的测量
    // 与搜索内容自身的 ResizeObserver 都无权修改它的窗口尺寸。
    if !kind.accepts_content_metrics() {
        return true;
    }
    if kind == PanelKind::Menu {
        let height = height_css.clamp(
            geometry::MENU_MIN_WINDOW_HEIGHT,
            geometry::MENU_MAX_WINDOW_HEIGHT,
        );
        {
            let mut state = super::lock_state();
            if !state.panel_open_effect_is_current(stamp) {
                return false;
            }
            state.menu_height_css = height;
        }
        if !open_effect_is_current(stamp) {
            return false;
        }
        return windows::apply_menu_frame_on(app, height, flyout_monitor);
    }
    let width = width_css.clamp(200.0, 760.0);
    let height = height_css.clamp(120.0, 1200.0);
    {
        let mut state = super::lock_state();
        if !state.panel_open_effect_is_current(stamp) {
            return false;
        }
        state.panel_size = (width, height);
    }
    if !open_effect_is_current(stamp) {
        return false;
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

    #[test]
    fn search_never_accepts_content_driven_window_resize() {
        assert!(!PanelKind::Search.accepts_content_metrics());
        for kind in [PanelKind::Menu, PanelKind::Quick, PanelKind::Cal,
            PanelKind::Tray, PanelKind::Bt, PanelKind::Sysmon, PanelKind::Weather,
            PanelKind::Ime] {
            assert!(kind.accepts_content_metrics(), "{kind:?}");
        }
    }
}