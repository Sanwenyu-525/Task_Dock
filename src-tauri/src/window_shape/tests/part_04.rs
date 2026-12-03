//! 窗口形状测试分片 04/04。

use super::*;

#[test]
fn capsule_mode_is_hwnd_scoped() {
    set_capsule(100, Some(CAP));
    assert_eq!(capsule_for(100), Some(CAP));
    assert_eq!(capsule_for(200), None, "右键菜单弹窗不得继承主窗胶囊模式");
    set_capsule(100, None);
    assert_eq!(capsule_for(100), None);
}

/// **真实 Win32 窗口**上的区域应用与回读验证（无头、不可见窗口，不影响桌面）：
/// 验证 SetWindowRgn → GetWindowRgn 的真实行为链，四边矩形与回读一致。
/// 这是纯单元测试无法覆盖的 OS 层证据（真机 GUI 验收的补充，不替代）。
#[cfg(windows)]
#[test]
fn capsule_region_applies_and_verifies_on_real_win32_window() {
    use windows_sys::Win32::Foundation::HWND;
    use windows_sys::Win32::Graphics::Gdi::{CreateRoundRectRgn, DeleteObject, SetWindowRgn};
    use windows_sys::Win32::UI::WindowsAndMessaging::{
        CreateWindowExW, DefWindowProcW, DestroyWindow, RegisterClassW, WNDCLASSW, WS_POPUP,
    };

    // 注册极简窗口类（系统默认背景，不可见：不传 WS_VISIBLE）
    const CLASS_NAME: &[u16] = &[b'T' as u16, b'D' as u16, b'_' as u16, b'T' as u16, 0];
    unsafe {
        static REGISTERED: std::sync::Once = std::sync::Once::new();
        REGISTERED.call_once(|| {
            let wc = WNDCLASSW {
                style: 0,
                lpfnWndProc: Some(DefWindowProcW),
                cbClsExtra: 0,
                cbWndExtra: 0,
                hInstance: std::ptr::null_mut(),
                hIcon: std::ptr::null_mut(),
                hCursor: std::ptr::null_mut(),
                hbrBackground: std::ptr::null_mut(),
                lpszMenuName: std::ptr::null(),
                lpszClassName: CLASS_NAME.as_ptr(),
            };
            RegisterClassW(&wc);
        });

        let hwnd = CreateWindowExW(
            0,
            CLASS_NAME.as_ptr(),
            std::ptr::null(),
            WS_POPUP,
            -2000,
            -2000,
            476,
            504,
            std::ptr::null_mut(),
            std::ptr::null_mut(),
            std::ptr::null_mut(),
            std::ptr::null(),
        );
        assert!(!hwnd.is_null(), "CreateWindowExW 失败");

        // 真实 Win32 窗口上逐边应用「折叠 / 展开」区域并回读验证：
        // 折叠 = 单块翼片多边形；展开 = 轨道 ∪ 面板（CombineRgn OR），
        // 包围盒、两块中心、间隙中点、外框缺角都必须与几何一致。
        let apply_region = |edge: u8, expanded: bool| -> CapsuleRegionSet {
            use windows_sys::Win32::Foundation::POINT;
            use windows_sys::Win32::Graphics::Gdi::{CreatePolygonRgn, WINDING};
            // 默认 340 面板的最小窗口：垂直 404×476 / 水平 476×504；
            // 生产容器按最大宽度 480 预留（544×476 / 480×504），这里保留
            // 最小窗口口径以同时覆盖「刚好放下」的边界。
            let cap = CapsuleParams {
                edge,
                expanded,
                ..CAP
            };
            let (w, h) = if edge <= 1 { (404, 476) } else { (476, 504) };
            let set = capsule_regions(w, h, 1.0, &cap).unwrap();
            let pts: Vec<POINT> = set
                .rail_polygon
                .iter()
                .map(|&(x, y)| POINT { x, y })
                .collect();
            let rgn = CreatePolygonRgn(pts.as_ptr(), pts.len() as i32, WINDING);
            assert!(!rgn.is_null());
            if let Some(p) = set.panel {
                // 与生产路径一致：面板圆角用逐行像素支撑区域（不是 GDI 硬边椭圆）
                let pr = support_rect_rgn(p.x, p.y, p.width, p.height, p.radius as f64)
                    .expect("面板支撑区域");
                assert_ne!(
                    windows_sys::Win32::Graphics::Gdi::CombineRgn(
                        rgn,
                        rgn,
                        pr,
                        windows_sys::Win32::Graphics::Gdi::RGN_OR
                    ),
                    windows_sys::Win32::Graphics::Gdi::RGN_ERROR
                );
                DeleteObject(pr as _);
            }
            assert_ne!(SetWindowRgn(hwnd as _, rgn, 1), 0);
            assert!(
                capsule_region_matches(hwnd as isize, &set),
                "edge={edge} expanded={expanded} 回读验证失败"
            );
            set
        };

        // 四边折叠：只有轨道，外框尺寸随方向变化（主体 300 + 两侧肩部 88）
        let left = apply_region(0, false);
        assert_eq!((left.rail.width, left.rail.height), (56, 476));
        assert!(left.panel.is_none());
        let top = apply_region(2, false);
        assert_eq!(
            (top.rail.width, top.rail.height),
            (476, 56),
            "顶边必须横向 476×56"
        );

        // 四边展开：轨道 + 面板联合区域，间隙处不连通
        for edge in [0u8, 1, 2, 3] {
            let set = apply_region(edge, true);
            assert!(set.panel.is_some(), "edge={edge} 展开必须有面板");
            let (gx, gy) = set.gap_probe.unwrap();
            assert!(gx >= 0 && gy >= 0);
        }

        // 生产路径的重复 apply（Moved/Focused 高频事件会走到这里）：
        // 第一次重建并写缓存，第二次命中缓存但必须仍通过 GetWindowRgn 回读校验。
        let cap = CapsuleParams {
            edge: 3,
            expanded: true,
            ..CAP
        };
        assert!(apply_capsule_pass(hwnd as isize, 476, 504, 1.0, cap, false));
        assert!(
            apply_capsule_pass(hwnd as isize, 476, 504, 1.0, cap, false),
            "缓存命中后回读校验必须仍然成立"
        );

        // 清理：恢复无区域并销毁窗口
        let full = CreateRoundRectRgn(0, 0, 401, 485, 36, 36);
        SetWindowRgn(hwnd as _, full, 1);
        DeleteObject(full as _);
        DestroyWindow(hwnd as HWND);
    }
}

/// **OS 层行为验证**（2026-11-02 停靠胶囊残留修复的机制证据；真实 Win32 窗口、
/// 不可见、不影响桌面）：
///
/// 1. `SetWindowRgn` 设置的小区域（胶囊类 72×500）在
///    `SetWindowLongW(GWL_STYLE)` + `SetWindowPos(SWP_FRAMECHANGED)` 之后**不会被
///    重置**——排除「磁力层停靠/解除时改写样式会把区域打回整窗」这条怀疑；
/// 2. DWM 角偏好在带区域的窗口上可写可读（DONOTROUND=1 / ROUND=2），且写 DWM
///    属性不会清掉窗口区域——证明「区域」与「DWM 合成层」是两层，互不替代。
///
/// 这两条是「ROUND 只改 DWM 层、区域回读仍只有胶囊，但屏幕上是整窗系统边框 +
/// 投影」的结构性前提，纯几何单测算不出来。
#[cfg(windows)]
#[test]
fn window_region_survives_style_change_and_dwm_attributes() {
    use windows_sys::Win32::Foundation::{HWND, RECT};
    use windows_sys::Win32::Graphics::Dwm::DwmSetWindowAttribute;
    use windows_sys::Win32::Graphics::Gdi::{
        CreateRectRgn, DeleteObject, GetRgnBox, GetWindowRgn, PtInRegion, SetWindowRgn,
    };
    use windows_sys::Win32::UI::WindowsAndMessaging::{
        CreateWindowExW, DefWindowProcW, DestroyWindow, GetWindowLongW, RegisterClassW,
        SetWindowLongW, SetWindowPos, GWL_STYLE, SWP_FRAMECHANGED, SWP_NOACTIVATE, SWP_NOMOVE,
        SWP_NOSIZE, SWP_NOZORDER, WNDCLASSW, WS_MAXIMIZEBOX, WS_POPUP,
    };

    const CLASS_NAME: &[u16] = &[b'T' as u16, b'D' as u16, b'_' as u16, b'D' as u16, 0];
    const DWMWA_WINDOW_CORNER_PREFERENCE: u32 = 33;
    const EXPECT_BBOX: (i32, i32, i32, i32) = (438, 25, 510, 525);

    unsafe {
        static REGISTERED: std::sync::Once = std::sync::Once::new();
        REGISTERED.call_once(|| {
            let wc = WNDCLASSW {
                style: 0,
                lpfnWndProc: Some(DefWindowProcW),
                cbClsExtra: 0,
                cbWndExtra: 0,
                hInstance: std::ptr::null_mut(),
                hIcon: std::ptr::null_mut(),
                hCursor: std::ptr::null_mut(),
                hbrBackground: std::ptr::null_mut(),
                lpszMenuName: std::ptr::null(),
                lpszClassName: CLASS_NAME.as_ptr(),
            };
            RegisterClassW(&wc);
        });

        // 不可见窗口（不传 WS_VISIBLE），几何与真机胶囊容器同量级
        let hwnd = CreateWindowExW(
            0,
            CLASS_NAME.as_ptr(),
            std::ptr::null(),
            WS_POPUP,
            -2000,
            -2000,
            510,
            550,
            std::ptr::null_mut(),
            std::ptr::null_mut(),
            std::ptr::null_mut(),
            std::ptr::null(),
        );
        assert!(!hwnd.is_null(), "CreateWindowExW 失败");

        // 右侧轨道类区域（真机 box=438,25,510,525）
        let rgn = CreateRectRgn(EXPECT_BBOX.0, EXPECT_BBOX.1, EXPECT_BBOX.2, EXPECT_BBOX.3);
        assert!(!rgn.is_null());
        assert_ne!(SetWindowRgn(hwnd as _, rgn, 1), 0, "SetWindowRgn 失败");

        // 区域的包围盒 + 点包含关系（区域内/区域外各取一点）
        let read_bbox = || -> RECT {
            let probe = CreateRectRgn(0, 0, 0, 0);
            assert!(!probe.is_null());
            let kind = GetWindowRgn(hwnd as _, probe);
            assert_ne!(kind, 0, "窗口应带区域");
            let mut box_ = RECT {
                left: 0,
                top: 0,
                right: 0,
                bottom: 0,
            };
            assert_ne!(GetRgnBox(probe, &mut box_), 0, "GetRgnBox 失败");
            assert!(PtInRegion(probe, 500, 300) != 0, "轨道中心必须在区域内");
            assert!(PtInRegion(probe, 100, 300) == 0, "轨道外必须不在区域内");
            DeleteObject(probe as _);
            box_
        };
        let bbox = |r: RECT| (r.left, r.top, r.right, r.bottom);
        assert_eq!(bbox(read_bbox()), EXPECT_BBOX);

        // 磁力层停靠/解除路径：改写 GWL_STYLE 后必须 SWP_FRAMECHANGED 才生效
        let style = GetWindowLongW(hwnd as _, GWL_STYLE) as u32;
        assert_ne!(
            SetWindowLongW(hwnd as _, GWL_STYLE, (style | WS_MAXIMIZEBOX) as i32),
            0,
            "SetWindowLongW(GWL_STYLE) 失败"
        );
        SetWindowPos(
            hwnd as _,
            std::ptr::null_mut(),
            0,
            0,
            0,
            0,
            SWP_FRAMECHANGED | SWP_NOMOVE | SWP_NOSIZE | SWP_NOZORDER | SWP_NOACTIVATE,
        );
        assert_eq!(
            bbox(read_bbox()),
            EXPECT_BBOX,
            "样式变更 + SWP_FRAMECHANGED 不得重置窗口区域"
        );

        // DWM 角偏好：可写可读，且与窗口区域互不影响
        let set_corner = |want: i32| {
            let hr = DwmSetWindowAttribute(
                hwnd as _,
                DWMWA_WINDOW_CORNER_PREFERENCE,
                &want as *const i32 as *const std::ffi::c_void,
                std::mem::size_of::<i32>() as u32,
            );
            assert_eq!(hr, 0, "DwmSetWindowAttribute(corner={want}) 失败");
            assert_eq!(
                dwm_get_i32(hwnd as isize, DWMWA_WINDOW_CORNER_PREFERENCE),
                Some(want),
                "DWM 角偏好回读不一致"
            );
        };
        set_corner(1); // DWMWCP_DONOTROUND（生产策略）
        set_corner(2); // DWMWCP_ROUND（历史缺陷态）
        assert_eq!(
            bbox(read_bbox()),
            EXPECT_BBOX,
            "DWM 属性写入不得清掉/改变窗口区域"
        );
        set_corner(1); // 复位为生产策略，避免影响后续用例

        DestroyWindow(hwnd as HWND);
    }
}

/// 停靠期边框样式：只清 `WS_CAPTION | WS_THICKFRAME`，不得动其它样式位；
/// 还原时必须精确回到进入停靠前的边框位。
#[cfg(windows)]
#[test]
fn frame_style_helpers_only_touch_frame_bits() {
    use windows_sys::Win32::UI::WindowsAndMessaging::{
        WS_CAPTION, WS_MAXIMIZEBOX, WS_MINIMIZEBOX, WS_SYSMENU, WS_THICKFRAME, WS_VISIBLE,
    };

    let style =
        WS_VISIBLE | WS_SYSMENU | WS_CAPTION | WS_THICKFRAME | WS_MINIMIZEBOX | WS_MAXIMIZEBOX;
    let bare = borderless_style(style);
    assert_eq!(frame_bits(bare), 0, "停靠样式必须没有 CAPTION/THICKFRAME");
    assert_ne!(bare & WS_VISIBLE, 0, "可见性必须保留");
    assert_ne!(bare & WS_SYSMENU, 0, "系统菜单位不归边框逻辑管");
    assert_ne!(bare & WS_MINIMIZEBOX, 0, "最小化位必须保留");
    assert_ne!(
        bare & WS_MAXIMIZEBOX,
        0,
        "最大化位由 magnetic/贴靠逻辑管理，不得被边框逻辑清除"
    );
    assert_eq!(
        restored_style(bare, frame_bits(style)),
        style,
        "还原后必须与停靠前逐位一致"
    );
    // 进入停靠前就没有边框（无边框窗口）：还原也不得凭空加边框
    assert_eq!(restored_style(bare, 0), bare);
}

/// 真实 Win32 窗口上的边框样式切换（OS 层证据）：
/// 停靠形态清掉 CAPTION/THICKFRAME 后回读必须为空，解除停靠后必须恢复；
/// 窗口矩形不得因样式切换而改变（胶囊几何契约）。不可见窗口，不影响桌面。
#[cfg(windows)]
#[test]
fn borderless_frame_toggles_real_window_style() {
    use windows_sys::Win32::Foundation::HWND;
    use windows_sys::Win32::UI::WindowsAndMessaging::{
        CreateWindowExW, DefWindowProcW, DestroyWindow, GetWindowLongW, GetWindowRect,
        RegisterClassW, SetWindowLongW, GWL_STYLE, WNDCLASSW, WS_CAPTION, WS_POPUP, WS_THICKFRAME,
    };

    const CLASS_NAME: &[u16] = &[
        b'T' as u16,
        b'D' as u16,
        b'_' as u16,
        b'F' as u16,
        b'R' as u16,
        0,
    ];
    unsafe {
        static REGISTERED: std::sync::Once = std::sync::Once::new();
        REGISTERED.call_once(|| {
            let wc = WNDCLASSW {
                style: 0,
                lpfnWndProc: Some(DefWindowProcW),
                cbClsExtra: 0,
                cbWndExtra: 0,
                hInstance: std::ptr::null_mut(),
                hIcon: std::ptr::null_mut(),
                hCursor: std::ptr::null_mut(),
                hbrBackground: std::ptr::null_mut(),
                lpszMenuName: std::ptr::null(),
                lpszClassName: CLASS_NAME.as_ptr(),
            };
            RegisterClassW(&wc);
        });

        let hwnd = CreateWindowExW(
            0,
            CLASS_NAME.as_ptr(),
            std::ptr::null(),
            WS_POPUP | WS_CAPTION | WS_THICKFRAME,
            -2000,
            -2000,
            404,
            476,
            std::ptr::null_mut(),
            std::ptr::null_mut(),
            std::ptr::null_mut(),
            std::ptr::null(),
        );
        assert!(!hwnd.is_null(), "CreateWindowExW 失败");
        let hwnd = hwnd as isize;

        let original = GetWindowLongW(hwnd as _, GWL_STYLE) as u32;
        assert_ne!(frame_bits(original), 0, "前置：窗口应带可缩放边框");
        let rect_before = {
            let mut r = windows_sys::Win32::Foundation::RECT {
                left: 0,
                top: 0,
                right: 0,
                bottom: 0,
            };
            assert_ne!(GetWindowRect(hwnd as _, &mut r), 0);
            (r.left, r.top, r.right, r.bottom)
        };

        set_borderless_frame(hwnd, true);
        let bare = GetWindowLongW(hwnd as _, GWL_STYLE) as u32;
        assert_eq!(frame_bits(bare), 0, "停靠期必须没有系统边框（白边根因）");
        // 幂等：重复进入停靠不得再次改动样式
        set_borderless_frame(hwnd, true);
        assert_eq!(GetWindowLongW(hwnd as _, GWL_STYLE) as u32, bare);

        set_borderless_frame(hwnd, false);
        let restored = GetWindowLongW(hwnd as _, GWL_STYLE) as u32;
        assert_eq!(
            frame_bits(restored),
            frame_bits(original),
            "解除停靠后必须恢复原始边框位"
        );
        // 只动边框位：其它样式位与原始值一致
        assert_eq!(
            restored & !FRAME_MASK,
            original & !FRAME_MASK,
            "边框切换不得改动其它样式位"
        );

        let rect_after = {
            let mut r = windows_sys::Win32::Foundation::RECT {
                left: 0,
                top: 0,
                right: 0,
                bottom: 0,
            };
            assert_ne!(GetWindowRect(hwnd as _, &mut r), 0);
            (r.left, r.top, r.right, r.bottom)
        };
        assert_eq!(
            rect_before, rect_after,
            "边框切换不得改变窗口矩形（胶囊几何契约）"
        );
        assert!(
            FRAME_BITS
                .lock()
                .unwrap_or_else(|e| e.into_inner())
                .get(&hwnd)
                .is_none(),
            "解除停靠后不得残留保存的边框位"
        );

        // 兜底复位：测试中途失败也不把窗口留在无边框态
        let _ = SetWindowLongW(hwnd as _, GWL_STYLE, original as i32);
        DestroyWindow(hwnd as HWND);
    }
}
