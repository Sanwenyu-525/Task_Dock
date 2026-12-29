//! 桌面壳层的主屏窗口：
//! `desktop-shell-weather`（左天气岛，不聚焦）、`desktop-shell-dock`（中 Dock，不聚焦）、
//! `desktop-shell-tray`（右托盘岛，不聚焦）、`desktop-shell-dockpop`（Dock 弹层：溢出菜单等，
//! 不聚焦、固定尺寸、默认鼠标穿透）与共享浮层 `desktop-shell-menu`（可聚焦、初始隐藏、
//! 失焦自动收起；承载开始菜单 / 快速设置 / 日历 / 托盘 / 蓝牙 / 系统资源 / 天气面板）。
//!
//! 坐标全部按主显示器物理像素计算（DPI 换算见 `geometry`），窗口透明、置顶、不占任务栏；
//! 三岛窗口比胶囊可视矩形大一圈透明投影安全边距（见 `geometry::ISLAND_SHADOW_*`），
//! 圆角/半透明/外阴影全部交给 CSS 在窗口内绘制（不用 `SetWindowRgn`），避免阴影被窗口矩形裁成方形底板。

use tauri::{AppHandle, Emitter, Manager, PhysicalPosition, PhysicalSize, WebviewUrl, WebviewWindowBuilder, WindowEvent};

use super::geometry::{self, FlyoutAnchor, RectPx};
use super::secondary::{self, SecondarySetup};

pub const DOCK_LABEL: &str = "desktop-shell-dock";
pub const MENU_LABEL: &str = "desktop-shell-menu";
pub const WEATHER_LABEL: &str = "desktop-shell-weather";
pub const TRAY_LABEL: &str = "desktop-shell-tray";
/// 原生任务栏临时预览时的「返回 Task Dock 任务栏」小浮窗。
pub const NATIVE_RETURN_LABEL: &str = "desktop-shell-native-return";
/// 通知横幅窗口（右下角、不聚焦，由通知监控线程按需显示）。
pub const BANNER_LABEL: &str = "desktop-shell-banner";
/// 任务视图全屏窗口（壳层自绘窗口概览；按需创建，覆盖主屏）。
pub const TASKVIEW_LABEL: &str = "desktop-shell-taskview";
/// Dock 弹层窗口（「更多固定应用」溢出菜单等；与 Dock 胶囊同宽、固定高度、不聚焦，
/// 常驻透明且默认忽略鼠标事件，打开弹层时由前端切换为可交互）。
pub const DOCKPOP_LABEL: &str = "desktop-shell-dockpop";
/// A fixed, non-interactive surface for right tray tooltips only.
pub const TRAYTIP_LABEL: &str = "desktop-shell-traytip";
// Existence alone is not permission to show this passive surface: even a
// failed destroy may leave its label registered after setup was rejected.
static TRAYTIP_ADMITTED: std::sync::atomic::AtomicBool =
    std::sync::atomic::AtomicBool::new(false);

pub(super) fn tray_tip_surface_available(app: &AppHandle) -> bool {
    TRAYTIP_ADMITTED.load(std::sync::atomic::Ordering::Acquire)
        && app.get_webview_window(TRAYTIP_LABEL).is_some()
}
/// 所有壳层窗口 label（IPC 白名单 / 生命周期遍历用）。
pub const ALL_LABELS: [&str; 9] = [
    DOCK_LABEL,
    MENU_LABEL,
    WEATHER_LABEL,
    TRAY_LABEL,
    NATIVE_RETURN_LABEL,
    BANNER_LABEL,
    TASKVIEW_LABEL,
    DOCKPOP_LABEL,
    TRAYTIP_LABEL,
];

const DOCK_URL: &str = "desktop-shell-dock.html";
const DOCKPOP_URL: &str = "desktop-shell-dockpop.html";
const MENU_URL: &str = "desktop-shell-menu.html";
const WEATHER_URL: &str = "desktop-shell-weather.html";
const TRAY_URL: &str = "desktop-shell-tray.html";
const NATIVE_RETURN_URL: &str = "desktop-shell-native-return.html";
const BANNER_URL: &str = "desktop-shell-banner.html";
const TASKVIEW_URL: &str = "desktop-shell-taskview.html";
/// 动态副屏任务栏窗口 label 判定（`desktop-shell-secondary-<index>`）。
pub fn is_secondary_label(label: &str) -> bool {
    secondary::is_label(label)
}

const SECONDARY_URL: &str = "desktop-shell-secondary.html";

/// 主显示器矩形（物理像素）与缩放系数。
pub fn primary_monitor_info(app: &AppHandle) -> Option<(RectPx, f64)> {
    let monitor = app.primary_monitor().ok().flatten()?;
    let position = monitor.position();
    let size = monitor.size();
    Some((
        RectPx {
            left: position.x,
            top: position.y,
            right: position.x + size.width as i32,
            bottom: position.y + size.height as i32,
        },
        monitor.scale_factor(),
    ))
}

// Only non-text-input taskbar surfaces use strict admission. Menu/search,
// tray, weather, banner and return windows keep their established contracts.
fn is_passive_taskbar_island(label: &str) -> bool {
    matches!(label, DOCK_LABEL | DOCKPOP_LABEL) || secondary::is_label(label)
}

#[cfg(any(windows, test))]
fn admit_passive_taskbar_style(style: Result<u32, String>, cleanup: impl FnOnce()) -> Result<(), String> {
    // WS_EX_NOACTIVATE (Win32 SDK). A zero/failed read cannot prove admission.
    const NO_ACTIVATE: u32 = 0x0800_0000;
    match style {
        Ok(value) if value & NO_ACTIVATE != 0 => Ok(()),
        Ok(_) => { cleanup(); Err("任务栏窗口未确认不抢占前台焦点，保留原生任务栏".into()) }
        Err(error) => { cleanup(); Err(error) }
    }
}

#[cfg(windows)]
fn verify_passive_taskbar_island(window: &tauri::WebviewWindow) -> Result<(), String> {
    use windows_sys::Win32::UI::WindowsAndMessaging::{GetWindowLongPtrW, GWL_EXSTYLE, WS_EX_NOACTIVATE};
    const _: () = assert!(WS_EX_NOACTIVATE == 0x0800_0000);
    let style = window.hwnd().map(|hwnd| unsafe { GetWindowLongPtrW(hwnd.0, GWL_EXSTYLE) } as u32)
        .map_err(|_| "无法核验任务栏窗口焦点策略，保留原生任务栏".to_string());
    admit_passive_taskbar_style(style, || {
        // This is the just-created, initially invisible application window only.
        // No actual Explorer/window focus operation is performed on rejection.
        let _ = window.hide();
        let _ = window.destroy();
    })
}

fn build_island(
    app: &AppHandle,
    label: &str,
    title: &str,
    url: &str,
    width: f64,
    height: f64,
) -> Result<tauri::WebviewWindow, String> {
    let strict_passive = is_passive_taskbar_island(label);
    let builder = WebviewWindowBuilder::new(app, label, WebviewUrl::App(url.into()))
        .title(title)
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
        .inner_size(width, height);
    // `.focused(false)` only controls initial focus. Applying focusability
    // asynchronously after creation leaves a race before the first click.
    let builder = if strict_passive { builder.focusable(false) } else { builder };
    let window = builder.build()
        .map_err(|error| format!("创建 {title} 窗口失败：{error}"))?;
    if strict_passive {
        #[cfg(windows)]
        verify_passive_taskbar_island(&window)?;
    } else {
        // Existing unrelated island behavior is intentionally unchanged.
        let _ = window.set_focusable(false);
    }
    Ok(window)
}

/// 创建四个壳层窗口（隐藏），并完成初始定位与浮层失焦监听。
pub fn create_shell_windows(app: &AppHandle) -> Result<(), String> {
    TRAYTIP_ADMITTED.store(false, std::sync::atomic::Ordering::Release);
    let (dock_w, dock_h) = geometry::dock_window_dip_size(560.0, geometry::DOCK_HEIGHT);
    let dock = build_island(app, DOCK_LABEL, "Task Dock · Dock", DOCK_URL, dock_w, dock_h)?;
    let (weather_w, weather_h) = geometry::weather_window_dip_size();
    let weather = match build_island(
        app,
        WEATHER_LABEL,
        "Task Dock · 天气",
        WEATHER_URL,
        weather_w,
        weather_h,
    ) {
        Ok(window) => window,
        Err(error) => {
            let _ = dock.destroy();
            return Err(error);
        }
    };
    let (tray_w, tray_h) = geometry::tray_window_dip_size(geometry::TRAY_WIDTH, geometry::DOCK_HEIGHT);
    let tray = match build_island(
        app,
        TRAY_LABEL,
        "Task Dock · 系统托盘",
        TRAY_URL,
        tray_w,
        tray_h,
    ) {
        Ok(window) => window,
        Err(error) => {
            let _ = dock.destroy();
            let _ = weather.destroy();
            return Err(error);
        }
    };
    let menu = match WebviewWindowBuilder::new(app, MENU_LABEL, WebviewUrl::App(MENU_URL.into()))
        .title("Task Dock · 开始菜单")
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
        .inner_size(
            geometry::MENU_WIDTH + geometry::MENU_WINDOW_PAD * 2.0,
            400.0,
        )
        .build()
    {
        Ok(window) => window,
        Err(error) => {
            let _ = dock.destroy();
            let _ = weather.destroy();
            let _ = tray.destroy();
            return Err(format!("创建开始菜单窗口失败：{error}"));
        }
    };

    let return_window = match build_island(
        app,
        NATIVE_RETURN_LABEL,
        "Task Dock · 返回美化任务栏",
        NATIVE_RETURN_URL,
        geometry::NATIVE_RETURN_WIDTH,
        geometry::NATIVE_RETURN_HEIGHT,
    ) {
        Ok(window) => window,
        Err(error) => {
            let _ = dock.destroy();
            let _ = weather.destroy();
            let _ = tray.destroy();
            let _ = menu.destroy();
            return Err(error);
        }
    };
    // 预览返回浮窗初始隐藏，仅由 `preview::set_native_preview(true)` 显示。
    let _ = return_window.hide();

    let banner_window = match build_island(
        app,
        BANNER_LABEL,
        "Task Dock · 通知横幅",
        BANNER_URL,
        geometry::BANNER_WIDTH,
        geometry::BANNER_HEIGHT,
    ) {
        Ok(window) => window,
        Err(error) => {
            let _ = dock.destroy();
            let _ = weather.destroy();
            let _ = tray.destroy();
            let _ = menu.destroy();
            let _ = return_window.destroy();
            return Err(error);
        }
    };
    let _ = banner_window.hide();

    // Dock 弹层窗口：固定尺寸（胶囊宽 × 最大弹层空间），默认透明且忽略鼠标事件；
    // 只负责渲染溢出菜单等弹层，避免为了弹层把 Dock 窗口顶边上下搬动导致旧帧瞬移。
    let (dockpop_w, dockpop_h) =
        geometry::dock_pop_window_dip_size(560.0);
    let dockpop_window = match build_island(
        app,
        DOCKPOP_LABEL,
        "Task Dock · Dock 弹层",
        DOCKPOP_URL,
        dockpop_w,
        dockpop_h,
    ) {
        Ok(window) => window,
        Err(error) => {
            let _ = dock.destroy();
            let _ = weather.destroy();
            let _ = tray.destroy();
            let _ = menu.destroy();
            let _ = return_window.destroy();
            let _ = banner_window.destroy();
            return Err(error);
        }
    };
    let _ = dockpop_window.set_ignore_cursor_events(true);

    // The tooltip is optional: failure must not prevent the real tray from
    // operating, and cannot leave a large transparent input-blocking window.
    let (tip_w, tip_h) = geometry::tray_window_dip_size(
        geometry::TRAY_MAX_WIDTH, geometry::DOCK_STAGE_MAX_HEIGHT,
    );
    match build_island(app, TRAYTIP_LABEL, "Task Dock · 托盘提示", DOCKPOP_URL, tip_w, tip_h) {
        Ok(window) => {
            // This optional tray-tip is outside the strict taskbar island admission.
            // For this passive surface both settings must succeed. Keep pointer
            // transparency for its whole lifetime, not one change per hover.
            if window.set_focusable(false).is_ok()
                && window.set_ignore_cursor_events(true).is_ok()
                && place_tray_tip_surface(app)
            {
                TRAYTIP_ADMITTED.store(true, std::sync::atomic::Ordering::Release);
            } else {
                let _ = window.hide();
                let _ = window.destroy();
                tracing::warn!("托盘提示窗口不可用，保留托盘本体");
            }
        }
        Err(error) => tracing::warn!("托盘提示窗口创建失败：{error}"),
    }

    let app_for_focus = app.clone();
    menu.on_window_event(move |event| {
        if let WindowEvent::Focused(false) = event {
            crate::desktop_shell::on_menu_blur(&app_for_focus);
        }
    });

    refresh_primary_frames(app);
    apply_menu_frame(app, 380.0);
    apply_native_return_frame(app);
    apply_banner_frame(app);
    Ok(())
}

/// 创建副屏任务栏窗口（每块副屏一个整宽贴底窗口；隐藏等待启用完成后再显示）。
pub fn create_secondary_windows(app: &AppHandle, setups: &[SecondarySetup]) -> Result<(), String> {
    for setup in setups {
        let monitor = &setup.monitor;
        let label = secondary::label(monitor.index);
        let scale = monitor.scale.max(0.25);
        let width_dip = (monitor.rect.width() as f64 / scale).max(120.0);
        let height_dip = (monitor.bar_height as f64 / scale).max(24.0);
        let window = match build_island(
            app,
            &label,
            "Task Dock · 副屏任务栏",
            SECONDARY_URL,
            width_dip,
            height_dip,
        ) {
            Ok(window) => window,
            Err(error) => {
                destroy_secondary_windows(app, setups);
                return Err(error);
            }
        };
        place_window(app, &label, secondary::bar_rect(monitor));
        let _ = window.hide();
    }
    Ok(())
}

/// 显示/隐藏全部副屏任务栏窗口。
pub fn set_secondary_windows_visible(app: &AppHandle, setups: &[SecondarySetup], visible: bool) {
    for setup in setups {
        if let Some(window) = app.get_webview_window(&secondary::label(setup.monitor.index)) {
            if visible {
                let _ = window.show();
            } else {
                let _ = window.hide();
            }
        }
    }
}

/// 副屏任务栏窗口向上临时扩展（悬停提示气泡）：底边保持贴住副屏底缘，`extra_css = 0` 收回原生条带。
pub fn apply_secondary_stage(app: &AppHandle, label: &str, extra_css: f64) -> bool {
    let setup = {
        let state = super::lock_state();
        state
            .secondary
            .iter()
            .find(|setup| secondary::label(setup.monitor.index) == label)
            .cloned()
    };
    let Some(setup) = setup else {
        return false;
    };
    let rect = secondary::stage_rect(&setup.monitor, extra_css);
    place_window(app, label, rect)
}

/// 显示主屏三岛（自动隐藏呼出 / 停用 / 退出预览恢复时调用；窗口本就不聚焦，不抢焦点）。
pub fn show_primary_islands(app: &AppHandle) {
    for label in [WEATHER_LABEL, DOCK_LABEL, TRAY_LABEL] {
        if let Some(window) = app.get_webview_window(label) {
            let _ = window.show();
        }
    }
    // The passive tooltip itself remains hidden until a current layout ack.
    super::tray_tip::set_active(app, true);
}

/// 隐藏主屏三岛（自动隐藏收起；窗口不销毁）。
pub fn hide_primary_islands(app: &AppHandle) {
    super::tray_tip::set_active(app, false);
    for label in [WEATHER_LABEL, DOCK_LABEL, TRAY_LABEL] {
        if let Some(window) = app.get_webview_window(label) {
            let _ = window.hide();
        }
    }
}

/// 销毁副屏任务栏窗口（不存在时忽略）。
pub fn destroy_secondary_windows(app: &AppHandle, setups: &[SecondarySetup]) {
    for setup in setups {
        if let Some(window) = app.get_webview_window(&secondary::label(setup.monitor.index)) {
            let _ = window.destroy();
        }
    }
}

/// 按来源窗口 label 解析浮层应锚定的显示器：副屏 label 返回副屏；其余返回主屏。
pub fn monitor_info_for_label(app: &AppHandle, label: &str) -> Option<(RectPx, f64)> {
    if let Some(index) = secondary::index_from_label(label) {
        if let Some(info) = secondary::monitor_for_index(app, index) {
            return Some(info);
        }
    }
    primary_monitor_info(app)
}

/// 销毁全部壳层窗口（含动态创建的副屏任务栏窗口；不存在时忽略）。
pub fn destroy_shell_windows(app: &AppHandle) {
    TRAYTIP_ADMITTED.store(false, std::sync::atomic::Ordering::Release);
    super::tray_tip::set_active(app, false);
    for label in ALL_LABELS {
        if let Some(window) = app.get_webview_window(label) {
            let _ = window.destroy();
        }
    }
    for (label, window) in app.webview_windows() {
        if secondary::is_label(&label) {
            let _ = window.destroy();
        }
    }
}

fn window_has_rect(app: &AppHandle, label: &str, rect: RectPx) -> bool {
    let Some(window) = app.get_webview_window(label) else { return false };
    window.outer_position()
        .map(|pos| pos.x == rect.left && pos.y == rect.top)
        .unwrap_or(false)
        && window.outer_size()
            .map(|size| size.width as i32 == rect.width().max(1)
                && size.height as i32 == rect.height().max(1))
            .unwrap_or(false)
}

fn place_window(app: &AppHandle, label: &str, rect: RectPx) -> bool {
    let Some(window) = app.get_webview_window(label) else {
        return false;
    };
    let width = rect.width().max(1);
    let height = rect.height().max(1);

    // 目标矩形与当前窗口一致时不重排：重复 SetWindowPos 会触发 WebView2 子窗重绘。
    let unchanged = window
        .outer_position()
        .map(|pos| pos.x == rect.left && pos.y == rect.top)
        .unwrap_or(false)
        && window
            .outer_size()
            .map(|size| size.width == width as u32 && size.height == height as u32)
            .unwrap_or(false);
    if unchanged {
        return true;
    }

    // 位置与尺寸一次 SetWindowPos 原子提交。Dock 舞台会随悬停预览、右键菜单向上扩展高度，
    // 底边必须原地不动：若先 set_size（顶边不动向下撑高，胶囊被推出屏幕）再 set_position（上移），
    // 两次异步 SetWindowPos 之间的中间态会被 DWM 呈现出来，真机表现为鼠标滑过 Dock 时画面闪动。
    // 与 notification_window::set_rect_atomic 同一做法。
    #[cfg(windows)]
    {
        use windows_sys::Win32::UI::WindowsAndMessaging::{
            SetWindowPos, SWP_NOACTIVATE, SWP_NOOWNERZORDER, SWP_NOZORDER,
        };
        if let Ok(hwnd) = window.hwnd() {
            let ok = unsafe {
                SetWindowPos(
                    hwnd.0,
                    std::ptr::null_mut(),
                    rect.left,
                    rect.top,
                    width,
                    height,
                    SWP_NOZORDER | SWP_NOACTIVATE | SWP_NOOWNERZORDER,
                )
            };
            if ok != 0 {
                return true;
            }
        }
    }

    let size_set = window
        .set_size(PhysicalSize::new(width as u32, height as u32))
        .is_ok();
    let position_set = window
        .set_position(PhysicalPosition::new(rect.left, rect.top))
        .is_ok();
    size_set && position_set
}

/// 当前 Dock 水平位置（读取持久化外观，缺失或读取失败回默认居中）。
fn dock_position(app: &AppHandle) -> geometry::DockPosition {
    app.try_state::<std::sync::Arc<crate::db::Db>>()
        .map(|db| super::appearance::load(db.inner()).dock_position)
        .unwrap_or_default()
}

#[derive(Debug, Clone, Copy, PartialEq)]
struct PrimaryFrameRequest {
    dock: super::dock_frame_model::Ticket,
    weather: (f64, f64),
    tray: (f64, f64),
    monitor: RectPx,
    scale: f64,
    position: geometry::DockPosition,
}

fn current_primary_frames(app: &AppHandle) -> Option<PrimaryFrameRequest> {
    let (dock, weather, tray) = {
        let state = super::lock_state();
        (state.dock_frame.current()?, state.weather_size, state.tray_size)
    };
    let (monitor, scale) = primary_monitor_info(app)?;
    Some(PrimaryFrameRequest {
        dock, weather, tray, monitor, scale, position: dock_position(app),
    })
}

/// Current, confirmed visual-pillar budget. Missing side windows, a pending
/// placement, a changed monitor or an unavailable rect yields unknown.
pub(super) fn dock_width_budget_css(app: &AppHandle) -> Option<f64> {
    let request = current_primary_frames(app)?;
    let weather = geometry::weather_window_rect(
        request.monitor, request.scale, request.weather.0, request.weather.1,
    );
    let tray = geometry::tray_window_rect(
        request.monitor, request.scale, request.tray.0, request.tray.1,
    );
    if !window_has_rect(app, WEATHER_LABEL, weather)
        || !window_has_rect(app, TRAY_LABEL, tray)
        || current_primary_frames(app)? != request {
        return None;
    }
    geometry::dock_pill_width_budget_css(
        request.monitor, request.scale, request.position,
        request.weather.0, request.tray.0,
        super::backdrop::dock_width_limit_css(request.monitor, request.scale, request.position),
    )
}

fn emit_dock_budget_invalidation(app: &AppHandle, budget: Option<f64>) -> bool {
    // Existing status-changed channel, invalidate only. Subscribers re-read
    // authoritative status: never consume an out-of-date width from an event.
    app.emit(
        "desktop-shell://status-changed",
        serde_json::json!({ "reason": "dock-width-budget", "ok": budget.is_some() }),
    ).is_ok()
}

pub(super) fn publish_dock_budget_change(app: &AppHandle) {
    let budget = dock_width_budget_css(app);
    let changed = {
        let mut state = super::lock_state();
        state.dock_frame.current().is_some()
            && super::snapshot::mark_dock_budget_notice(&mut state.last_dock_budget_notice, budget)
    };
    if changed && !emit_dock_budget_invalidation(app, budget) {
        // Do not hold ShellState while emitting. A failed event remains
        // recoverable on the next reconciliation; don't clear a newer value.
        let mut state = super::lock_state();
        if state.last_dock_budget_notice == Some(budget) {
            state.last_dock_budget_notice = None;
        }
    }
}

fn place_primary_dock(app: &AppHandle, request: PrimaryFrameRequest) -> bool {
    let (w, h) = request.dock.size;
    let dock = geometry::dock_window_rect_at(
        request.monitor, request.scale, w, h, request.position, request.weather.0, request.tray.0,
    );
    let pop = geometry::dock_pop_window_rect_at(
        request.monitor, request.scale, w, geometry::DOCK_HEIGHT,
        request.position, request.weather.0, request.tray.0,
    );
    let dock_ok = place_window(app, DOCK_LABEL, dock);
    let pop_ok = place_window(app, DOCKPOP_LABEL, pop);
    dock_ok && pop_ok
        && window_has_rect(app, DOCK_LABEL, dock)
        && window_has_rect(app, DOCKPOP_LABEL, pop)
}

pub(super) fn reconcile_dock_position(app: &AppHandle) -> Option<super::dock_frame_model::Ticket> {
    super::dock_frame_model::reconcile(
        || current_primary_frames(app),
        |request| place_primary_dock(app, request),
    ).map(|request| request.dock)
}

/// Reapply the latest measurements on startup, without overwriting any early report.
/// This path also places both neighbours from the same monitor/scale snapshot.
pub(super) fn refresh_primary_frames(app: &AppHandle) {
    let _ = super::dock_frame_model::reconcile(
        || current_primary_frames(app),
        |request| {
            let weather = geometry::weather_window_rect(
                request.monitor, request.scale, request.weather.0, request.weather.1,
            );
            let tray = geometry::tray_window_rect(
                request.monitor, request.scale, request.tray.0, request.tray.1,
            );
            let weather_ok = place_window(app, WEATHER_LABEL, weather);
            let tray_ok = place_window(app, TRAY_LABEL, tray);
            let dock_ok = place_primary_dock(app, request);
            weather_ok && tray_ok && dock_ok
        },
    );
    publish_dock_budget_change(app);
}

/// Reflow after appearance or neighbour changes using the measured current frame.
pub fn refresh_dock_position(app: &AppHandle) {
    let _ = reconcile_dock_position(app);
    publish_dock_budget_change(app);
}

/// 切换 Dock 弹层窗口是否接收鼠标事件：弹层打开时先对齐位置再放行点击，关闭后回到完全穿透。
/// 对齐由 `place_window` 的矩形未变短路兜底：目标矩形已一致时不会 SetWindowPos，
/// 因此放行鼠标事件不会平白移动窗口。
pub fn set_dock_pop_interactive(app: &AppHandle, interactive: bool) -> bool {
    if interactive {
        let _ = reconcile_dock_position(app);
    }
    if let Some(window) = app.get_webview_window(DOCKPOP_LABEL) {
        let _ = window.set_ignore_cursor_events(!interactive);
    }
    true
}

/// 强制收起 Dock 弹层（原生预览 / 停用壳层等 Rust 侧切换场景）：清空内容并恢复鼠标穿透。
pub fn dismiss_dock_pop(app: &AppHandle) {
    if let Some(window) = app.get_webview_window(DOCKPOP_LABEL) {
        let _ = window.set_ignore_cursor_events(true);
    }
    let _ = app.emit_to(
        DOCKPOP_LABEL,
        "desktop-shell://dockpop-spec",
        serde_json::json!({ "spec": null }),
    );
    super::lock_state().dock_pop_open = false;
}

/// 更新左侧天气岛窗口位置与大小。
pub fn apply_weather_frame(app: &AppHandle, width_css: f64, height_css: f64) -> bool {
    let Some((monitor, scale)) = primary_monitor_info(app) else {
        return false;
    };
    let rect = geometry::weather_window_rect(monitor, scale, width_css, height_css);
    place_window(app, WEATHER_LABEL, rect)
}

/// The passive tooltip window follows only true monitor geometry, never hover
/// text or its measured size. It is placed before any native show.
pub(super) fn place_tray_tip_surface(app: &AppHandle) -> bool {
    let Some((monitor, scale)) = primary_monitor_info(app) else { return false; };
    let rect = geometry::tray_tip_window_rect(monitor, scale);
    place_window(app, TRAYTIP_LABEL, rect) && window_has_rect(app, TRAYTIP_LABEL, rect)
}

/// 更新右侧托盘岛窗口位置与大小（始终贴右缘）。
pub fn apply_tray_frame(app: &AppHandle, width_css: f64, height_css: f64) -> bool {
    let Some((monitor, scale)) = primary_monitor_info(app) else {
        return false;
    };
    let rect = geometry::tray_window_rect(monitor, scale, width_css, height_css);
    place_window(app, TRAY_LABEL, rect)
}

/// 更新共享浮层窗口位置与大小（按当前面板锚点定位）。
pub fn apply_native_return_frame(app: &AppHandle) -> bool {
    let Some((monitor, scale)) = primary_monitor_info(app) else {
        return false;
    };
    let rect = geometry::native_return_window_rect(monitor, scale);
    place_window(app, NATIVE_RETURN_LABEL, rect)
}

/// 通知横幅窗口位置（主屏右下角；显示前由通知监控调用以适配 DPI / 主屏变化）。
pub fn apply_banner_frame(app: &AppHandle) -> bool {
    let Some((monitor, scale)) = primary_monitor_info(app) else {
        return false;
    };
    let rect = geometry::banner_window_rect(monitor, scale);
    place_window(app, BANNER_LABEL, rect)
}

/// 更新共享浮层窗口位置与大小（按当前面板锚点定位；`monitor=None` 使用主屏）。
pub fn apply_flyout_frame_on(
    app: &AppHandle,
    width_css: f64,
    height_css: f64,
    anchor: FlyoutAnchor,
    monitor_info: Option<(RectPx, f64)>,
) -> bool {
    let Some((monitor, scale)) = monitor_info.or_else(|| primary_monitor_info(app)) else {
        return false;
    };
    let rect = if anchor == FlyoutAnchor::Center && (width_css - geometry::MENU_WIDTH).abs() < 0.5 {
        // 开始菜单保持既有夹取规则（最小 180 / 最大 470 DIP），避免历史行为回退。
        geometry::menu_window_rect(monitor, scale, height_css)
    } else {
        geometry::flyout_window_rect(monitor, scale, width_css, height_css, anchor)
    };
    place_window(app, MENU_LABEL, rect)
}

/// 更新共享浮层窗口位置与大小（按当前面板锚点定位，默认主屏）。
pub fn apply_flyout_frame(
    app: &AppHandle,
    width_css: f64,
    height_css: f64,
    anchor: FlyoutAnchor,
) -> bool {
    apply_flyout_frame_on(app, width_css, height_css, anchor, None)
}

/// 兼容首版命令：按开始菜单居中对齐更新浮层高度。
pub fn apply_menu_frame_on(
    app: &AppHandle,
    window_height_css: f64,
    monitor_info: Option<(RectPx, f64)>,
) -> bool {
    apply_flyout_frame_on(
        app,
        geometry::MENU_WIDTH,
        window_height_css,
        FlyoutAnchor::Center,
        monitor_info,
    )
}

/// 兼容首版命令：按开始菜单居中对齐更新浮层高度（默认主屏）。
pub fn apply_menu_frame(app: &AppHandle, window_height_css: f64) -> bool {
    apply_menu_frame_on(app, window_height_css, None)
}

/// 任务视图窗口按需创建（已存在则复用）；全屏覆盖主屏、置顶、可聚焦。
pub fn get_or_create_taskview(app: &AppHandle) -> Result<tauri::WebviewWindow, String> {
    if let Some(window) = app.get_webview_window(TASKVIEW_LABEL) {
        return Ok(window);
    }
    let (monitor, scale) = primary_monitor_info(app).unwrap_or_else(|| {
        (
            RectPx {
                left: 0,
                top: 0,
                right: 1920,
                bottom: 1080,
            },
            1.0,
        )
    });
    let width = (monitor.width() as f64 / scale).max(1.0);
    let height = (monitor.height() as f64 / scale).max(1.0);
    let window = WebviewWindowBuilder::new(app, TASKVIEW_LABEL, WebviewUrl::App(TASKVIEW_URL.into()))
        .title("Task Dock · 任务视图")
        .decorations(false)
        .transparent(true)
        .shadow(false)
        .always_on_top(true)
        .skip_taskbar(true)
        .resizable(false)
        .maximizable(false)
        .minimizable(false)
        .closable(false)
        .focused(true)
        .visible(false)
        .inner_size(width, height)
        .build()
        .map_err(|error| format!("创建任务视图窗口失败：{error}"))?;
    Ok(window)
}

/// 把任务视图窗口铺满目标屏幕：来源窗口位于副屏任务栏时铺满对应副屏，其余铺满主屏
/// （对齐 Windows 任务视图「在哪块屏幕唤起就显示在哪块屏幕」）。
pub fn place_taskview_fullscreen(app: &AppHandle, source_label: Option<&str>) -> bool {
    let secondary = source_label
        .and_then(secondary::index_from_label)
        .and_then(|index| secondary::monitor_for_index(app, index));
    let Some((monitor, _scale)) = secondary.or_else(|| primary_monitor_info(app)) else {
        return false;
    };
    place_window(app, TASKVIEW_LABEL, monitor)
}

#[cfg(test)]
mod passive_taskbar_tests {
    use super::*;
    use std::cell::Cell;

    #[test]
    fn strict_nonactivation_applies_only_to_taskbar_and_its_overflow() {
        let secondary_label = secondary::label(1);
        for label in [DOCK_LABEL, DOCKPOP_LABEL, secondary_label.as_str()] {
            assert!(is_passive_taskbar_island(label));
        }
        for label in [MENU_LABEL, WEATHER_LABEL, TRAY_LABEL, BANNER_LABEL, NATIVE_RETURN_LABEL, TRAYTIP_LABEL, TASKVIEW_LABEL, "desktop-shell-secondary-unknown"] {
            assert!(!is_passive_taskbar_island(label));
        }
    }

    #[test]
    fn old_focused_only_style_is_rejected_but_verified_noactivate_is_admitted() {
        let cleanups = Cell::new(0);
        let cleanup = || cleanups.set(cleanups.get() + 1);
        // Old `.focused(false)` may still produce an activatable top-level window.
        assert!(admit_passive_taskbar_style(Ok(0x0000_0080), cleanup).is_err());
        assert_eq!(cleanups.get(), 1);
        assert!(admit_passive_taskbar_style(Ok(0x0800_0080), cleanup).is_ok());
        assert_eq!(cleanups.get(), 1);
        assert!(admit_passive_taskbar_style(Ok(0), cleanup).is_err());
        assert!(admit_passive_taskbar_style(Err("fixture read failed".into()), cleanup).is_err());
        assert_eq!(cleanups.get(), 3);
    }
}
