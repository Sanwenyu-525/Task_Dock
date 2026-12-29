//! 任务视图纯函数单测（拆分自 `taskview.rs`）。

use super::*;

#[test]
fn ignores_system_classes_and_host_exes() {
    assert!(is_ignored_class("Progman"));
    assert!(is_ignored_class("Shell_TrayWnd"));
    assert!(!is_ignored_class("Chrome_WidgetWin_1"));
    assert!(is_ignored_exe(r"C:\Windows\System32\SearchHost.exe"));
    assert!(is_ignored_exe(r"C:\Windows\System32\TextInputHost.exe"));
    assert!(!is_ignored_exe(r"C:\Program Files\Chrome\chrome.exe"));
}

#[test]
fn friendly_name_maps_known_apps_and_falls_back() {
    assert_eq!(
        friendly_name(r"C:\Program Files\Google\Chrome\Application\chrome.exe", "标签页"),
        "Google Chrome"
    );
    assert_eq!(friendly_name("", "未命名 - 记事本"), "未命名 - 记事本");
    assert_eq!(friendly_name(r"D:\Apps\WeChat.exe", ""), "微信");
    assert_eq!(friendly_name(r"D:\Apps\MysteryApp.exe", ""), "Mysteryapp");
}

#[test]
fn thumbnail_fits_inside_limit() {
    assert_eq!(fit_thumbnail(1920, 1080), (480, 270));
    assert_eq!(fit_thumbnail(800, 600), (360, 270));
    assert_eq!(fit_thumbnail(0, 0), (480, 270));
    let (w, h) = fit_thumbnail(400, 800);
    assert!(w <= 480 && h <= 270);
}

#[test]
fn title_truncates_with_ellipsis() {
    assert_eq!(truncate_title("记事本", 10), "记事本");
    assert_eq!(truncate_title("一二三四五六七八九十十一十二", 8), "一二三四五六七…");
}

#[test]
fn grid_columns_clamp_and_scale() {
    assert_eq!(grid_columns(1200.0, 280.0, 16.0), 4);
    assert_eq!(grid_columns(320.0, 280.0, 16.0), 2);
    assert_eq!(grid_columns(3000.0, 280.0, 16.0), 6);
    assert_eq!(grid_columns(0.0, 280.0, 16.0), 2);
}

#[test]
fn sort_keeps_z_order_and_foreground_first() {
    let windows = vec![
        TaskViewWindow {
            hwnd: 2,
            title: "B".into(),
            app_name: "B".into(),
            exe_path: None,
            is_foreground: false,
            is_minimized: false,
            thumbnail_data_url: None,
        },
        TaskViewWindow {
            hwnd: 1,
            title: "A".into(),
            app_name: "A".into(),
            exe_path: None,
            is_foreground: true,
            is_minimized: false,
            thumbnail_data_url: None,
        },
    ];
    let sorted = sort_by_z_order(windows);
    assert_eq!(sorted[0].hwnd, 1);
    assert_eq!(sorted[1].hwnd, 2);
}

#[test]
fn sort_preserves_native_z_order_not_hwnd_numeric_order() {
    let window = |hwnd, is_foreground| TaskViewWindow {
        hwnd,
        title: String::new(),
        app_name: String::new(),
        exe_path: None,
        is_foreground,
        is_minimized: false,
        thumbnail_data_url: None,
    };
    let input = vec![
        window(90, false),
        window(4, false),
        window(20, true),
        window(2, false),
    ];
    assert_eq!(
        sort_by_z_order(input)
            .iter()
            .map(|window| window.hwnd)
            .collect::<Vec<_>>(),
        vec![20, 90, 4, 2],
    );
}

#[test]
fn taskview_activation_needs_confirmed_foreground() {
    use crate::navigation::window_manager::{FocusOutcome, FocusError};
    assert!(confirmed_taskview_activation(Ok(FocusOutcome::Confirmed)).is_ok());
    assert!(confirmed_taskview_activation(Ok(FocusOutcome::Unverified))
        .unwrap_err().contains("未确认"));
    let error = FocusError::ForegroundDenied;
    let message = error.reason_cn();
    assert_eq!(confirmed_taskview_activation(Err(error)).unwrap_err(), message);
}

#[test]
fn thumbnail_capture_admission_bounds_native_allocation() {
    assert_eq!(thumbnail_source_size(-1920, 0, 0, 1080), Some((1920, 1080)));
    assert_eq!(thumbnail_source_size(0, 0, 4000, 4000), Some((4000, 4000)));
    assert_eq!(thumbnail_source_size(0, 0, 4001, 4000), None);
    assert_eq!(thumbnail_source_size(0, 0, 16385, 80), None);
    assert_eq!(thumbnail_source_size(0, 0, 79, 60), None);
    assert_eq!(thumbnail_source_size(100, 0, 99, 60), None);
    assert_eq!(thumbnail_source_size(i32::MIN, i32::MIN, i32::MAX, i32::MAX), None);
}
