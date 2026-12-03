use super::super::projection_layout::{
    bottom_client_height, nav_webview_physical, side_client_width,
};
use super::*;

fn binding(session_id: &str, scrcpy: isize, toolbar: isize) -> ProjectionWindowBinding {
    ProjectionWindowBinding {
        session_id: session_id.into(),
        scrcpy_hwnd: scrcpy,
        toolbar_hwnd: toolbar,
        monitor_id: String::new(),
        dpi: 96,
        mode: ProjectionWindowMode::Normal,
        toolbar_locked: false,
    }
}

fn portrait_video() -> LayoutSize {
    LayoutSize {
        w: 1080.0,
        h: 2400.0,
    }
}

#[test]
fn session_toolbar_binding_uses_session_key() {
    let registry = ProjectionWindowRegistry {
        map: Mutex::new(HashMap::new()),
    };
    registry.insert_binding(binding("session-a", 0x100, 0x200));
    assert_eq!(registry.toolbar_hwnd("session-a"), Some(0x200));
    assert_eq!(registry.scrcpy_hwnd("session-a"), Some(0x100));
    assert!(registry.toolbar_hwnd("session-b").is_none());
}

#[test]
fn session_toolbar_isolation_keeps_two_sessions_apart() {
    let registry = ProjectionWindowRegistry {
        map: Mutex::new(HashMap::new()),
    };
    registry.insert_binding(binding("a", 0x10, 0x20));
    registry.insert_binding(binding("b", 0x30, 0x40));
    registry.remove("a");
    assert_eq!(registry.toolbar_hwnd("b"), Some(0x40));
    assert!(registry.toolbar_hwnd("a").is_none());
}

#[test]
fn destroy_toolbar_is_idempotent() {
    let registry = ProjectionWindowRegistry {
        map: Mutex::new(HashMap::new()),
    };
    registry.insert_binding(binding("idempotent", 0x1, 0));
    assert!(registry.cleanup("idempotent"));
    assert!(!registry.cleanup("idempotent"));
}

#[test]
fn resolve_session_by_hwnd_matches_scrcpy_or_toolbar() {
    let registry = ProjectionWindowRegistry {
        map: Mutex::new(HashMap::new()),
    };
    registry.insert_binding(binding("by-hwnd", 0xAAA, 0xBBB));
    assert_eq!(
        registry.resolve_session_by_hwnd(0xAAA).as_deref(),
        Some("by-hwnd")
    );
    assert_eq!(
        registry.resolve_session_by_hwnd(0xBBB).as_deref(),
        Some("by-hwnd")
    );
    assert!(registry.resolve_session_by_hwnd(0xCCC).is_none());
}

#[test]
fn window_titles_never_leak_internal_identity() {
    let title = build_projection_window_title("V2323A", ProjectionType::Mirror, None);
    assert_eq!(title, "TaskDock · V2323A · 屏幕镜像");
    assert!(!title.contains("Task Dock"));
    let virtual_title =
        build_projection_window_title("V2323A", ProjectionType::Virtual, Some("设置"));
    assert_eq!(virtual_title, "TaskDock · V2323A · 设置");
    let fallback = build_projection_window_title("", ProjectionType::Virtual, None);
    assert_eq!(fallback, "TaskDock · Android · 独立虚拟屏");
}

#[test]
fn decide_update_snaps_side_width_on_first_attach_and_rotation() {
    // scrcpy 初始/旋转后客户区 == 视频纵横比（无余量）→ Side 需要扩宽。
    let client = LayoutSize {
        w: 577.0,
        h: 1282.0,
    };
    let (mode, target) = decide_projection_update(
        client,
        portrait_video(),
        120,
        false,
        Some(4000.0),
        Some(2000.0),
    );
    assert_eq!(mode, ProjectionLayoutMode::Side);
    let needed = side_client_width(portrait_video(), client.h, 120);
    assert!((target.w - needed).abs() < 0.5, "target={}", target.w);
    assert!((target.h - client.h).abs() < 0.5, "高度保留用户值");
}

#[test]
fn decide_update_keeps_side_without_resize_after_snap() {
    let client_h = 1282.0;
    let snapped_w = side_client_width(portrait_video(), client_h, 120);
    let client = LayoutSize {
        w: snapped_w,
        h: client_h,
    };
    let (mode, target) = decide_projection_update(
        client,
        portrait_video(),
        120,
        false,
        Some(4000.0),
        Some(2000.0),
    );
    assert_eq!(mode, ProjectionLayoutMode::Side);
    assert!((target.w - client.w).abs() <= 2.0, "已吸附宽度不再抖动");
    assert!((target.h - client.h).abs() < 0.5);
}

#[test]
fn decide_update_switches_to_bottom_when_width_shrinks() {
    // 宽度不足以放 Side → Bottom：高度吸附到「视频高 + 2×底部条带」。
    let client = LayoutSize { w: 620.0, h: 900.0 };
    let (mode, target) = decide_projection_update(
        client,
        portrait_video(),
        120,
        false,
        Some(700.0),
        Some(4000.0),
    );
    assert_eq!(mode, ProjectionLayoutMode::Bottom);
    let needed_h = bottom_client_height(portrait_video(), client.w, 120);
    assert!((target.h - needed_h).abs() < 0.5, "target={}", target.h);
    assert!((target.w - client.w).abs() < 0.5);
}

#[test]
fn decide_update_compact_when_height_capped() {
    let client = LayoutSize { w: 620.0, h: 900.0 };
    let needed_h = bottom_client_height(portrait_video(), client.w, 120);
    let (mode, target) = decide_projection_update(
        client,
        portrait_video(),
        120,
        false,
        Some(700.0),
        Some(needed_h - 1.0),
    );
    assert_eq!(mode, ProjectionLayoutMode::Compact);
    assert!((target.w - client.w).abs() < 0.5 && (target.h - client.h).abs() < 0.5);
}

#[test]
fn decide_update_respects_os_managed_window() {
    // 最大化/全屏：不吸附，模式固定 Side，尺寸原样返回。
    let client = LayoutSize {
        w: 2560.0,
        h: 1300.0,
    };
    let (mode, target) = decide_projection_update(
        client,
        portrait_video(),
        120,
        true,
        Some(2560.0),
        Some(1300.0),
    );
    assert_eq!(mode, ProjectionLayoutMode::Side);
    assert!((target.w - client.w).abs() < 0.5 && (target.h - client.h).abs() < 0.5);
}

#[test]
fn side_target_fits_nav_webview_budget() {
    // Side 吸附宽度 = 视频宽 + 2×导航 WebView（含 Tooltip 溢出区），
    // 导航子窗口有容身之处且不挤压视频。
    let client_h = 1282.0;
    let needed = side_client_width(portrait_video(), client_h, 120);
    let video_w = client_h * (1080.0 / 2400.0);
    let spare = needed - video_w;
    let webview = nav_webview_physical(120);
    assert!(
        (spare - 2.0 * webview).abs() < 0.5,
        "spare={spare} webview={webview}"
    );
}

#[test]
fn projection_layout_cache_tracks_outer_changes() {
    let mut cache = LayoutCache::default();
    assert!(cache.outer_changed((1000, 1400)), "首次观察视为变化");
    assert!(!cache.outer_changed((1000, 1400)), "相同尺寸不算变化");
    assert!(cache.outer_changed((1000, 1300)), "尺寸变化要上报");
}
