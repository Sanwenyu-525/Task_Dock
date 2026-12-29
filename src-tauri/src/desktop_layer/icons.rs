//! 接管原生桌面图标视图：隐藏 `SysListView32` 并禁用 `SHELLDLL_DefView`，
//! 让桌面空白处的命中落到桌面壳层窗口，由桌面层页面的图标视图接管。
//!
//! 只改窗口可见性 / 启用状态，不改系统设置、不注入 Explorer。恢复兜底：
//! 正常关闭（设置开关 / 关闭桌面层 / 退出）、看护子进程、启动 crash marker 自愈，
//! 以及 Explorer 重启（`wallpaper://reattached`）后按当前视图状态重新接管。

use std::path::PathBuf;
use std::process::Child;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Mutex, MutexGuard};
use std::time::Duration;

use tauri::{AppHandle, Listener};

use crate::db::Db;
use super::icons_recovery::Token;
#[cfg(windows)]
#[path = "icons_guardian.rs"]
mod guardian;
#[cfg(windows)]
#[path = "icons_legacy.rs"]
mod legacy;

/// 接管原生桌面图标的期望状态设置键（默认开启；显式关闭或崩溃恢复会写回 false）。
pub const SETTING_KEY: &str = "desktop_layer_take_over_icons";
const MARKER_FILE: &str = "desktop-layer-icons.session";

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
struct IconView {
    worker: isize,
    def_view: isize,
    list_view: isize,
}

// GetClientRect 的原点始终是 (0,0)；ChildWindowFromPointEx 使用父窗口客户区坐标，
// 不接受虚拟屏幕坐标。
#[cfg(any(windows, test))]
fn client_center(width: i32, height: i32) -> Option<(i32, i32)> {
    (width > 0 && height > 0).then(|| (width / 2, height / 2))
}

#[cfg(any(windows, test))]
fn verified_non_icon_hit(hit: isize, def_view: isize, list_view: isize) -> bool {
    hit != 0 && hit != def_view && hit != list_view
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
struct IconIdentity {
    view: IconView,
    process_id: u32,
    process_created: u64,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
struct HiddenIcons {
    identity: IconIdentity,
    def_was_enabled: bool,
    list_was_visible: bool,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
struct ObservedIcons {
    identity: IconIdentity,
    def_enabled: bool,
    list_visible: bool,
}

#[derive(Debug)]
struct HideFailure {
    message: String,
    recovery: Option<HiddenIcons>,
    before_mutation: bool,
}

impl HideFailure {
    fn before_mutation(message: impl Into<String>) -> Self {
        Self { message: message.into(), recovery: None, before_mutation: true }
    }
}

// Verify exact identity before/after and only restore bits changed by us.
fn restore_verified_with(
    original: HiddenIcons,
    read: impl Fn() -> Result<ObservedIcons, String>,
    enable: impl FnOnce(),
    show: impl FnOnce(),
) -> Result<(), String> {
    let before = read()?;
    if before.identity != original.identity {
        return Err("原生桌面图标视图身份已变化，恢复待核对".into());
    }
    if original.def_was_enabled && !before.def_enabled { enable(); }
    let mid = read()?;
    if mid.identity != original.identity {
        return Err("恢复过程中原生桌面图标视图已变化".into());
    }
    if original.list_was_visible && !mid.list_visible { show(); }
    let after = read()?;
    if after.identity != original.identity {
        return Err("恢复过程中原生桌面图标视图已变化".into());
    }
    if (original.def_was_enabled && !after.def_enabled)
        || (original.list_was_visible && !after.list_visible)
    {
        return Err("原生桌面图标可见性或启用状态尚未恢复".into());
    }
    Ok(())
}

/// Cached result of an actual marker/ownership inspection, not inferred from a
/// generic takeover error. Only a fingerprint of the exact legacy record is exposed.
#[derive(Debug, Clone, PartialEq, Eq, serde::Serialize)]
#[serde(tag = "kind", rename_all = "snake_case")]
pub enum RecoveryStatus {
    V2Pending,
    LegacyBlocked,
    LegacyReady { fingerprint: String },
}

struct IconsState {
    active: bool,
    hidden: Option<HiddenIcons>,
    watchdog: Option<Child>,
    token: Option<Token>,
    recovery: Option<RecoveryStatus>,
    last_error: Option<String>,
}

// Serialize the entire process-local lifecycle, not just the memory snapshot.
// The transition guard is always acquired before ICONS; native calls do not hold ICONS.
static ICON_TRANSITION: Mutex<()> = Mutex::new(());
static ICONS: Mutex<IconsState> = Mutex::new(IconsState {
    active: false,
    hidden: None,
    watchdog: None,
    token: None,
    recovery: None,
    last_error: None,
});

fn lock_transition(gate: &Mutex<()>) -> MutexGuard<'_, ()> {
    gate.lock().unwrap_or_else(|poisoned| poisoned.into_inner())
}

fn lock_icons_at(icons: &Mutex<IconsState>) -> MutexGuard<'_, IconsState> {
    icons.lock().unwrap_or_else(|poisoned| poisoned.into_inner())
}

fn lock_icons() -> MutexGuard<'static, IconsState> {
    lock_icons_at(&ICONS)
}

pub fn is_active() -> bool {
    lock_icons().active
}

/// `(运行态是否已接管, 最近一次错误)`。
pub fn status() -> (bool, Option<String>, Option<RecoveryStatus>) {
    let state = lock_icons();
    (state.active, state.last_error.clone(), state.recovery.clone())
}

pub fn recovery_status() -> Option<RecoveryStatus> { lock_icons().recovery.clone() }

fn set_recovery(value: Option<RecoveryStatus>) { lock_icons().recovery = value; }

fn set_error(message: Option<String>) {
    lock_icons().last_error = message;
}

fn fail(message: String) -> String {
    set_error(Some(message.clone()));
    message
}

fn marker_path(app: &AppHandle) -> PathBuf {
    crate::app_data_dir(app).join(MARKER_FILE)
}

/// Legacy PID-only evidence cannot prove original flags or process identity.
/// A recovered or unresolved session always suppresses this startup's takeover.
pub fn reconcile_on_startup(app: &AppHandle, _db: &Db) -> bool {
    let _transition = lock_transition(&ICON_TRANSITION);
    if is_active() { return false; }
    #[cfg(windows)]
    {
        let path = marker_path(app);
        if !matches!(path.try_exists(), Ok(false)) {
            let result = (|| {
                let store = super::icons_recovery::Store::current()?;
                let lease = store.try_lease()?;
                legacy::review(&store, &lease, &path)
            })();
            publish_legacy_review(result);
            return true;
        }
        match guardian::startup() {
            Ok(recovered) => { set_error(None); set_recovery(None); recovered }
            Err(error) => { set_error(Some(error)); set_recovery(Some(RecoveryStatus::V2Pending)); true }
        }
    }
    #[cfg(not(windows))]
    { let _ = app; false }
}

#[cfg(windows)]
fn publish_legacy_review(result: Result<String, String>) -> String {
    match result {
        Ok(fingerprint) => {
            let message = "旧版图标状态无法自动核验，请在 Windows 桌面确认后归档".to_string();
            set_recovery(Some(RecoveryStatus::LegacyReady { fingerprint }));
            set_error(Some(message.clone()));
            message
        }
        Err(error) => {
            set_recovery(Some(RecoveryStatus::LegacyBlocked));
            set_error(Some(error.clone()));
            error
        }
    }
}

/// Explicit settings retry, even when the desktop layer is disabled. Legacy
/// acknowledgement cannot trigger any native icon change; it only archives
/// the exact old file after fresh owner/lease/fingerprint verification.
pub fn retry_recovery(app: &AppHandle, acknowledgement: Option<&str>) -> Result<(), String> {
    #[cfg(windows)]
    {
        let _transition = lock_transition(&ICON_TRANSITION);
        if lock_icons().token.is_some() {
            if acknowledgement.is_some() { return Err("当前接管尚未释放，禁止归档旧记录".into()); }
            if let Err(error) = guardian::release_owned() {
                set_recovery(Some(RecoveryStatus::V2Pending)); set_error(Some(error.clone())); return Err(error);
            }
        }
        let path = marker_path(app);
        match path.try_exists() {
            Ok(true) => {
                let result = (|| {
                    let store = super::icons_recovery::Store::current()?;
                    let lease = store.try_lease()?;
                    if let Some(ack) = acknowledgement {
                        legacy::archive(&store, &lease, &path, ack)?;
                        Ok(None)
                    } else {
                        legacy::retry_review(&store, &lease, &path, || guardian::recover_existing(&lease).map(|_| ())).map(Some)
                    }
                })();
                match result {
                    Ok(None) => { set_recovery(None); set_error(None); Ok(()) }
                    Ok(Some(fingerprint)) => Err(publish_legacy_review(Ok(fingerprint))),
                    Err(error) => {
                        // Never reuse the prior fingerprint after a failed confirmation.
                        publish_legacy_review(Err(error.clone()));
                        Err(error)
                    }
                }
            }
            Ok(false) if acknowledgement.is_some() => {
                set_recovery(Some(RecoveryStatus::LegacyBlocked));
                Err(fail("旧图标恢复记录已变化，请重新检查".into()))
            }
            Ok(false) => match guardian::startup() {
                Ok(_) => { set_recovery(None); set_error(None); Ok(()) }
                Err(error) => { set_recovery(Some(RecoveryStatus::V2Pending)); Err(fail(error)) }
            },
            Err(_) => { set_recovery(Some(RecoveryStatus::LegacyBlocked)); Err(fail("无法核验旧图标恢复记录".into())) }
        }
    }
    #[cfg(not(windows))]
    { let _ = (app, acknowledgement); Err("桌面图标恢复仅支持 Windows".into()) }
}

/// Persist exact original view -> verified guardian READY -> durable Armed -> hide.
pub fn take_over(app: &AppHandle) -> Result<(), String> {
    #[cfg(windows)]
    { guardian::take_over(app) }
    #[cfg(not(windows))]
    { let _ = app; Err(fail("接管桌面图标仅支持 Windows".into())) }
}

/// Only exact native proof can complete an owned recovery record. Failures
/// preserve the token, original bits and guardian for retry/startup recovery.
pub fn release(_app: &AppHandle) {
    #[cfg(windows)]
    if let Err(error) = guardian::release() {
        tracing::warn!("原生桌面图标恢复待核对：{error}");
    }
}

#[cfg(test)]
fn release_with(
    gate: &Mutex<()>,
    icons: &Mutex<IconsState>,
    restore: impl FnOnce(HiddenIcons) -> Result<(), String>,
    finish: impl FnOnce(&mut Option<Child>) -> Result<(), String>,
) -> Result<(), String> {
    let _transition = lock_transition(gate);
    release_locked(icons, restore, finish)
}

fn release_locked(
    icons: &Mutex<IconsState>,
    restore: impl FnOnce(HiddenIcons) -> Result<(), String>,
    finish: impl FnOnce(&mut Option<Child>) -> Result<(), String>,
) -> Result<(), String> {
    let (had_active, hidden, has_watchdog) = {
        let mut state = lock_icons_at(icons);
        let had_active = state.active;
        state.active = false;
        (had_active, state.hidden, state.watchdog.is_some() || state.token.is_some())
    };
    let Some(original) = hidden else {
        if had_active || has_watchdog {
            let message = "缺少原生桌面图标恢复证据，已保留看护和标记".to_string();
            lock_icons_at(icons).last_error = Some(message.clone());
            return Err(message);
        }
        // No owned evidence: don't remove another process/old startup marker.
        return Ok(());
    };
    if let Err(error) = restore(original) {
        lock_icons_at(icons).last_error = Some(error.clone());
        return Err(error);
    }
    let mut watchdog = lock_icons_at(icons).watchdog.take();
    let result = finish(&mut watchdog);
    let mut state = lock_icons_at(icons);
    if let Err(error) = result {
        state.watchdog = watchdog;
        state.last_error = Some(error.clone());
        return Err(error);
    }
    state.hidden = None;
    state.token = None;
    state.recovery = None;
    state.last_error = None;
    Ok(())
}

/// Headless v2 entry. Invalid/old arguments cannot trigger a native operation.
pub fn run_watchdog_v2(args: &[String]) -> i32 {
    #[cfg(windows)]
    { match guardian::run(args) { Ok(()) => 0, Err(_) => 1 } }
    #[cfg(not(windows))]
    { let _ = args; 1 }
}

/// Explorer 重启后插件会重新挂载壁纸层并广播 `wallpaper://reattached`；
/// 此时桌面图标视图是新句柄且可见，需要在后台重新接管。
fn ensure_explorer_listener(app: &AppHandle) {
    static INSTALLED: AtomicBool = AtomicBool::new(false);
    if INSTALLED.swap(true, Ordering::SeqCst) {
        return;
    }
    let _ = app.listen("wallpaper://reattached", |_event| {
        if !is_active() {
            return;
        }
        std::thread::spawn(|| {
            for _ in 0..8 {
                if !is_active() {
                    return;
                }
                if reapply_after_restart().is_ok() {
                    return;
                }
                std::thread::sleep(Duration::from_millis(300));
            }
        });
    });
}

fn reapply_after_restart() -> Result<(), String> {
    #[cfg(windows)]
    {
        reapply_after_restart_with(&ICON_TRANSITION, &ICONS, hidden_view_is_current, find_icon_view, guardian::reapply, restore_hidden)
    }
    #[cfg(not(windows))]
    Err("接管桌面图标仅支持 Windows".into())
}

fn reapply_after_restart_with(
    gate: &Mutex<()>,
    icons: &Mutex<IconsState>,
    is_current: impl Fn(HiddenIcons) -> bool,
    find: impl FnOnce() -> Option<IconView>,
    hide: impl FnOnce(IconView) -> Result<HiddenIcons, HideFailure>,
    restore: impl FnOnce(HiddenIcons) -> Result<(), String>,
) -> Result<(), String> {
    let _transition = lock_transition(gate);
    let previous = {
        let state = lock_icons_at(icons);
        // Listener threads can outlive closing the layer.
        if !state.active { return Ok(()); }
        state.hidden
    };
    // Another worker may already own the new view. Inspect outside ICONS;
    // the transition guard prevents changes to our saved flags during inspection.
    if previous.is_some_and(is_current) { return Ok(()); }
    let view = find().ok_or_else(|| {
        let error = "Explorer 重启后尚未找到桌面图标视图".to_string();
        lock_icons_at(icons).last_error = Some(error.clone());
        error
    })?;
    let hidden = match hide(view) {
        Ok(hidden) => hidden,
        Err(error) => {
            let mut state = lock_icons_at(icons);
            if let Some(original) = error.recovery {
                state.active = false;
                state.hidden = Some(original);
                if state.token.is_some() { state.recovery = Some(RecoveryStatus::V2Pending); }
            }
            state.last_error = Some(error.message.clone());
            return Err(error.message);
        }
    };
    let mut state = lock_icons_at(icons);
    if !state.active {
        drop(state);
        if let Err(error) = restore(hidden) {
            let mut state = lock_icons_at(icons);
            state.hidden = Some(hidden);
            state.last_error = Some(error.clone());
            return Err(error);
        }
        return Ok(());
    }
    state.hidden = Some(hidden);
    state.last_error = None;
    Ok(())
}

#[cfg(windows)]
mod imp {
    use std::ptr::{null, null_mut};

    use windows_sys::Win32::Foundation::{CloseHandle, FILETIME, HWND, LPARAM, POINT, RECT};
    use windows_sys::Win32::System::Threading::{GetProcessTimes, OpenProcess, PROCESS_QUERY_LIMITED_INFORMATION};
    use windows_sys::Win32::UI::Input::KeyboardAndMouse::{EnableWindow, IsWindowEnabled};
    use windows_sys::Win32::UI::WindowsAndMessaging::{
        ChildWindowFromPointEx, EnumWindows, FindWindowExW, GetClassNameW, GetClientRect,
        GetShellWindow, GetWindowThreadProcessId, IsWindowVisible, ShowWindow, CWP_SKIPDISABLED, CWP_SKIPINVISIBLE, CWP_SKIPTRANSPARENT,
        SW_HIDE, SW_SHOW,
    };

    use super::{client_center, restore_verified_with, verified_non_icon_hit, HiddenIcons, HideFailure, IconIdentity, IconView, ObservedIcons};

    fn wide(text: &str) -> Vec<u16> {
        text.encode_utf16().chain(std::iter::once(0)).collect()
    }

    fn as_hwnd(handle: isize) -> HWND {
        handle as HWND
    }

    fn class_name(hwnd: HWND) -> String {
        let mut buffer = [0u16; 64];
        let len = unsafe { GetClassNameW(hwnd, buffer.as_mut_ptr(), buffer.len() as i32) };
        let len = (len.max(0) as usize).min(buffer.len());
        String::from_utf16_lossy(&buffer[..len])
    }

    struct FindContext {
        view: Option<IconView>,
    }

    unsafe extern "system" fn find_proc(hwnd: HWND, lparam: LPARAM) -> i32 {
        let context = &mut *(lparam as *mut FindContext);
        if context.view.is_some() {
            return 0;
        }
        let class = class_name(hwnd);
        if class != "Progman" && class != "WorkerW" {
            return 1;
        }
        let def_class = wide("SHELLDLL_DefView");
        let list_class = wide("SysListView32");
        let mut worker = hwnd;
        let mut def_view = FindWindowExW(hwnd, null_mut(), def_class.as_ptr(), null());
        if def_view.is_null() && class == "Progman" {
            // Windows 11 24H2+：WorkerW 可能是 Progman 的子窗口，DefView 挂在其下。
            let worker_class = wide("WorkerW");
            let mut after: HWND = null_mut();
            loop {
                let candidate = FindWindowExW(hwnd, after, worker_class.as_ptr(), null());
                if candidate.is_null() {
                    break;
                }
                let nested = FindWindowExW(candidate, null_mut(), def_class.as_ptr(), null());
                if !nested.is_null() {
                    worker = candidate;
                    def_view = nested;
                    break;
                }
                after = candidate;
            }
        }
        if def_view.is_null() {
            return 1;
        }
        let list_view = FindWindowExW(def_view, null_mut(), list_class.as_ptr(), null());
        if list_view.is_null() {
            return 1;
        }
        context.view = Some(IconView {
            worker: worker as isize,
            def_view: def_view as isize,
            list_view: list_view as isize,
        });
        0
    }

    pub fn find_icon_view() -> Option<IconView> {
        let mut context = FindContext { view: None };
        unsafe {
            EnumWindows(
                Some(find_proc),
                &mut context as *mut FindContext as LPARAM,
            );
        }
        context.view
    }

    pub fn is_window(handle: isize) -> bool {
        if handle == 0 {
            return false;
        }
        unsafe { windows_sys::Win32::UI::WindowsAndMessaging::IsWindow(as_hwnd(handle)) != 0 }
    }

    fn worker_client_center(worker: HWND) -> Option<POINT> {
        let mut rect = RECT {
            left: 0,
            top: 0,
            right: 0,
            bottom: 0,
        };
        if unsafe { GetClientRect(worker, &mut rect) } == 0 {
            return None;
        }
        client_center(rect.right, rect.bottom).map(|(x, y)| POINT { x, y })
    }

    fn window_process(hwnd: HWND) -> Option<u32> {
        let mut pid = 0;
        if hwnd.is_null() || unsafe { GetWindowThreadProcessId(hwnd, &mut pid) } == 0 || pid == 0 {
            None
        } else { Some(pid) }
    }

    fn identity(view: IconView) -> Result<IconIdentity, String> {
        let process_id = window_process(as_hwnd(view.def_view))
            .ok_or_else(|| "无法核验原生桌面图标所属进程".to_string())?;
        if window_process(as_hwnd(view.worker)) != Some(process_id)
            || window_process(as_hwnd(view.list_view)) != Some(process_id)
            || window_process(unsafe { GetShellWindow() }) != Some(process_id)
        {
            return Err("原生桌面图标视图与当前 Explorer 进程不一致".into());
        }
        unsafe {
            let handle = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, 0, process_id);
            if handle.is_null() { return Err("无法核验 Explorer 进程创建时间".into()); }
            let mut created: FILETIME = std::mem::zeroed();
            let mut exited: FILETIME = std::mem::zeroed();
            let mut kernel: FILETIME = std::mem::zeroed();
            let mut user: FILETIME = std::mem::zeroed();
            let ok = GetProcessTimes(handle, &mut created, &mut exited, &mut kernel, &mut user) != 0;
            let same_user = super::guardian::check_same_user(handle);
            CloseHandle(handle);
            same_user?;
            if !ok { return Err("无法核验 Explorer 进程创建时间".into()); }
            let process_created = (u64::from(created.dwHighDateTime) << 32) | u64::from(created.dwLowDateTime);
            Ok(IconIdentity { view, process_id, process_created })
        }
    }

    fn observe_current() -> Result<ObservedIcons, String> {
        let view = find_icon_view().ok_or_else(|| "未找到当前原生桌面图标视图，恢复待核对".to_string())?;
        let current = identity(view)?;
        let observed = ObservedIcons {
            identity: current,
            def_enabled: unsafe { IsWindowEnabled(as_hwnd(view.def_view)) != 0 },
            list_visible: unsafe { IsWindowVisible(as_hwnd(view.list_view)) != 0 },
        };
        if !is_window(view.def_view) || !is_window(view.list_view)
            || find_icon_view() != Some(view) || identity(view)? != current {
            return Err("读取原生桌面图标状态时视图已变化".into());
        }
        Ok(observed)
    }

    pub fn hidden_view_is_current(hidden: HiddenIcons) -> bool {
        observe_current().map(|state| state.identity == hidden.identity).unwrap_or(false)
    }

    fn rollback(hidden: HiddenIcons, message: impl Into<String>) -> HideFailure {
        let message = message.into();
        match restore_hidden(hidden) {
            Ok(()) => HideFailure { message, recovery: None, before_mutation: false },
            Err(error) => HideFailure {
                message: format!("{message}；恢复待核对：{error}"),
                recovery: Some(hidden),
                before_mutation: false,
            },
        }
    }

    pub fn capture_original() -> Result<HiddenIcons, String> {
        let before = observe_current()?;
        if worker_client_center(as_hwnd(before.identity.view.worker)).is_none() {
            return Err("接管桌面图标失败：无法验证桌面父窗口客户区".into());
        }
        Ok(HiddenIcons { identity: before.identity, def_was_enabled: before.def_enabled, list_was_visible: before.list_visible })
    }

    // The caller already persisted these exact original bits and armed a ready
    // guardian. Never resample original bits after the durable claim.
    pub fn hide_original(hidden: HiddenIcons) -> Result<HiddenIcons, HideFailure> {
        let view = hidden.identity.view;
        let def = as_hwnd(view.def_view);
        let list = as_hwnd(view.list_view);
        let worker = as_hwnd(view.worker);
        if capture_original().map_err(HideFailure::before_mutation)? != hidden {
            return Err(HideFailure::before_mutation("接管前原生桌面图标状态已变化"));
        }
        unsafe {
            if hidden.list_was_visible { ShowWindow(list, SW_HIDE); }
            if !matches!(observe_current(), Ok(mid) if mid.identity == hidden.identity && !mid.list_visible && mid.def_enabled == hidden.def_was_enabled) {
                return Err(rollback(hidden, "接管过程中原生图标视图已变化"));
            }
            if hidden.def_was_enabled { EnableWindow(def, 0); }
            match observe_current() {
                Ok(after) if after.identity == hidden.identity && !after.list_visible && !after.def_enabled => {}
                _ => return Err(rollback(hidden, "接管桌面图标失败：无法核验原生图标视图隐藏状态")),
            }
            let Some(point) = worker_client_center(worker) else {
                return Err(rollback(hidden, "接管桌面图标失败：无法验证桌面父窗口客户区"));
            };
            let flags = CWP_SKIPINVISIBLE | CWP_SKIPDISABLED | CWP_SKIPTRANSPARENT;
            let hit = ChildWindowFromPointEx(worker, point, flags);
            if !verified_non_icon_hit(hit as isize, view.def_view, view.list_view) {
                return Err(rollback(hidden, if hit.is_null() {
                    "接管桌面图标失败：无法验证桌面空白处命中"
                } else {
                    "接管桌面图标失败：桌面空白处命中仍落在原生图标视图"
                }));
            }
            Ok(hidden)
        }
    }

    pub fn restore_hidden(hidden: HiddenIcons) -> Result<(), String> {
        let view = hidden.identity.view;
        restore_verified_with(
            hidden, observe_current,
            || { unsafe { EnableWindow(as_hwnd(view.def_view), 1); } },
            || { unsafe { ShowWindow(as_hwnd(view.list_view), SW_SHOW); } },
        )
    }

    #[cfg(test)]
    pub fn hide_view(view: IconView) -> Result<HiddenIcons, HideFailure> {
        let original = capture_original().map_err(HideFailure::before_mutation)?;
        if original.identity.view != view { return Err(HideFailure::before_mutation("原生图标视图已变化")); }
        hide_original(original)
    }
}

#[cfg(windows)]
use imp::{find_icon_view, hidden_view_is_current, restore_hidden};
#[cfg(all(windows, test))]
use imp::hide_view;

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn client_center_uses_nonempty_client_dimensions() {
        assert_eq!(client_center(1920, 1080), Some((960, 540)));
        assert_eq!(client_center(7, 9), Some((3, 4)));
        assert_eq!(client_center(1, 1), Some((0, 0)));
        assert_eq!(client_center(0, 1080), None);
        assert_eq!(client_center(1920, 0), None);
        assert_eq!(client_center(-1, 1080), None);
        assert_eq!(client_center(1920, -1), None);
    }

    #[test]
    fn icon_hit_validation_rejects_null_and_native_blockers() {
        let (worker, def_view, list_view, other_child) = (11, 12, 13, 14);
        assert!(!verified_non_icon_hit(0, def_view, list_view));
        assert!(!verified_non_icon_hit(def_view, def_view, list_view));
        assert!(!verified_non_icon_hit(list_view, def_view, list_view));
        // 合法空白点返回父窗口，其他符合过滤条件的直接子窗口也不是原图标阻挡。
        assert!(verified_non_icon_hit(worker, def_view, list_view));
        assert!(verified_non_icon_hit(other_child, def_view, list_view));
    }

    // Test the exact lifecycle helpers used by production with isolated fake Explorer
    // state. No HWND, real Explorer, process, marker or app-data access.
    struct FakeExplorer {
        visible: AtomicBool,
        enabled: AtomicBool,
        hides: std::sync::atomic::AtomicUsize,
    }

    impl FakeExplorer {
        fn new() -> Self {
            Self { visible: AtomicBool::new(true), enabled: AtomicBool::new(true),
                hides: std::sync::atomic::AtomicUsize::new(0) }
        }
        fn current() -> IconView {
            IconView { worker: 100, def_view: 101, list_view: 102 }
        }
        fn identity(view: IconView) -> IconIdentity {
            IconIdentity { view, process_id: 7, process_created: 123 }
        }
        fn is_current(hidden: HiddenIcons) -> bool {
            hidden.identity == Self::identity(Self::current())
        }
        fn hide(&self, view: IconView) -> HiddenIcons {
            self.hides.fetch_add(1, Ordering::SeqCst);
            HiddenIcons {
                identity: Self::identity(view),
                def_was_enabled: self.enabled.swap(false, Ordering::SeqCst),
                list_was_visible: self.visible.swap(false, Ordering::SeqCst),
            }
        }
        fn observe(&self) -> ObservedIcons {
            ObservedIcons {
                identity: Self::identity(Self::current()),
                def_enabled: self.enabled.load(Ordering::SeqCst),
                list_visible: self.visible.load(Ordering::SeqCst),
            }
        }
        fn restore(&self, original: HiddenIcons) -> Result<(), String> {
            restore_verified_with(original, || Ok(self.observe()),
                || self.enabled.store(true, Ordering::SeqCst),
                || self.visible.store(true, Ordering::SeqCst))
        }
        fn is_restored(&self) -> bool {
            self.visible.load(Ordering::SeqCst) && self.enabled.load(Ordering::SeqCst)
        }
    }

    fn fake_active_state() -> Mutex<IconsState> {
        Mutex::new(IconsState {
            active: true,
            hidden: Some(HiddenIcons {
                identity: FakeExplorer::identity(IconView { worker: 0, def_view: 1, list_view: 2 }),
                def_was_enabled: true, list_was_visible: true,
            }),
            watchdog: None, token: None, recovery: None, last_error: None,
        })
    }

    #[test]
    fn duplicate_reattach_preserves_original_flags_until_release() {
        use std::sync::mpsc;
        let gate = Mutex::new(());
        let icons = fake_active_state();
        let fake = FakeExplorer::new();
        let (hidden_tx, hidden_rx) = mpsc::channel();
        let (resume_tx, resume_rx) = mpsc::channel();
        let (started_tx, started_rx) = mpsc::channel();
        std::thread::scope(|scope| {
            let (gate_ref, icons_ref, fake_ref) = (&gate, &icons, &fake);
            let first = scope.spawn(move || {
                reapply_after_restart_with(gate_ref, icons_ref, FakeExplorer::is_current,
                    || Some(FakeExplorer::current()),
                    |view| {
                        let original = fake_ref.hide(view);
                        hidden_tx.send(()).unwrap();
                        resume_rx.recv_timeout(Duration::from_secs(5)).unwrap();
                        Ok(original)
                    },
                    |original| fake_ref.restore(original)).unwrap();
            });
            hidden_rx.recv_timeout(Duration::from_secs(5)).unwrap();
            // A native hide is in progress but hasn't committed its original flags yet.
            // The transition guard must still be held; an ICONS-only lock fails this test.
            assert!(matches!(gate.try_lock(), Err(std::sync::TryLockError::WouldBlock)));
            assert!(!fake.is_restored());
            let second = scope.spawn(move || {
                started_tx.send(()).unwrap();
                reapply_after_restart_with(gate_ref, icons_ref, FakeExplorer::is_current,
                    || Some(FakeExplorer::current()), |view| Ok(fake_ref.hide(view)),
                    |original| fake_ref.restore(original)).unwrap();
            });
            started_rx.recv_timeout(Duration::from_secs(5)).unwrap();
            resume_tx.send(()).unwrap();
            first.join().unwrap();
            second.join().unwrap();
        });
        assert_eq!(fake.hides.load(Ordering::SeqCst), 1);
        let original = lock_icons_at(&icons).hidden.unwrap();
        assert_eq!((original.identity.view.def_view, original.identity.view.list_view), (101, 102));
        assert!(original.def_was_enabled && original.list_was_visible);
        release_with(&gate, &icons, |original| fake.restore(original),
            |child| { assert!(child.is_none()); Ok(()) }).unwrap();
        assert!(fake.is_restored());
        assert!(!lock_icons_at(&icons).active);
    }

    #[test]
    fn release_waits_for_inflight_reattach_and_late_worker_is_inactive() {
        use std::sync::mpsc;
        let gate = Mutex::new(());
        let icons = fake_active_state();
        let fake = FakeExplorer::new();
        let (hidden_tx, hidden_rx) = mpsc::channel();
        let (resume_tx, resume_rx) = mpsc::channel();
        let (release_tx, release_rx) = mpsc::channel();
        std::thread::scope(|scope| {
            let (gate_ref, icons_ref, fake_ref) = (&gate, &icons, &fake);
            let pending = scope.spawn(move || {
                reapply_after_restart_with(gate_ref, icons_ref, FakeExplorer::is_current,
                    || Some(FakeExplorer::current()),
                    |view| {
                        let original = fake_ref.hide(view);
                        hidden_tx.send(()).unwrap();
                        resume_rx.recv_timeout(Duration::from_secs(5)).unwrap();
                        Ok(original)
                    },
                    |original| fake_ref.restore(original)).unwrap();
            });
            hidden_rx.recv_timeout(Duration::from_secs(5)).unwrap();
            let releasing = scope.spawn(move || {
                release_tx.send(()).unwrap();
                release_with(gate_ref, icons_ref, |original| fake_ref.restore(original),
                    |child| { assert!(child.is_none()); Ok(()) }).unwrap();
            });
            release_rx.recv_timeout(Duration::from_secs(5)).unwrap();
            assert!(matches!(gate.try_lock(), Err(std::sync::TryLockError::WouldBlock)));
            resume_tx.send(()).unwrap();
            pending.join().unwrap();
            releasing.join().unwrap();
        });
        assert!(fake.is_restored());
        assert!(!lock_icons_at(&icons).active);
        assert!(lock_icons_at(&icons).hidden.is_none());
        reapply_after_restart_with(&gate, &icons,
            |_| panic!("inactive worker cannot inspect native handles"),
            || panic!("inactive worker cannot find native view"),
            |_| panic!("inactive worker cannot hide native view"),
            |_| panic!("inactive worker cannot restore native view")).unwrap();
        assert_eq!(fake.hides.load(Ordering::SeqCst), 1);
        assert!(fake.is_restored());
    }

    fn current_fake_state(fake: &FakeExplorer) -> (Mutex<IconsState>, HiddenIcons) {
        let original = fake.hide(FakeExplorer::current());
        (Mutex::new(IconsState { active: true, hidden: Some(original), watchdog: None, token: None, recovery: None, last_error: None }), original)
    }

    #[test]
    fn failed_restore_readback_preserves_evidence_and_retry_finishes_once() {
        let gate = Mutex::new(());
        let fake = FakeExplorer::new();
        let (icons, original) = current_fake_state(&fake);
        let marker_exists = AtomicBool::new(true);
        let finishes = std::sync::atomic::AtomicUsize::new(0);
        let result = release_with(&gate, &icons,
            |record| restore_verified_with(record, || Ok(fake.observe()), || {}, || {}),
            |_| { finishes.fetch_add(1, Ordering::SeqCst); marker_exists.store(false, Ordering::SeqCst); Ok(()) });
        assert!(result.is_err());
        assert_eq!(finishes.load(Ordering::SeqCst), 0);
        assert!(marker_exists.load(Ordering::SeqCst));
        {
            let state = lock_icons_at(&icons);
            assert!(!state.active);
            assert_eq!(state.hidden, Some(original));
            assert!(state.last_error.is_some());
        }
        assert!(!fake.is_restored());
        release_with(&gate, &icons, |record| fake.restore(record),
            |_| { finishes.fetch_add(1, Ordering::SeqCst); marker_exists.store(false, Ordering::SeqCst); Ok(()) }).unwrap();
        assert!(fake.is_restored());
        assert_eq!(finishes.load(Ordering::SeqCst), 1);
        assert!(!marker_exists.load(Ordering::SeqCst));
        assert!(lock_icons_at(&icons).hidden.is_none());
        assert!(lock_icons_at(&icons).last_error.is_none());
    }

    #[test]
    fn missing_view_and_reused_hwnd_with_different_process_birth_are_not_restored() {
        let gate = Mutex::new(());
        let fake = FakeExplorer::new();
        let (icons, original) = current_fake_state(&fake);
        let missing = release_with(&gate, &icons,
            |record| restore_verified_with(record, || Err("missing view".into()),
                || panic!("missing view must not be enabled"), || panic!("missing view must not be shown")),
            |_| panic!("missing view cannot finish recovery"));
        assert!(missing.is_err());
        assert_eq!(lock_icons_at(&icons).hidden, Some(original));
        let stale = release_with(&gate, &icons,
            |record| restore_verified_with(record, || {
                let mut changed = fake.observe();
                changed.identity.process_created += 1;
                Ok(changed)
            }, || panic!("reused handle must not be enabled"), || panic!("reused handle must not be shown")),
            |_| panic!("wrong identity cannot finish recovery"));
        assert!(stale.is_err());
        assert_eq!(lock_icons_at(&icons).hidden, Some(original));
        assert!(lock_icons_at(&icons).last_error.is_some());
    }

    #[test]
    fn previously_hidden_or_disabled_flags_are_not_forced_visible_or_enabled() {
        let fake = FakeExplorer::new();
        fake.visible.store(false, Ordering::SeqCst);
        fake.enabled.store(false, Ordering::SeqCst);
        let original = fake.hide(FakeExplorer::current());
        assert!(!original.list_was_visible && !original.def_was_enabled);
        restore_verified_with(original, || Ok(fake.observe()),
            || panic!("originally disabled"), || panic!("originally hidden")).unwrap();
        assert!(!fake.visible.load(Ordering::SeqCst));
        assert!(!fake.enabled.load(Ordering::SeqCst));
        // Mixed flags: enable only the original true bit.
        let mixed = HiddenIcons { def_was_enabled: true, ..original };
        restore_verified_with(mixed, || Ok(fake.observe()),
            || fake.enabled.store(true, Ordering::SeqCst), || panic!("originally hidden")).unwrap();
        assert!(fake.enabled.load(Ordering::SeqCst));
        assert!(!fake.visible.load(Ordering::SeqCst));
    }

    #[test]
    fn identity_change_after_enable_prevents_show_and_requires_retry() {
        let fake = FakeExplorer::new();
        let original = fake.hide(FakeExplorer::current());
        let changed = AtomicBool::new(false);
        let result = restore_verified_with(original, || {
            let mut observed = fake.observe();
            if changed.load(Ordering::SeqCst) { observed.identity.process_created += 1; }
            Ok(observed)
        }, || changed.store(true, Ordering::SeqCst), || panic!("new view cannot be shown"));
        assert!(result.is_err());
        assert!(!fake.visible.load(Ordering::SeqCst));
    }

    #[test]
    fn cleanup_failure_preserves_record_and_no_owned_evidence_never_cleans_marker() {
        let gate = Mutex::new(());
        let fake = FakeExplorer::new();
        let (icons, original) = current_fake_state(&fake);
        let result = release_with(&gate, &icons, |record| fake.restore(record),
            |_| Err("marker cleanup failed".into()));
        assert!(result.is_err());
        assert!(fake.is_restored());
        assert_eq!(lock_icons_at(&icons).hidden, Some(original));
        assert!(lock_icons_at(&icons).last_error.is_some());
        release_with(&gate, &icons, |record| fake.restore(record), |_| Ok(())).unwrap();
        assert!(lock_icons_at(&icons).hidden.is_none());
        lock_icons_at(&icons).last_error = Some("unverified startup marker".into());
        release_with(&gate, &icons, |_| panic!("no own view"), |_| panic!("no own marker")).unwrap();
        assert_eq!(lock_icons_at(&icons).last_error.as_deref(), Some("unverified startup marker"));
    }

    #[test]
    fn failed_reattach_rollback_keeps_new_view_evidence_and_stops_reapply() {
        let gate = Mutex::new(());
        let icons = fake_active_state();
        let fake = FakeExplorer::new();
        let original = fake.hide(FakeExplorer::current());
        let result = reapply_after_restart_with(&gate, &icons, |_| false,
            || Some(FakeExplorer::current()),
            |_| Err(HideFailure { message: "rollback failed".into(), recovery: Some(original), before_mutation: false }),
            |_| panic!("already attempted rollback"));
        assert!(result.is_err());
        assert!(!lock_icons_at(&icons).active);
        assert_eq!(lock_icons_at(&icons).hidden, Some(original));
        assert_eq!(lock_icons_at(&icons).last_error.as_deref(), Some("rollback failed"));
        release_with(&gate, &icons, |record| fake.restore(record), |_| Ok(())).unwrap();
        assert!(fake.is_restored());
    }

    #[test]
    fn takeover_starts_inactive() {
        assert!(!is_active());
    }

    /// 真实桌面原型级回归：仅在桌面前台不是 Progman/WorkerW（被其他窗口遮挡）时短暂
    /// 隐藏图标视图并立即恢复；默认 `cargo test` 不运行，需 `--ignored` 显式触发。
    #[cfg(windows)]
    #[test]
    #[ignore = "只在真实桌面被其他窗口遮挡时手动运行，会短暂隐藏并立即恢复原生图标视图"]
    fn live_hide_and_restore_round_trip() {
        use windows_sys::Win32::Foundation::HWND;
        use windows_sys::Win32::UI::WindowsAndMessaging::{
            GetAncestor, GetClassNameW, GetForegroundWindow, GA_ROOT,
        };

        let Some(view) = find_icon_view() else {
            eprintln!("SKIP: 未找到 SHELLDLL_DefView（无 Explorer 外壳）");
            return;
        };
        let mut class = [0u16; 64];
        let root = unsafe { GetAncestor(GetForegroundWindow(), GA_ROOT) };
        let len = unsafe { GetClassNameW(root as HWND, class.as_mut_ptr(), class.len() as i32) };
        let class = String::from_utf16_lossy(&class[..(len.max(0) as usize).min(class.len())]);
        if class == "Progman" || class == "WorkerW" {
            eprintln!("SKIP: 桌面前台可见，跳过以免打扰用户");
            return;
        }

        let hidden = hide_view(view).expect("隐藏图标视图失败");
        let still_visible = unsafe {
            windows_sys::Win32::UI::WindowsAndMessaging::IsWindowVisible(
                hidden.identity.view.list_view as HWND,
            ) != 0
        };
        assert!(!still_visible, "ListView 仍在显示");
        restore_hidden(hidden).expect("恢复图标视图失败");
        let restored = unsafe {
            windows_sys::Win32::UI::WindowsAndMessaging::IsWindowVisible(
                hidden.identity.view.list_view as HWND,
            ) != 0
        };
        assert!(restored, "ListView 未恢复显示");
        eprintln!("PASS: 真实桌面隐藏/恢复往返成功，view={view:?}");
    }
}
