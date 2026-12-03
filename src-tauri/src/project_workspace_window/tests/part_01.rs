//! 文件工作空间测试分片 01/03。

use super::*;

#[test]
fn blur_collapse_minimizes_when_user_switches_to_regular_app() {
    // 语义基线：点击普通应用/桌面仍然收起（浮层语义不变）。
    let probe = regular_probe();
    assert_eq!(
        decide_blur_collapse(Some(&probe), false, false, false, true),
        BlurCollapseDecision::Minimize
    );
}

#[test]
fn blur_collapse_skips_own_process_windows() {
    // 原生文件对话框、快速捕获、右键菜单、通知等自身窗口不收起。
    let probe = ForegroundProbe {
        own_process: true,
        exe: "task-dock.exe".into(),
        class_name: "Tauri Window".into(),
        ..regular_probe()
    };
    assert_eq!(
        decide_blur_collapse(Some(&probe), false, false, false, true),
        BlurCollapseDecision::Skip("own-process-window")
    );
}

#[test]
fn blur_collapse_skips_toolwindow_overlay() {
    // Snipaste 等截图工具的选区覆盖层：全屏 TOOLWINDOW 临时浮层不收起。
    let probe = ForegroundProbe {
        ex_toolwindow: true,
        ex_layered: true,
        ex_topmost: true,
        covers_monitor: true,
        class_name: "Qt5152QWindowToolSaveBits".into(),
        ..regular_probe()
    };
    assert_eq!(
        decide_blur_collapse(Some(&probe), false, false, false, true),
        BlurCollapseDecision::Skip("toolwindow-fullscreen-overlay")
    );
}

#[test]
fn blur_collapse_still_minimizes_for_taskbar_like_toolwindow() {
    // 实测边界：任务栏 Shell_TrayWnd 的扩展样式是 TOOLWINDOW+TOPMOST（0x88），
    // 但不覆盖整块显示器。点击任务栏属于「离开工作台」，不能按浮层保持。
    let probe = ForegroundProbe {
        ex_toolwindow: true,
        ex_topmost: true,
        covers_monitor: false,
        class_name: "Shell_TrayWnd".into(),
        ..regular_probe()
    };
    assert_eq!(
        decide_blur_collapse(Some(&probe), false, false, false, true),
        BlurCollapseDecision::Minimize
    );
}

#[test]
fn blur_collapse_skips_noactivate_overlay() {
    // 不接收激活的覆盖层（部分录屏/贴图工具）：即使拿到前台也不收起。
    let probe = ForegroundProbe {
        ex_noactivate: true,
        ex_layered: true,
        ex_topmost: true,
        ..regular_probe()
    };
    assert_eq!(
        decide_blur_collapse(Some(&probe), false, false, false, true),
        BlurCollapseDecision::Skip("noactivate-overlay")
    );
}

#[test]
fn blur_collapse_skips_topmost_fullscreen_without_toolwindow() {
    // 未带 TOOLWINDOW 的置顶全屏浮层（部分截图录屏工具的实现）。
    let probe = ForegroundProbe {
        ex_topmost: true,
        covers_monitor: true,
        ..regular_probe()
    };
    assert_eq!(
        decide_blur_collapse(Some(&probe), false, false, false, true),
        BlurCollapseDecision::Skip("topmost-fullscreen-overlay")
    );
}

#[test]
fn blur_collapse_still_minimizes_for_topmost_window_not_fullscreen() {
    // 置顶小窗（画中画/悬浮播放器）不是覆盖层：保持「点击窗口外即收起」。
    let probe = ForegroundProbe {
        ex_topmost: true,
        covers_monitor: false,
        ..regular_probe()
    };
    assert_eq!(
        decide_blur_collapse(Some(&probe), false, false, false, true),
        BlurCollapseDecision::Minimize
    );
}

#[test]
fn blur_collapse_skips_cloaked_windows() {
    // UWP 挂起等系统隐身窗口不可交互，不能当成「用户去了别处」。
    let probe = ForegroundProbe {
        cloaked: true,
        ..regular_probe()
    };
    assert_eq!(
        decide_blur_collapse(Some(&probe), false, false, false, true),
        BlurCollapseDecision::Skip("cloaked-window")
    );
}

#[test]
fn blur_collapse_skips_when_foreground_unknown() {
    // 探测失败（过渡态）不臆断用户离开。
    assert_eq!(
        decide_blur_collapse(None, false, false, false, true),
        BlurCollapseDecision::Skip("foreground-unknown")
    );
}

#[test]
fn blur_collapse_window_state_matrix_wins_over_foreground() {
    // 复核期间重新获焦 / 用户主动最小化 / 期间置顶 / 已隐藏：都不收起，
    // 且优先于前台分类（即使前台是普通应用窗口）。
    let probe = regular_probe();
    assert_eq!(
        decide_blur_collapse(Some(&probe), true, false, false, true),
        BlurCollapseDecision::Skip("refocused")
    );
    assert_eq!(
        decide_blur_collapse(Some(&probe), false, true, false, true),
        BlurCollapseDecision::Skip("already-minimized")
    );
    assert_eq!(
        decide_blur_collapse(Some(&probe), false, false, true, true),
        BlurCollapseDecision::Skip("always-on-top")
    );
    assert_eq!(
        decide_blur_collapse(Some(&probe), false, false, false, false),
        BlurCollapseDecision::Skip("hidden")
    );
}

#[test]
fn blur_collapse_rapid_switch_uses_latest_foreground_classification() {
    // 快速切换：同一窗口状态，不同前台目标得到不同决策（分类无缓存/无粘滞）。
    let overlay = ForegroundProbe {
        ex_toolwindow: true,
        covers_monitor: true,
        ..regular_probe()
    };
    assert_eq!(
        decide_blur_collapse(Some(&overlay), false, false, false, true),
        BlurCollapseDecision::Skip("toolwindow-fullscreen-overlay")
    );
    assert_eq!(
        decide_blur_collapse(Some(&regular_probe()), false, false, false, true),
        BlurCollapseDecision::Minimize
    );
}

#[test]
fn workbench_open_plan_reuses_the_single_workspace_window() {
    // 唯一性判定：标签已存在只能聚焦，绝不允许再建第二个完整工作台。
    assert_eq!(plan_workbench_open(true), WorkbenchOpenPlan::FocusExisting);
    assert_eq!(plan_workbench_open(false), WorkbenchOpenPlan::CreateNew);
    assert_eq!(WINDOW_LABEL, "workspace", "工作台标签是跨入口共享契约");
}

#[test]
fn startup_reveal_is_not_pending_by_default() {
    // 只有启动路径会挂起显示请求；手动打开/已有窗口必须立即可见。
    assert!(!STARTUP_REVEAL.load(Ordering::SeqCst));
}

#[test]
fn clamp_geometry_keeps_window_inside_work_area() {
    let (size, pos) = clamp_into_area(
        area(),
        WorkspaceGeometry {
            x: -3000,
            y: -500,
            w: 4000,
            h: 2000,
            maximized: false,
        },
        1.0,
    );
    assert!(size.width as i32 <= area().width);
    assert!(size.height as i32 <= area().height);
    assert!(pos.x >= area().x);
    assert!(pos.y >= area().y);
    assert!(pos.x + size.width as i32 <= area().x + area().width);
    assert!(pos.y + size.height as i32 <= area().y + area().height);
}

#[test]
fn clamp_geometry_preserves_valid_position_and_size() {
    let rect = WorkspaceGeometry {
        x: -1800,
        y: 100,
        w: 1000,
        h: 700,
        maximized: false,
    };
    let (size, pos) = clamp_into_area(area(), rect, 1.0);
    assert_eq!(size.width, 1000);
    assert_eq!(size.height, 700);
    assert_eq!(pos.x, -1800);
    assert_eq!(pos.y, 100);
}

#[test]
fn clamp_geometry_applies_min_size_in_dip_at_scale() {
    // 125% 缩放：保存的 1000×700 物理 = 800×560 DIP，低于 960×600 DIP 最小尺寸。
    // 必须放大到 1200×750 物理（= 960×600 DIP），不能把 1000×700 原样恢复。
    let rect = WorkspaceGeometry {
        x: 10,
        y: 10,
        w: 1000,
        h: 700,
        maximized: false,
    };
    let (size, _pos) = clamp_into_area(area(), rect, 1.25);
    assert_eq!(size.width, 1200);
    assert_eq!(size.height, 750);
}

#[test]
fn clamp_geometry_respects_small_work_area_at_scale() {
    // 800×600 工作区（少量像素的远程桌面）：最小尺寸必须降到可用区，
    // 而不是把 960×600 的 DIP 最小值强行塞进去。
    let small = WorkArea {
        x: 0,
        y: 0,
        width: 1024,
        height: 768,
    };
    let rect = WorkspaceGeometry {
        x: 0,
        y: 0,
        w: 4000,
        h: 3000,
        maximized: false,
    };
    let (size, pos) = clamp_into_area(small, rect, 1.0);
    assert!(size.width <= 1024);
    assert!(size.height <= 768);
    assert!(pos.x + size.width as i32 <= 1024);
    assert!(pos.y + size.height as i32 <= 768);
}

#[test]
fn clamp_geometry_tiny_area_never_exceeds_physical_area() {
    // 320×240 物理工作区（scale 100%）：保存的超大矩形收敛后必须留在工作区内，
    // 最小尺寸跟随可用区，不得把 960×600 DIP 塞进来越界。
    let tiny = WorkArea {
        x: 0,
        y: 0,
        width: 320,
        height: 240,
    };
    let rect = WorkspaceGeometry {
        x: 0,
        y: 0,
        w: 4000,
        h: 3000,
        maximized: false,
    };
    let (size, pos) = clamp_into_area(tiny, rect, 1.0);
    assert!(size.width <= 320);
    assert!(size.height <= 240);
    assert!(pos.x + size.width as i32 <= 320);
    assert!(pos.y + size.height as i32 <= 240);
    assert_eq!((size.width, size.height), (296, 216));
}

#[test]
fn clamp_geometry_tiny_area_at_scale_does_not_double_convert() {
    // 400×300 物理 @125% = 320×240 DIP：DIP↔物理只在边界换算一次，
    // 物理最小尺寸 = round(min_dip × scale)，仍 ≤ 物理工作区。
    let tiny = WorkArea {
        x: 0,
        y: 0,
        width: 400,
        height: 300,
    };
    let rect = WorkspaceGeometry {
        x: 0,
        y: 0,
        w: 4000,
        h: 3000,
        maximized: false,
    };
    let (size, pos) = clamp_into_area(tiny, rect, 1.25);
    assert!(size.width <= 400);
    assert!(size.height <= 300);
    assert!(pos.x + size.width as i32 <= 400);
    assert!(pos.y + size.height as i32 <= 300);
    assert_eq!((size.width, size.height), (370, 270));
}

#[test]
fn clamp_geometry_raises_below_min_but_caps_to_area() {
    // 保存矩形小于最小尺寸：抬到最小；极小工作区下抬升仍被可用区封顶。
    let tiny = WorkArea {
        x: 0,
        y: 0,
        width: 320,
        height: 240,
    };
    let rect = WorkspaceGeometry {
        x: 0,
        y: 0,
        w: 10,
        h: 10,
        maximized: false,
    };
    let (size, _pos) = clamp_into_area(tiny, rect, 1.0);
    assert!(size.width >= 296);
    assert!(size.height >= 216);
    assert!(size.width <= 320);
    assert!(size.height <= 240);
}
