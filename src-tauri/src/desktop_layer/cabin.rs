//! 桌面舱（`desktop-layer-cabin` 普通窗口）开合与失焦收起。
//!
//! 舱是可聚焦的普通窗口（与桌面壳层开始菜单同一做法）：打开时强制置前并聚焦，
//! 失焦收起带 260ms 宽限；另起 120ms 前台轮询兜底（WebView2 子窗口/受限前台场景下
//! `Focused(false)` 可能不触发）。关闭只是隐藏窗口，同一会话复用。

use std::time::{Duration, Instant};

use serde::Serialize;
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

/// Process-local authoritative intent. Decimal-string revision avoids JS precision loss.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct CabinIntentSnapshot {
    pub revision: String,
    pub open: bool,
    pub focus_search: bool,
    pub zone: Option<String>,
    pub panel: Option<String>,
}

pub(super) struct CabinIntentState {
    revision: u64,
    focus_search: bool,
    zone: Option<String>,
    panel: Option<String>,
}

impl CabinIntentState {
    pub(super) const fn new() -> Self {
        Self { revision: 0, focus_search: false, zone: None, panel: None }
    }

    fn begin(&mut self, focus_search: bool, zone: Option<String>, panel: Option<String>) -> CabinIntentSnapshot {
        self.revision += 1;
        self.focus_search = focus_search;
        self.zone = zone;
        self.panel = panel;
        self.snapshot(true)
    }

    pub(super) fn end(&mut self) {
        self.revision += 1;
        self.focus_search = false;
        self.zone = None;
        self.panel = None;
    }

    pub(super) fn matches(&self, expected: Option<&str>) -> bool {
        expected.map(|revision| self.revision.to_string() == revision).unwrap_or(true)
    }

    pub(super) fn snapshot(&self, open: bool) -> CabinIntentSnapshot {
        CabinIntentSnapshot {
            revision: self.revision.to_string(),
            open,
            focus_search: open && self.focus_search,
            zone: if open { self.zone.clone() } else { None },
            panel: if open { self.panel.clone() } else { None },
        }
    }
}

fn is_current(intent: &CabinIntentSnapshot) -> bool {
    let state = lock_state();
    state.cabin_open == intent.open && state.cabin_intent.matches(Some(&intent.revision))
}

pub(super) fn emit_cabin(app: &AppHandle, reason: &str, intent: &CabinIntentSnapshot) {
    // Consumers also discard older/duplicate revisions; the matching status snapshot
    // lets a cold WebView recover the event even before its listener is registered.
    if !is_current(intent) { return; }
    let _ = app.emit(EVENT_CABIN, serde_json::json!({
        "revision": intent.revision, "open": intent.open, "reason": reason,
        "focus_search": intent.focus_search, "zone": intent.zone, "panel": intent.panel,
    }));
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
            let mut watched_revision = None;
            let mut observed_closed = false;
            loop {
                std::thread::sleep(Duration::from_millis(120));
                let (active, opened_at, revision) = {
                    let state = lock_state();
                    (state.cabin_open, state.cabin_opened_at, state.cabin_intent.revision)
                };
                if watched_revision != Some(revision) {
                    watched_revision = Some(revision);
                    seen_foreground = false;
                }
                if !active {
                    observed_closed = true;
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
                    let _ = close_cabin_for_intent(&app, "foreground", Some(&revision.to_string()));
                }
            }
            RUNNING.store(false, Ordering::SeqCst);
            if observed_closed && lock_state().cabin_open { spawn_foreground_watch(&app); }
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
    // Assign the intent before showing the WebView. Both live events and status reads
    // identify this exact request, including repeated quick-search opens.
    let intent = {
        let mut state = lock_state();
        if !state.enabled && !state.desired { return Err("桌面层未启用".into()); }
        state.cabin_open = true;
        state.cabin_opened_at = Some(Instant::now());
        state.cabin_intent.begin(focus_search, zone, panel)
    };
    let app_for_show = app.clone();
    let reason = reason.to_owned();
    let effect = intent.clone();
    if let Err(error) = app.run_on_main_thread(move || {
        if !is_current(&effect) { return; }
        windows::apply_cabin_frame(&app_for_show);
        if !is_current(&effect) { return; }
        let _ = cabin.show();
        let _ = cabin.set_focus();
        #[cfg(windows)]
        if is_current(&effect) {
            if let Ok(hwnd) = cabin.hwnd() { force_foreground(hwnd.0 as isize); }
        }
        if is_current(&effect) {
            spawn_foreground_watch(&app_for_show);
            emit_cabin(&app_for_show, &reason, &effect);
        }
    }) {
        let mut state = lock_state();
        if state.cabin_open && state.cabin_intent.matches(Some(&intent.revision)) {
            state.clear_cabin();
        }
        return Err(error.to_string());
    }
    Ok(())
}

/// Explicit unconditional closure for existing immediate native callers.
pub fn close_cabin(app: &AppHandle, reason: &str) -> Result<(), String> {
    close_cabin_for_intent(app, reason, None)
}

/// Delayed UI actions and native focus checks may close only the observed intent.
pub(crate) fn close_cabin_for_intent(app: &AppHandle, reason: &str, expected: Option<&str>) -> Result<(), String> {
    let closed = {
        let mut state = lock_state();
        let Some(closed) = state.close_cabin_if_current(expected) else { return Ok(()); };
        closed
    };
    let app_for_hide = app.clone();
    let reason = reason.to_owned();
    app.run_on_main_thread(move || {
        // Main-queue execution is checked again, e.g. old hide already queued when
        // a new quick-search intent is assigned and about to show the same window.
        if !is_current(&closed) { return; }
        if let Some(cabin) = app_for_hide.get_webview_window(CABIN_LABEL) {
            let _ = cabin.hide();
        }
        emit_cabin(&app_for_hide, &reason, &closed);
    }).map_err(|error| error.to_string())
}

/// 再次触发：已打开则收起，否则打开。
pub fn toggle_cabin(app: &AppHandle, reason: &str) -> Result<(), String> {
    let intent = {
        let state = lock_state();
        state.cabin_intent.snapshot(state.cabin_open)
    };
    if intent.open {
        close_cabin_for_intent(app, "toggle", Some(&intent.revision))
    } else {
        open_cabin(app, false, reason, None, None)
    }
}

/// 失焦（`WindowEvent::Focused(false)`）→ 过了宽限期就收起。
pub fn on_cabin_blur(app: &AppHandle) {
    let expected = {
        let state = lock_state();
        (state.cabin_open && state.cabin_opened_at
            .map(|opened| opened.elapsed() >= FOCUS_GRACE)
            .unwrap_or(true))
            .then(|| state.cabin_intent.revision.to_string())
    };
    if let Some(expected) = expected {
        let _ = close_cabin_for_intent(app, "blur", Some(&expected));
    }
}

#[cfg(test)]
mod intent_tests {
    use super::*;

    #[test]
    fn cold_status_matches_latest_intent_and_old_close_cannot_match() {
        let mut state = CabinIntentState::new();
        let full = state.begin(false, Some("docs".into()), Some("shelf".into()));
        assert_eq!(state.snapshot(true), full);
        let search = state.begin(true, None, None);
        assert_eq!(state.snapshot(true), search);
        assert!(search.focus_search);
        assert!(!state.matches(Some(&full.revision)));
        assert!(state.matches(Some(&search.revision)));
        assert!(state.matches(None)); // existing immediate native caller
    }

    #[test]
    fn compare_and_clear_is_atomic_in_the_state_and_rejects_old_intent() {
        let mut state = super::super::LayerState {
            enabled: true, desired: true, hidden: false, desktop_foreground: true,
            watcher: None, scene: super::super::Scene::Daily,
            cabin_open: true, cabin_opened_at: Some(Instant::now()),
            cabin_intent: CabinIntentState::new(), last_error: None,
        };
        let first = state.cabin_intent.begin(true, None, None);
        let newer = state.cabin_intent.begin(false, Some("docs".into()), None);
        assert!(state.close_cabin_if_current(Some(&first.revision)).is_none());
        assert!(state.cabin_open);
        assert_eq!(state.cabin_intent.snapshot(true), newer);
        let closed = state.close_cabin_if_current(Some(&newer.revision)).unwrap();
        assert!(!state.cabin_open);
        assert!(state.cabin_opened_at.is_none());
        assert!(state.close_cabin_if_current(Some(&newer.revision)).is_none());
        assert_eq!(state.cabin_intent.snapshot(false), closed);
    }

    #[test]
    fn queued_close_effect_is_invalidated_by_reopening_and_closed_snapshot_clears_target() {
        let mut state = CabinIntentState::new();
        let first = state.begin(true, None, None);
        state.end();
        let closed = state.snapshot(false);
        assert!(!closed.open);
        assert!(!closed.focus_search);
        assert!(closed.zone.is_none() && closed.panel.is_none());
        assert!(!state.matches(Some(&first.revision)));
        assert!(state.matches(Some(&closed.revision)));
        let next = state.begin(false, Some("custom-fixture".into()), Some("note".into()));
        assert_eq!(state.snapshot(true), next);
        assert!(!state.matches(Some(&closed.revision)));
        assert_eq!(next.zone.as_deref(), Some("custom-fixture"));
        assert_eq!(next.panel.as_deref(), Some("note"));
    }
}
