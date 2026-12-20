//! 桌面层几何：桌面舱窗口在主屏工作区内的居中布局（纯函数，跨平台可测）。
//!
//! 全部输入为物理像素矩形与缩放系数；屏幕坐标沿用 Windows 虚拟屏约定。
//! 桌面舱尺寸使用固定逻辑像素（DIP），只随工作区夹取，不按屏幕宽度等比缩放。

/// 桌面舱默认宽高（DIP）。
pub const CABIN_WIDTH: f64 = 960.0;
pub const CABIN_HEIGHT: f64 = 600.0;
/// 桌面舱与工作区边缘的最小留白（DIP）。
pub const CABIN_MARGIN: f64 = 16.0;

/// 快速抽屉默认宽高（DIP）。
pub const DRAWER_WIDTH: f64 = 340.0;
pub const DRAWER_HEIGHT: f64 = 380.0;
/// 快速抽屉相对主屏工作区左/上角的默认偏移（DIP）：让开左侧分区胶囊与顶部胶囊。
pub const DRAWER_OFFSET_LEFT: f64 = 176.0;
pub const DRAWER_OFFSET_TOP: f64 = 72.0;
/// 快速抽屉与工作区边缘的最小留白（DIP）。
pub const DRAWER_MARGIN: f64 = 12.0;

/// DIP → 物理像素（四舍五入，至少 1）。
fn scale_px(dip: f64, scale: f64) -> i32 {
    ((dip * scale).round() as i32).max(1)
}

/// 桌面舱窗口矩形 `[left, top, right, bottom]`：在主屏工作区内居中；
/// 工作区读不到或非法时退回主屏矩形。宽高夹到工作区减去两侧留白。
pub fn cabin_window_rect(monitor: [i32; 4], work_area: Option<[i32; 4]>, scale: f64) -> [i32; 4] {
    let scale = if scale.is_finite() && scale > 0.0 {
        scale
    } else {
        1.0
    };
    let area = work_area
        .filter(|rect| rect[2] > rect[0] && rect[3] > rect[1])
        .unwrap_or(monitor);
    let margin = scale_px(CABIN_MARGIN, scale);
    let avail_w = (area[2] - area[0] - margin * 2).max(1);
    let avail_h = (area[3] - area[1] - margin * 2).max(1);
    let width = scale_px(CABIN_WIDTH, scale).min(avail_w).max(1);
    let height = scale_px(CABIN_HEIGHT, scale).min(avail_h).max(1);
    let left = area[0] + (area[2] - area[0] - width) / 2;
    let top = area[1] + (area[3] - area[1] - height) / 2;
    [left, top, left + width, top + height]
}

/// 快速抽屉窗口矩形 `[left, top, right, bottom]`：固定逻辑尺寸，靠近左侧分区胶囊，
/// 在主屏工作区内夹取（不越出工作区边缘）；工作区读不到或非法时退回主屏矩形。
pub fn drawer_window_rect(monitor: [i32; 4], work_area: Option<[i32; 4]>, scale: f64) -> [i32; 4] {
    let scale = if scale.is_finite() && scale > 0.0 {
        scale
    } else {
        1.0
    };
    let area = work_area
        .filter(|rect| rect[2] > rect[0] && rect[3] > rect[1])
        .unwrap_or(monitor);
    let margin = scale_px(DRAWER_MARGIN, scale);
    let avail_w = (area[2] - area[0] - margin * 2).max(1);
    let avail_h = (area[3] - area[1] - margin * 2).max(1);
    let width = scale_px(DRAWER_WIDTH, scale).min(avail_w).max(1);
    let height = scale_px(DRAWER_HEIGHT, scale).min(avail_h).max(1);
    let desired_left = area[0] + scale_px(DRAWER_OFFSET_LEFT, scale);
    let max_left = area[2] - margin - width;
    let left = desired_left.min(max_left).max(area[0] + margin);
    let desired_top = area[1] + scale_px(DRAWER_OFFSET_TOP, scale);
    let max_top = area[3] - margin - height;
    let top = desired_top.min(max_top).max(area[1] + margin);
    [left, top, left + width, top + height]
}

#[cfg(test)]
mod tests {
    use super::*;

    fn logical(rect: [i32; 4], scale: f64) -> [i32; 4] {
        rect
    }

    #[test]
    fn centers_fixed_logical_size_in_work_area() {
        let monitor = [0, 0, 1920, 1080];
        let work = Some([0, 0, 1920, 1040]);
        let rect = logical(cabin_window_rect(monitor, work, 1.0), 1.0);
        assert_eq!(rect, [480, 220, 1440, 820]);
    }

    #[test]
    fn scales_with_dpi_and_respects_reserved_bottom() {
        let monitor = [0, 0, 3200, 1800];
        // 2560×1440 逻辑屏、125% 缩放、底部预留 80 DIP（桌面壳 + 任务栏）。
        let work = Some([0, 0, 3200, 1700]);
        let rect = cabin_window_rect(monitor, work, 1.25);
        assert_eq!(rect[2] - rect[0], 1200); // 960 × 1.25
        assert_eq!(rect[3] - rect[1], 750); // 600 × 1.25
        assert!(rect[1] >= 0 && rect[3] <= 1700);
        assert_eq!((rect[0] + rect[2]) / 2, 1600);
        assert!((rect[1] + rect[3]) / 2 <= 850);
    }

    #[test]
    fn clamps_to_small_work_areas() {
        let monitor = [0, 0, 960, 540];
        let rect = cabin_window_rect(monitor, None, 1.0);
        // 小工作区仍保留 16 DIP 留白：928×508 居中 → 左右 / 上下各 16。
        assert_eq!(rect[0], 16);
        assert_eq!(rect[1], 16);
        assert_eq!(rect[2] - rect[0], 928); // 960 − 2 × 16
        assert_eq!(rect[3] - rect[1], 508);
    }

    #[test]
    fn falls_back_to_monitor_when_work_area_invalid() {
        let monitor = [0, 0, 1920, 1080];
        let rect = cabin_window_rect(monitor, Some([0, 0, 0, 0]), 1.0);
        assert_eq!(rect, [480, 240, 1440, 840]);
    }

    #[test]
    fn tolerates_invalid_scale() {
        let monitor = [0, 0, 1920, 1080];
        assert_eq!(
            cabin_window_rect(monitor, None, f64::NAN),
            cabin_window_rect(monitor, None, 1.0)
        );
        assert_eq!(
            cabin_window_rect(monitor, None, 0.0),
            cabin_window_rect(monitor, None, 1.0)
        );
    }

    #[test]
    fn drawer_sits_next_to_left_rail_inside_work_area() {
        let monitor = [0, 0, 1920, 1080];
        let rect = drawer_window_rect(monitor, Some([0, 0, 1920, 1040]), 1.0);
        assert_eq!(rect, [176, 72, 516, 452]);
    }

    #[test]
    fn drawer_scales_with_dpi_and_offsets_secondary_monitor() {
        let monitor = [0, 0, 3200, 1800];
        let rect = drawer_window_rect(monitor, Some([0, 0, 3200, 1700]), 1.25);
        assert_eq!(rect[2] - rect[0], 425); // 340 × 1.25
        assert_eq!(rect[3] - rect[1], 475); // 380 × 1.25
        assert_eq!(rect[0], 220); // 176 × 1.25
        assert_eq!(rect[1], 90); // 72 × 1.25

        let offset = drawer_window_rect([1920, 0, 3840, 1080], Some([1920, 0, 3840, 1040]), 1.0);
        assert_eq!(offset, [2096, 72, 2436, 452]);
    }

    #[test]
    fn drawer_clamps_to_small_work_areas_and_falls_back_to_monitor() {
        let monitor = [0, 0, 360, 300];
        let rect = drawer_window_rect(monitor, None, 1.0);
        assert_eq!(rect, [12, 12, 348, 288]);

        let invalid = drawer_window_rect([0, 0, 1920, 1080], Some([0, 0, 0, 0]), 1.0);
        assert_eq!(invalid, [176, 72, 516, 452]);

        let monitor = [0, 0, 1920, 1080];
        assert_eq!(
            drawer_window_rect(monitor, None, f64::NAN),
            drawer_window_rect(monitor, None, 1.0)
        );
        assert_eq!(
            drawer_window_rect(monitor, None, 0.0),
            drawer_window_rect(monitor, None, 1.0)
        );
    }
}
