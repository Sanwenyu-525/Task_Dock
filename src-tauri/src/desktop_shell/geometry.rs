//! 桌面壳层布局几何（纯函数，跨平台可测）。
//!
//! 所有输入为物理像素矩形与显示器缩放系数；屏幕坐标原点按 Windows 虚拟屏约定
//! （主屏通常为 0,0，多屏副屏可为负坐标）。

/// Dock 胶囊高度（DIP）。
pub const DOCK_HEIGHT: f64 = 56.0;
/// Dock 舞台最大高度（DIP）：胶囊 + 悬停窗口预览 / 右键跳转列表向上展开的空间。
pub const DOCK_STAGE_MAX_HEIGHT: f64 = 460.0;
/// 胶囊底边到屏幕底边的留白（DIP）。
pub const DOCK_BOTTOM_GAP: f64 = 8.0;
/// Dock 靠左 / 靠右时与相邻岛屿胶囊的间距（DIP）。
pub const DOCK_SIDE_GAP: f64 = 8.0;
/// AppBar 在屏幕底边预留的高度（DIP）= 胶囊 + 底部留白。
pub const RESERVED_HEIGHT: f64 = 64.0;
/// 菜单内容宽度（DIP）。
pub const MENU_WIDTH: f64 = 620.0;
/// 菜单窗口不再保留透明投影内边距（不再绘制外阴影，窗口尺寸=面板尺寸，圆角由 CSS 抗锯齿绘制）。
pub const MENU_WINDOW_PAD: f64 = 0.0;
/// 菜单底边到 Dock 底边预留区的间距（DIP）。
pub const MENU_GAP: f64 = 14.0;
/// 菜单窗口最小高度（DIP，含内边距）。
pub const MENU_MIN_WINDOW_HEIGHT: f64 = 180.0;
/// 菜单窗口最大高度（DIP，含内边距）。
pub const MENU_MAX_WINDOW_HEIGHT: f64 = 470.0;
/// 侧边岛屿（天气 / 托盘）到主屏左右边缘的留白（DIP）。
pub const SIDE_GAP: f64 = 12.0;
/// 左天气岛尺寸（DIP）：与原型一致 158×56。
pub const WEATHER_WIDTH: f64 = 158.0;
pub const WEATHER_HEIGHT: f64 = 56.0;
/// 托盘岛默认宽度与上限（DIP）；实际宽度由前端内容上报。
pub const TRAY_WIDTH: f64 = 486.0;
pub const TRAY_MAX_WIDTH: f64 = 760.0;
/// 三岛窗口在胶囊外侧预留的透明投影安全边距（DIP）。
/// 窗口必须比胶囊大一圈，外阴影 / 内高光模糊 / 背景放大才不会被窗口矩形裁出「方形底板」。
/// 底边距与 `DOCK_BOTTOM_GAP` 相同，使窗口底边正好贴住主屏底边、不越出屏幕；
/// 左侧（天气）与右侧（托盘）贴屏边的一侧使用 `min(SIDE_GAP, PAD_X)`，同样不越界。
/// 与 `src/desktop-shell/desktop-shell.css` 的 `.ds-*-window` padding 保持一致。
pub const ISLAND_SHADOW_PAD_X: f64 = 24.0;
pub const ISLAND_SHADOW_PAD_TOP: f64 = 24.0;
pub const ISLAND_SHADOW_PAD_BOTTOM: f64 = 8.0;
/// 原生任务栏临时预览时的「返回 Task Dock 任务栏」小浮窗尺寸（DIP）。
pub const NATIVE_RETURN_WIDTH: f64 = 264.0;
pub const NATIVE_RETURN_HEIGHT: f64 = 40.0;
/// Dock 弹层窗口（溢出菜单等）：胶囊顶边以上可用内容高度（DIP），与 Dock 舞台最大展开高度同源。
pub const DOCK_POP_STAGE_HEIGHT: f64 = DOCK_STAGE_MAX_HEIGHT - DOCK_HEIGHT;
/// Dock 胶囊顶边到弹层底边的间距（DIP，与 `.ds-dock-pop` 的 `bottom: pillH + 10` 对齐）。
pub const DOCK_POP_GAP: f64 = 10.0;
/// Dock 弹层窗口透明投影安全边距（DIP）：左右沿用岛屿边距，底边留 10 给弹层阴影。
pub const DOCK_POP_PAD_TOP: f64 = ISLAND_SHADOW_PAD_TOP;
pub const DOCK_POP_PAD_BOTTOM: f64 = 10.0;
/// 返回浮窗底边到任务栏预留区顶边的间距（DIP）。
pub const NATIVE_RETURN_GAP: f64 = 10.0;
/// 通知横幅窗口尺寸（DIP）：354×104 卡片 + 四周 16 透明投影安全边距。
pub const BANNER_WIDTH: f64 = 386.0;
pub const BANNER_HEIGHT: f64 = 136.0;
/// 横幅窗口右缘距主屏右缘 2 DIP（叠加 16 投影边距后卡片视觉右边距 18 DIP）。
pub const BANNER_WINDOW_SIDE_GAP: f64 = 2.0;
/// 横幅窗口底缘距主屏底缘 102 DIP（叠加 16 投影边距后卡片视觉底边高任务栏预留区 22 DIP）。
pub const BANNER_WINDOW_BOTTOM_GAP: f64 = 102.0;
/// 共享浮层各面板的默认尺寸（DIP），前端上报后会覆盖。
pub const QUICK_PANEL_SIZE: (f64, f64) = (360.0, 340.0);
pub const CAL_PANEL_SIZE: (f64, f64) = (356.0, 620.0);
pub const TRAY_PANEL_SIZE: (f64, f64) = (320.0, 260.0);
pub const BT_PANEL_SIZE: (f64, f64) = (336.0, 380.0);
pub const SYSMON_PANEL_SIZE: (f64, f64) = (336.0, 430.0);
pub const WEATHER_PANEL_SIZE: (f64, f64) = (300.0, 210.0);
pub const IME_PANEL_SIZE: (f64, f64) = (300.0, 380.0);
/// 独立搜索面板默认尺寸（DIP）：居中浮层，左侧结果 + 右侧预览栏。
pub const SEARCH_PANEL_SIZE: (f64, f64) = (700.0, 564.0);

/// 共享浮层的水平锚点：开始菜单居中，天气面板靠左，其余托盘面板靠右。
#[derive(Debug, Clone, Copy, PartialEq, Eq, serde::Serialize, serde::Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum FlyoutAnchor {
    Center,
    Left,
    Right,
}

/// Dock 胶囊的水平位置（对齐原型「任务栏设置 · Dock 位置」）：居中、靠左（跟随天气岛）或靠右（贴托盘岛）。
#[derive(Debug, Clone, Copy, PartialEq, Eq, serde::Serialize, serde::Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum DockPosition {
    Center,
    Left,
    Right,
}

impl Default for DockPosition {
    fn default() -> Self {
        Self::Center
    }
}

/// 物理像素矩形（Windows 屏幕坐标）。
#[derive(Debug, Clone, Copy, PartialEq, Eq, serde::Serialize)]
pub struct RectPx {
    pub left: i32,
    pub top: i32,
    pub right: i32,
    pub bottom: i32,
}

impl RectPx {
    pub fn width(&self) -> i32 {
        self.right - self.left
    }
    pub fn height(&self) -> i32 {
        self.bottom - self.top
    }
}

/// DIP → 物理像素（四舍五入，至少 1）。
pub fn scale_px(dip: f64, scale: f64) -> i32 { ((dip * scale).round() as i32).max(1) }

/// AppBar 需要占住的主屏底部条带。
pub fn appbar_rect(monitor: RectPx, scale: f64) -> RectPx {
    let h = scale_px(RESERVED_HEIGHT, scale);
    RectPx {
        left: monitor.left,
        top: monitor.bottom - h,
        right: monitor.right,
        bottom: monitor.bottom,
    }
}

/// 按胶囊可视矩形扩出带透明投影边距的窗口矩形。
fn expand_island_window(pill: RectPx, pad_left: i32, pad_right: i32, pad_top: i32, pad_bottom: i32) -> RectPx {
    RectPx {
        left: pill.left - pad_left,
        top: pill.top - pad_top,
        right: pill.right + pad_right,
        bottom: pill.bottom + pad_bottom,
    }
}

/// Dock 窗口（逻辑尺寸 DIP，用于创建隐藏窗口的初始大小；显示前会按胶囊实测宽高重排）。
pub fn dock_window_dip_size(pill_w_css: f64, pill_h_css: f64) -> (f64, f64) {
    (
        pill_w_css + ISLAND_SHADOW_PAD_X * 2.0,
        pill_h_css + ISLAND_SHADOW_PAD_TOP + ISLAND_SHADOW_PAD_BOTTOM,
    )
}

/// 天气岛窗口初始尺寸（DIP）：胶囊 158×56 + 左 12 + 右 24 + 上 24 + 下 8。
pub fn weather_window_dip_size() -> (f64, f64) {
    (
        WEATHER_WIDTH + SIDE_GAP.min(ISLAND_SHADOW_PAD_X) + ISLAND_SHADOW_PAD_X,
        WEATHER_HEIGHT + ISLAND_SHADOW_PAD_TOP + ISLAND_SHADOW_PAD_BOTTOM,
    )
}

/// 托盘岛窗口初始尺寸（DIP）：胶囊实测宽高由前端上报，左右边距同天气岛镜像。
pub fn tray_window_dip_size(pill_w_css: f64, pill_h_css: f64) -> (f64, f64) {
    (
        pill_w_css + ISLAND_SHADOW_PAD_X + SIDE_GAP.min(ISLAND_SHADOW_PAD_X),
        pill_h_css + ISLAND_SHADOW_PAD_TOP + ISLAND_SHADOW_PAD_BOTTOM,
    )
}

/// Dock 胶囊可视矩形：按 `position` 水平对齐并夹在主屏左右留白内，底边距屏幕底 `DOCK_BOTTOM_GAP`。
/// 靠左时跟随天气岛（`weather_w_css`）右侧间距 `DOCK_SIDE_GAP`；靠右时贴托盘岛（`tray_w_css`）左侧。
pub fn dock_pill_rect(
    monitor: RectPx,
    scale: f64,
    pill_width_css: f64,
    pill_height_css: f64,
    position: DockPosition,
    weather_w_css: f64,
    tray_w_css: f64,
) -> RectPx {
    let w = scale_px(pill_width_css, scale);
    let h = scale_px(pill_height_css.max(32.0), scale);
    let gap = (DOCK_BOTTOM_GAP * scale).round().max(0.0) as i32;
    let side = (SIDE_GAP * scale).round().max(0.0) as i32;
    let neighbor_gap = (DOCK_SIDE_GAP * scale).round().max(0.0) as i32;
    let min_left = monitor.left + side;
    let max_left = (monitor.right - side - w).max(min_left);
    let raw_left = match position {
        DockPosition::Center => monitor.left + (monitor.width() - w) / 2,
        DockPosition::Left => {
            weather_pill_rect(monitor, scale, weather_w_css, WEATHER_HEIGHT).right + neighbor_gap
        }
        DockPosition::Right => {
            tray_pill_rect(monitor, scale, tray_w_css, DOCK_HEIGHT).left - neighbor_gap - w
        }
    };
    let left = raw_left.clamp(min_left, max_left);
    let top = monitor.bottom - gap - h;
    RectPx {
        left,
        top,
        right: left + w,
        bottom: top + h,
    }
}

/// Visual-pillar free corridor in CSS px (not the larger transparent HWND).
/// Center keeps the monitor centre, Left and Right use the free corridor.
/// Never move the centre to gain capacity or return a negative budget.
pub fn dock_pill_width_budget_css(
    monitor: RectPx, scale: f64, position: DockPosition,
    weather_w_css: f64, tray_w_css: f64, max_capture_width_css: f64,
) -> Option<f64> {
    if !scale.is_finite() || scale <= 0.0 || monitor.width() <= 0
        || !weather_w_css.is_finite() || !tray_w_css.is_finite()
        || !max_capture_width_css.is_finite() || max_capture_width_css <= 0.0 {
        return None;
    }
    let gap = (DOCK_SIDE_GAP * scale).round().max(0.0) as i32;
    let pad = scale_px(ISLAND_SHADOW_PAD_X, scale);
    // Keep the Dock's outer edge within the monitor and its visible pillar
    // clear of the neighbours. Existing transparent shadow geometry stays.
    let left = (weather_pill_rect(monitor, scale, weather_w_css, WEATHER_HEIGHT).right + gap)
        .max(monitor.left + pad);
    let right = (tray_pill_rect(monitor, scale, tray_w_css, DOCK_HEIGHT).left - gap)
        .min(monitor.right - pad);
    let available_px = match position {
        DockPosition::Center => {
            let center = monitor.left + monitor.width() / 2;
            2 * (center - left).min(right - center).max(0)
        }
        DockPosition::Left | DockPosition::Right => (right - left).max(0),
    };
    Some((available_px as f64 / scale).floor().min(max_capture_width_css))
}

/// Dock 窗口：按胶囊可视尺寸与水平位置 + 底部留白，外围再扩透明投影边距（窗口底边贴主屏底边）。
pub fn dock_window_rect_at(
    monitor: RectPx,
    scale: f64,
    pill_width_css: f64,
    pill_height_css: f64,
    position: DockPosition,
    weather_w_css: f64,
    tray_w_css: f64,
) -> RectPx {
    let pill = dock_pill_rect(
        monitor,
        scale,
        pill_width_css,
        pill_height_css,
        position,
        weather_w_css,
        tray_w_css,
    );
    expand_island_window(
        pill,
        scale_px(ISLAND_SHADOW_PAD_X, scale),
        scale_px(ISLAND_SHADOW_PAD_X, scale),
        scale_px(ISLAND_SHADOW_PAD_TOP, scale),
        scale_px(ISLAND_SHADOW_PAD_BOTTOM, scale),
    )
}

/// Dock 窗口（居中，兼容既有调用）：按胶囊可视尺寸居中 + 底部留白。
pub fn dock_window_rect(
    monitor: RectPx,
    scale: f64,
    pill_width_css: f64,
    pill_height_css: f64,
) -> RectPx {
    dock_window_rect_at(
        monitor,
        scale,
        pill_width_css,
        pill_height_css,
        DockPosition::Center,
        WEATHER_WIDTH,
        TRAY_WIDTH,
    )
}

/// Dock 弹层窗口初始尺寸（DIP）：宽度与 Dock 窗口对齐（胶囊宽 + 两侧投影边距），高度固定。
pub fn dock_pop_window_dip_size(pill_w_css: f64) -> (f64, f64) {
    (
        pill_w_css + ISLAND_SHADOW_PAD_X * 2.0,
        DOCK_POP_STAGE_HEIGHT + DOCK_POP_PAD_TOP + DOCK_POP_PAD_BOTTOM,
    )
}

/// Dock 弹层窗口：与 Dock 胶囊同宽同中心、底边贴胶囊顶边（不遮挡胶囊点击），
/// 高度固定为最大弹层空间。窗口尺寸不随弹层内容变化，避免窗口顶边上移导致旧帧瞬移。
pub fn dock_pop_window_rect_at(
    monitor: RectPx,
    scale: f64,
    pill_width_css: f64,
    pill_height_css: f64,
    position: DockPosition,
    weather_w_css: f64,
    tray_w_css: f64,
) -> RectPx {
    let pill = dock_pill_rect(
        monitor,
        scale,
        pill_width_css,
        pill_height_css,
        position,
        weather_w_css,
        tray_w_css,
    );
    let (w_css, h_css) = dock_pop_window_dip_size(pill_width_css.max(160.0));
    let w = scale_px(w_css, scale).min(monitor.width().max(1));
    let h = scale_px(h_css, scale);
    let left = (pill.left + (pill.width() - w) / 2).clamp(monitor.left, (monitor.right - w).max(monitor.left));
    let bottom = pill.top.max(monitor.top);
    RectPx {
        left,
        top: (bottom - h).max(monitor.top),
        right: left + w,
        bottom,
    }
}

/// Dock 弹层窗口（居中，兼容既有调用）。
pub fn dock_pop_window_rect(
    monitor: RectPx,
    scale: f64,
    pill_width_css: f64,
    pill_height_css: f64,
) -> RectPx {
    dock_pop_window_rect_at(
        monitor,
        scale,
        pill_width_css,
        pill_height_css,
        DockPosition::Center,
        WEATHER_WIDTH,
        TRAY_WIDTH,
    )
}

/// 左侧天气胶囊在屏幕上的可视矩形（不含窗口透明投影边距）。
/// 宽度 / 高度上限与托盘岛一致：悬停提示气泡计入舞台后窗口可向上临时扩展。
pub fn weather_pill_rect(monitor: RectPx, scale: f64, width_css: f64, height_css: f64) -> RectPx {
    let w = scale_px(width_css.clamp(96.0, TRAY_MAX_WIDTH), scale);
    let h = scale_px(height_css.clamp(32.0, DOCK_STAGE_MAX_HEIGHT), scale);
    let gap = (DOCK_BOTTOM_GAP * scale).round().max(0.0) as i32;
    let side = (SIDE_GAP * scale).round().max(0.0) as i32;
    let left = monitor.left + side;
    let top = monitor.bottom - gap - h;
    RectPx {
        left,
        top,
        right: left + w,
        bottom: top + h,
    }
}

/// 左侧天气岛窗口：胶囊贴主屏左缘 `SIDE_GAP`、底边距屏幕底 `DOCK_BOTTOM_GAP`；
/// 窗口外侧扩透明投影边距，其中左缘贴住主屏左缘、底缘贴住主屏底缘，不越出屏幕。
pub fn weather_window_rect(monitor: RectPx, scale: f64, width_css: f64, height_css: f64) -> RectPx {
    let pill = weather_pill_rect(monitor, scale, width_css, height_css);
    let side = (SIDE_GAP * scale).round().max(0.0) as i32;
    let pad_x = scale_px(ISLAND_SHADOW_PAD_X, scale);
    expand_island_window(
        pill,
        side.min(pad_x),
        pad_x,
        scale_px(ISLAND_SHADOW_PAD_TOP, scale),
        scale_px(ISLAND_SHADOW_PAD_BOTTOM, scale),
    )
}

/// A fixed right/bottom-anchored tooltip surface, independent of tray
/// measurements. Same transparent padding as the tray window; clip to the
/// physical monitor while retaining its right/bottom anchor.
pub fn tray_tip_window_rect(monitor: RectPx, scale: f64) -> RectPx {
    let frame = tray_window_rect(monitor, scale, TRAY_MAX_WIDTH, DOCK_STAGE_MAX_HEIGHT);
    RectPx {
        left: frame.left.max(monitor.left),
        top: frame.top.max(monitor.top),
        right: frame.right.min(monitor.right),
        bottom: frame.bottom.min(monitor.bottom),
    }
}

/// 右侧托盘胶囊在屏幕上的可视矩形（不含窗口透明投影边距）。
pub fn tray_pill_rect(monitor: RectPx, scale: f64, width_css: f64, height_css: f64) -> RectPx {
    let w = scale_px(width_css.clamp(160.0, TRAY_MAX_WIDTH), scale);
    // 允许托盘窗口向上临时扩展承载右键菜单（高度上限与 Dock 舞台一致），底边始终锚定胶囊。
    let h = scale_px(height_css.clamp(32.0, DOCK_STAGE_MAX_HEIGHT), scale);
    let gap = (DOCK_BOTTOM_GAP * scale).round().max(0.0) as i32;
    let side = (SIDE_GAP * scale).round().max(0.0) as i32;
    let right = monitor.right - side;
    let top = monitor.bottom - gap - h;
    RectPx {
        left: right - w,
        top,
        right,
        bottom: top + h,
    }
}

/// 右侧托盘岛窗口：胶囊贴主屏右缘 `SIDE_GAP`、底边距屏幕底 `DOCK_BOTTOM_GAP`；
/// 窗口外侧扩透明投影边距，其中右缘贴住主屏右缘、底缘贴住主屏底缘，不越出屏幕。
pub fn tray_window_rect(monitor: RectPx, scale: f64, width_css: f64, height_css: f64) -> RectPx {
    let pill = tray_pill_rect(monitor, scale, width_css, height_css);
    let side = (SIDE_GAP * scale).round().max(0.0) as i32;
    let pad_x = scale_px(ISLAND_SHADOW_PAD_X, scale);
    expand_island_window(
        pill,
        pad_x,
        side.min(pad_x),
        scale_px(ISLAND_SHADOW_PAD_TOP, scale),
        scale_px(ISLAND_SHADOW_PAD_BOTTOM, scale),
    )
}

/// 共享浮层窗口：底边固定在任务栏预留区上方 `MENU_GAP`；按锚点水平对齐并保证不越出主屏。
pub fn flyout_window_rect(
    monitor: RectPx,
    scale: f64,
    width_css: f64,
    height_css: f64,
    anchor: FlyoutAnchor,
) -> RectPx {
    let max_w_css = ((monitor.width() as f64 / scale) - SIDE_GAP * 2.0).max(200.0);
    let w_css = width_css.clamp(200.0, max_w_css.min(760.0));
    let w = scale_px(w_css, scale);
    let gap = scale_px(RESERVED_HEIGHT + MENU_GAP, scale);
    let bottom = monitor.bottom - gap;
    let available_h = (bottom - monitor.top).max(scale_px(120.0, scale));
    let h = scale_px(height_css.max(120.0), scale).min(available_h);
    let side = scale_px(SIDE_GAP, scale);
    let left = match anchor {
        FlyoutAnchor::Center => monitor.left + (monitor.width() - w) / 2,
        FlyoutAnchor::Left => monitor.left + side,
        FlyoutAnchor::Right => monitor.right - side - w,
    };
    // 夹在主屏内（极端窄屏或窗口宽度异常时兜底）。
    let max_left = monitor.right - w;
    let left = left.clamp(monitor.left, max_left.max(monitor.left));
    let top = bottom - h;
    RectPx {
        left,
        top,
        right: left + w,
        bottom,
    }
}

/// 菜单窗口：宽 `MENU_WIDTH + 2 × PAD` 居中；底边 = 主屏底 − (RESERVED + GAP)；
/// 高度按前端上报的窗口内容高度（含透明内边距）收敛到上下限并避免越过屏幕顶部。
pub fn menu_window_rect(monitor: RectPx, scale: f64, window_height_css: f64) -> RectPx {
    let w = scale_px(MENU_WIDTH + MENU_WINDOW_PAD * 2.0, scale);
    let h_css = window_height_css.clamp(MENU_MIN_WINDOW_HEIGHT, MENU_MAX_WINDOW_HEIGHT);
    let h = scale_px(h_css, scale);
    let gap = scale_px(RESERVED_HEIGHT + MENU_GAP, scale);
    let bottom = monitor.bottom - gap;
    let mut top = bottom - h;
    let mut height = h;
    if top < monitor.top {
        top = monitor.top;
        height = (bottom - top).max(scale_px(MENU_MIN_WINDOW_HEIGHT, scale));
    }
    let left = monitor.left + (monitor.width() - w) / 2;
    RectPx {
        left,
        top,
        right: left + w,
        bottom: top + height,
    }
}

/// 原生预览返回浮窗：水平居中，位于任务栏预留条上方 `NATIVE_RETURN_GAP`，不越出主屏。
pub fn native_return_window_rect(monitor: RectPx, scale: f64) -> RectPx {
    let w = scale_px(NATIVE_RETURN_WIDTH, scale).min(monitor.width().max(1));
    let h = scale_px(NATIVE_RETURN_HEIGHT, scale).min(monitor.height().max(1));
    let bottom_gap = scale_px(RESERVED_HEIGHT + NATIVE_RETURN_GAP, scale);
    let top = (monitor.bottom - bottom_gap - h).max(monitor.top);
    let left = monitor.left + (monitor.width() - w) / 2;
    RectPx {
        left,
        top,
        right: left + w,
        bottom: top + h,
    }
}

/// 通知横幅窗口：主屏右下角，卡片底边高于任务栏预留区；窗口含透明投影安全边距。
pub fn banner_window_rect(monitor: RectPx, scale: f64) -> RectPx {
    let w = scale_px(BANNER_WIDTH, scale).min(monitor.width().max(1));
    let h = scale_px(BANNER_HEIGHT, scale).min(monitor.height().max(1));
    let right_gap = (BANNER_WINDOW_SIDE_GAP * scale).round().max(0.0) as i32;
    let right = monitor.right - right_gap;
    let left = (right - w).max(monitor.left);
    let bottom_gap = scale_px(BANNER_WINDOW_BOTTOM_GAP, scale);
    let bottom = (monitor.bottom - bottom_gap).max(monitor.top + h);
    let top = (bottom - h).max(monitor.top);
    RectPx {
        left,
        top,
        right: left + w,
        bottom: top + h,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn monitor_1080(scale: f64) -> RectPx {
        RectPx {
            left: 0,
            top: 0,
            right: (1920.0 * scale) as i32,
            bottom: (1080.0 * scale) as i32,
        }
    }

    #[test]
    fn appbar_rect_reserves_64_dip_at_all_scales() {
        for scale in [1.0, 1.25, 1.5, 2.0] {
            let m = monitor_1080(scale);
            let r = appbar_rect(m, scale);
            assert_eq!(r.bottom, m.bottom);
            assert_eq!(r.top, m.bottom - scale_px(64.0, scale));
            assert_eq!(r.left, m.left);
            assert_eq!(r.right, m.right);
        }
    }

    #[test]
    fn dock_window_centered_with_bottom_gap() {
        let m = monitor_1080(1.25);
        let r = dock_window_rect(m, 1.25, 536.0, 56.0);
        let pill_w = scale_px(536.0, 1.25);
        let pill_h = scale_px(56.0, 1.25);
        let pad_x = scale_px(ISLAND_SHADOW_PAD_X, 1.25);
        let pad_top = scale_px(ISLAND_SHADOW_PAD_TOP, 1.25);
        let pad_bottom = scale_px(ISLAND_SHADOW_PAD_BOTTOM, 1.25);
        assert_eq!(r.width(), pill_w + pad_x * 2);
        assert_eq!(r.right, r.left + r.width());
        assert_eq!((r.left + r.right) / 2, m.width() / 2);
        assert_eq!(r.bottom, m.bottom);
        assert_eq!(r.bottom - pad_bottom, m.bottom - (DOCK_BOTTOM_GAP * 1.25).round() as i32);
        assert_eq!(r.height(), pill_h + pad_top + pad_bottom);
    }


    #[test]
    fn dock_position_left_follows_weather_and_right_follows_tray() {
        let m = RectPx { left: 0, top: 0, right: 2560, bottom: 1440 };
        let scale = 1.25;
        let gap = (DOCK_SIDE_GAP * scale).round() as i32;
        let pad_x = scale_px(ISLAND_SHADOW_PAD_X, scale);

        let left_pill = dock_pill_rect(m, scale, 536.0, DOCK_HEIGHT, DockPosition::Left, WEATHER_WIDTH, 486.0);
        let weather = weather_pill_rect(m, scale, WEATHER_WIDTH, WEATHER_HEIGHT);
        assert_eq!(left_pill.left, weather.right + gap);
        assert_eq!(left_pill.width(), scale_px(536.0, scale));

        let right_pill = dock_pill_rect(m, scale, 536.0, DOCK_HEIGHT, DockPosition::Right, WEATHER_WIDTH, 486.0);
        let tray = tray_pill_rect(m, scale, 486.0, DOCK_HEIGHT);
        assert_eq!(right_pill.right, tray.left - gap);

        let left_window = dock_window_rect_at(m, scale, 536.0, DOCK_HEIGHT, DockPosition::Left, WEATHER_WIDTH, 486.0);
        assert_eq!(left_window.left, left_pill.left - pad_x);
        assert_eq!(left_window.right, left_pill.right + pad_x);
        let left_pop = dock_pop_window_rect_at(m, scale, 536.0, DOCK_HEIGHT, DockPosition::Left, WEATHER_WIDTH, 486.0);
        assert_eq!((left_pop.left + left_pop.right) / 2, (left_pill.left + left_pill.right) / 2);
        assert_eq!(left_pop.bottom, left_pill.top);
    }

    #[test]
    fn dock_position_clamps_inside_narrow_monitor() {
        let m = RectPx { left: 0, top: 0, right: 800, bottom: 600 };
        let side = SIDE_GAP as i32;
        for position in [DockPosition::Left, DockPosition::Right, DockPosition::Center] {
            let pill = dock_pill_rect(m, 1.0, 536.0, DOCK_HEIGHT, position, WEATHER_WIDTH, 486.0);
            assert!(pill.left >= m.left + side, "position={position:?} left={}", pill.left);
            assert!(pill.right <= m.right - side, "position={position:?} right={}", pill.right);
            assert_eq!(pill.bottom, m.bottom - DOCK_BOTTOM_GAP as i32);
        }
        // 极端窄屏：左缘仍不小于屏幕内留白，不出现 left > right 的空矩形。
        let tiny = RectPx { left: 0, top: 0, right: 300, bottom: 200 };
        let pill = dock_pill_rect(tiny, 1.0, 536.0, DOCK_HEIGHT, DockPosition::Center, WEATHER_WIDTH, 486.0);
        assert!(pill.left >= tiny.left);
    }

    #[test]
    fn real_corridor_is_center_symmetric_and_capture_capped() {
        let m = RectPx { left: -1920, right: 0, top: 0, bottom: 1080 };
        assert_eq!(dock_pill_width_budget_css(m, 1.0, DockPosition::Center, 158., 486., 800.), Some(800.));
        assert_eq!(dock_pill_width_budget_css(m, 1.0, DockPosition::Center, 158., 760., 800.), Some(360.));
        assert_eq!(dock_pill_width_budget_css(m, 1.0, DockPosition::Left, 158., 760., 800.), Some(800.));
        let tiny = RectPx { left: 0, right: 960, top: 0, bottom: 720 };
        assert_eq!(dock_pill_width_budget_css(tiny, 1.0, DockPosition::Center, 158., 486., 800.), Some(0.));
        assert_eq!(dock_pill_width_budget_css(m, 0.0, DockPosition::Center, 158., 486., 800.), None);
    }

    #[test]
    fn corridor_matches_native_geometry_on_dpi_and_position() {
        for &scale in &[1.0, 1.25, 1.5, 2.0] {
            let m = monitor_1080(scale);
            for position in [DockPosition::Center, DockPosition::Left, DockPosition::Right] {
                let (weather, tray) = (158.0, 486.0);
                let width = dock_pill_width_budget_css(m, scale, position, weather, tray, 800.).unwrap();
                if width == 0.0 { continue; }
                let pill = dock_pill_rect(m, scale, width, DOCK_HEIGHT, position, weather, tray);
                let gap = (DOCK_SIDE_GAP * scale).round() as i32;
                assert!(pill.left >= weather_pill_rect(m, scale, weather, WEATHER_HEIGHT).right + gap);
                assert!(pill.right <= tray_pill_rect(m, scale, tray, DOCK_HEIGHT).left - gap);
                assert!(width <= 800.0);
            }
        }
    }

    #[test]
    fn measured_first_show_width_keeps_both_safety_edges_at_multiple_dpi_and_origins() {
        for &scale in &[1.0, 1.25, 1.5, 2.0] {
            for &origin_x in &[-1920, 0, 1920] {
                let m = RectPx { left: origin_x, right: origin_x + 2560,
                    top: -240, bottom: 1200 };
                let expected_width = 648.0;
                let default_rect = dock_window_rect(m, scale, 560.0, DOCK_HEIGHT);
                let measured_rect = dock_window_rect(m, scale, expected_width, DOCK_HEIGHT);
                let pill = dock_pill_rect(m, scale, expected_width, DOCK_HEIGHT,
                    DockPosition::Center, WEATHER_WIDTH, TRAY_WIDTH);
                let shadow_pad = scale_px(ISLAND_SHADOW_PAD_X, scale);
                assert!(default_rect.width() < measured_rect.width());
                assert_eq!(measured_rect.left, pill.left - shadow_pad);
                assert_eq!(measured_rect.right, pill.right + shadow_pad);
                assert_eq!(measured_rect.bottom, m.bottom);
            }
        }
    }

    #[test]
    fn dock_pop_window_sits_on_pill_top_and_never_covers_pill() {
        for scale in [1.0, 1.25, 1.5, 2.0] {
            let m = monitor_1080(scale);
            let pill = dock_window_rect(m, scale, 536.0, 56.0);
            let pad_bottom = scale_px(ISLAND_SHADOW_PAD_BOTTOM, scale);
            let pill_top = pill.bottom - pad_bottom - scale_px(DOCK_HEIGHT, scale);
            let pop = dock_pop_window_rect(m, scale, 536.0, 56.0);
            assert_eq!(pop.left, pill.left);
            assert_eq!(pop.right, pill.right);
            assert_eq!(pop.bottom, pill_top);
            assert_eq!(pop.width(), scale_px(536.0, scale) + scale_px(ISLAND_SHADOW_PAD_X, scale) * 2);
            assert_eq!(
                pop.height(),
                scale_px(
                    DOCK_POP_STAGE_HEIGHT + DOCK_POP_PAD_TOP + DOCK_POP_PAD_BOTTOM,
                    scale
                )
            );
            // 弹层可视底边（窗口底边 − 下边距）与胶囊顶边的间距 = DOCK_POP_GAP（1px 取整误差内）。
            let visual_bottom = pop.bottom - scale_px(DOCK_POP_PAD_BOTTOM, scale);
            let gap_px = pill_top - visual_bottom;
            let expected_gap = (DOCK_POP_GAP * scale).round() as i32;
            assert!((gap_px - expected_gap).abs() <= 1, "gap={gap_px} expected={expected_gap}");
        }
    }

    #[test]
    fn menu_window_centered_above_reserved_strip() {
        let m = monitor_1080(1.0);
        let r = menu_window_rect(m, 1.0, 348.0);
        assert_eq!(r.width(), scale_px(620.0, 1.0));
        assert_eq!((r.left + r.right) / 2, m.width() / 2);
        assert_eq!(r.bottom, m.bottom - 78);
        assert_eq!(r.height(), 348);
    }

    #[test]
    fn menu_height_clamped_and_kept_on_screen() {
        let m = RectPx { left: -2560, top: 0, right: 0, bottom: 1440 };
        let tiny = menu_window_rect(m, 1.0, 40.0);
        assert_eq!(tiny.height(), MENU_MIN_WINDOW_HEIGHT as i32);
        let huge = menu_window_rect(m, 1.0, 2000.0);
        assert_eq!(huge.height(), MENU_MAX_WINDOW_HEIGHT as i32);
        let clamped = menu_window_rect(m, 1.0, 2000.0);
        assert!(clamped.top >= m.top);
    }

    #[test]
    fn side_islands_anchor_left_and_right_at_bottom_gap() {
        let m = RectPx { left: 0, top: 0, right: 2560, bottom: 1440 };
        let scale = 1.25;
        let gap = (DOCK_BOTTOM_GAP * scale).round() as i32;
        let side = (SIDE_GAP * scale).round() as i32;
        let pad_x = scale_px(ISLAND_SHADOW_PAD_X, scale);
        let pad_top = scale_px(ISLAND_SHADOW_PAD_TOP, scale);
        let pad_bottom = scale_px(ISLAND_SHADOW_PAD_BOTTOM, scale);

        let weather_pill = weather_pill_rect(m, scale, WEATHER_WIDTH, WEATHER_HEIGHT);
        assert_eq!(weather_pill.left, side);
        assert_eq!(weather_pill.bottom, m.bottom - gap);
        assert_eq!(weather_pill.width(), scale_px(WEATHER_WIDTH, scale));

        let weather = weather_window_rect(m, scale, WEATHER_WIDTH, WEATHER_HEIGHT);
        // 窗口外扩一圈透明安全边距；贴屏边的一侧不越出屏幕，外阴影有空间绘制而不被窗口矩形裁切。
        assert_eq!(weather.left, m.left);
        assert_eq!(weather.bottom, m.bottom);
        assert_eq!(weather.right, weather_pill.right + pad_x);
        assert_eq!(weather.top, weather_pill.top - pad_top);
        assert_eq!(weather.bottom - weather_pill.bottom, pad_bottom);

        let tray_pill = tray_pill_rect(m, scale, 486.0, 56.0);
        assert_eq!(tray_pill.right, m.right - side);
        assert_eq!(tray_pill.bottom, weather_pill.bottom);

        let tray = tray_window_rect(m, scale, 486.0, 56.0);
        assert_eq!(tray.right, m.right);
        assert_eq!(tray.bottom, m.bottom);
        assert_eq!(tray.left, tray_pill.left - pad_x);
        assert_eq!(tray.top, tray_pill.top - pad_top);
        assert!(weather.left >= m.left && weather.right <= m.right);
        assert!(tray.left >= m.left && tray.right <= m.right);
    }

    #[test]
    fn weather_snapshot_uses_pill_rect_not_padded_window() {
        let m = RectPx { left: 0, top: 0, right: 2560, bottom: 1440 };
        let scale = 1.25;
        let pill = weather_pill_rect(m, scale, WEATHER_WIDTH, WEATHER_HEIGHT);
        let window = weather_window_rect(m, scale, WEATHER_WIDTH, WEATHER_HEIGHT);
        assert_eq!(pill.width(), scale_px(WEATHER_WIDTH, scale));
        assert_eq!(pill.height(), scale_px(WEATHER_HEIGHT, scale));
        assert!(window.width() > pill.width());
        assert!(window.height() > pill.height());
    }

    #[test]
    fn flyout_anchors_center_left_right_and_stays_on_screen() {
        let m = RectPx { left: 0, top: 0, right: 2048, bottom: 1152 };
        let menu = flyout_window_rect(m, 1.0, 620.0, 520.0, FlyoutAnchor::Center);
        assert_eq!((menu.left + menu.right) / 2, m.width() / 2);
        assert_eq!(menu.bottom, m.bottom - 78);
        let weather = flyout_window_rect(m, 1.0, 300.0, 210.0, FlyoutAnchor::Left);
        assert_eq!(weather.left, SIDE_GAP as i32);
        let quick = flyout_window_rect(m, 1.0, 360.0, 340.0, FlyoutAnchor::Right);
        assert_eq!(quick.right, m.right - SIDE_GAP as i32);
        let huge = flyout_window_rect(m, 1.0, 3000.0, 5000.0, FlyoutAnchor::Right);
        assert!(huge.left >= m.left && huge.right <= m.right);
        assert!(huge.top >= m.top && huge.bottom <= m.bottom);
    }

    #[test]
    fn native_return_floats_above_reserved_strip() {
        let m = monitor_1080(1.25);
        let r = native_return_window_rect(m, 1.25);
        assert_eq!((r.left + r.right) / 2, m.width() / 2);
        assert_eq!(r.width(), scale_px(NATIVE_RETURN_WIDTH, 1.25));
        assert_eq!(r.height(), scale_px(NATIVE_RETURN_HEIGHT, 1.25));
        assert_eq!(
            r.bottom,
            m.bottom - scale_px(RESERVED_HEIGHT + NATIVE_RETURN_GAP, 1.25)
        );
        assert!(r.top >= m.top);
    }

    #[test]
    fn banner_anchors_bottom_right_above_reserved_strip_at_all_scales() {
        for scale in [1.0, 1.25, 1.5, 2.0] {
            let m = monitor_1080(scale);
            let r = banner_window_rect(m, scale);
            assert_eq!(r.width(), scale_px(BANNER_WIDTH, scale));
            assert_eq!(r.height(), scale_px(BANNER_HEIGHT, scale));
            assert_eq!(
                m.right - r.right,
                (BANNER_WINDOW_SIDE_GAP * scale).round() as i32
            );
            assert_eq!(
                m.bottom - r.bottom,
                scale_px(BANNER_WINDOW_BOTTOM_GAP, scale)
            );
            // 卡片视觉底边（扣 16 DIP 投影边距）高于 64 DIP 任务栏预留区。
            let card_bottom = r.bottom - scale_px(16.0, scale);
            assert!(card_bottom < m.bottom - scale_px(RESERVED_HEIGHT, scale));
            assert!(r.left >= m.left && r.right <= m.right);
            assert!(r.top >= m.top && r.bottom <= m.bottom);
        }
    }

    #[test]
    fn banner_stays_inside_narrow_negative_origin_monitor() {
        let m = RectPx { left: -1920, top: 0, right: 0, bottom: 1080 };
        let r = banner_window_rect(m, 1.0);
        assert!(r.left >= m.left && r.right <= m.right);
        assert!(r.top >= m.top && r.bottom <= m.bottom);
        assert_eq!(r.right, m.right - BANNER_WINDOW_SIDE_GAP as i32);
    }

    #[test]
    fn negative_origin_monitor_keeps_layout_inside_monitor() {
        let m = RectPx { left: -1920, top: 0, right: 0, bottom: 1080 };
        let dock = dock_window_rect(m, 1.0, 536.0, 56.0);
        assert!(dock.left > m.left && dock.right < m.right);
        assert_eq!(dock.bottom, m.bottom);
        assert_eq!(
            dock.bottom - scale_px(ISLAND_SHADOW_PAD_BOTTOM, 1.0),
            m.bottom - 8
        );
        let menu = menu_window_rect(m, 1.0, 360.0);
        assert!(menu.left > m.left && menu.right < m.right);
    }

    #[test]
    fn dock_pop_window_height_fixed_regardless_of_stage_height() {
        for scale in [1.0, 1.25, 1.5, 2.0] {
            let m = monitor_1080(scale);
            // 弹层窗口尺寸只随胶囊宽度变化，高度固定；传入舞台高度不应改变弹层窗口宽高。
            let pop_baseline = dock_pop_window_rect_at(
                m,
                scale,
                536.0,
                DOCK_HEIGHT,
                DockPosition::Center,
                WEATHER_WIDTH,
                TRAY_WIDTH,
            );
            let pop_stage = dock_pop_window_rect_at(
                m,
                scale,
                536.0,
                DOCK_STAGE_MAX_HEIGHT,
                DockPosition::Center,
                WEATHER_WIDTH,
                TRAY_WIDTH,
            );
            assert_eq!(pop_baseline.width(), pop_stage.width());
            assert_eq!(pop_baseline.height(), pop_stage.height());
            let (w_css, h_css) = dock_pop_window_dip_size(536.0);
            assert_eq!(pop_baseline.width(), scale_px(w_css, scale));
            assert_eq!(pop_baseline.height(), scale_px(h_css, scale));
            // 弹层不越过屏幕顶/底。
            assert!(pop_baseline.top >= m.top);
            assert!(pop_baseline.bottom <= m.bottom);
        }
    }

    #[test]
    fn dock_main_window_bottom_anchored_width_tracks_pill() {
        let m = monitor_1080(1.25);
        let base = dock_window_rect_at(
            m,
            1.25,
            536.0,
            DOCK_HEIGHT,
            DockPosition::Center,
            WEATHER_WIDTH,
            TRAY_WIDTH,
        );
        let stage = dock_window_rect_at(
            m,
            1.25,
            536.0,
            DOCK_STAGE_MAX_HEIGHT,
            DockPosition::Center,
            WEATHER_WIDTH,
            TRAY_WIDTH,
        );
        // 底边始终贴主屏底，宽度只随胶囊宽；舞台抬高只让窗口向上长（顶边上移）。
        assert_eq!(base.bottom, m.bottom);
        assert_eq!(stage.bottom, m.bottom);
        assert_eq!(base.width(), stage.width());
        assert!(stage.top < base.top);
        assert!(stage.height() > base.height());
        // 同参数重复上报矩形不变：主窗矩形只随胶囊宽高/位置/DPI 变化，与弹层内容无关。
        let base_again = dock_window_rect_at(
            m,
            1.25,
            536.0,
            DOCK_HEIGHT,
            DockPosition::Center,
            WEATHER_WIDTH,
            TRAY_WIDTH,
        );
        assert_eq!(base, base_again);
    }

    #[test]
    fn dock_pop_inner_area_fits_preview_card_and_tooltip_gap() {
        for scale in [1.0, 1.25, 1.5, 2.0] {
            let m = monitor_1080(scale);
            let pop = dock_pop_window_rect_at(
                m,
                scale,
                536.0,
                DOCK_HEIGHT,
                DockPosition::Center,
                WEATHER_WIDTH,
                TRAY_WIDTH,
            );
            let (w_css, h_css) = dock_pop_window_dip_size(536.0);
            // 预览卡约 300px 宽：弹层内容宽 = 胶囊宽（扣两侧投影边距后），536 ≥ 300。
            assert!(w_css - ISLAND_SHADOW_PAD_X * 2.0 >= 300.0);
            // 弹层内容高 = 固定舞台高，容纳最多 4 个窗口行 + tooltip。
            assert_eq!(
                h_css - DOCK_POP_PAD_TOP - DOCK_POP_PAD_BOTTOM,
                DOCK_POP_STAGE_HEIGHT
            );
            // tooltip 底边偏移（DOCK_POP_GAP）落在窗口底部安全边距（PAD_BOTTOM）内，不被裁切。
            assert!(DOCK_POP_PAD_BOTTOM >= DOCK_POP_GAP);
            assert!(pop.left >= m.left && pop.right <= m.right);
            assert!(pop.top >= m.top && pop.bottom <= m.bottom);
        }
    }

    #[test]
    fn dock_pop_does_not_cover_pill_at_all_scales() {
        for scale in [1.0, 1.25, 1.5, 2.0] {
            let m = monitor_1080(scale);
            let pill = dock_pill_rect(
                m,
                scale,
                536.0,
                DOCK_HEIGHT,
                DockPosition::Center,
                WEATHER_WIDTH,
                TRAY_WIDTH,
            );
            let pop = dock_pop_window_rect_at(
                m,
                scale,
                536.0,
                DOCK_HEIGHT,
                DockPosition::Center,
                WEATHER_WIDTH,
                TRAY_WIDTH,
            );
            // 弹层底边（含 1px 取整余量）不低于胶囊顶边：不遮挡胶囊点击区。
            assert!(pop.bottom <= pill.top + 1);
            // 水平中心对齐胶囊。
            assert_eq!((pop.left + pop.right) / 2, (pill.left + pill.right) / 2);
        }
    }
}
#[cfg(test)]
#[test]
fn passive_tray_tip_rect_is_fixed_and_clipped_to_negative_origin_monitor() {
    for scale in [1.0, 1.25, 2.0] {
        let monitor = RectPx { left: -1920, top: -1080, right: 0, bottom: 0 };
        let frame = tray_tip_window_rect(monitor, scale);
        let maximal = tray_window_rect(monitor, scale, TRAY_MAX_WIDTH, DOCK_STAGE_MAX_HEIGHT);
        assert_eq!(frame.right, maximal.right.min(monitor.right));
        assert_eq!(frame.bottom, maximal.bottom.min(monitor.bottom));
        assert_eq!(frame.left, maximal.left.max(monitor.left));
        assert_eq!(frame.top, maximal.top.max(monitor.top));
        assert!(frame.width() > 0 && frame.height() > 0);
        // Neither actual tray measurements nor tooltip text participate.
        let compact = tray_window_rect(monitor, scale, 210.0, DOCK_HEIGHT);
        assert_ne!(frame, compact);
        assert_eq!(frame, tray_tip_window_rect(monitor, scale));
    }
}
