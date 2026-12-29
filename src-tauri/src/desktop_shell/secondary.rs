//! 多显示器副任务栏：为每块副屏生成一个贴底的整宽任务栏窗口。
//!
//! 设计：Windows 会在每块副屏底边保留原生任务栏占用的工作区条带
//! （`MONITORINFO.rcWork.bottom` 与 `rcMonitor.bottom` 的差值）。这里不修改
//! 副屏工作区（`SPI_SETWORKAREA` 只作用于主屏），而是：
//! 1. 用空窗口区域隐去 `Shell_SecondaryTrayWnd`（保留 Explorer 已登记的工作区条带）；
//! 2. 在该条带内创建一个整宽的 Task Dock 副屏任务栏窗口（高度严格等于条带高度）；
//! 3. 停用/预览/崩溃恢复时清空区域，恢复原生副屏任务栏。
//!
//! 若副屏工作区底部没有预留条带（未显示任务栏 / 自动隐藏 / 竖直任务栏），
//! 该副屏不生成副屏任务栏，避免遮挡正常窗口。

use tauri::AppHandle;

use super::geometry::{self, RectPx};

pub const LABEL_PREFIX: &str = "desktop-shell-secondary-";

#[derive(Debug, Clone, PartialEq)]
pub struct SecondaryMonitor {
    /// 从 1 开始的副屏序号（按 left、top 排序后稳定编号）。
    pub index: usize,
    pub rect: RectPx,
    /// 有效工作区：底部保留条带按 `rcWork.bottom` 计算。
    pub work: RectPx,
    pub scale: f64,
    pub bar_height: i32,
}

/// Internal native identity, captured from the current shell and rechecked at
/// every region mutation. Raw HWND equality alone is never an authority.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) struct SecondaryNativeWindow {
    pub hwnd: isize,
    pub pid: u32,
    pub thread: u32,
    pub process_created: u64,
    pub rect: RectPx,
}

impl SecondaryNativeWindow {
    pub(crate) fn same_identity(&self, other: &Self) -> bool {
        self.hwnd != 0 && self.pid != 0 && self.thread != 0 && self.process_created != 0
            && self.hwnd == other.hwnd && self.pid == other.pid && self.thread == other.thread
            && self.process_created == other.process_created
    }
}

#[derive(Debug, Clone, PartialEq)]
pub struct SecondarySetup {
    pub monitor: SecondaryMonitor,
    /// A positively confirmed hide, not a stale or merely enumerated HWND.
    pub(crate) native_window: Option<SecondaryNativeWindow>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum RegionMutationError { Unverified, WrongMonitor, Rejected, ChangedDuringMutation }

/// Production mutation gate, injectable for deterministic stale-handle tests.
/// Restore is bound to the exact previously changed window identity, even if
/// that very window moved monitor during a display topology change.
fn mutate_region_checked(
    expected: SecondaryNativeWindow,
    monitor: Option<RectPx>,
    mut observe: impl FnMut(isize) -> Option<SecondaryNativeWindow>,
    mutate: impl FnOnce(isize) -> bool,
) -> Result<(), RegionMutationError> {
    let current = observe(expected.hwnd).filter(|live| expected.same_identity(live))
        .ok_or(RegionMutationError::Unverified)?;
    if monitor.is_some_and(|target| !belongs_to_monitor(current.rect, target)) {
        return Err(RegionMutationError::WrongMonitor);
    }
    if !mutate(current.hwnd) { return Err(RegionMutationError::Rejected); }
    let after = observe(current.hwnd).filter(|live| expected.same_identity(live))
        .ok_or(RegionMutationError::ChangedDuringMutation)?;
    if monitor.is_some_and(|target| !belongs_to_monitor(after.rect, target)) {
        return Err(RegionMutationError::ChangedDuringMutation);
    }
    Ok(())
}

pub fn label(index: usize) -> String {
    format!("{LABEL_PREFIX}{index}")
}

pub fn index_from_label(label: &str) -> Option<usize> {
    label
        .strip_prefix(LABEL_PREFIX)?
        .parse::<usize>()
        .ok()
        .filter(|index| *index >= 1)
}

pub fn is_label(label: &str) -> bool {
    index_from_label(label).is_some()
}

/// 副屏任务栏窗口矩形：覆盖该显示器底部与工作区之间的完整条带（全宽）。
pub fn bar_rect(monitor: &SecondaryMonitor) -> RectPx {
    let bottom = monitor.rect.bottom.max(monitor.rect.top + 1);
    let top = monitor.work.bottom.clamp(monitor.rect.top, bottom - 1);
    RectPx {
        left: monitor.rect.left,
        top,
        right: monitor.rect.right,
        bottom,
    }
}

/// 副屏任务栏悬停提示舞台矩形：在底部条带上方向外临时扩出 `extra_css`（CSS px），
/// 底边保持贴住副屏底缘、不越过该屏顶边；`extra_css <= 0` 时就是原生条带矩形。
pub fn stage_rect(monitor: &SecondaryMonitor, extra_css: f64) -> RectPx {
    let base = bar_rect(monitor);
    let extra_dip = if extra_css.is_finite() {
        extra_css.clamp(0.0, 160.0)
    } else {
        0.0
    };
    let extra_px = if extra_dip > 0.0 {
        geometry::scale_px(extra_dip, monitor.scale.max(0.25))
    } else {
        0
    };
    let top = base.top.saturating_sub(extra_px).max(monitor.rect.top);
    RectPx { top, ..base }
}

/// 纯函数：从原始显示器列表筛选副屏并按位置稳定编号。
/// `raw` 元素为 `(rcMonitor, rcWork, scale)`；与主屏矩形相同或底部没有预留条带时忽略。
pub fn select_secondary_monitors(
    primary: RectPx,
    raw: Vec<(RectPx, RectPx, f64)>,
) -> Vec<SecondaryMonitor> {
    let mut out: Vec<SecondaryMonitor> = raw
        .into_iter()
        .filter_map(|(rect, work, scale)| {
            if rect.width() <= 0 || rect.height() <= 0 || rect == primary {
                return None;
            }
            let bottom = work.bottom.clamp(rect.top, rect.bottom);
            let bar_height = rect.bottom - bottom;
            if bar_height <= 0 {
                return None;
            }
            Some(SecondaryMonitor {
                index: 0,
                rect,
                work: RectPx {
                    left: rect.left,
                    top: rect.top,
                    right: rect.right,
                    bottom,
                },
                scale: if scale.is_finite() && scale > 0.0 {
                    scale
                } else {
                    1.0
                },
                bar_height,
            })
        })
        .collect();
    out.sort_by_key(|monitor| (monitor.rect.left, monitor.rect.top));
    for (offset, monitor) in out.iter_mut().enumerate() {
        monitor.index = offset + 1;
    }
    out
}

/// 纯函数：窗口矩形中心点是否落在指定显示器内（用于把副屏任务栏窗口归属到对应显示器）。
pub fn belongs_to_monitor(window: RectPx, monitor: RectPx) -> bool {
    let cx = window.left + window.width() / 2;
    let cy = window.top + window.height() / 2;
    cx >= monitor.left && cx < monitor.right && cy >= monitor.top && cy < monitor.bottom
}

fn rect_from_monitor(monitor: &tauri::Monitor) -> RectPx {
    let position = monitor.position();
    let size = monitor.size();
    RectPx {
        left: position.x,
        top: position.y,
        right: position.x + size.width as i32,
        bottom: position.y + size.height as i32,
    }
}

/// 检测当前副屏（排除主屏；只保留底部有预留条带的显示器）。
pub fn detect_secondary_monitors(app: &AppHandle) -> Vec<SecondaryMonitor> {
    let Ok(Some(primary)) = app.primary_monitor() else {
        return Vec::new();
    };
    let primary_rect = rect_from_monitor(&primary);
    let Ok(monitors) = app.available_monitors() else {
        return Vec::new();
    };
    let mut raw = Vec::new();
    for monitor in monitors {
        let rect = rect_from_monitor(&monitor);
        if rect == primary_rect {
            continue;
        }
        let scale = monitor.scale_factor();
        let work = imp::work_area_for_rect(rect, scale);
        raw.push((rect, work, scale));
    }
    select_secondary_monitors(primary_rect, raw)
}

fn monitor_rect(monitor: &SecondaryMonitor) -> RectPx {
    monitor.rect
}

/// Create a custom secondary only after the actual native region mutation
/// succeeds. Unknown/no-match must preserve the Windows taskbar.
pub fn prepare(app: &AppHandle) -> Vec<SecondarySetup> {
    let monitors = detect_secondary_monitors(app);
    if monitors.is_empty() { return Vec::new(); }
    let taskbars = match imp::enumerate_secondary_taskbars() {
        Ok(value) => value,
        Err(error) => { tracing::warn!("无法核验副屏原生任务栏: {error}"); return Vec::new(); }
    };
    let mut setups = Vec::new();
    for monitor in monitors {
        let Some(window) = taskbars.iter().find(|window| belongs_to_monitor(window.rect, monitor_rect(&monitor))).copied() else { continue; };
        if let Err(error) = imp::hide_taskbar(window, monitor.rect) {
            tracing::warn!("副屏任务栏接管未确认，保留原生任务栏: {error:?}");
            continue;
        }
        setups.push(SecondarySetup { monitor, native_window: Some(window) });
    }
    setups
}

pub fn restore_native(setups: &[SecondarySetup]) {
    for setup in setups {
        if let Some(window) = setup.native_window {
            restore_taskbar_window(window);
        }
    }
}

/// Legacy crash/watchdog path: verify every currently observed shell taskbar
/// before clearing a region. The old protocol still lacks original regions
/// and ownership evidence, so this is not a durable recovery contract.
pub fn restore_all_native() { imp::restore_all_native(); }

pub(crate) fn secondary_taskbar_windows() -> Result<Vec<SecondaryNativeWindow>, String> {
    imp::enumerate_secondary_taskbars()
}

pub(crate) fn hide_taskbar_window(window: SecondaryNativeWindow, monitor: RectPx) -> bool {
    match imp::hide_taskbar(window, monitor) {
        Ok(()) => true,
        Err(error) => { tracing::warn!("副屏任务栏接管未确认: {error:?}"); false }
    }
}

pub(crate) fn restore_taskbar_window(window: SecondaryNativeWindow) {
    if let Err(error) = imp::restore_taskbar(window) {
        tracing::warn!("副屏任务栏恢复未确认: {error:?}");
    }
}

/// 按 label 解析目标显示器矩形与缩放（主屏 label 返回 None，由调用方回退主屏）。
pub fn monitor_for_index(app: &AppHandle, index: usize) -> Option<(RectPx, f64)> {
    detect_secondary_monitors(app)
        .into_iter()
        .find(|monitor| monitor.index == index)
        .map(|monitor| (monitor.rect, monitor.scale))
}

/// 无可用副屏时保持主屏原行为：不创建额外窗口，也不触碰原生副屏任务栏。
pub fn is_active(setups: &[SecondarySetup]) -> bool {
    !setups.is_empty()
}

/// 兼容纯布局测试：返回副屏底部条带高度是否与 `scale` 合理（最少 24 DIP）。
pub fn bar_height_ok(monitor: &SecondaryMonitor) -> bool {
    monitor.bar_height >= geometry::scale_px(24.0, monitor.scale)
}

#[cfg(windows)]
mod imp {
    use super::*;
    use windows::Win32::Foundation::RECT;
    use windows::Win32::Graphics::Gdi::{
        GetMonitorInfoW, MonitorFromRect, MONITORINFO, MONITOR_DEFAULTTONEAREST,
    };
    use windows_sys::Win32::Foundation::{CloseHandle, FILETIME, HWND as RawHwnd, LPARAM as RawLparam, RECT as RawRect};
    use windows_sys::Win32::Graphics::Gdi::{CreateRectRgn, DeleteObject, SetWindowRgn};
    use windows_sys::Win32::System::Threading::{GetProcessTimes, OpenProcess, PROCESS_QUERY_LIMITED_INFORMATION};
    use windows_sys::Win32::UI::WindowsAndMessaging::{EnumWindows, GetClassNameW, GetShellWindow, GetWindowRect, GetWindowThreadProcessId};

    const SECONDARY_TASKBAR_CLASS: &str = "Shell_SecondaryTrayWnd";

    fn raw_hwnd(value: isize) -> RawHwnd { value as RawHwnd }

    pub(super) fn work_area_for_rect(rect: RectPx, scale: f64) -> RectPx {
        let raw = RECT {
            left: rect.left,
            top: rect.top,
            right: rect.right,
            bottom: rect.bottom,
        };
        let monitor = unsafe { MonitorFromRect(&raw, MONITOR_DEFAULTTONEAREST) };
        let mut info: MONITORINFO = unsafe { std::mem::zeroed() };
        info.cbSize = std::mem::size_of::<MONITORINFO>() as u32;
        let ok = unsafe { GetMonitorInfoW(monitor, &mut info).as_bool() };
        if ok {
            let work_bottom = info.rcWork.bottom.clamp(rect.top, rect.bottom);
            // 只有存在底部预留条带（原生副屏任务栏）时才需要替换；否则原样返回工作区。
            if work_bottom < rect.bottom && work_bottom > rect.top {
                return RectPx {
                    left: rect.left,
                    top: rect.top.max(info.rcWork.top),
                    right: rect.right,
                    bottom: work_bottom,
                };
            }
            return rect;
        }
        // 查询失败时按 Windows 默认 48 DIP 副任务栏高度估算，避免完全丢失副屏任务栏。
        let fallback = geometry::scale_px(48.0, scale).clamp(1, rect.height().max(1));
        RectPx {
            left: rect.left,
            top: rect.top,
            right: rect.right,
            bottom: rect.bottom - fallback,
        }
    }

    fn window_owner(hwnd: RawHwnd) -> Option<(u32, u32)> {
        let mut pid = 0;
        if hwnd.is_null() { return None; }
        let thread = unsafe { GetWindowThreadProcessId(hwnd, &mut pid) };
        (pid != 0 && thread != 0).then_some((pid, thread))
    }

    fn explorer_owner() -> Option<(u32, u64)> {
        let (pid, _) = window_owner(unsafe { GetShellWindow() })?;
        unsafe {
            let process = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, 0, pid);
            if process.is_null() { return None; }
            let mut created: FILETIME = std::mem::zeroed();
            let mut exited: FILETIME = std::mem::zeroed();
            let mut kernel: FILETIME = std::mem::zeroed();
            let mut user: FILETIME = std::mem::zeroed();
            let ok = GetProcessTimes(process, &mut created, &mut exited, &mut kernel, &mut user) != 0;
            CloseHandle(process);
            let birth = (u64::from(created.dwHighDateTime) << 32) | u64::from(created.dwLowDateTime);
            if !ok || birth == 0 || window_owner(GetShellWindow()).map(|v| v.0) != Some(pid) { return None; }
            Some((pid, birth))
        }
    }

    fn is_secondary_class(hwnd: RawHwnd) -> bool {
        let mut name = [0u16; 64];
        let len = unsafe { GetClassNameW(hwnd, name.as_mut_ptr(), name.len() as i32) };
        len > 0 && String::from_utf16_lossy(&name[..len as usize]) == SECONDARY_TASKBAR_CLASS
    }

    fn observe_secondary(value: isize) -> Option<SecondaryNativeWindow> {
        let hwnd = raw_hwnd(value);
        if !is_secondary_class(hwnd) { return None; }
        let (pid, thread) = window_owner(hwnd)?;
        let (shell_pid, process_created) = explorer_owner()?;
        if pid != shell_pid || !is_secondary_class(hwnd) { return None; }
        let mut rect: RawRect = unsafe { std::mem::zeroed() };
        if unsafe { GetWindowRect(hwnd, &mut rect) } == 0 { return None; }
        if rect.right <= rect.left || rect.bottom <= rect.top ||
            window_owner(hwnd) != Some((pid, thread)) || !is_secondary_class(hwnd)
            || explorer_owner() != Some((pid, process_created)) { return None; }
        Some(SecondaryNativeWindow { hwnd: value, pid, thread, process_created,
            rect: RectPx { left: rect.left, top: rect.top, right: rect.right, bottom: rect.bottom } })
    }

    pub(super) fn enumerate_secondary_taskbars() -> Result<Vec<SecondaryNativeWindow>, String> {
        let owner = explorer_owner().ok_or_else(|| "当前 Explorer 身份无法核验".to_string())?;
        struct Enumeration { owner: (u32, u64), out: Vec<SecondaryNativeWindow>, incomplete: bool }
        unsafe extern "system" fn callback(hwnd: RawHwnd, data: RawLparam) -> i32 {
            if !is_secondary_class(hwnd) { return 1; }
            let state = &mut *(data as *mut Enumeration);
            match window_owner(hwnd) {
                Some((pid, _)) if pid != state.owner.0 => return 1, // never trust a lookalike in a different process
                Some(_) => {}
                None => { state.incomplete = true; return 1; }
            }
            match observe_secondary(hwnd as isize) {
                Some(window) if (window.pid, window.process_created) == state.owner => state.out.push(window),
                _ => state.incomplete = true,
            }
            1
        }
        let mut state = Enumeration { owner, out: Vec::new(), incomplete: false };
        if unsafe { EnumWindows(Some(callback), (&mut state as *mut Enumeration) as isize) } == 0
            || state.incomplete || explorer_owner() != Some(owner) {
            return Err("副屏任务栏枚举不完整或 Explorer 已变化".into());
        }
        Ok(state.out)
    }

    pub(super) fn hide_taskbar(window: SecondaryNativeWindow, monitor: RectPx) -> Result<(), RegionMutationError> {
        let result = mutate_region_checked(window, Some(monitor), observe_secondary, |hwnd| unsafe {
            let region = CreateRectRgn(0, 0, 0, 0);
            if region.is_null() { return false; }
            // Recheck after allocation, immediately before issuing the mutation.
            let still_target = observe_secondary(hwnd).is_some_and(|live|
                window.same_identity(&live) && belongs_to_monitor(live.rect, monitor));
            // Successful SetWindowRgn transfers region ownership to Windows;
            // on failure the caller still owns it and must DeleteObject.
            if !still_target || SetWindowRgn(raw_hwnd(hwnd), region, 1) == 0 {
                DeleteObject(region);
                false
            } else { true }
        });
        if result == Err(RegionMutationError::ChangedDuringMutation) {
            // If the exact shell window moved monitor while we applied the
            // region, release our just-applied mutation. A replaced identity
            // must never be touched by this rollback.
            if observe_secondary(window.hwnd).is_some_and(|live| window.same_identity(&live)) {
                if let Err(error) = restore_taskbar(window) {
                    tracing::warn!("副屏任务栏接管后回滚未确认: {error:?}");
                }
            }
        }
        result
    }

    pub(super) fn restore_taskbar(window: SecondaryNativeWindow) -> Result<(), RegionMutationError> {
        mutate_region_checked(window, None, observe_secondary, |hwnd| unsafe {
            SetWindowRgn(raw_hwnd(hwnd), std::ptr::null_mut(), 1) != 0
        })
    }

    pub(super) fn restore_all_native() {
        match enumerate_secondary_taskbars() {
            Ok(windows) => for window in windows { super::restore_taskbar_window(window); },
            Err(error) => tracing::warn!("副屏任务栏恢复未确认: {error}"),
        }
    }
}

#[cfg(not(windows))]
mod imp {
    use super::*;

    pub(super) fn work_area_for_rect(rect: RectPx, _scale: f64) -> RectPx {
        rect
    }

    pub(super) fn enumerate_secondary_taskbars() -> Result<Vec<SecondaryNativeWindow>, String> { Ok(Vec::new()) }

    pub(super) fn hide_taskbar(_window: SecondaryNativeWindow, _monitor: RectPx) -> Result<(), RegionMutationError> { Err(RegionMutationError::Unverified) }

    pub(super) fn restore_taskbar(_window: SecondaryNativeWindow) -> Result<(), RegionMutationError> { Err(RegionMutationError::Unverified) }

    pub(super) fn restore_all_native() {}
}

#[cfg(test)]
mod tests {
    use super::*;

    fn rect(left: i32, top: i32, right: i32, bottom: i32) -> RectPx {
        RectPx {
            left,
            top,
            right,
            bottom,
        }
    }

    #[test]
    fn labels_round_trip_and_reject_invalid() {
        assert_eq!(label(1), "desktop-shell-secondary-1");
        assert!(is_label("desktop-shell-secondary-2"));
        assert_eq!(index_from_label("desktop-shell-secondary-2"), Some(2));
        assert_eq!(index_from_label("desktop-shell-secondary-0"), None);
        assert_eq!(index_from_label("desktop-shell-secondary-x"), None);
        assert!(!is_label("desktop-shell-dock"));
    }

    #[test]
    fn selects_secondary_monitors_sorted_and_skips_primary_or_unreserved() {
        let primary = rect(0, 0, 2560, 1440);
        let monitors = select_secondary_monitors(
            primary,
            vec![
                // 主屏重复项：忽略
                (primary, rect(0, 0, 2560, 1380), 1.5),
                // 右侧副屏（1920×1080，底部预留 48px）
                (rect(2560, 0, 4480, 1080), rect(2560, 0, 4480, 1032), 1.0),
                // 左侧副屏（负坐标，预留 72px）
                (rect(-1920, 0, 0, 1080), rect(-1920, 0, 0, 1008), 1.5),
                // 无预留条带（自动隐藏/无任务栏）：忽略
                (rect(4480, 0, 6400, 1080), rect(4480, 0, 6400, 1080), 1.0),
            ],
        );
        assert_eq!(monitors.len(), 2);
        assert_eq!(monitors[0].index, 1);
        assert_eq!(monitors[0].rect, rect(-1920, 0, 0, 1080));
        assert_eq!(monitors[0].bar_height, 72);
        assert_eq!(monitors[1].index, 2);
        assert_eq!(monitors[1].rect, rect(2560, 0, 4480, 1080));
        assert_eq!(monitors[1].bar_height, 48);
        assert_eq!(monitors[0].scale, 1.5);
        assert_eq!(monitors[1].scale, 1.0);
    }

    #[test]
    fn bar_rect_covers_reserved_strip_full_width() {
        let monitor = SecondaryMonitor {
            index: 1,
            rect: rect(2560, 0, 4480, 1080),
            work: rect(2560, 0, 4480, 1032),
            scale: 1.0,
            bar_height: 48,
        };
        assert_eq!(bar_rect(&monitor), rect(2560, 1032, 4480, 1080));
        assert!(bar_height_ok(&monitor));
    }

    #[test]
    fn stage_rect_extends_upward_without_moving_bottom() {
        let monitor = SecondaryMonitor {
            index: 1,
            rect: rect(2560, 0, 4480, 1080),
            work: rect(2560, 0, 4480, 1008),
            scale: 1.5,
            bar_height: 72,
        };
        let base = bar_rect(&monitor);
        assert_eq!(stage_rect(&monitor, 0.0), base);
        assert_eq!(stage_rect(&monitor, -20.0), base);
        // 80 CSS px × 1.5 = 120 物理像素向上扩展，底边与左右不变。
        let expanded = stage_rect(&monitor, 80.0);
        assert_eq!(expanded, rect(2560, 1008 - 120, 4480, 1080));
        // 巨大请求仍受原生舞台安全上限 160 DIP 约束：在正常屏幕上不扩成整屏遮罩。
        let capped = stage_rect(&monitor, 5000.0);
        assert_eq!(capped, rect(2560, 1008 - 240, 4480, 1080));
        // 短屏幕即使在 160 DIP 内也可能超过屏顶：仍夹紧到屏顶，左右和底边保持不变。
        let short_monitor = SecondaryMonitor {
            rect: rect(2560, 900, 4480, 1080),
            work: rect(2560, 900, 4480, 1008),
            ..monitor
        };
        assert_eq!(stage_rect(&short_monitor, 5000.0), rect(2560, 900, 4480, 1080));
    }

    #[test]
    fn matches_taskbar_window_center_to_monitor() {
        let left = rect(-1920, 0, 0, 1080);
        let right = rect(2560, 0, 4480, 1080);
        let left_bar = rect(-1920, 1008, 0, 1080);
        let right_bar = rect(2560, 1032, 4480, 1080);
        assert!(belongs_to_monitor(left_bar, left));
        assert!(!belongs_to_monitor(left_bar, right));
        assert!(belongs_to_monitor(right_bar, right));
        assert!(!belongs_to_monitor(right_bar, left));
    }

    fn native(hwnd: isize, pid: u32, birth: u64, thread: u32, shape: RectPx) -> SecondaryNativeWindow {
        SecondaryNativeWindow { hwnd, pid, thread, process_created: birth, rect: shape }
    }

    #[test]
    fn reused_or_unknown_hwnd_never_reaches_region_mutation() {
        let bounds = rect(1920, 1000, 3840, 1080);
        let monitor = rect(1920, 0, 3840, 1080);
        let original = native(42, 10, 900, 11, bounds);
        for live in [None, Some(native(42, 99, 900, 11, bounds)),
            Some(native(42, 10, 901, 11, bounds)), Some(native(42, 10, 900, 12, bounds))] {
            let mut mutations = 0;
            let result = mutate_region_checked(original, Some(monitor), |_| live, |_| { mutations += 1; true });
            assert_eq!(result, Err(RegionMutationError::Unverified));
            assert_eq!(mutations, 0);
        }
    }

    #[test]
    fn same_identity_on_wrong_monitor_not_hidden_but_owned_restore_allowed() {
        let original = native(42, 10, 900, 11, rect(1920, 1000, 3840, 1080));
        let moved = native(42, 10, 900, 11, rect(-1920, 1000, 0, 1080));
        let mut writes = 0;
        assert_eq!(mutate_region_checked(original, Some(rect(1920, 0, 3840, 1080)), |_| Some(moved), |_| { writes += 1; true }),
            Err(RegionMutationError::WrongMonitor));
        assert_eq!(writes, 0);
        // The same actual shell window may move display while owned; restoring
        // our region to that exact identity is legitimate even at its new rect.
        assert_eq!(mutate_region_checked(original, None, |_| Some(moved), |_| { writes += 1; true }), Ok(()));
        assert_eq!(writes, 1);
    }

    #[test]
    fn rejected_region_mutation_never_reports_hidden() {
        let window = native(42, 10, 900, 11, rect(1920, 1000, 3840, 1080));
        let mut reads = 0;
        let result = mutate_region_checked(window, Some(rect(1920, 0, 3840, 1080)), |_| { reads += 1; Some(window) }, |_| false);
        assert_eq!(result, Err(RegionMutationError::Rejected));
        assert_eq!(reads, 1);
    }

    #[test]
    fn accepted_mutation_only_confirmed_if_exact_identity_survives_readback() {
        let window = native(42, 10, 900, 11, rect(1920, 1000, 3840, 1080));
        let other = native(42, 99, 1000, 88, window.rect);
        let mut reads = 0;
        let mut writes = 0;
        let result = mutate_region_checked(window, Some(rect(1920, 0, 3840, 1080)), |_| {
            reads += 1;
            Some(if reads == 1 { window } else { other })
        }, |_| { writes += 1; true });
        assert_eq!(result, Err(RegionMutationError::ChangedDuringMutation));
        assert_eq!((reads, writes), (2, 1));
        assert_eq!(mutate_region_checked(window, Some(rect(1920, 0, 3840, 1080)), |_| Some(window), |_| true), Ok(()));
    }

}