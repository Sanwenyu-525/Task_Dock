//! 副屏任务栏自动协调：显示器热插拔、分辨率/DPI/排列变化与 Explorer 重启后的自动重建。
//!
//! 独立于 `native.rs` 的主屏宿主窗口：本模块后台线程创建自己的不可见顶层窗口，
//! 接收 `TaskbarCreated`（Explorer 重启）与 `WM_DISPLAYCHANGE`（显示器拓扑变化）广播，
//! 并以 1 秒定时器兜底 DPI 变化或事件早于 Tauri 显示器缓存刷新的情况。
//!
//! 所有 secondary 运行时变更由 `OP_LOCK` 串行；锁顺序固定为先 `OP_LOCK`、短临界区取
//! `STATE`，禁止持有 `STATE` 时调用 Tauri 窗口 API。协调失败只限频告警并在下次事件重试，
//! 不影响主屏壳层与设置开关。

use std::sync::{Mutex, MutexGuard};
use std::sync::atomic::{AtomicBool, Ordering};
use std::thread::JoinHandle;
use std::time::{Duration, Instant};

use tauri::{AppHandle, Manager};

use super::{lock_state, secondary, windows};
use super::secondary::{SecondaryMonitor, SecondaryNativeWindow, SecondarySetup};

const WATCH_INTERVAL: Duration = Duration::from_secs(1);
const ERROR_LOG_INTERVAL: Duration = Duration::from_secs(30);

/// 一次协调需要更新的原生副屏任务栏句柄。
#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) struct NativeHandleUpdate {
    pub index: usize,
    pub window: Option<SecondaryNativeWindow>,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) enum ReconcilePlan {
    None,
    RefreshNative(Vec<NativeHandleUpdate>),
    Rebuild,
}

fn monitor_topology_matches(active: &[SecondarySetup], desired: &[SecondaryMonitor]) -> bool {
    active.len() == desired.len()
        && active.iter().zip(desired).all(|(setup, monitor)| {
            let current = &setup.monitor;
            current.index == monitor.index
                && current.rect == monitor.rect
                && current.bar_height == monitor.bar_height
                && (current.scale - monitor.scale).abs() < 1e-9
        })
}

/// 纯函数：按副任务栏窗口中心点归属显示器，返回与当前记录不一致的句柄更新。
pub(crate) fn match_taskbar_handles(
    active: &[SecondarySetup],
    taskbars: &[SecondaryNativeWindow],
) -> Vec<NativeHandleUpdate> {
    let mut updates = Vec::new();
    for setup in active {
        let desired = taskbars
            .iter()
            .find(|window| secondary::belongs_to_monitor(window.rect, setup.monitor.rect))
            .copied();
        if desired != setup.native_window {
            updates.push(NativeHandleUpdate {
                index: setup.monitor.index,
                window: desired,
            });
        }
    }
    updates
}

/// 纯函数：根据当前 setups、最新副屏计划与原生副任务栏列表决定协调动作。
pub(crate) fn plan_reconcile(
    active: &[SecondarySetup],
    desired: &[SecondaryMonitor],
    taskbars: &[SecondaryNativeWindow],
    window_missing: bool,
) -> ReconcilePlan {
    if !monitor_topology_matches(active, desired) || window_missing {
        return ReconcilePlan::Rebuild;
    }
    let updates = match_taskbar_handles(active, taskbars);
    if updates.is_empty() {
        ReconcilePlan::None
    } else {
        ReconcilePlan::RefreshNative(updates)
    }
}

static OP_LOCK: Mutex<()> = Mutex::new(());
// Exiting preview may race Explorer startup. Keep reapply pending until
// current verified windows were hidden and our own secondaries shown.
static PREVIEW_REAPPLY_PENDING: AtomicBool = AtomicBool::new(false);
static WATCHER: Mutex<Option<WatcherHandle>> = Mutex::new(None);
static LAST_ERROR: Mutex<Option<(String, Instant)>> = Mutex::new(None);

struct WatcherHandle {
    #[cfg(windows)]
    thread_id: u32,
    join: Option<JoinHandle<()>>,
}

/// 供生命周期/预览临界区获取的串行锁（与协调器共用同一把锁）。
pub(crate) fn lock_ops() -> MutexGuard<'static, ()> {
    OP_LOCK.lock().unwrap_or_else(|poisoned| poisoned.into_inner())
}

fn report_error(error: &str) {
    let mut guard = LAST_ERROR
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner());
    let now = Instant::now();
    let should_log = match guard.as_ref() {
        Some((last, at)) => last != error || at.elapsed() >= ERROR_LOG_INTERVAL,
        None => true,
    };
    if should_log {
        tracing::warn!("副屏任务栏自动协调失败: {error}");
        *guard = Some((error.to_string(), now));
    }
}

fn clear_error() {
    let mut guard = LAST_ERROR
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner());
    *guard = None;
}

/// 停止协调线程（不持有 OP_LOCK；线程若正在协调会先完成再退出）。
pub fn stop_watcher() {
    let Some(handle) = WATCHER
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner())
        .take()
    else {
        return;
    };
    #[cfg(windows)]
    {
        unsafe {
            let _ = windows_sys::Win32::UI::WindowsAndMessaging::PostThreadMessageW(
                handle.thread_id,
                windows_sys::Win32::UI::WindowsAndMessaging::WM_QUIT,
                0,
                0,
            );
        }
    }
    if let Some(join) = handle.join {
        let _ = join.join();
    }
}

/// 壳层启用成功后启动协调器；失败只记录告警，不阻塞壳层启用。
pub fn start(app: &AppHandle) {
    stop_watcher();
    let _guard = lock_ops();
    PREVIEW_REAPPLY_PENDING.store(false, Ordering::Release);
    #[cfg(windows)]
    match imp::spawn_watcher(app.clone()) {
        Ok(handle) => {
            *WATCHER
                .lock()
                .unwrap_or_else(|poisoned| poisoned.into_inner()) = Some(handle);
        }
        Err(error) => tracing::warn!("副屏任务栏自动重建协调器启动失败: {error}"),
    }
    #[cfg(not(windows))]
    {
        let _ = app;
    }
}

/// 前台调用（预览退出等）立即协调一次；与后台协调线程共用 OP_LOCK。
pub fn reconcile_now(app: &AppHandle) -> Result<bool, String> {
    let _guard = lock_ops();
    reconcile_locked(app)
}

/// 进入原生任务栏预览：原子化置位预览标志、隐藏副屏任务栏并恢复原生副屏任务栏。
pub fn enter_preview(app: &AppHandle) {
    let _guard = lock_ops();
    PREVIEW_REAPPLY_PENDING.store(false, Ordering::Release);
    let mut tooltip_transition = super::tray_tip::begin_transition();
    let setups = {
        let mut state = lock_state();
        tooltip_transition.invalidate();
        state.native_preview = true;
        state.secondary.clone()
    };
    tooltip_transition.finish(app);
    windows::set_secondary_windows_visible(app, &setups, false);
    secondary::restore_native(&setups);
}

/// 退出原生任务栏预览：恢复副屏任务栏并立即协调一次（覆盖预览期间的拓扑/Explorer 变化）。
pub fn exit_preview(app: &AppHandle) -> Result<bool, String> {
    let _guard = lock_ops();
    lock_state().native_preview = false;
    // Never hide by cached pre-preview HWND. Explorer can have restarted
    // while the watcher deliberately skipped preview. Fresh observation,
    // identity-gated mutation, then show only the confirmed replacement.
    PREVIEW_REAPPLY_PENDING.store(true, Ordering::Release);
    reconcile_locked(app)
}

fn reconcile_locked(app: &AppHandle) -> Result<bool, String> {
    let (enabled, preview) = {
        let state = lock_state();
        (state.enabled, state.native_preview)
    };
    if !enabled || preview {
        return Ok(false);
    }
    let active = lock_state().secondary.clone();
    let mut desired = secondary::detect_secondary_monitors(app);
    let taskbars = if active.is_empty() && desired.is_empty() {
        Vec::new()
    } else {
        secondary::secondary_taskbar_windows()?
    };
    // A monitor with no verified native Shell_SecondaryTrayWnd must not be
    // covered by our custom taskbar. An enumeration error above is not an
    // empty successful observation and does not mutate current ownership.
    desired.retain(|monitor| taskbars.iter().any(|window| secondary::belongs_to_monitor(window.rect, monitor.rect)));
    let window_missing = active.iter().any(|setup| {
        app.get_webview_window(&secondary::label(setup.monitor.index)).is_none()
    });
    let reapply = PREVIEW_REAPPLY_PENDING.load(Ordering::Acquire);
    let result = match plan_reconcile(&active, &desired, &taskbars, window_missing) {
        ReconcilePlan::None if !reapply => Ok(false),
        ReconcilePlan::Rebuild => rebuild_secondary(app, &active),
        plan => {
            let updates = if reapply {
                // Preview restored native regions even when the same window
                // identity survived. Reapply using this fresh observation.
                active.iter().map(|setup| NativeHandleUpdate {
                    index: setup.monitor.index,
                    window: taskbars.iter().find(|window| secondary::belongs_to_monitor(window.rect, setup.monitor.rect)).copied(),
                }).collect()
            } else if let ReconcilePlan::RefreshNative(updates) = plan { updates } else { Vec::new() };
            apply_native_updates(app, &active, &updates)
        }
    };
    if result.is_ok() { PREVIEW_REAPPLY_PENDING.store(false, Ordering::Release); }
    result
}

fn apply_native_updates(app: &AppHandle, active: &[SecondarySetup], updates: &[NativeHandleUpdate]) -> Result<bool, String> {
    let mut updated = active.to_vec();
    // Release only our previously confirmed identity before reassigning a
    // surviving shell window to another display; never clear an arbitrary HWND.
    for update in updates {
        if let Some(setup) = active.iter().find(|setup| setup.monitor.index == update.index) {
            if let Some(old) = setup.native_window {
                if !update.window.is_some_and(|new| old.same_identity(&new)) {
                    secondary::restore_taskbar_window(old);
                }
            }
        }
    }
    let mut failed = false;
    for update in updates {
        if let Some(setup) = updated.iter_mut().find(|setup| setup.monitor.index == update.index) {
            setup.native_window = update.window.filter(|window| {
                let confirmed = secondary::hide_taskbar_window(*window, setup.monitor.rect);
                if !confirmed { failed = true; }
                confirmed
            });
            // Do not cover a still-visible native bar, even when a hide
            // attempt was rejected or the identity changed mid-operation.
            windows::set_secondary_windows_visible(app, std::slice::from_ref(setup), setup.native_window.is_some());
        }
    }
    lock_state().secondary = updated;
    if failed { Err("副屏原生任务栏接管未确认，将重新枚举".into()) } else { Ok(!updates.is_empty()) }
}

fn rebuild_secondary(app: &AppHandle, active: &[SecondarySetup]) -> Result<bool, String> {
    windows::destroy_secondary_windows(app, active);
    secondary::restore_native(active);
    let new_setups = secondary::prepare(app);
    if let Err(error) = windows::create_secondary_windows(app, &new_setups) {
        secondary::restore_native(&new_setups);
        lock_state().secondary.clear();
        return Err(error);
    }
    if secondary::is_active(&new_setups) {
        windows::set_secondary_windows_visible(app, &new_setups, true);
    }
    lock_state().secondary = new_setups;
    Ok(true)
}

#[cfg(windows)]
mod imp {
    use std::sync::{mpsc, Mutex};
    use std::thread;
    use std::time::Duration;

    use tauri::AppHandle;
    use windows_sys::Win32::Foundation::{HWND, LPARAM, LRESULT, WPARAM};
    use windows_sys::Win32::System::LibraryLoader::GetModuleHandleW;
    use windows_sys::Win32::System::Threading::GetCurrentThreadId;
    use windows_sys::Win32::UI::WindowsAndMessaging::{
        CreateWindowExW, DefWindowProcW, DestroyWindow, DispatchMessageW, GetMessageW, KillTimer,
        PostQuitMessage, RegisterClassExW, RegisterWindowMessageW, SetTimer, TranslateMessage,
        MSG, WM_DESTROY, WM_DISPLAYCHANGE, WM_QUIT, WM_TIMER, WNDCLASSEXW, WS_EX_TOOLWINDOW,
        WS_POPUP,
    };

    use super::{
        clear_error, report_error, reconcile_now, WatcherHandle, WATCH_INTERVAL,
    };

    const WATCH_TIMER_ID: usize = 1;
    const ERROR_CLASS_ALREADY_EXISTS: i32 = 1410;

    #[derive(Clone)]
    struct WatchContext {
        app: AppHandle,
        hwnd: isize,
        taskbar_created_msg: u32,
    }

    static WATCH_CTX: Mutex<Option<WatchContext>> = Mutex::new(None);

    fn wide(value: &str) -> Vec<u16> {
        value.encode_utf16().chain(std::iter::once(0)).collect()
    }

    fn run_reconcile(app: &AppHandle) {
        match reconcile_now(app) {
            Ok(_) => clear_error(),
            Err(error) => report_error(&error),
        }
    }

    unsafe extern "system" fn watcher_wnd_proc(
        hwnd: HWND,
        msg: u32,
        wparam: WPARAM,
        lparam: LPARAM,
    ) -> LRESULT {
        if msg == WM_DESTROY {
            KillTimer(hwnd, WATCH_TIMER_ID);
            PostQuitMessage(0);
            return 0;
        }
        let context = WATCH_CTX
            .lock()
            .ok()
            .and_then(|guard| guard.as_ref().map(|ctx| (ctx.app.clone(), ctx.hwnd, ctx.taskbar_created_msg)));
        if let Some((app, watch_hwnd, taskbar_msg)) = context {
            if watch_hwnd == hwnd as isize {
                let timer_due = msg == WM_TIMER && wparam == WATCH_TIMER_ID;
                let explorer_restarted = taskbar_msg != 0 && msg == taskbar_msg;
                if timer_due || explorer_restarted || msg == WM_DISPLAYCHANGE {
                    run_reconcile(&app);
                    return 0;
                }
            }
        }
        DefWindowProcW(hwnd, msg, wparam, lparam)
    }

    fn watcher_thread(app: AppHandle, tx: mpsc::Sender<Result<u32, String>>) {
        unsafe {
            let hinstance = GetModuleHandleW(std::ptr::null());
            let class_name = wide("TaskDockSecondaryWatcher");
            let title = wide("TaskDockSecondaryWatcher");
            let wc = WNDCLASSEXW {
                cbSize: std::mem::size_of::<WNDCLASSEXW>() as u32,
                style: 0,
                lpfnWndProc: Some(watcher_wnd_proc),
                cbClsExtra: 0,
                cbWndExtra: 0,
                hInstance: hinstance,
                hIcon: std::ptr::null_mut(),
                hCursor: std::ptr::null_mut(),
                hbrBackground: std::ptr::null_mut(),
                lpszMenuName: std::ptr::null(),
                lpszClassName: class_name.as_ptr(),
                hIconSm: std::ptr::null_mut(),
            };
            let atom = RegisterClassExW(&wc);
            if atom == 0 {
                let err = std::io::Error::last_os_error();
                if err.raw_os_error() != Some(ERROR_CLASS_ALREADY_EXISTS) {
                    let _ = tx.send(Err(format!("注册副屏协调窗口类失败：{err}")));
                    return;
                }
            }
            // 不可见顶层窗口（不是 message-only）：才能收到 TaskbarCreated 广播。
            let hwnd = CreateWindowExW(
                WS_EX_TOOLWINDOW,
                class_name.as_ptr(),
                title.as_ptr(),
                WS_POPUP,
                0,
                0,
                0,
                0,
                std::ptr::null_mut(),
                std::ptr::null_mut(),
                hinstance,
                std::ptr::null(),
            );
            if hwnd.is_null() {
                let err = std::io::Error::last_os_error();
                let _ = tx.send(Err(format!("创建副屏协调窗口失败：{err}")));
                return;
            }
            let taskbar_created_msg = RegisterWindowMessageW(wide("TaskbarCreated").as_ptr());
            if let Ok(mut guard) = WATCH_CTX.lock() {
                *guard = Some(WatchContext {
                    app,
                    hwnd: hwnd as isize,
                    taskbar_created_msg,
                });
            }
            let thread_id = GetCurrentThreadId();
            let timer_ms = WATCH_INTERVAL.as_millis().min(u32::MAX as u128) as u32;
            SetTimer(hwnd, WATCH_TIMER_ID, timer_ms, None);
            let _ = tx.send(Ok(thread_id));
            let mut msg = MSG::default();
            while GetMessageW(&mut msg, std::ptr::null_mut(), 0, 0) > 0 {
                if msg.message == WM_QUIT {
                    break;
                }
                TranslateMessage(&msg);
                DispatchMessageW(&msg);
            }
            KillTimer(hwnd, WATCH_TIMER_ID);
            let _ = DestroyWindow(hwnd);
            if let Ok(mut guard) = WATCH_CTX.lock() {
                *guard = None;
            }
        }
    }

    pub(super) fn spawn_watcher(app: AppHandle) -> Result<WatcherHandle, String> {
        let (tx, rx) = mpsc::channel::<Result<u32, String>>();
        let join = thread::Builder::new()
            .name("taskdock-secondary-watch".into())
            .spawn(move || watcher_thread(app, tx))
            .map_err(|error| format!("启动副屏协调线程失败：{error}"))?;
        match rx.recv_timeout(Duration::from_secs(3)) {
            Ok(Ok(thread_id)) => Ok(WatcherHandle {
                thread_id,
                join: Some(join),
            }),
            Ok(Err(error)) => {
                let _ = join.join();
                Err(error)
            }
            Err(_) => {
                let _ = join.join();
                Err("等待副屏协调窗口创建超时".into())
            }
        }
    }
}

#[cfg(test)]
mod tests;