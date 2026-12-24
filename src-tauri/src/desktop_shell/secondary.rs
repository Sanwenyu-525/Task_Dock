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

#[derive(Debug, Clone, PartialEq)]
pub struct SecondarySetup {
    pub monitor: SecondaryMonitor,
    /// 被空区域隐去的原生副屏任务栏 HWND（若未能匹配到窗口则为 None）。
    pub native_hwnd: Option<isize>,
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

/// 枚举副屏并隐去原生副屏任务栏（空窗口区域，保留工作区预留）。失败时仍返回可显示的副屏计划。
pub fn prepare(app: &AppHandle) -> Vec<SecondarySetup> {
    let monitors = detect_secondary_monitors(app);
    if monitors.is_empty() {
        return Vec::new();
    }
    let taskbars = imp::enumerate_secondary_taskbars();
    let mut setups = Vec::new();
    for monitor in monitors {
        let native_hwnd = taskbars
            .iter()
            .find(|(_, rect)| belongs_to_monitor(*rect, monitor_rect(&monitor)))
            .map(|(hwnd, _)| *hwnd);
        if let Some(hwnd) = native_hwnd {
            imp::hide_taskbar(hwnd);
        }
        setups.push(SecondarySetup {
            monitor,
            native_hwnd,
        });
    }
    setups
}

/// 恢复原生副屏任务栏（清空隐去时设置的窗口区域）。
pub fn restore_native(setups: &[SecondarySetup]) {
    for setup in setups {
        if let Some(hwnd) = setup.native_hwnd {
            imp::restore_taskbar(hwnd);
        }
    }
}

/// 临时预览原生任务栏时重新隐去副屏任务栏（不重新枚举，沿用启用时的句柄）。
pub fn hide_native(setups: &[SecondarySetup]) {
    for setup in setups {
        if let Some(hwnd) = setup.native_hwnd {
            imp::hide_taskbar(hwnd);
        }
    }
}

/// 崩溃/看护恢复：清空当前所有 `Shell_SecondaryTrayWnd` 的窗口区域。
pub fn restore_all_native() {
    imp::restore_all_native();
}

/// 协调器用：枚举当前所有原生副屏任务栏窗口（句柄与屏幕矩形）。
pub(crate) fn secondary_taskbar_windows() -> Vec<(isize, RectPx)> {
    imp::enumerate_secondary_taskbars()
}

/// 协调器用：隐去单个原生副屏任务栏窗口（Explorer 重启后新句柄）。
pub(crate) fn hide_taskbar_hwnd(hwnd: isize) {
    imp::hide_taskbar(hwnd);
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
    use windows::core::BOOL;
    use windows::Win32::Foundation::{HWND, LPARAM, RECT};
    use windows::Win32::Graphics::Gdi::{
        CreateRectRgn, GetMonitorInfoW, MonitorFromRect, SetWindowRgn, MONITORINFO,
        MONITOR_DEFAULTTONEAREST,
    };
    use windows::Win32::UI::WindowsAndMessaging::{
        EnumWindows, GetClassNameW, GetWindowRect,
    };

    const SECONDARY_TASKBAR_CLASS: &str = "Shell_SecondaryTrayWnd";

    fn raw_hwnd(isize_value: isize) -> HWND {
        HWND(isize_value as *mut core::ffi::c_void)
    }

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

    pub(super) fn enumerate_secondary_taskbars() -> Vec<(isize, RectPx)> {
        struct State {
            out: Vec<(isize, RectPx)>,
        }
        unsafe extern "system" fn callback(hwnd: HWND, lparam: LPARAM) -> BOOL {
            let state = &mut *(lparam.0 as *mut State);
            let mut buffer = [0u16; 64];
            let len = unsafe { GetClassNameW(hwnd, &mut buffer) };
            if len <= 0 {
                return BOOL(1);
            }
            let class = String::from_utf16_lossy(&buffer[..len as usize]);
            if class != SECONDARY_TASKBAR_CLASS {
                return BOOL(1);
            }
            let mut rect: RECT = unsafe { std::mem::zeroed() };
            if unsafe { GetWindowRect(hwnd, &mut rect) }.is_ok() {
                state.out.push((
                    hwnd.0 as isize,
                    RectPx {
                        left: rect.left,
                        top: rect.top,
                        right: rect.right,
                        bottom: rect.bottom,
                    },
                ));
            }
            BOOL(1)
        }
        let mut state = State { out: Vec::new() };
        let _ = unsafe {
            EnumWindows(
                Some(callback),
                LPARAM(&mut state as *mut State as isize),
            )
        };
        state.out
    }

    pub(super) fn hide_taskbar(hwnd: isize) {
        let region = unsafe { CreateRectRgn(0, 0, 0, 0) };
        let _ = unsafe { SetWindowRgn(raw_hwnd(hwnd), Some(region), true) };
    }

    pub(super) fn restore_taskbar(hwnd: isize) {
        let _ = unsafe { SetWindowRgn(raw_hwnd(hwnd), None, true) };
    }

    pub(super) fn restore_all_native() {
        for (hwnd, _) in enumerate_secondary_taskbars() {
            restore_taskbar(hwnd);
        }
    }
}

#[cfg(not(windows))]
mod imp {
    use super::*;

    pub(super) fn work_area_for_rect(rect: RectPx, _scale: f64) -> RectPx {
        rect
    }

    pub(super) fn enumerate_secondary_taskbars() -> Vec<(isize, RectPx)> {
        Vec::new()
    }

    pub(super) fn hide_taskbar(_hwnd: isize) {}

    pub(super) fn restore_taskbar(_hwnd: isize) {}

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
        // 超过屏幕顶边时夹紧到该屏顶边。
        let clamped = stage_rect(&monitor, 5000.0);
        assert_eq!(clamped.top, monitor.rect.top);
        assert_eq!(clamped.bottom, 1080);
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
}