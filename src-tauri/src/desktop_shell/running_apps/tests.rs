//! `running_apps` 纯函数与分组/去重逻辑单测。

use super::*;

fn window(hwnd: isize, exe: &str, title: &str, class_name: &str) -> WindowInfo {
    WindowInfo {
        hwnd,
        pid: 100,
        title: title.to_string(),
        class_name: class_name.to_string(),
        is_minimized: false,
        exe_path: Some(exe.to_string()),
    }
}

#[test]
fn groups_by_exe_and_filters_shell_windows_and_own_process() {
    let windows = vec![
        window(
            1,
            "C:\\Apps\\Code.exe",
            "main.rs - VS Code",
            "Chrome_WidgetWin_1",
        ),
        window(2, "C:\\Apps\\Code.exe", "另一个窗口", "Chrome_WidgetWin_1"),
        window(3, "C:\\Windows\\explorer.exe", "Program Manager", "Progman"),
        window(4, "C:\\Windows\\explorer.exe", "下载", "CabinetWClass"),
        window(
            5,
            "C:\\Windows\\SystemApps\\ShellExperienceHost.exe",
            "Shell",
            "Windows.UI.Core.CoreWindow",
        ),
        window(6, "C:\\Develop\\task-dock.exe", "Task Dock", "Tauri"),
        window(
            7,
            "C:\\Windows\\System32\\ApplicationFrameHost.exe",
            "计算器",
            "ApplicationFrameWindow",
        ),
        window(
            8,
            "C:\\Windows\\System32\\ApplicationFrameHost.exe",
            "设置",
            "ApplicationFrameWindow",
        ),
    ];
    let apps = collect_running_windows(windows, 2, Some("C:\\Develop\\task-dock.exe"));
    assert_eq!(apps.len(), 4);
    assert_eq!(apps[0].display_name, "Visual Studio Code");
    assert_eq!(apps[0].target_id, "running:C:\\Apps\\Code.exe");
    assert!(apps[0].is_foreground);
    assert_eq!(apps[1].display_name, "文件资源管理器");
    assert_eq!(apps[1].target_id, "running:C:\\Windows\\explorer.exe");
    assert_eq!(apps[2].target_id, "running:hwnd:7");
    assert_eq!(apps[2].display_name, "计算器");
    assert_eq!(apps[3].target_id, "running:hwnd:8");
    assert_eq!(apps[3].display_name, "设置");
}

#[test]
fn appends_unpinned_running_apps_and_dedupes_by_exe_or_name() {
    let shell_app = |id: &str, name: &str, exe: &str, running: bool| ShellApp {
        target_id: id.into(),
        display_name: name.into(),
        exe_path: exe.into(),
        app_user_model_id: String::new(),
        category: "应用".into(),
        favorite: false,
        search_keys: vec![],
        last_used_at: None,
        use_count: 0,
        running,
        is_foreground: false,
        is_pinned: true,
        windows: Vec::new(),
    };
    let pinned = vec![
        shell_app("wechat", "微信", "C:\\Apps\\WeChat.exe", true),
        shell_app("vscode", "VS Code", "C:\\Apps\\Code.exe", false),
    ];
    let mut dock = vec![pinned[0].clone(), pinned[1].clone()];
    append_running_list(
        &mut dock,
        &pinned,
        vec![
            shell_app("wechat", "微信", "c:/apps/wechat.exe", true),
            shell_app(
                "installed:code",
                "Visual Studio Code",
                "C:/Apps/Code.exe",
                true,
            ),
            shell_app(
                "running:C:\\Windows\\System32\\notepad.exe",
                "记事本",
                "C:\\Windows\\System32\\notepad.exe",
                true,
            ),
            shell_app(
                "running:hwnd:7",
                "设置",
                "C:\\Windows\\SystemApps\\FrameHost.exe",
                true,
            ),
            shell_app(
                "running:hwnd:8",
                "照片",
                "C:\\Windows\\SystemApps\\FrameHost.exe",
                true,
            ),
        ],
    );
    let ids: Vec<&str> = dock.iter().map(|app| app.target_id.as_str()).collect();
    assert_eq!(
        ids,
        vec![
            "wechat",
            "vscode",
            "running:C:\\Windows\\System32\\notepad.exe",
            "running:hwnd:7",
            "running:hwnd:8",
        ]
    );
}

#[test]
fn maps_running_shell_apps_and_parses_target_ids() {
    let apps = shell_apps_from_running(vec![RunningWindowApp {
        target_id: "running:C:\\Apps\\Notes.exe".into(),
        exe_path: "C:\\Apps\\Notes.exe".into(),
        display_name: "笔记".into(),
        window_title: "笔记 - 新文档".into(),
        hwnd: 9,
        is_foreground: false,
    }]);
    assert_eq!(apps.len(), 1);
    assert!(apps[0].running);
    assert!(!apps[0].is_foreground);
    assert_eq!(apps[0].category, "运行中");
    assert!(apps[0].search_keys.contains(&"notes".to_string()));
    assert_eq!(
        exe_from_target_id("running:C:\\Apps\\Notes.exe"),
        Some("C:\\Apps\\Notes.exe")
    );
    assert_eq!(exe_from_target_id("running:hwnd:9"), None);
    assert_eq!(target_id_for_hwnd(9), "running:hwnd:9");
    assert_eq!(
        target_id_for_exe("C:\\Apps\\Notes.exe"),
        "running:C:\\Apps\\Notes.exe"
    );
    assert_eq!(exe_from_target_id("winpin:code.lnk"), None);
}

#[test]
fn cycles_multiple_windows_in_z_order() {
    let windows = [10, 20, 30];
    assert_eq!(cycle_target_hwnd(&windows, 20), Some(30));
    assert_eq!(cycle_target_hwnd(&windows, 30), Some(10));
    assert_eq!(cycle_target_hwnd(&windows, 10), Some(20));
    assert_eq!(cycle_target_hwnd(&windows, 99), Some(10));
    assert_eq!(cycle_target_hwnd(&[10], 10), Some(10));
    assert_eq!(cycle_target_hwnd(&[], 10), None);
}

#[test]
fn resolves_exe_for_pinned_or_winpin_targets() {
    let shell_app = |id: &str, name: &str, exe: &str| ShellApp {
        target_id: id.into(),
        display_name: name.into(),
        exe_path: exe.into(),
        app_user_model_id: String::new(),
        category: "应用".into(),
        favorite: true,
        search_keys: vec![],
        last_used_at: None,
        use_count: 0,
        running: false,
        is_foreground: false,
        is_pinned: false,
        windows: Vec::new(),
    };
    let pinned = vec![
        shell_app("wechat", "微信", "C:\\Apps\\WeChat.exe"),
        shell_app(
            "winpin:Code.lnk",
            "Visual Studio Code",
            "C:\\Apps\\Code.exe",
        ),
    ];
    let all = vec![
        shell_app("wechat", "微信", ""),
        shell_app(
            "winpin:Code.lnk",
            "Visual Studio Code",
            "C:\\Apps\\Code.exe",
        ),
        shell_app("empty", "无路径", "   "),
    ];
    assert_eq!(
        exe_for_pinned_target(&pinned, &all, "winpin:Code.lnk").as_deref(),
        Some("C:\\Apps\\Code.exe")
    );
    assert_eq!(
        exe_for_pinned_target(&pinned, &all, "wechat").as_deref(),
        Some("C:\\Apps\\WeChat.exe")
    );
    assert_eq!(exe_for_pinned_target(&pinned, &all, "empty"), None);
    assert_eq!(exe_for_pinned_target(&pinned, &all, "missing"), None);
}

#[test]
fn only_direct_pins_allow_exe_focus() {
    assert!(pin_allows_exe_focus("", r"C:\Apps\Code.exe"));
    assert!(pin_allows_exe_focus("  ", r"C:\Apps\Code.exe"));
    assert!(!pin_allows_exe_focus(
        r"shell:AppsFolder\Microsoft.WindowsCalculator_8wekyb3d8bbwe!App",
        r"C:\Windows\explorer.exe"
    ));
    assert!(!pin_allows_exe_focus("", "   "));
}

#[test]
fn summarizes_running_windows_for_pinned_and_hwnd_targets() {
    let app = |id: &str, name: &str, exe: &str, pinned: bool| ShellApp {
        target_id: id.into(),
        display_name: name.into(),
        exe_path: exe.into(),
        app_user_model_id: String::new(),
        category: "应用".into(),
        favorite: false,
        search_keys: vec![],
        last_used_at: None,
        use_count: 0,
        running: false,
        is_foreground: false,
        is_pinned: pinned,
        windows: Vec::new(),
    };
    let windows = vec![
        window(11, "c:/apps/wechat.exe", "微信", "WeChatMainWndForPC"),
        window(12, "C:\\Apps\\WeChat.exe", "   ", "WeChatMainWndForPC"),
        window(13, "C:\\Apps\\Other.exe", "别家窗口", "Other"),
        window(14, "C:\\Windows\\explorer.exe", "Program Manager", "Progman"),
        window(
            7,
            "C:\\Windows\\System32\\ApplicationFrameHost.exe",
            "计算器",
            "ApplicationFrameWindow",
        ),
        window(
            8,
            "C:\\Windows\\System32\\ApplicationFrameHost.exe",
            "设置",
            "ApplicationFrameWindow",
        ),
    ];
    let mut apps = vec![
        app("wechat", "微信", "C:\\Apps\\WeChat.exe", true),
        app("running:hwnd:7", "计算器", "C:\\Windows\\System32\\ApplicationFrameHost.exe", false),
    ];
    attach_window_summaries(&mut apps, &windows, 12);
    assert_eq!(apps[0].windows.len(), 2);
    assert_eq!(apps[0].windows[0].hwnd, 11);
    assert_eq!(apps[0].windows[1].hwnd, 12);
    assert_eq!(apps[0].windows[1].title, "微信");
    assert!(apps[0].running);
    assert!(apps[0].is_foreground);
    assert!(!apps[0].windows[0].is_foreground);
    assert!(apps[0].windows[1].is_foreground);
    assert_eq!(apps[1].windows.len(), 1);
    assert_eq!(apps[1].windows[0].hwnd, 7);
    assert_eq!(apps[1].windows[0].title, "计算器");
    assert!(apps[1].running);
}

#[test]
fn dock_order_reorders_pinned_and_keeps_running_tail() {
    let app = |id: &str, pinned: bool| ShellApp {
        target_id: id.into(),
        display_name: id.into(),
        exe_path: String::new(),
        app_user_model_id: String::new(),
        category: "应用".into(),
        favorite: false,
        search_keys: vec![],
        last_used_at: None,
        use_count: 0,
        running: !pinned,
        is_foreground: false,
        is_pinned: pinned,
        windows: Vec::new(),
    };
    let mut dock = vec![
        app("a", true),
        app("b", true),
        app("c", true),
        app("run1", false),
        app("run2", false),
    ];
    apply_dock_order(
        &mut dock,
        &["c".to_string(), "missing".to_string(), "a".to_string()],
    );
    let ids: Vec<&str> = dock.iter().map(|item| item.target_id.as_str()).collect();
    assert_eq!(ids, vec!["c", "a", "b", "run1", "run2"]);
}
