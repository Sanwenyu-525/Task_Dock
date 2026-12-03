//! 胶囊区域应用与 DWM 合成。

use super::*;

/// 应用胶囊区域：折叠 = 翼片多边形；展开 = 翼片 ∪ 面板（CombineRgn OR）。
/// 区域外不绘制、不接收鼠标；DPI/尺寸变化由外层 apply 重算。
/// 成功后用 GetWindowRgn **回读验证**：包围盒一致 + 轨道/面板中心在区域内 +
/// 间隙中点在区域外 + 外框缺角在区域外——SetWindowRgn 返回成功不代表区域内容正确。
#[cfg(windows)]
pub fn apply_capsule_pass(
    hwnd: isize,
    w: i32,
    h: i32,
    scale: f64,
    cap: CapsuleParams,
    dragging: bool,
) -> bool {
    use windows_sys::Win32::Foundation::POINT;
    use windows_sys::Win32::Graphics::Gdi::{
        CombineRgn, CreatePolygonRgn, DeleteObject, SetWindowRgn, RGN_ERROR, RGN_OR, WINDING,
    };

    let Some(set) = capsule_regions(w, h, scale, &cap) else {
        tracing::warn!(
            "胶囊区域几何退化（w={w} h={h} scale={scale} edge={}）",
            cap.edge
        );
        return false;
    };
    let stamp = CapsuleStamp {
        hwnd,
        width: w as u32,
        height: h as u32,
        scale_milli: (scale * 1000.0).round() as u32,
        params: cap,
    };
    // 缓存命中 + 回读校验：Moved / Focused(true) 等不改尺寸的事件也会走到这里，
    // 尺寸、DPI 与胶囊参数都没变时区域内容必然一致，不必重复 CreatePolygonRgn +
    // SetWindowRgn（重设同一区域会触发整窗失效并被系统重新裁剪）。系统重置区域
    // 或形态被外部改写时回读校验会失败，仍按原路径重建（保留失败恢复）。
    let stamp_current = {
        let cache = REGIONS.lock().unwrap_or_else(|e| e.into_inner());
        cache.capsule_is_current(&stamp)
    };
    // 拖拽中跳过 `GetWindowRgn` 回读：逐帧回读 + DWM 查询会让 DWM 反复重新合成。
    // 松手后的 `flush_deferred` 会完整回读一次并补写 DWM。
    let cached = stamp_current && (dragging || capsule_region_matches(hwnd, &set));
    drag_diag(hwnd, w, h, scale, dragging, stamp_current, !cached);
    if cached {
        if !dragging {
            apply_dwm(hwnd, dwm_rounded_for(MainRegionShape::Capsule));
        }
        return true;
    }
    let round =
        |r: &CapsuleRegionRect| support_rect_rgn(r.x, r.y, r.width, r.height, r.radius as f64);
    let applied = unsafe {
        let pts: Vec<POINT> = set
            .rail_polygon
            .iter()
            .map(|&(x, y)| POINT { x, y })
            .collect();
        let rgn = CreatePolygonRgn(pts.as_ptr(), pts.len() as i32, WINDING);
        if rgn.is_null() {
            false
        } else {
            let mut ok = true;
            if let Some(p) = set.panel {
                match round(&p) {
                    None => ok = false,
                    Some(pr) => {
                        if CombineRgn(rgn, rgn, pr, RGN_OR) == RGN_ERROR {
                            ok = false;
                        }
                        DeleteObject(pr as _);
                    }
                }
            }
            if !ok {
                DeleteObject(rgn as _);
                false
            } else if SetWindowRgn(hwnd as _, rgn, 1) == 0 {
                // 失败时区域未被系统接管，仍归调用方，必须释放。
                DeleteObject(rgn as _);
                false
            } else {
                true
            }
        }
    };
    // 拖拽中不做回读（见上）；只有写入成功才允许记为"已应用"，松手后 flush 复核。
    let verified = applied && (dragging || capsule_region_matches(hwnd, &set));
    tracing::debug!(
        hwnd,
        edge = cap.edge,
        expanded = cap.expanded,
        rail_x = set.rail.x,
        rail_y = set.rail.y,
        rail_w = set.rail.width,
        rail_h = set.rail.height,
        rail_pts = set.rail_polygon.len(),
        panel = set.panel.is_some(),
        applied,
        verified,
        "胶囊区域应用"
    );
    if verified {
        // 只有回读校验通过才记缓存：写入失败/被系统改写后下一次仍会完整重建。
        REGIONS
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .update_capsule(stamp);
    }
    // 胶囊态的可见外形只由 SetWindowRgn 定义，**绝不设置 DWMWCP_ROUND**（2026-11-02
    // 真机根因）：区域回读成功 ≠ DWM 合成层被裁。该窗口带 WS_CAPTION|WS_THICKFRAME
    // （tao 行为），ROUND 会让 DWM 在整个窗口矩形上绘制圆角系统边框 + 外部投影；
    // 窗口内部仍透明，浅色背景透出形成「大面积白板」观感——真机同刻 PrintWindow
    // 只有胶囊，CopyFromScreen 却是整窗轮廓 + 阴影（差异像素全部比背景更暗）。
    // 胶囊态保持主窗一致的 DONOTROUND 后，区域外暗像素/白簇/阴影全部归零，胶囊
    // 逐像素不变（证据：tmp/acceptance/docked-window-residual-fix/）。
    // 拖拽中跳过 DWM 写入（松手后的 flush 会补写）。
    if !dragging {
        apply_dwm(hwnd, dwm_rounded_for(MainRegionShape::Capsule));
    }
    verified
}

/// 回读验证胶囊区域：包围盒 + 关键点包含关系（±1px 容差）。
#[cfg(windows)]
pub fn capsule_region_matches(hwnd: isize, expect: &CapsuleRegionSet) -> bool {
    use windows_sys::Win32::Foundation::RECT;
    use windows_sys::Win32::Graphics::Gdi::{
        CreateRectRgn, DeleteObject, GetRgnBox, GetWindowRgn, PtInRegion,
    };

    let (left, top, right, bottom) = expect.bounds();
    unsafe {
        let rgn = CreateRectRgn(0, 0, 0, 0);
        if rgn.is_null() {
            return false;
        }
        let kind = GetWindowRgn(hwnd as _, rgn);
        let ok = kind != 0 && {
            let mut bounds = RECT {
                left: 0,
                top: 0,
                right: 0,
                bottom: 0,
            };
            let box_kind = GetRgnBox(rgn, &mut bounds);
            let bbox_ok = box_kind != 0
                && (bounds.left - left).abs() <= 1
                && (bounds.top - top).abs() <= 1
                && (bounds.right - (right + 1)).abs() <= 1
                && (bounds.bottom - (bottom + 1)).abs() <= 1;
            let (rx, ry) = expect.rail.center();
            let mut points_ok = PtInRegion(rgn, rx, ry) != 0;
            if let Some(p) = expect.panel {
                let (px, py) = p.center();
                points_ok &= PtInRegion(rgn, px, py) != 0;
            }
            if let Some((gx, gy)) = expect.gap_probe {
                points_ok &= PtInRegion(rgn, gx, gy) == 0;
            }
            // 缺角必须在区域外：证明裁的是翼片轮廓，不是外框矩形
            if let Some((nx, ny)) = expect.notch_probe {
                points_ok &= PtInRegion(rgn, nx, ny) == 0;
            }
            bbox_ok && points_ok
        };
        DeleteObject(rgn as _);
        ok
    }
}

/// 读取窗口的**实际**区域并与期望几何比对。系统重置区域、窗口缩放后缓存未更新、
/// 或圆角区域被替换成直角矩形时都会返回 false。
#[cfg(windows)]
pub fn region_is_current(hwnd: isize, w: i32, h: i32, r: i32) -> bool {
    use windows_sys::Win32::Foundation::RECT;
    use windows_sys::Win32::Graphics::Gdi::{
        CreateRectRgn, DeleteObject, GetRgnBox, GetWindowRgn, PtInRegion,
    };

    unsafe {
        let rgn = CreateRectRgn(0, 0, 0, 0);
        if rgn.is_null() {
            return false;
        }
        let kind = GetWindowRgn(hwnd as _, rgn);
        if kind == 0 {
            // 0 = ERROR：窗口当前没有区域
            DeleteObject(rgn as _);
            return false;
        }
        let mut bounds = RECT {
            left: 0,
            top: 0,
            right: 0,
            bottom: 0,
        };
        let box_kind = GetRgnBox(rgn, &mut bounds);
        // CreateRoundRectRgn(0,0,w+1,h+1) 的包围盒右/下为 w+1/h+1；
        // 留 1px 容差，既能识别旧尺寸，也不会因 API 的边界口径误判。
        let bounds_ok = box_kind != 0
            && bounds.left >= -1
            && bounds.top >= -1
            && (bounds.right - (w + 1)).abs() <= 1
            && (bounds.bottom - (h + 1)).abs() <= 1;
        // 区域被重置成直角矩形时 (1,1) 会在区域内；圆角区域必然裁掉它，
        // 而圆心 (r,r) 必须在区域内（确认不是把内容裁没了的退化区域）。
        let radius_ok = if r <= 1 {
            PtInRegion(rgn, 1, 1) != 0
        } else {
            PtInRegion(rgn, 1, 1) == 0 && PtInRegion(rgn, r, r) != 0
        };
        DeleteObject(rgn as _);
        bounds_ok && radius_ok
    }
}

#[cfg(windows)]
pub fn dwm_get_i32(hwnd: isize, attr: u32) -> Option<i32> {
    use windows_sys::Win32::Graphics::Dwm::DwmGetWindowAttribute;

    let mut value = 0i32;
    let hr = unsafe {
        DwmGetWindowAttribute(
            hwnd as _,
            attr,
            &mut value as *mut i32 as *mut std::ffi::c_void,
            std::mem::size_of::<i32>() as u32,
        )
    };
    (hr == 0).then_some(value)
}

#[cfg(windows)]
pub fn apply_dwm(hwnd: isize, rounded: bool) {
    use windows_sys::Win32::Graphics::Dwm::DwmSetWindowAttribute;

    const DWMWA_WINDOW_CORNER_PREFERENCE: u32 = 33;
    const DWMWA_BORDER_COLOR: u32 = 34;
    const DWMWCP_DONOTROUND: i32 = 1;
    const DWMWCP_ROUND: i32 = 2;
    const DWMWA_COLOR_NONE: u32 = 0xFFFF_FFFE;

    let mode = std::env::var("TASK_DOCK_WINDOW_DWM_CORNER").unwrap_or_default();
    let border_none = flag("TASK_DOCK_WINDOW_DWM_BORDER");

    if mode != "0" {
        let want: i32 = if mode == "dontround" || !rounded {
            DWMWCP_DONOTROUND
        } else {
            DWMWCP_ROUND
        };
        if dwm_get_i32(hwnd, DWMWA_WINDOW_CORNER_PREFERENCE) != Some(want) {
            unsafe {
                DwmSetWindowAttribute(
                    hwnd as _,
                    DWMWA_WINDOW_CORNER_PREFERENCE,
                    &want as *const i32 as *const std::ffi::c_void,
                    std::mem::size_of::<i32>() as u32,
                );
            }
        }
    }

    if border_none && dwm_get_i32(hwnd, DWMWA_BORDER_COLOR) != Some(DWMWA_COLOR_NONE as i32) {
        unsafe {
            DwmSetWindowAttribute(
                hwnd as _,
                DWMWA_BORDER_COLOR,
                &DWMWA_COLOR_NONE as *const u32 as *const std::ffi::c_void,
                std::mem::size_of::<u32>() as u32,
            );
        }
    }
}

/// 监听窗口销毁：清理该 hwnd 的区域缓存（主窗与弹窗共用，防句柄复用误判）。
pub fn watch_destroy<R: Runtime>(win: &WebviewWindow<R>) {
    let hwnd = win.hwnd().map(|h| h.0 as isize).ok();
    let w = win.clone();
    win.on_window_event(move |event| {
        if matches!(event, tauri::WindowEvent::Destroyed) {
            if let Some(hwnd) = hwnd {
                forget_window(hwnd);
            } else if let Ok(h) = w.hwnd() {
                forget_window(h.0 as isize);
            }
        }
    });
}

/// 启动后按延迟重算几次区域：窗口在启动阶段会经历「按模式尺寸 → 按记忆矩形 →
/// 前端布局稳定」多次变化，延迟重算能保证区域最终与窗口尺寸一致。
pub fn schedule_reapply<R: Runtime>(win: &WebviewWindow<R>) {
    let w = win.clone();
    tauri::async_runtime::spawn(async move {
        for delay_ms in [150u64, 500, 1200, 2500] {
            tokio::time::sleep(std::time::Duration::from_millis(delay_ms)).await;
            let _ = apply_on_main_thread(&w);
        }
    });
}
