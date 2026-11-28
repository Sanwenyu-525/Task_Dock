//! 右键菜单几何：锚点定位、工作区高度收放、窗口尺寸写入与 DPI 重算。
//!
//! 全部纯函数（`place_menu` / `max_window_height` / `resolve_menu_height`）不依赖
//! 窗口状态，可单测；带 `AppHandle` 的入口统一按**锚点所在显示器**的工作区与缩放
//! 换算，100%~200% DPI、多显示器、负坐标走同一路径。

use std::sync::Mutex;

use tauri::{AppHandle, PhysicalPosition};

use super::{menu_window, ANCHOR_GAP, DEFAULT_SIZE, EDGE_MARGIN};

/// 菜单的定位目标（决定弹出方向与尺寸收敛所用的工作区）。
#[derive(Clone, Copy, Debug)]
pub(super) enum Target {
    /// 托盘/悬浮栏：以屏幕锚点为中心、优先向上展开。
    Anchor(f64, f64),
    /// 极简标签：按停靠边朝屏幕内部展开，不覆盖标签本身。
    Tab {
        tab: crate::tab_popups::ScreenRect,
        edge: u8,
    },
}

impl Target {
    /// 用于选择显示器与工作区的代表点（标签取中心）。
    fn point(self) -> (f64, f64) {
        match self {
            Target::Anchor(x, y) => (x, y),
            Target::Tab { tab, .. } => (
                tab.x as f64 + tab.w as f64 / 2.0,
                tab.y as f64 + tab.h as f64 / 2.0,
            ),
        }
    }
}

/// 最近一次显示的目标（屏幕物理坐标）。
static TARGET: Mutex<Target> = Mutex::new(Target::Anchor(0.0, 0.0));
/// 菜单内容的**自然高度**（逻辑像素，由前端按 scrollHeight 实测回传）。
/// 与「实际写入窗口的高度」分开：小屏被工作区裁剪时自然高度保持不变，
/// 回到大屏后可直接恢复，不会被裁剪值反向污染。
static MENU_NATURAL_HEIGHT: Mutex<f64> = Mutex::new(DEFAULT_SIZE.1);
/// 实际写入窗口的逻辑高度（= min(自然高度, 锚点所在显示器工作区可用高度)）。
static MENU_WINDOW_HEIGHT: Mutex<f64> = Mutex::new(DEFAULT_SIZE.1);
/// 内容自然高度的合理上界：只防异常 IPC 值，不当作窗口裁剪上限。
pub(super) const MAX_NATURAL_HEIGHT: f64 = 2000.0;
/// 窗口最小可用高度；工作区比它还小时以工作区为准，绝不为凑最小值而溢出。
pub(super) const MIN_WINDOW_HEIGHT: f64 = 80.0;

/// 工作区（物理像素，绝对屏幕坐标）。
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct WorkArea {
    pub x: i32,
    pub y: i32,
    pub w: i32,
    pub h: i32,
}

impl WorkArea {
    pub fn new(x: i32, y: i32, w: i32, h: i32) -> Self {
        Self { x, y, w, h }
    }
}

/// 计算菜单窗口的物理位置。
///
/// - 垂直：优先**上方**（菜单底边在锚点上方 ANCHOR_GAP）；上方放不下改下方；
///   下方也放不下则贴工作区底边（极端小工作区再贴顶边）。
/// - 水平：以锚点为中心；右侧越界收右边，左侧越界收左边。
/// - `menu_logical` 为逻辑像素，按 `scale` 换算为物理像素（DPI 适配）。
pub fn place_menu(
    anchor: (f64, f64),
    menu_logical: (f64, f64),
    scale: f64,
    wa: WorkArea,
) -> (i32, i32) {
    let scale = if scale.is_finite() && scale > 0.0 {
        scale
    } else {
        1.0
    };
    let mw = (menu_logical.0 * scale).round();
    let mh = (menu_logical.1 * scale).round();
    let wa_right = wa.x as f64 + wa.w as f64;
    let wa_bottom = wa.y as f64 + wa.h as f64;
    let min_x = wa.x as f64 + EDGE_MARGIN;
    let min_y = wa.y as f64 + EDGE_MARGIN;
    // 工作区比菜单还窄/矮时，clamp 区间退化为「贴起点边」而不是负坐标
    let max_x = (wa_right - EDGE_MARGIN - mw).max(min_x);
    let max_y = (wa_bottom - EDGE_MARGIN - mh).max(min_y);

    let top_above = anchor.1 - ANCHOR_GAP - mh;
    let top = if top_above >= min_y {
        top_above
    } else {
        let top_below = anchor.1 + ANCHOR_GAP;
        if top_below <= max_y {
            top_below
        } else {
            max_y
        }
    };

    let centered = anchor.0 - mw / 2.0;
    let left = if centered > max_x {
        max_x
    } else {
        centered.max(min_x)
    };

    (left.round() as i32, top.round() as i32)
}

/// 锚点所在工作区能容纳的最大窗口高度（逻辑像素）。
///
/// 物理可用高度 = 工作区高度 − 上下各 `EDGE_MARGIN`；再按该显示器缩放换算回逻辑像素。
/// 这样窗口无论在高 DPI 小屏还是普通屏打开，都不会超出**工作区**（不是物理分辨率）。
pub fn max_window_height(wa: WorkArea, scale: f64) -> f64 {
    let scale = if scale.is_finite() && scale > 0.0 {
        scale
    } else {
        1.0
    };
    let available_phys = (wa.h as f64 - 2.0 * EDGE_MARGIN).max(1.0);
    (available_phys / scale).max(1.0)
}

/// 菜单窗口实际应取的高度：内容自然高度优先（不足不拉伸），
/// 超出锚点所在工作区时收进工作区，超出的内容由菜单内部滚动承担。
pub fn resolve_menu_height(natural: f64, wa: WorkArea, scale: f64) -> f64 {
    let natural = if natural.is_finite() {
        natural.clamp(MIN_WINDOW_HEIGHT, MAX_NATURAL_HEIGHT)
    } else {
        DEFAULT_SIZE.1
    };
    natural.min(max_window_height(wa, scale))
}

/// 以当前自然高度 + 目标所在显示器工作区算出窗口尺寸；取不到显示器时只按自然高度。
pub(super) fn desired_size(app: &AppHandle) -> (f64, f64) {
    let natural = *MENU_NATURAL_HEIGHT
        .lock()
        .unwrap_or_else(|e| e.into_inner());
    let point = current_target().point();
    let height = match monitor_at(app, point) {
        Some((wa, scale)) => resolve_menu_height(natural, wa, scale),
        None => natural.clamp(MIN_WINDOW_HEIGHT, MAX_NATURAL_HEIGHT),
    };
    (DEFAULT_SIZE.0, height)
}

pub(super) fn current_target() -> Target {
    *TARGET.lock().unwrap_or_else(|e| e.into_inner())
}

/// 记录本次显示目标；重复请求（合并）不调用，保证锚点不会被噪声改写。
pub(super) fn set_target(target: Target) {
    *TARGET.lock().unwrap_or_else(|e| e.into_inner()) = target;
}

/// 前端回传的实测自然高度（只做合理性夹取，不再当作窗口裁剪上限）。
pub(super) fn note_natural_height(natural: f64) {
    let mut height = MENU_NATURAL_HEIGHT
        .lock()
        .unwrap_or_else(|e| e.into_inner());
    *height = natural.clamp(MIN_WINDOW_HEIGHT, MAX_NATURAL_HEIGHT);
}

/// <0.5 逻辑像素视为同一高度：吸收测量/DPI 舍入，避免 fit ↔ resize 回环。
fn height_needs_resize(cached: f64, target: f64) -> bool {
    (cached - target).abs() >= 0.5
}

/// 只在高度实际变化时改窗口尺寸（<0.5 逻辑像素视为相同）：避免 fit ↔ resize 回环。
/// 返回是否真的调用了 `set_size`。
pub(super) fn apply_window_height(win: &tauri::WebviewWindow, height: f64) -> bool {
    let mut cached = MENU_WINDOW_HEIGHT.lock().unwrap_or_else(|e| e.into_inner());
    if !height_needs_resize(*cached, height) {
        return false;
    }
    if win
        .set_size(tauri::LogicalSize::new(DEFAULT_SIZE.0, height))
        .is_err()
    {
        return false;
    }
    *cached = height;
    true
}

/// DPI / 显示器变化后重算**可见**菜单的高度与位置（自然高度不变，只按新工作区收放）。
/// 只由 `ScaleFactorChanged` 调用；`Resized` 不调用，避免 set_size 自触发回环。
pub(super) fn refit_visible(app: &AppHandle) {
    let Some(win) = menu_window(app) else { return };
    if !win.is_visible().unwrap_or(false) {
        return;
    }
    let target = current_target();
    let size = desired_size(app);
    apply_window_height(&win, size.1);
    if let Some(pos) = compute_position(app, target, size) {
        let _ = win.set_position(pos);
    }
}

/// 解析锚点所在显示器的工作区与缩放；取不到时退回主显示器。
fn monitor_at(app: &AppHandle, anchor: (f64, f64)) -> Option<(WorkArea, f64)> {
    let from_point = app.monitor_from_point(anchor.0, anchor.1).ok().flatten();
    let monitor = from_point.or_else(|| {
        app.available_monitors()
            .ok()
            .and_then(|mons| {
                mons.into_iter().find(|m| {
                    let (p, s) = (m.position(), m.size());
                    anchor.0 >= p.x as f64
                        && anchor.0 < (p.x + s.width as i32) as f64
                        && anchor.1 >= p.y as f64
                        && anchor.1 < (p.y + s.height as i32) as f64
                })
            })
            .or_else(|| app.primary_monitor().ok().flatten())
    })?;
    let rect = monitor.work_area();
    Some((
        WorkArea::new(
            rect.position.x,
            rect.position.y,
            rect.size.width as i32,
            rect.size.height as i32,
        ),
        monitor.scale_factor(),
    ))
}

pub(super) fn compute_position(
    app: &AppHandle,
    target: Target,
    size: (f64, f64),
) -> Option<PhysicalPosition<i32>> {
    let (wa, scale) = monitor_at(app, target.point())?;
    let (x, y) = match target {
        // 托盘/悬浮栏：锚点居中、优先向上（既有行为）
        Target::Anchor(ax, ay) => place_menu((ax, ay), size, scale, wa),
        // 极简标签：朝屏幕内部展开，永不覆盖贴边标签
        Target::Tab { tab, edge } => crate::tab_popups::place_beside(edge, tab, size, scale, wa),
    };
    Some(PhysicalPosition::new(x, y))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::context_menu::{ANCHOR_GAP, DEFAULT_SIZE, EDGE_MARGIN};

    /// 1080p 主屏工作区（任务栏占底部 48px）。
    fn wa_full_hd() -> WorkArea {
        WorkArea::new(0, 0, 1920, 1032)
    }

    #[test]
    fn places_above_anchor_horizontally_centered() {
        // 屏幕中部：菜单整体在锚点上方（底边 = 锚点 - gap）、水平居中
        let (x, y) = place_menu((960.0, 800.0), (252.0, 500.0), 1.0, wa_full_hd());
        assert_eq!(x, 960 - 126);
        assert_eq!(y, (800.0 - ANCHOR_GAP - 500.0) as i32);
        // 菜单完整落在工作区内
        assert!(y >= EDGE_MARGIN as i32);
        assert!(y + 500 <= 1032 - EDGE_MARGIN as i32);
    }

    #[test]
    fn flips_below_when_not_enough_space_above() {
        // 锚点靠近屏幕上缘：上方放不下 → 改到锚点下方
        let (_, y) = place_menu((960.0, 300.0), (252.0, 500.0), 1.0, wa_full_hd());
        assert_eq!(y, (300.0 + ANCHOR_GAP) as i32);
        // 下方放得下（菜单底边不越过工作区下缘）
        assert!(y + 500 <= 1032 - EDGE_MARGIN as i32);
    }

    #[test]
    fn clamps_to_work_area_when_nowhere_to_fit() {
        // 工作区比菜单矮：上下都放不下 → 收进工作区（贴顶边），不得出现负坐标
        let wa = WorkArea::new(0, 0, 800, 400);
        let (x, y) = place_menu((400.0, 200.0), (252.0, 500.0), 1.0, wa);
        assert_eq!(y, EDGE_MARGIN as i32);
        assert_eq!(x, 400 - 126);
    }

    #[test]
    fn clamps_horizontal_overflow_right() {
        // 锚点贴近右缘：居中会越出右缘 → 菜单右缘收进工作区
        let (x, _) = place_menu((1900.0, 500.0), (252.0, 500.0), 1.0, wa_full_hd());
        assert_eq!(x, 1920 - EDGE_MARGIN as i32 - 252);
    }

    #[test]
    fn clamps_horizontal_overflow_left() {
        // 锚点贴近左缘：居中会越出左缘 → 菜单左缘收进工作区
        let (x, _) = place_menu((60.0, 500.0), (252.0, 500.0), 1.0, wa_full_hd());
        assert_eq!(x, EDGE_MARGIN as i32);
    }

    #[test]
    fn converts_logical_size_by_monitor_scale() {
        // 150% 缩放：252×500 逻辑 → 378×750 物理
        let wa = WorkArea::new(0, 0, 2560, 1392);
        let (x, y) = place_menu((1280.0, 900.0), (252.0, 500.0), 1.5, wa);
        assert_eq!(x, 1280 - 189);
        assert_eq!(y, (900.0 - ANCHOR_GAP - 750.0) as i32);
    }

    #[test]
    fn honors_secondary_monitor_origin() {
        // 副屏（x 偏移 2560）：水平收进以**该屏**工作区为基准，而非主屏
        let wa = WorkArea::new(2560, 0, 1920, 1152);
        let (x, y) = place_menu((2560.0 + 960.0, 600.0), (252.0, 500.0), 1.0, wa);
        assert_eq!(x, 2560 + 960 - 126);
        assert_eq!(y, (600.0 - ANCHOR_GAP - 500.0) as i32);
    }

    #[test]
    fn invalid_scale_falls_back_to_one() {
        let (x, y) = place_menu((960.0, 800.0), (252.0, 500.0), 0.0, wa_full_hd());
        assert_eq!(x, 960 - 126);
        assert_eq!(y, (800.0 - ANCHOR_GAP - 500.0) as i32);
    }

    // ── 工作区高度约束（P2-02） ─────────────────────────────────

    fn wa_height(h: i32) -> WorkArea {
        WorkArea::new(0, 0, 1920, h)
    }

    #[test]
    fn natural_height_is_not_stretched_on_large_screens() {
        // 1920×1080（工作区 1032）：自然高度原样使用，不用工作区高度拉伸
        assert_eq!(resolve_menu_height(622.0, wa_height(1032), 1.0), 622.0);
        assert_eq!(resolve_menu_height(622.0, wa_height(1032), 1.25), 622.0);
    }

    #[test]
    fn clamps_on_1366x768_work_area_at_all_dpi() {
        // 1366×768：工作区 728 物理像素（100% 可容纳 716 逻辑 → 不裁剪）
        assert_eq!(resolve_menu_height(622.0, wa_height(728), 1.0), 622.0);
        // 125%：可用 (728-12)/1.25 = 572.8
        let at125 = resolve_menu_height(622.0, wa_height(728), 1.25);
        assert!((at125 - 572.8).abs() < 0.01, "125% actual={at125}");
        // 150%：477.33；200%：358
        let at150 = resolve_menu_height(622.0, wa_height(728), 1.5);
        assert!((at150 - (716.0 / 1.5)).abs() < 0.01, "150% actual={at150}");
        assert_eq!(resolve_menu_height(622.0, wa_height(728), 2.0), 358.0);
    }

    #[test]
    fn clamps_on_1280x720_work_area() {
        // 1280×720：工作区 680 → 100% 可容纳 668（622 不裁剪）
        assert_eq!(resolve_menu_height(622.0, wa_height(680), 1.0), 622.0);
        let at125 = resolve_menu_height(622.0, wa_height(680), 1.25);
        assert!((at125 - 534.4).abs() < 0.01, "125% actual={at125}");
        assert_eq!(resolve_menu_height(622.0, wa_height(680), 2.0), 334.0);
    }

    #[test]
    fn restores_natural_height_when_work_area_grows() {
        let small = resolve_menu_height(742.0, wa_height(728), 1.5);
        assert!(small < 742.0, "高 DPI 小屏必须收进工作区");
        let large = resolve_menu_height(742.0, wa_height(1032), 1.0);
        assert_eq!(large, 742.0, "回到大屏必须恢复自然高度，不被裁剪值污染");
    }

    #[test]
    fn tall_menu_at_bottom_corner_stays_inside_work_area() {
        let wa = wa_height(728);
        let h = resolve_menu_height(900.0, wa, 1.25);
        let (x, y) = place_menu((1900.0, 726.0), (DEFAULT_SIZE.0, h), 1.25, wa);
        let mw = (DEFAULT_SIZE.0 * 1.25).round() as i32;
        let mh = (h * 1.25).round() as i32;
        assert!(y >= EDGE_MARGIN as i32);
        assert!(y + mh <= 728 - EDGE_MARGIN as i32, "y={y} mh={mh}");
        assert!(x >= EDGE_MARGIN as i32);
        assert!(x + mw <= 1920 - EDGE_MARGIN as i32, "x={x} mw={mw}");
    }

    #[test]
    fn tiny_work_area_never_overflows() {
        // 极端小工作区：窗口取可用高度，不为了 MIN_WINDOW_HEIGHT 溢出工作区
        assert_eq!(resolve_menu_height(622.0, wa_height(100), 1.0), 88.0);
        assert_eq!(resolve_menu_height(622.0, wa_height(40), 1.0), 28.0);
    }

    #[test]
    fn fractional_dpi_rounds_into_work_area_exactly() {
        // 125%：572.8 逻辑 = 716 物理，恰好贴工作区下缘；不能因取整多出 1px
        let h = resolve_menu_height(622.0, wa_height(728), 1.25);
        assert_eq!((h * 1.25).round() as i32, 716);
        let (_, y) = place_menu((960.0, 720.0), (DEFAULT_SIZE.0, h), 1.25, wa_height(728));
        assert!(y + 716 <= 728 - EDGE_MARGIN as i32);
    }

    #[test]
    fn height_threshold_absorbs_subpixel_rounding() {
        // 0.4px 差异不 resize（防 fit↔resize 回环）；0.5px 起才更新
        assert!(!height_needs_resize(622.0, 622.4));
        assert!(!height_needs_resize(622.0, 621.6));
        assert!(height_needs_resize(622.0, 622.5));
        assert!(height_needs_resize(622.0, 621.5));
    }

    #[test]
    fn invalid_values_fall_back() {
        assert_eq!(
            resolve_menu_height(f64::NAN, wa_height(1032), 1.0),
            DEFAULT_SIZE.1
        );
        assert_eq!(max_window_height(wa_height(1032), 0.0), 1020.0);
        assert_eq!(
            resolve_menu_height(0.0, wa_height(1032), 1.0),
            MIN_WINDOW_HEIGHT
        );
    }
}
