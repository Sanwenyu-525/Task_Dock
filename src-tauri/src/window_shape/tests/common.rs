//! 窗口形状测试共享几何夹具。

use super::*;

pub(crate) fn stamp(hwnd: isize, w: u32, h: u32, r: u32, scale_milli: u32) -> RegionStamp {
    RegionStamp {
        hwnd,
        width: w,
        height: h,
        radius: r,
        scale_milli,
        corner: 2000,
    }
}

pub(crate) fn container_physical(css: i32, scale: f64) -> i32 {
    ((css as f64) * scale).round().max(1.0) as i32
}

pub(crate) fn poly_contains(poly: &[(i32, i32)], px: i32, py: i32) -> bool {
    let mut inside = false;
    let n = poly.len();
    for i in 0..n {
        let a = poly[i];
        let b = poly[(i + n - 1) % n];
        if (a.1 > py) != (b.1 > py) {
            let x = (b.0 - a.0) as f64 * (py - a.1) as f64 / (b.1 - a.1) as f64 + a.0 as f64;
            if (px as f64) < x {
                inside = !inside;
            }
        }
    }
    inside
}

pub(crate) const POPUP_16: PendingShape = PendingShape {
    target: ShapeTarget::Popup,
    radius_milli: 16_000,
    corner_milli: 2_000,
};

pub(crate) const MAIN_18: PendingShape = PendingShape {
    target: ShapeTarget::Main,
    radius_milli: 18_000,
    corner_milli: 2_000,
};

pub(crate) const CAP: CapsuleParams = CapsuleParams {
    edge: 0,
    thickness_css: 56,
    length_css: 300,
    panel_w_css: CAPSULE_PANEL_WIDTH_CSS,
    expanded: false,
    tab: false,
};
/// 胶囊容器（前端在停靠时把窗口撑到该尺寸；按面板最大宽度 480 预留）：
/// 垂直停靠 56+8+480 = 544 × 476（高 = 轨道外框 476 > 面板 440）。
pub(crate) const CONTAINER_W: i32 = 544;
pub(crate) const CONTAINER_H: i32 = 476;
/// 水平停靠容器：宽 max(轨道外框 476, 面板最大宽 480) = 480，
/// 高 56+8+440 = 504。
pub(crate) const CONTAINER_W_HORIZ: i32 = 480;
pub(crate) const CONTAINER_H_HORIZ: i32 = 504;
