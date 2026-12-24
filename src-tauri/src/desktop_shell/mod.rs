//! 桌面壳层（Desktop Shell）：用 Task Dock 自己的 Dock + 开始菜单替换 Windows 11
//! 原生的任务栏与开始菜单（首版：应用启动与搜索）。
//!
//! 路线：独立壳层（不注入 Explorer、不改系统文件/注册表）——
//! 隐藏主屏 `Shell_TrayWnd` + 独立 AppBar 宿主窗口预留底边 64 DIP +
//! 两个轻量 Tauri 窗口（Dock / 开始菜单）+ 可选 Win 键钩子；
//! 恢复兜底：关闭开关/正常退出清理、`Ctrl+Win+T`、看护子进程、启动 crash marker 自愈。
//!
//! 状态机：`Disabled → Enabling → Enabled → Disabling → Disabled`，所有转换由
//! 全局 `STATE` 互斥串行；`status()` 实时回读任务栏可见性，不缓存假值。

pub mod agenda;
pub mod autohide;
pub mod app_actions;
pub mod appearance;
pub mod apps;
pub mod audio_mixer;
pub mod backdrop;
pub mod bluetooth;
pub mod controls;
pub mod geolocation;
pub mod geometry;
pub mod hook;
pub mod identity;
pub mod ime;
pub mod audio;
pub mod power;
pub mod installed_apps;
pub mod local_calendar;
mod menu;
pub mod media;
pub mod metrics;
pub mod native;
pub mod notification_monitor;
pub mod notification_tracker;
pub mod notifications;
pub mod pinyin_keys;
pub mod preview;
pub mod probe;
pub mod radios;
pub mod running;
pub mod running_apps;
pub mod secondary;
pub mod shell_verbs;
pub mod search_history;
mod secondary_watch;
mod snapshot;
pub mod taskbar_pins;
pub mod taskview;
pub mod tray_items;
pub mod watchdog;
pub mod weather;
pub mod wifi;
pub mod windows;
pub mod winrt;

pub use menu::{
    close_menu, close_panel, on_menu_blur, open_menu, open_menu_from, open_panel, open_panel_from,
    set_dock_metrics, set_dock_pop_open, set_flyout_metrics, set_island_metrics, set_menu_height,
    toggle_panel, toggle_panel_from, PanelKind,
};
pub use snapshot::{status, DesktopShellStatus};

use std::path::{Path, PathBuf};
use std::process::Child;
use std::sync::{Arc, Mutex, MutexGuard};
use std::time::Instant;

use tauri::{AppHandle, Emitter, Manager};

use crate::db::{Db, Settings};
use crate::error::{AppError, AppResult};
use crate::navigation::router::{self, NavigateOptions};
use crate::navigation::{NavigationResult, ACTION_OPEN_APP};

use geometry::RectPx;
use hook::{HookAction, KeyHook};
use native::AppBarHost;

pub use apps::{DesktopShellApps, ShellApp};

/// 会话标记文件名（位于数据目录）：启用时写入，禁用/正常退出时删除；
/// 启动时若存在则说明上次异常退出，需要强制恢复任务栏并停用壳层。
const MARKER_FILE: &str = "desktop-shell.session";

struct ShellState {
    enabled: bool,
    desired: bool,
    appbar: Option<AppBarHost>,
    hook: Option<KeyHook>,
    watchdog: Option<Child>,
    taskbar_was_visible: bool,
    /// 壳层启用前的主屏工作区（物理像素），恢复/回滚时按原值还原。
    original_work_area: Option<RectPx>,
    menu_open: bool,
    panel_opened_at: Option<Instant>,
    /// 当前共享浮层面板（menu / quick / cal / tray / bt / sysmon / weather）。
    panel: Option<PanelKind>,
    /// 共享浮层锚定的显示器（物理矩形与缩放；None 使用主屏）。
    flyout_monitor: Option<(RectPx, f64)>,
    panel_size: (f64, f64),
    /// 打开共享浮层前的前台应用窗口句柄（浮层抢到焦点后，输入法面板仍切换它）。
    panel_return_hwnd: isize,
    hook_active: bool,
    win_key_enabled: bool,
    last_error: Option<String>,
    crash_recovered: bool,
    appbar_registered: bool,
    dock_pill: (f64, f64),
    /// Dock 弹层窗口（溢出菜单等）当前是否可交互（打开弹层）；自动隐藏期间据此保持任务栏可见。
    dock_pop_open: bool,
    weather_size: (f64, f64),
    tray_size: (f64, f64),
    menu_height_css: f64,
    /// v3：当前是否处于「临时查看原生任务栏/托盘」预览（不写设置）。
    native_preview: bool,
    /// 任务栏自动隐藏开关（设置 `desktop_shell_auto_hide`，默认关）。
    auto_hide: bool,
    /// 多显示器：当前副屏任务栏与原生副屏任务栏隐去句柄（停用/预览/退出时恢复）。
    secondary: Vec<secondary::SecondarySetup>,
}

static STATE: Mutex<ShellState> = Mutex::new(ShellState {
    enabled: false,
    desired: false,
    appbar: None,
    hook: None,
    watchdog: None,
    taskbar_was_visible: true,
    original_work_area: None,
    menu_open: false,
    panel_opened_at: None,
    panel: None,
    flyout_monitor: None,
    panel_size: geometry::QUICK_PANEL_SIZE,
    hook_active: false,
    win_key_enabled: true,
    last_error: None,
    crash_recovered: false,
    appbar_registered: false,
    dock_pill: (560.0, geometry::DOCK_HEIGHT),
    dock_pop_open: false,
    weather_size: (geometry::WEATHER_WIDTH, geometry::WEATHER_HEIGHT),
    tray_size: (geometry::TRAY_WIDTH, geometry::DOCK_HEIGHT),
    menu_height_css: 380.0,
    panel_return_hwnd: 0,
    native_preview: false,
    auto_hide: false,
    secondary: Vec::new(),
});

fn lock_state() -> MutexGuard<'static, ShellState> {
    STATE.lock().unwrap_or_else(|poisoned| poisoned.into_inner())
}

fn data_dir(app: &AppHandle) -> PathBuf {
    std::env::var_os("TASK_DOCK_DATA_DIR")
        .map(PathBuf::from)
        .unwrap_or_else(|| {
            app.path()
                .app_data_dir()
                .unwrap_or_else(|_| PathBuf::from("."))
        })
}

fn marker_path(app: &AppHandle) -> PathBuf {
    data_dir(app).join(MARKER_FILE)
}

fn rect_to_json(rect: RectPx) -> serde_json::Value {
    serde_json::json!({
        "left": rect.left,
        "top": rect.top,
        "right": rect.right,
        "bottom": rect.bottom,
    })
}

fn marker_work_area(value: &serde_json::Value) -> Option<RectPx> {
    let area = value.get("original_work_area")?;
    Some(RectPx {
        left: area.get("left")?.as_i64()? as i32,
        top: area.get("top")?.as_i64()? as i32,
        right: area.get("right")?.as_i64()? as i32,
        bottom: area.get("bottom")?.as_i64()? as i32,
    })
}

fn write_marker(app: &AppHandle, original_work_area: Option<RectPx>) -> Result<(), String> {
    let path = marker_path(app);
    if let Some(parent) = path.parent() {
        let _ = std::fs::create_dir_all(parent);
    }
    let mut payload = serde_json::json!({
        "pid": std::process::id(),
        "started_at": crate::agents::now_iso(),
    });
    if let Some(rect) = original_work_area {
        payload["original_work_area"] = rect_to_json(rect);
    }
    std::fs::write(&path, payload.to_string())
        .map_err(|error| format!("写入桌面壳层会话标记失败：{error}"))
}

fn remove_marker(app: &AppHandle) {
    let path = marker_path(app);
    if let Err(error) = std::fs::remove_file(&path) {
        if error.kind() != std::io::ErrorKind::NotFound {
            tracing::warn!("删除桌面壳层会话标记失败: {error}");
        }
    }
}

fn emit_settings_changed(app: &AppHandle, keys: &[&str]) {
    let _ = app.emit(
        "settings-changed",
        serde_json::json!({
            "keys": keys,
            "origin": "desktop-shell",
            "revision": 0,
        }),
    );
}

fn persist_desired(app: &AppHandle, enabled: bool) {
    if let Some(db) = app.try_state::<Arc<Db>>() {
        if let Err(error) = db.set_setting("desktop_shell_enabled", serde_json::json!(enabled)) {
            tracing::warn!("保存桌面壳层开关设置失败: {error}");
        }
    }
    if let Ok(mut state) = STATE.lock() {
        state.desired = enabled;
    }
    emit_settings_changed(app, &["desktop_shell_enabled"]);
}

// ── 启停事务 ────────────────────────────────────────────────

fn start_hook_locked(app: &AppHandle, state: &mut ShellState) {
    if state.hook.is_some() {
        state.hook_active = true;
        return;
    }
    match KeyHook::start(app.clone()) {
        Ok(hook) => {
            state.hook = Some(hook);
            state.hook_active = true;
        }
        Err(error) => {
            tracing::warn!("桌面壳层键盘钩子未启用（按钮唤起仍可用）: {error}");
            state.hook_active = false;
        }
    }
}

fn stop_hook_locked(state: &mut ShellState) {
    if let Some(hook) = state.hook.take() {
        hook.stop();
    }
    state.hook_active = false;
}

fn enable_inner(app: &AppHandle, win_key_enabled: bool, db: Arc<Db>) -> Result<(), String> {
    if !native::supported() {
        return Err("桌面壳层仅支持 Windows".into());
    }
    {
        let state = lock_state();
        if state.enabled {
            return Ok(());
        }
    }
    let Some((monitor, scale)) = windows::primary_monitor_info(app) else {
        return Err("无法读取主显示器信息，桌面壳层未启动".into());
    };
    // 清掉上次失败可能遗留的窗口（正常路径不存在）。
    windows::destroy_shell_windows(app);
    taskview::reset_open();

    // 1) 创建两个隐藏窗口
    if let Err(error) = windows::create_shell_windows(app) {
        windows::destroy_shell_windows(app);
        return Err(error);
    }

    // 1.1) 多显示器：隐去副屏原生任务栏并创建整宽副屏任务栏（单屏环境为空操作）
    let secondary_setups = secondary::prepare(app);
    if let Err(error) = windows::create_secondary_windows(app, &secondary_setups) {
        secondary::restore_native(&secondary_setups);
        windows::destroy_shell_windows(app);
        return Err(error);
    }

    // 2) 记录原始工作区；先写 crash marker（含原工作区），崩溃后启动/看护可还原
    let original_work_area = match native::primary_work_area() {
        Ok(rect) => rect,
        Err(error) => {
            secondary::restore_native(&secondary_setups);
            windows::destroy_shell_windows(app);
            return Err(error);
        }
    };
    if let Err(error) = write_marker(app, Some(original_work_area)) {
        tracing::warn!("{error}");
    }

    // 3) 隐藏主屏任务栏（记录原状态，失败即回滚窗口）
    let prev_visible = match native::hide_primary_taskbar() {
        Ok(visible) => visible,
        Err(error) => {
            remove_marker(app);
            secondary::restore_native(&secondary_setups);
            windows::destroy_shell_windows(app);
            return Err(error);
        }
    };

    // 4) 启动隐藏宿主并收缩主屏工作区占位（AppBar 会被原生任务栏挤开，改用工作区）
    let reserved_px = geometry::scale_px(geometry::RESERVED_HEIGHT, scale);
    let host = match native::start_appbar_host(app, monitor, reserved_px) {
        Ok(host) => host,
        Err(error) => {
            if prev_visible {
                native::show_primary_taskbar();
            }
            native::restore_primary_work_area(original_work_area);
            remove_marker(app);
            secondary::restore_native(&secondary_setups);
            windows::destroy_shell_windows(app);
            return Err(error);
        }
    };

    // 5) 显示三岛之前抓取它们背后的真实画面（此时任务栏已隐藏、岛屿尚未显示），
    //    供前端在胶囊内做磨砂背景；先等 DWM 把隐藏任务栏后的壁纸重绘完，避免把旧任务栏残留抓进快照。
    native::wait_for_desktop_repaint();
    backdrop::capture_all(app, monitor, scale);

    // 6) 看护子进程（失败不阻塞启用，但如实记录；带原始工作区以便强杀后还原）
    let watchdog_child = match watchdog::spawn_watchdog(original_work_area) {
        Ok(child) => Some(child),
        Err(error) => {
            tracing::warn!("{error}");
            None
        }
    };

    // 6) 可选 Win 键钩子
    let mut hook = None;
    let mut hook_active = false;
    if win_key_enabled {
        match KeyHook::start(app.clone()) {
            Ok(started) => {
                hook = Some(started);
                hook_active = true;
            }
            Err(error) => tracing::warn!("桌面壳层键盘钩子未启用（按钮唤起仍可用）: {error}"),
        }
    }

    // 7) 写入运行态并显示 Dock
    {
        let mut state = lock_state();
        state.enabled = true;
        state.appbar = Some(host);
        state.appbar_registered = true;
        state.hook = hook;
        state.hook_active = hook_active;
        state.watchdog = watchdog_child;
        state.taskbar_was_visible = prev_visible;
        state.original_work_area = Some(original_work_area);
        state.menu_open = false;
        state.panel_opened_at = None;
        state.panel = None;
        state.win_key_enabled = win_key_enabled;
        state.last_error = None;
        state.dock_pill = (560.0, geometry::DOCK_HEIGHT);
        state.dock_pop_open = false;
        state.weather_size = (geometry::WEATHER_WIDTH, geometry::WEATHER_HEIGHT);
        state.tray_size = (geometry::TRAY_WIDTH, geometry::DOCK_HEIGHT);
        state.menu_height_css = 380.0;
        state.native_preview = false;
        state.auto_hide = autohide::read_setting(&*db);
        state.flyout_monitor = None;
        state.secondary = secondary_setups;
    }
    windows::apply_dock_frame(app, 560.0, geometry::DOCK_HEIGHT);
    windows::apply_dock_pop_frame(app, 560.0);
    windows::apply_weather_frame(app, geometry::WEATHER_WIDTH, geometry::WEATHER_HEIGHT);
    windows::apply_tray_frame(app, geometry::TRAY_WIDTH, geometry::DOCK_HEIGHT);
    for label in [windows::WEATHER_LABEL, windows::DOCK_LABEL, windows::TRAY_LABEL, windows::DOCKPOP_LABEL] {
        if let Some(window) = app.get_webview_window(label) {
            let _ = window.show();
        }
    }
    // 自动隐藏开启时启动底部热区/离开延迟协调（未开启保持现状）。
    autohide::start_if_enabled(app);
    let secondary_snapshot = lock_state().secondary.clone();
    if secondary::is_active(&secondary_snapshot) {
        windows::set_secondary_windows_visible(app, &secondary_snapshot, true);
    }
    // 启动副屏协调器：即使当前单屏也运行，以便后续插入副屏时自动创建任务栏。
    secondary_watch::start(app);
    // 通知监控：基线后的新增系统通知 / Task Dock 通知进入横幅队列。
    notification_monitor::start(app, db);
    Ok(())
}

/// 关闭壳层运行态（不写设置；`emergency=true` 时无条件显示任务栏）。
fn disable_inner(app: &AppHandle, emergency: bool) {
    let (hook, host, mut watchdog, prev_visible, original_work_area) = {
        let mut state = lock_state();
        let prev_visible = state.taskbar_was_visible;
        let hook = state.hook.take();
        let host = state.appbar.take();
        let watchdog = state.watchdog.take();
        let original_work_area = state.original_work_area.take();
        state.enabled = false;
        state.hook_active = false;
        state.menu_open = false;
        state.panel_opened_at = None;
        state.panel = None;
        state.flyout_monitor = None;
        state.appbar_registered = false;
        state.native_preview = false;
        state.dock_pop_open = false;
        (hook, host, watchdog, prev_visible, original_work_area)
    };
    // 先停止副屏协调线程（若正在协调会等其结束），避免后续清理与自动重建并发。
    secondary_watch::stop_watcher();
    notification_monitor::stop();
    // 停止自动隐藏协调线程并立即恢复三岛显示，再进入窗口销毁清理。
    autohide::stop_and_show(app);
    if let Some(hook) = hook {
        hook.stop();
    }
    if let Some(host) = host {
        host.stop();
    }
    if emergency || prev_visible {
        native::show_primary_taskbar();
    }
    if let Some(rect) = original_work_area {
        native::restore_primary_work_area(rect);
    }
    if let Some(child) = watchdog.as_mut() {
        let _ = child.kill();
        let _ = child.wait();
    }
    remove_marker(app);
    backdrop::clear(app);
    let _secondary_guard = secondary_watch::lock_ops();
    // 协调线程停止后再取最新 setups，覆盖停止前刚完成的一次自动重建。
    let secondary_setups = std::mem::take(&mut lock_state().secondary);
    windows::destroy_shell_windows(app);
    taskview::reset_open();
    // 先销毁覆盖副屏条带的窗口，再清空原生副屏任务栏的隐去区域，避免原生任务栏闪现在窗口下方。
    secondary::restore_native(&secondary_setups);
    let _ = app.emit(
        "desktop-shell://panel",
        serde_json::json!({ "panel": null, "open": false, "reason": "disable", "focusSearch": false }),
    );
    let _ = app.emit(
        "desktop-shell://menu-visibility",
        serde_json::json!({ "open": false, "reason": "disable" }),
    );
}

/// 启用 / 关闭桌面壳层（设置页唯一写入口）。
pub async fn set_enabled(
    app: AppHandle,
    db: Arc<Db>,
    enabled: bool,
) -> AppResult<DesktopShellStatus> {
    if enabled {
        let win_key_enabled = Settings::load(&db)
            .map(|settings| settings.desktop_shell_win_key)
            .unwrap_or(true);
        if let Err(error) = enable_inner(&app, win_key_enabled, db.clone()) {
            if let Ok(mut state) = STATE.lock() {
                state.last_error = Some(error.clone());
            }
            return Err(AppError::Unavailable(format!(
                "启用桌面壳层失败：{error}"
            )));
        }
        if let Err(error) = db.set_setting("desktop_shell_enabled", serde_json::json!(true)) {
            tracing::warn!("保存桌面壳层开关设置失败: {error}");
        }
        if let Ok(mut state) = STATE.lock() {
            state.desired = true;
        }
        emit_settings_changed(&app, &["desktop_shell_enabled"]);
    } else {
        disable_inner(&app, false);
        persist_desired(&app, false);
    }
    Ok(status(&app))
}

/// 应急恢复：立即恢复原生任务栏并停用壳层（不依赖设置存储是否可用）。
pub fn restore_native(app: &AppHandle) -> DesktopShellStatus {
    disable_inner(app, true);
    persist_desired(app, false);
    status(app)
}

// ── 应用启动 ────────────────────────────────────────────────

/// 启动一个应用目标：复用统一导航路由器（真实启动），收起菜单并通知刷新最近使用。
pub async fn launch_target(
    app: AppHandle,
    db: Arc<Db>,
    target_id: String,
) -> AppResult<NavigationResult> {
    let app_for_nav = app.clone();
    let target_for_task = target_id.clone();
    let result = tauri::async_runtime::spawn_blocking(move || {
        // Windows 任务栏固定项未匹配到应用库目标时，target_id 带 `winpin:` 前缀：
        // 按快捷方式 key 打开任务栏固定目录内真实存在的 .lnk（不执行任意路径）。
        if let Some(key) = taskbar_pins::pin_key_from_target_id(&target_for_task) {
            if let Some(result) = running_apps::focus_existing_for_target(&db, &target_for_task) {
                return result;
            }
            let key = key.to_string();
            return match taskbar_pins::launch_pin_by_key(&key) {
                Ok(()) => NavigationResult {
                    success: true,
                    requested_action: ACTION_OPEN_APP.to_string(),
                    actual_action: Some(ACTION_OPEN_APP.to_string()),
                    fallback_used: false,
                    target_id: target_for_task,
                    reason: None,
                    verification_level: "launch-requested".into(),
                },
                Err(reason) => {
                    NavigationResult::failure(&target_for_task, ACTION_OPEN_APP, reason)
                }
            };
        }
        // 开始菜单全量索引条目：target_id 带 `installed:` 前缀，按 app_key 在当前扫描索引中
        // 复核后启动（不执行任意前端路径）；未命中/卸载后返回失败。
        if let Some(app_key) = installed_apps::app_key_from_target_id(&target_for_task) {
            let app_key = app_key.to_string();
            return match installed_apps::launch_app(&app_key) {
                Ok(()) => NavigationResult {
                    success: true,
                    requested_action: ACTION_OPEN_APP.to_string(),
                    actual_action: Some(ACTION_OPEN_APP.to_string()),
                    fallback_used: false,
                    target_id: target_for_task,
                    reason: None,
                    verification_level: "launch-requested".into(),
                },
                Err(reason) => {
                    NavigationResult::failure(&target_for_task, ACTION_OPEN_APP, reason)
                }
            };
        }
        // 任务栏运行中应用条目：`running:` 前缀只聚焦当前仍存在的窗口（或 UWP 宿主句柄），
        // 不启动新进程、不执行前端传入参数；同 exe 多窗口按 Z 序循环。
        if target_for_task.starts_with(running_apps::RUNNING_TARGET_PREFIX) {
            return running_apps::focus_navigation_result(
                &target_for_task,
                running_apps::focus_app(&target_for_task),
            );
        }
        // 固定项 / 应用库条目：已有运行窗口时聚焦（多窗口循环），没有窗口才继续原有启动流程。
        if let Some(result) = running_apps::focus_existing_for_target(&db, &target_for_task) {
            return result;
        }
        router::navigate(&db, &app_for_nav, &target_for_task, &NavigateOptions::default())
    })
    .await
    .map_err(|error| AppError::Agent(format!("桌面壳层启动任务失败：{error}")))?;
    let _ = close_menu(&app, "launch");
    let _ = app.emit("desktop-shell://apps-changed", serde_json::json!({}));
    Ok(result)
}

// ── 键盘钩子动作 / 设置联动 ─────────────────────────────────

/// 钩子线程投递的动作在钩子线程消息循环中执行。
pub fn on_hook_action(app: &AppHandle, action: HookAction) {
    match action {
        HookAction::ToggleMenu => {
            let enabled = lock_state().enabled;
            if !enabled {
                return;
            }
            if lock_state().menu_open {
                let _ = close_menu(app, "win-key");
            } else {
                let _ = open_menu(app, true, "win-key");
            }
        }
        HookAction::RestoreNative => {
            tracing::info!("桌面壳层：Ctrl+Win+T 触发恢复原生任务栏");
            restore_native(app);
        }
    }
}

/// 设置 `desktop_shell_win_key` 变化时启停钩子（未启用壳层时只更新状态字段）。
pub fn apply_win_key_setting(app: AppHandle, enabled: bool) {
    let mut state = lock_state();
    state.win_key_enabled = enabled;
    if !state.enabled {
        return;
    }
    if enabled {
        start_hook_locked(&app, &mut state);
    } else {
        stop_hook_locked(&mut state);
    }
}

// ── 启动对账 / 退出清理 ─────────────────────────────────────

/// 启动对账：处理上次异常退出标记，读取期望状态并决定是否自动启用。
/// 返回 `true` 表示应在工作台就绪后调用 [`auto_enable`]。
pub fn reconcile_on_startup(app: &AppHandle, db: &Db, data_dir: &Path) -> bool {
    let marker = data_dir.join(MARKER_FILE);
    let settings = Settings::load(db).unwrap_or_default();
    let mut state = lock_state();
    state.desired = settings.desktop_shell_enabled;
    state.win_key_enabled = settings.desktop_shell_win_key;
    state.auto_hide = autohide::read_setting(db);
    if marker.exists() {
        let saved_work_area = std::fs::read_to_string(&marker)
            .ok()
            .and_then(|raw| serde_json::from_str::<serde_json::Value>(&raw).ok())
            .and_then(|value| marker_work_area(&value));
        let _ = std::fs::remove_file(&marker);
        if native::supported() {
            native::show_primary_taskbar();
            if let Some(rect) = saved_work_area {
                native::restore_primary_work_area(rect);
            }
            secondary::restore_all_native();
        }
        let _ = db.set_setting("desktop_shell_enabled", serde_json::json!(false));
        state.desired = false;
        state.crash_recovered = true;
        tracing::warn!(
            "检测到上次桌面壳层异常退出（crash marker 残留），已恢复 Windows 任务栏并停用桌面壳层"
        );
        drop(state);
        emit_settings_changed(app, &["desktop_shell_enabled"]);
        return false;
    }
    settings.desktop_shell_enabled && native::supported()
}

/// 启动后自动恢复用户期望的壳层（失败只记录，不影响应用启动）。
pub async fn auto_enable(app: AppHandle, db: Arc<Db>) {
    if !native::supported() {
        return;
    }
    if lock_state().enabled {
        return;
    }
    let win_key_enabled = Settings::load(&db)
        .map(|settings| settings.desktop_shell_win_key)
        .unwrap_or(true);
    match enable_inner(&app, win_key_enabled, db.clone()) {
        Ok(()) => tracing::info!("桌面壳层已按上次设置自动启用"),
        Err(error) => {
            tracing::warn!("桌面壳层自动启用失败: {error}");
            if let Ok(mut state) = STATE.lock() {
                state.last_error = Some(error);
            }
        }
    }
}

/// 进程退出清理：恢复任务栏、移除 AppBar、停止钩子/看护、销毁窗口；保留设置期望值。
pub fn shutdown_on_exit(app: &AppHandle) {
    let (hook, host, mut watchdog, was_enabled, prev_visible, original_work_area) = {
        let mut state = lock_state();
        let was_enabled = state.enabled;
        let prev_visible = state.taskbar_was_visible;
        let hook = state.hook.take();
        let host = state.appbar.take();
        let watchdog = state.watchdog.take();
        let original_work_area = state.original_work_area.take();
        state.enabled = false;
        state.hook_active = false;
        state.menu_open = false;
        state.panel_opened_at = None;
        state.panel = None;
        state.flyout_monitor = None;
        state.appbar_registered = false;
        state.native_preview = false;
        state.dock_pop_open = false;
        (hook, host, watchdog, was_enabled, prev_visible, original_work_area)
    };
    secondary_watch::stop_watcher();
    notification_monitor::stop();
    autohide::stop_and_show(app);
    if let Some(hook) = hook {
        hook.stop();
    }
    if let Some(host) = host {
        host.stop();
    }
    if was_enabled && prev_visible {
        native::show_primary_taskbar();
    }
    if let Some(rect) = original_work_area {
        native::restore_primary_work_area(rect);
    }
    if let Some(child) = watchdog.as_mut() {
        let _ = child.kill();
        let _ = child.wait();
    }
    if was_enabled {
        remove_marker(app);
        backdrop::clear(app);
    }
    let _secondary_guard = secondary_watch::lock_ops();
    let secondary_setups = std::mem::take(&mut lock_state().secondary);
    windows::destroy_shell_windows(app);
    taskview::reset_open();
    secondary::restore_native(&secondary_setups);
}

/// 供 `geometry` 之外的模块读取主屏物理矩形（测试/诊断用）。
pub fn primary_monitor_rect(app: &AppHandle) -> Option<(RectPx, f64)> {
    windows::primary_monitor_info(app)
}

/// v3 宿主自愈判断：原生预览期间不隐藏任务栏，只保持工作区收缩。
pub fn native_preview_active() -> bool {
    lock_state().native_preview
}
