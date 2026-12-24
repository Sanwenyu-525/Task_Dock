//! 桌面壳层布局几何集成测试：独立搜索面板默认尺寸居中且不越出屏幕。
//! 从 `desktop_shell::geometry` 单元测试迁出，保持 geometry.rs 在规模阈值内。

use task_dock_lib::desktop_shell::geometry::{
    flyout_window_rect, scale_px, FlyoutAnchor, RectPx, SEARCH_PANEL_SIZE,
};

#[test]
fn search_panel_defaults_to_center_and_stays_on_screen() {
    let m = RectPx { left: 0, top: 0, right: 2048, bottom: 1152 };
    let (w, h) = SEARCH_PANEL_SIZE;
    let panel = flyout_window_rect(m, 1.0, w, h, FlyoutAnchor::Center);
    assert_eq!((panel.left + panel.right) / 2, m.width() / 2);
    assert_eq!(panel.width(), scale_px(w, 1.0));
    assert!(panel.height() <= scale_px(h, 1.0));
    assert!(panel.left >= m.left && panel.right <= m.right);
    assert!(panel.top >= m.top && panel.bottom <= m.bottom);
}