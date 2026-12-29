//! target_resolver 单元测试子模块（自 tests.rs 原样拆出）。

use super::super::targets::save_window_shortcut_for_window;
use super::*;
use crate::navigation::NavigationResult;

#[test]
fn log_roundtrip_and_prune() {
    let db = Db::open_in_memory().unwrap();
    let r = NavigationResult {
        success: false,
        requested_action: "focus_window".into(),
        actual_action: None,
        fallback_used: false,
        target_id: "x".into(),
        reason: Some("测试".into()),
        verification_level: "none".into(),
    };
    write_log(&db, &r, "目标A");
    write_log(&db, &r, "目标B");
    let logs = recent_logs(&db, 10).unwrap();
    assert_eq!(logs.len(), 2);
    assert_eq!(logs[0].target_name, "目标B", "最新在前");
    prune_logs(&db, 1).unwrap();
    assert_eq!(recent_logs(&db, 10).unwrap().len(), 1);
}

#[test]
fn window_shortcuts_allow_same_program_multiple_windows_without_overwrites() {
    let db = Db::open_in_memory().unwrap();
    let gh = win_fix(
        1001,
        "GitHub - Google Chrome",
        "C:\\Windows\\System32\\notepad.exe",
    );
    let chat = win_fix(
        1002,
        "ChatGPT - Google Chrome",
        "C:\\Windows\\System32\\notepad.exe",
    );
    let a = save_window_shortcut_for_window(&db, &gh, None).unwrap();
    let b = save_window_shortcut_for_window(&db, &chat, None).unwrap();
    assert_ne!(a.id, b.id, "同程序不同窗口必须是独立快捷方式");
    assert_eq!(a.shortcut_kind, "window");
    assert_eq!(b.shortcut_kind, "window");
    assert_eq!(a.app_key, b.app_key, "程序身份仍是真实 exe，不伪造 app_key");
    assert_eq!(
        a.bound_window_identity.as_ref().unwrap().title,
        "GitHub - Google Chrome"
    );
    assert_eq!(
        b.bound_window_identity.as_ref().unwrap().title,
        "ChatGPT - Google Chrome"
    );
    // 重复添加同一窗口 = 复用，不产生重复行
    let again = save_window_shortcut_for_window(&db, &gh, Some("重复")).unwrap();
    assert_eq!(again.id, a.id);
    let count: i64 = db
        .with_conn(|c| {
            c.query_row(
                "SELECT COUNT(*) FROM navigation_targets WHERE shortcut_kind = 'window'",
                [],
                |r| r.get(0),
            )
            .map_err(AppError::from)
        })
        .unwrap();
    assert_eq!(count, 2);
}

#[test]
fn window_shortcut_coexists_with_plain_app_and_plain_dedupe_is_unchanged() {
    let db = Db::open_in_memory().unwrap();
    let w = win_fix(
        2001,
        "GitHub - Google Chrome",
        "C:\\Windows\\System32\\notepad.exe",
    );
    let win = save_window_shortcut_for_window(&db, &w, None).unwrap();
    let plain = save_target(
        &db,
        &app_input("C:\\Windows\\System32\\notepad.exe", "Chrome"),
    )
    .unwrap();
    let plain2 = save_target(
        &db,
        &app_input("C:\\Windows\\System32\\notepad.exe", "Chrome 改名"),
    )
    .unwrap();
    assert_ne!(win.id, plain.id, "窗口快捷方式不占用普通应用行");
    assert_eq!(plain.id, plain2.id, "普通应用仍按 app_key 去重");
    assert_eq!(plain.shortcut_kind, "app");
    assert_eq!(win.shortcut_kind, "window");
}

#[test]
fn window_shortcut_persists_identity_without_hwnd() {
    let db = Db::open_in_memory().unwrap();
    let a = save_window_shortcut_for_window(
        &db,
        &win_fix(3001, "Inbox - Chrome", "C:\\Windows\\System32\\notepad.exe"),
        Some("工作邮箱"),
    )
    .unwrap();
    assert_eq!(a.display_name, "工作邮箱");
    let raw: String = db
        .with_conn(|c| {
            c.query_row(
                "SELECT bound_window_identity FROM navigation_targets WHERE id = ?1",
                [&a.id],
                |r| r.get(0),
            )
            .map_err(AppError::from)
        })
        .unwrap();
    assert!(!raw.contains("3001"), "稳定身份绝不能持久化 HWND");
    assert!(raw.contains("Inbox - Chrome"));
    // 重新读取（模拟重启后的持久化读取）仍能还原身份
    let reloaded = get_target(&db, &a.id).unwrap().unwrap();
    assert_eq!(
        reloaded.bound_window_identity.unwrap().title,
        "Inbox - Chrome"
    );
}

#[test]
fn window_shortcut_rejects_missing_exe_identity() {
    let db = Db::open_in_memory().unwrap();
    let mut w = win_fix(4001, "受保护窗口", "C:\\Windows\\System32\\notepad.exe");
    w.exe_path = None;
    let err = save_window_shortcut_for_window(&db, &w, None).unwrap_err();
    assert!(err.to_string().contains("权限受限"), "实际: {}", err);
    let count: i64 = db
        .with_conn(|c| {
            c.query_row("SELECT COUNT(*) FROM navigation_targets", [], |r| r.get(0))
                .map_err(AppError::from)
        })
        .unwrap();
    assert_eq!(count, 0, "拒绝时不得留下半成品目标");
}

#[test]
fn window_shortcut_deleting_one_leaves_the_other_bound() {
    let db = Db::open_in_memory().unwrap();
    let a = save_window_shortcut_for_window(
        &db,
        &win_fix(
            5001,
            "项目 A - Chrome",
            "C:\\Windows\\System32\\notepad.exe",
        ),
        None,
    )
    .unwrap();
    let b = save_window_shortcut_for_window(
        &db,
        &win_fix(
            5002,
            "项目 B - Chrome",
            "C:\\Windows\\System32\\notepad.exe",
        ),
        None,
    )
    .unwrap();
    delete_target(&db, &a.id).unwrap();
    let left = get_target(&db, &b.id).unwrap().unwrap();
    assert_eq!(
        left.bound_window_identity.unwrap().title,
        "项目 B - Chrome",
        "删除一个窗口快捷方式不得影响另一个的绑定"
    );
}
