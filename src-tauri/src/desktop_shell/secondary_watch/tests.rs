use super::super::secondary::{self, SecondaryMonitor, SecondarySetup};
use super::super::geometry::RectPx;
use super::*;

fn rect(left: i32, top: i32, right: i32, bottom: i32) -> RectPx {
    RectPx {
        left,
        top,
        right,
        bottom,
    }
}

fn monitor(index: usize, left: i32, right: i32, bottom: i32, reserved: i32, scale: f64) -> SecondaryMonitor {
    SecondaryMonitor {
        index,
        rect: rect(left, 0, right, bottom),
        work: rect(left, 0, right, bottom - reserved),
        scale,
        bar_height: reserved,
    }
}

fn setup(monitor: SecondaryMonitor, hwnd: Option<isize>) -> SecondarySetup {
    let native_window = hwnd.map(|value| taskbar(&monitor, value));
    SecondarySetup { monitor, native_window }
}

fn taskbar(monitor: &SecondaryMonitor, hwnd: isize) -> SecondaryNativeWindow {
    SecondaryNativeWindow { hwnd, pid: 11, thread: 12, process_created: 100, rect: secondary::bar_rect(monitor) }
}

#[test]
fn empty_plan_returns_none() {
    assert_eq!(plan_reconcile(&[], &[], &[], false), ReconcilePlan::None);
}

#[test]
fn unchanged_topology_and_handles_returns_none() {
    let m1 = monitor(1, 2560, 4480, 1080, 48, 1.0);
    let active = vec![setup(m1.clone(), Some(0x201))];
    let taskbars = vec![taskbar(&m1, 0x201)];
    assert_eq!(
        plan_reconcile(&active, &[m1], &taskbars, false),
        ReconcilePlan::None
    );
}

#[test]
fn explorer_restart_refreshes_only_changed_handles() {
    let m1 = monitor(2, 2560, 4480, 1080, 48, 1.0);
    let m2 = monitor(1, -1920, 0, 1080, 72, 1.5);
    let active = vec![
        setup(m2.clone(), Some(0x102)),
        setup(m1.clone(), Some(0x101)),
    ];
    let taskbars = vec![taskbar(&m2, 0x102), taskbar(&m1, 0x999)];
    assert_eq!(
        plan_reconcile(&active, &[m2, m1], &taskbars, false),
        ReconcilePlan::RefreshNative(vec![NativeHandleUpdate {
            index: 2,
            window: Some(taskbar(&monitor(2, 2560, 4480, 1080, 48, 1.0), 0x999)),
        }])
    );
}

#[test]
fn disappeared_native_taskbar_reports_none_handle() {
    let m1 = monitor(1, 2560, 4480, 1080, 48, 1.0);
    let active = vec![setup(m1.clone(), Some(0x201))];
    assert_eq!(
        plan_reconcile(&active, &[m1], &[], false),
        ReconcilePlan::RefreshNative(vec![NativeHandleUpdate {
            index: 1,
            window: None,
        }])
    );
}

#[test]
fn topology_changes_trigger_rebuild() {
    let m1 = monitor(1, 2560, 4480, 1080, 48, 1.0);
    let m2 = monitor(2, -1920, 0, 1080, 72, 1.5);
    let active = vec![setup(m1.clone(), Some(0x201))];
    let taskbars = vec![taskbar(&m1, 0x201)];

    // 新增副屏
    assert_eq!(
        plan_reconcile(&active, &[m1.clone(), m2.clone()], &taskbars, false),
        ReconcilePlan::Rebuild
    );
    // 移除副屏（desired 为空）
    assert_eq!(
        plan_reconcile(&active, &[], &taskbars, false),
        ReconcilePlan::Rebuild
    );
    // 显示器移动 / 分辨率变化
    let moved = monitor(1, 2560, 4520, 1080, 48, 1.0);
    assert_eq!(
        plan_reconcile(&active, &[moved], &taskbars, false),
        ReconcilePlan::Rebuild
    );
    // 底部预留条带高度变化
    let resized = monitor(1, 2560, 4480, 1080, 60, 1.0);
    assert_eq!(
        plan_reconcile(&active, &[resized], &taskbars, false),
        ReconcilePlan::Rebuild
    );
    // 缩放变化
    let scaled = monitor(1, 2560, 4480, 1080, 48, 1.25);
    assert_eq!(
        plan_reconcile(&active, &[scaled], &taskbars, false),
        ReconcilePlan::Rebuild
    );
}

#[test]
fn missing_secondary_window_triggers_rebuild() {
    let m1 = monitor(1, 2560, 4480, 1080, 48, 1.0);
    let active = vec![setup(m1.clone(), Some(0x201))];
    let taskbars = vec![taskbar(&m1, 0x201)];
    assert_eq!(
        plan_reconcile(&active, &[m1], &taskbars, true),
        ReconcilePlan::Rebuild
    );
}

#[test]
fn reused_numeric_hwnd_with_new_explorer_birth_is_not_unchanged() {
    let m = monitor(1, 2560, 4480, 1080, 48, 1.0);
    let active = vec![setup(m.clone(), Some(0x201))];
    let mut reused = taskbar(&m, 0x201);
    reused.process_created += 1;
    assert_eq!(plan_reconcile(&active, &[m], &[reused], false),
        ReconcilePlan::RefreshNative(vec![NativeHandleUpdate { index: 1, window: Some(reused) }]));
}

#[test]
fn reused_numeric_hwnd_with_new_thread_is_not_unchanged() {
    let m = monitor(1, 2560, 4480, 1080, 48, 1.0);
    let active = vec![setup(m.clone(), Some(0x201))];
    let mut reused = taskbar(&m, 0x201);
    reused.thread += 1;
    assert_eq!(plan_reconcile(&active, &[m], &[reused], false),
        ReconcilePlan::RefreshNative(vec![NativeHandleUpdate { index: 1, window: Some(reused) }]));
}
