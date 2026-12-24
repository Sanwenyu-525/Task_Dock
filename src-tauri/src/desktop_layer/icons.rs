//! 接管原生桌面图标视图：隐藏 `SysListView32` 并禁用 `SHELLDLL_DefView`，
//! 让桌面空白处的命中落到桌面壳层窗口，由桌面层页面的图标视图接管。
//!
//! 只改窗口可见性 / 启用状态，不改系统设置、不注入 Explorer。恢复兜底：
//! 正常关闭（设置开关 / 关闭桌面层 / 退出）、看护子进程、启动 crash marker 自愈，
//! 以及 Explorer 重启（`wallpaper://reattached`）后按当前视图状态重新接管。

use std::fs;
use std::path::PathBuf;
use std::process::{Child, Command, Stdio};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Mutex, MutexGuard};
use std::time::Duration;

use tauri::{AppHandle, Listener};

use crate::db::Db;

/// 接管原生桌面图标的期望状态设置键（默认开启；显式关闭或崩溃恢复会写回 false）。
pub const SETTING_KEY: &str = "desktop_layer_take_over_icons";
const MARKER_FILE: &str = "desktop-layer-icons.session";

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
struct IconView {
    worker: isize,
    def_view: isize,
    list_view: isize,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
struct HiddenIcons {
    def_view: isize,
    list_view: isize,
    def_was_enabled: bool,
    list_was_visible: bool,
}

struct IconsState {
    active: bool,
    hidden: Option<HiddenIcons>,
    watchdog: Option<Child>,
    last_error: Option<String>,
}

static ICONS: Mutex<IconsState> = Mutex::new(IconsState {
    active: false,
    hidden: None,
    watchdog: None,
    last_error: None,
});

fn lock_icons() -> MutexGuard<'static, IconsState> {
    ICONS.lock().unwrap_or_else(|poisoned| poisoned.into_inner())
}

pub fn is_active() -> bool {
    lock_icons().active
}

/// `(运行态是否已接管, 最近一次错误)`。
pub fn status() -> (bool, Option<String>) {
    let state = lock_icons();
    (state.active, state.last_error.clone())
}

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

fn write_marker(app: &AppHandle) -> Result<(), String> {
    let path = marker_path(app);
    if let Some(parent) = path.parent() {
        let _ = fs::create_dir_all(parent);
    }
    fs::write(&path, serde_json::json!({ "pid": std::process::id() }).to_string())
        .map_err(|error| format!("写入桌面图标接管会话标记失败：{error}"))
}

fn remove_marker(app: &AppHandle) {
    let path = marker_path(app);
    if let Err(error) = fs::remove_file(&path) {
        if error.kind() != std::io::ErrorKind::NotFound {
            tracing::warn!("删除桌面图标接管会话标记失败: {error}");
        }
    }
}

/// 启动对账：上次异常退出残留会话标记时，先恢复原生桌面图标并关闭接管开关，避免启动循环。
pub fn reconcile_on_startup(app: &AppHandle, db: &Db) -> bool {
    let path = marker_path(app);
    if !path.exists() {
        return false;
    }
    restore_current_best_effort();
    let _ = fs::remove_file(&path);
    if let Err(error) = db.set_setting(SETTING_KEY, serde_json::json!(false)) {
        tracing::warn!("桌面层图标接管崩溃恢复：写回设置失败: {error}");
    }
    super::emit_settings_changed(app, &[SETTING_KEY]);
    tracing::warn!("检测到上次桌面层图标接管异常退出，已恢复原生桌面图标并关闭接管开关");
    true
}

/// 开启接管：记录原始状态 → 隐藏图标列表 / 禁用图标视图 → 启动看护子进程。
pub fn take_over(app: &AppHandle) -> Result<(), String> {
    if !cfg!(windows) {
        return Err(fail("接管桌面图标仅支持 Windows".into()));
    }
    {
        let state = lock_icons();
        if state.active {
            return Ok(());
        }
    }
    let view = match find_icon_view() {
        Some(view) => view,
        None => {
            return Err(fail(
                "未找到桌面图标视图（SHELLDLL_DefView），可能没有 Explorer 桌面".into(),
            ))
        }
    };
    write_marker(app).map_err(|error| fail(error))?;
    let hidden = match hide_view(view) {
        Ok(hidden) => hidden,
        Err(error) => {
            remove_marker(app);
            return Err(fail(error));
        }
    };
    let watchdog = match spawn_watchdog() {
        Ok(child) => child,
        Err(error) => {
            restore_hidden(hidden);
            remove_marker(app);
            return Err(fail(format!("启动图标恢复看护进程失败：{error}")));
        }
    };
    {
        let mut state = lock_icons();
        state.active = true;
        state.hidden = Some(hidden);
        state.watchdog = Some(watchdog);
        state.last_error = None;
    }
    ensure_explorer_listener(app);
    Ok(())
}

/// 关闭接管：恢复原始可见性 / 启用状态，停止看护子进程并清理标记。幂等。
pub fn release(app: &AppHandle) {
    let (had_active, hidden, mut watchdog) = {
        let mut state = lock_icons();
        let had_active = state.active;
        let hidden = state.hidden.take();
        let watchdog = state.watchdog.take();
        state.active = false;
        state.last_error = None;
        (had_active, hidden, watchdog)
    };
    if let Some(hidden) = hidden {
        let handles_valid = is_window(hidden.def_view)
            && (hidden.list_view == 0 || is_window(hidden.list_view));
        restore_hidden(hidden);
        if had_active && !handles_valid {
            // Explorer 已重启而旧句柄失效：按当前视图兜底恢复。
            restore_current_best_effort();
        }
    } else if had_active {
        restore_current_best_effort();
    }
    if let Some(child) = watchdog.as_mut() {
        let _ = child.kill();
        let _ = child.wait();
    }
    remove_marker(app);
}

/// 看护子进程：`task-dock --desktop-layer-icons-watchdog <parent_pid>`。
/// 父进程退出（正常、崩溃或强杀）后恢复原生桌面图标并退出。
pub fn run_watchdog(parent_pid: u32) -> i32 {
    #[cfg(windows)]
    {
        use windows_sys::Win32::Foundation::CloseHandle;
        use windows_sys::Win32::System::Threading::{OpenProcess, WaitForSingleObject};
        const SYNCHRONIZE: u32 = 0x0010_0000;
        const INFINITE: u32 = 0xFFFF_FFFF;
        unsafe {
            let handle = OpenProcess(SYNCHRONIZE, 0, parent_pid);
            if handle.is_null() {
                restore_current_best_effort();
                return 0;
            }
            WaitForSingleObject(handle, INFINITE);
            CloseHandle(handle);
        }
        restore_current_best_effort();
    }
    #[cfg(not(windows))]
    {
        let _ = parent_pid;
    }
    0
}

fn spawn_watchdog() -> Result<Child, String> {
    let exe = std::env::current_exe().map_err(|error| format!("无法获取当前程序路径：{error}"))?;
    let mut command = Command::new(exe);
    command
        .arg("--desktop-layer-icons-watchdog")
        .arg(std::process::id().to_string())
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null());
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        const CREATE_NO_WINDOW: u32 = 0x0800_0000;
        command.creation_flags(CREATE_NO_WINDOW);
    }
    command
        .spawn()
        .map_err(|error| format!("启动看护进程失败：{error}"))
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
    {
        let state = lock_icons();
        if let Some(hidden) = state.hidden {
            // Explorer 尚未重建（句柄仍有效）：保持当前已隐藏状态与原始可见性记录。
            if is_window(hidden.def_view) && is_window(hidden.list_view) {
                return Ok(());
            }
        }
    }
    let view = find_icon_view().ok_or_else(|| "Explorer 重启后尚未找到桌面图标视图".to_string())?;
    let hidden = hide_view(view)?;
    let mut state = lock_icons();
    if !state.active {
        drop(state);
        restore_hidden(hidden);
        return Ok(());
    }
    state.hidden = Some(hidden);
    state.last_error = None;
    Ok(())
}

#[cfg(windows)]
mod imp {
    use std::ptr::{null, null_mut};

    use windows_sys::Win32::Foundation::{HWND, LPARAM, POINT, RECT};
    use windows_sys::Win32::UI::Input::KeyboardAndMouse::{EnableWindow, IsWindowEnabled};
    use windows_sys::Win32::UI::WindowsAndMessaging::{
        ChildWindowFromPointEx, EnumWindows, FindWindowExW, GetClassNameW, GetWindowRect,
        IsWindowVisible, ShowWindow, CWP_SKIPDISABLED, CWP_SKIPINVISIBLE, CWP_SKIPTRANSPARENT,
        SW_HIDE, SW_SHOW,
    };

    use super::{HiddenIcons, IconView};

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

    /// 隐藏图标列表并禁用图标视图，再用带跳过标志的命中测试确认点击不会被原生视图拦截。
    pub fn hide_view(view: IconView) -> Result<HiddenIcons, String> {
        let def = as_hwnd(view.def_view);
        let list = as_hwnd(view.list_view);
        let worker = as_hwnd(view.worker);
        unsafe {
            let def_was_enabled = IsWindowEnabled(def) != 0;
            let list_was_visible = IsWindowVisible(list) != 0;
            if list_was_visible {
                ShowWindow(list, SW_HIDE);
            }
            if def_was_enabled {
                EnableWindow(def, 0);
            }
            let still_visible = IsWindowVisible(list) != 0;
            let still_enabled = IsWindowEnabled(def) != 0;
            if still_visible || still_enabled {
                let hidden = HiddenIcons {
                    def_view: view.def_view,
                    list_view: view.list_view,
                    def_was_enabled,
                    list_was_visible,
                };
                restore_hidden(hidden);
                return Err("接管桌面图标失败：原生图标视图仍在拦截输入".into());
            }
            let mut rect = RECT {
                left: 0,
                top: 0,
                right: 0,
                bottom: 0,
            };
            if GetWindowRect(worker, &mut rect) != 0 {
                let point = POINT {
                    x: rect.left + (rect.right - rect.left).max(1) / 2,
                    y: rect.top + (rect.bottom - rect.top).max(1) / 2,
                };
                let flags = CWP_SKIPINVISIBLE | CWP_SKIPDISABLED | CWP_SKIPTRANSPARENT;
                let hit = ChildWindowFromPointEx(worker, point, flags);
                if hit == def || hit == list {
                    let hidden = HiddenIcons {
                        def_view: view.def_view,
                        list_view: view.list_view,
                        def_was_enabled,
                        list_was_visible,
                    };
                    restore_hidden(hidden);
                    return Err("接管桌面图标失败：桌面空白处命中仍落在原生图标视图".into());
                }
            }
            Ok(HiddenIcons {
                def_view: view.def_view,
                list_view: view.list_view,
                def_was_enabled,
                list_was_visible,
            })
        }
    }

    pub fn restore_hidden(hidden: HiddenIcons) {
        unsafe {
            if hidden.def_view != 0 && is_window(hidden.def_view) && hidden.def_was_enabled {
                EnableWindow(as_hwnd(hidden.def_view), 1);
            }
            if hidden.list_view != 0 && is_window(hidden.list_view) && hidden.list_was_visible {
                ShowWindow(as_hwnd(hidden.list_view), SW_SHOW);
            }
        }
    }

    /// 恢复当前桌面图标视图（处理旧句柄已失效或看护进程没有记录句柄的场景）。
    pub fn restore_current() {
        if let Some(view) = find_icon_view() {
            unsafe {
                EnableWindow(as_hwnd(view.def_view), 1);
                ShowWindow(as_hwnd(view.list_view), SW_SHOW);
            }
        }
    }
}

#[cfg(windows)]
use imp::{find_icon_view, hide_view, is_window, restore_current, restore_hidden};

#[cfg(not(windows))]
fn find_icon_view() -> Option<IconView> {
    None
}

#[cfg(not(windows))]
fn hide_view(_view: IconView) -> Result<HiddenIcons, String> {
    Err("接管桌面图标仅支持 Windows".into())
}

#[cfg(not(windows))]
fn is_window(_handle: isize) -> bool {
    false
}

#[cfg(not(windows))]
fn restore_hidden(_hidden: HiddenIcons) {}

#[cfg(not(windows))]
fn restore_current() {}

fn restore_current_best_effort() {
    for attempt in 0..3 {
        restore_current();
        if attempt < 2 {
            std::thread::sleep(Duration::from_millis(200));
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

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
                hidden.list_view as HWND,
            ) != 0
        };
        assert!(!still_visible, "ListView 仍在显示");
        restore_hidden(hidden);
        let restored = unsafe {
            windows_sys::Win32::UI::WindowsAndMessaging::IsWindowVisible(
                hidden.list_view as HWND,
            ) != 0
        };
        assert!(restored, "ListView 未恢复显示");
        eprintln!("PASS: 真实桌面隐藏/恢复往返成功，view={view:?}");
    }
}