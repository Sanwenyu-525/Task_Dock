//! 桌面舱（`desktop-layer-cabin` 普通窗口）开合与失焦收起。
//!
//! 舱是可聚焦的普通窗口（与桌面壳层开始菜单同一做法）：打开时强制置前并聚焦，
//! 失焦收起带 260ms 宽限；另起 120ms 前台轮询兜底（WebView2 子窗口/受限前台场景下
//! `Focused(false)` 可能不触发）。关闭只是隐藏窗口，同一会话复用。

use std::time::{Duration, Instant};

use tauri::{AppHandle, Emitter, Manager};

use super::windows::{self, CABIN_LABEL};
use super::{lock_state, EVENT_CABIN};

/// 打开后忽略失焦事件的宽限（避免 show → focus 之间的瞬态失焦误收）。
const FOCUS_GRACE: Duration = Duration::from_millis(260);

#[cfg(windows)]
pub(super) fn force_foreground(hwnd_raw: isize) {
    use windows_sys::Win32::Foundation::HWND;
    use windows_sys::Win32::System::Threading::{AttachThreadInput, GetCurrentThreadId};
    use windows_sys::Win32::UI::Input::KeyboardAndMouse::SetFocus;
    use windows_sys::Win32::UI::WindowsAndMessaging::{
        BringWindowToTop, GetForegroundWindow, GetWindowThreadProcessId, SetForegroundWindow,
        ShowWindow, SW_SHOW,
    };
    let hwnd = hwnd_raw as HWND;
    unsafe {
        let foreground = GetForegroundWindow();
        let fg_thread = if foreground.is_null() {
            0
        } else {
            GetWindowThreadProcessId(foreground, std::ptr::null_mut())
        };
        let current_thread = GetCurrentThreadId();
        let attached = fg_thread != 0
            && fg_thread != current_thread
            && AttachThreadInput(current_thread, fg_thread, 1) != 0;
        ShowWindow(hwnd, SW_SHOW);
        BringWindowToTop(hwnd);
        SetForegroundWindow(hwnd);
        SetFocus(hwnd);
        if attached {
            AttachThreadInput(current_thread, fg_thread, 0);
        }
    }
}

#[cfg(not(windows))]
pub(super) fn force_foreground(_hwnd_raw: isize) {}

fn emit_cabin(
    app: &AppHandle,
    open: bool,
    reason: &str,
    focus_search: bool,
    zone: Option<&str>,
    panel: Option<&str>,
) {
    let _ = app.emit(
        EVENT_CABIN,
        serde_json::json!({
            "open": open,
            "reason": reason,
            "focus_search": focus_search,
            "zone": zone,
            "panel": panel,
        }),
    );
}

/// 前台轮询兜底：每 120ms 比较前台窗口是否为桌面舱自身（或其根窗口），不是则收起。
#[cfg(windows)]
fn spawn_foreground_watch(app: &AppHandle) {
    use std::sync::atomic::{AtomicBool, Ordering};
    static RUNNING: AtomicBool = AtomicBool::new(false);
    if RUNNING.swap(true, Ordering::SeqCst) {
        return;
    }
    let app = app.clone();
    let spawned = std::thread::Builder::new()
        .name("taskdock-layer-cabin-fg".into())
        .spawn(move || {
            use windows_sys::Win32::UI::WindowsAndMessaging::{
                GetAncestor, GetForegroundWindow, GA_ROOT,
            };
            let mut seen_foreground = false;
            loop {
                std::thread::sleep(Duration::from_millis(120));
                let (active, opened_at) = {
                    let state = lock_state();
                    (state.cabin_open, state.cabin_opened_at)
                };
                if !active {
                    break;
                }
                let Some(opened_at) = opened_at else {
                    continue;
                };
                if opened_at.elapsed() < FOCUS_GRACE {
                    continue;
                }
                let Some(cabin) = app.get_webview_window(CABIN_LABEL) else {
                    break;
                };
                let Ok(hwnd) = cabin.hwnd() else {
                    continue;
                };
                let cabin_isize = hwnd.0 as isize;
                let is_self = unsafe {
                    let fg = GetForegroundWindow();
                    if fg.is_null() {
                        continue;
                    }
                    let root = GetAncestor(fg, GA_ROOT);
                    fg as isize == cabin_isize || (!root.is_null() && root as isize == cabin_isize)
                };
                if is_self {
                    seen_foreground = true;
                    continue;
                }
                // 尚未观察到成为前台时多等一会；超过 1.2s 仍从未获得前台同样收起。
                if seen_foreground || opened_at.elapsed() >= Duration::from_millis(1200) {
                    let _ = close_cabin(&app, "foreground");
                }
            }
            RUNNING.store(false, Ordering::SeqCst);
        });
    if spawned.is_err() {
        RUNNING.store(false, Ordering::SeqCst);
    }
}

#[cfg(not(windows))]
fn spawn_foreground_watch(_app: &AppHandle) {}

/// 打开桌面舱（已打开时只重新聚焦）。`focus_search` 让舱内搜索框获得焦点；
/// `zone` 为打开后定位的分区，`panel` 为直达面板（如便签），均由命令层做白名单解析。
pub fn open_cabin(
    app: &AppHandle,
    focus_search: bool,
    reason: &str,
    zone: Option<String>,
    panel: Option<String>,
) -> Result<(), String> {
    {
        let state = lock_state();
        // 挂载失败时 desired 仍为 true（退化形态），桌面舱窗口保留，可正常呼出。
        if !state.enabled && !state.desired {
            return Err("桌面层未启用".into());
        }
    }
    let _ = super::drawer::hide_drawer(app, "open");
    let Some(cabin) = app.get_webview_window(CABIN_LABEL) else {
        return Err("桌面舱窗口不存在".into());
    };
    let already_open = lock_state().cabin_open;
    {
        let mut state = lock_state();
        state.cabin_open = true;
        if !already_open || state.cabin_opened_at.is_none() {
            state.cabin_opened_at = Some(Instant::now());
        }
    }
    windows::apply_cabin_frame(app);
    let _ = cabin.show();
    let _ = cabin.set_focus();
    #[cfg(windows)]
    if let Ok(hwnd) = cabin.hwnd() {
        force_foreground(hwnd.0 as isize);
    }
    spawn_foreground_watch(app);
    emit_cabin(app, true, reason, focus_search, zone.as_deref(), panel.as_deref());
    Ok(())
}

/// 收起桌面舱（隐藏窗口并广播状态）；未打开时无操作。
pub fn close_cabin(app: &AppHandle, reason: &str) -> Result<(), String> {
    {
        let mut state = lock_state();
        if !state.cabin_open {
            return Ok(());
        }
        state.cabin_open = false;
        state.cabin_opened_at = None;
    }
    if let Some(cabin) = app.get_webview_window(CABIN_LABEL) {
        let _ = cabin.hide();
    }
    emit_cabin(app, false, reason, false, None, None);
    Ok(())
}

/// 再次触发：已打开则收起，否则打开。
pub fn toggle_cabin(app: &AppHandle, reason: &str) -> Result<(), String> {
    if lock_state().cabin_open {
        close_cabin(app, "toggle")
    } else {
        open_cabin(app, false, reason, None, None)
    }
}

/// 失焦（`WindowEvent::Focused(false)`）→ 过了宽限期就收起。
pub fn on_cabin_blur(app: &AppHandle) {
    let should_close = {
        let state = lock_state();
        state.cabin_open
            && state
                .cabin_opened_at
                .map(|opened| opened.elapsed() >= FOCUS_GRACE)
                .unwrap_or(true)
    };
    if should_close {
        let _ = close_cabin(app, "blur");
    }
}
