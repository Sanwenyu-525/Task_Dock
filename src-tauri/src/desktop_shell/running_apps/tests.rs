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
fn appends_unpinned_running_apps_and_dedupes_by_exact_exe_or_id() {
    let shell_app = |id: &str, name: &str, exe: &str, running: bool| ShellApp {
        window_association: if id.starts_with(RUNNING_HWND_MARKER) { WindowAssociation::ExactHwnd } else { WindowAssociation::Exe },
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
        window_association: if id.starts_with(RUNNING_HWND_MARKER) { WindowAssociation::ExactHwnd } else { WindowAssociation::Exe },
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
        window_association: if id.starts_with(RUNNING_HWND_MARKER) { WindowAssociation::ExactHwnd } else { WindowAssociation::Exe },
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
        window_association: if id.starts_with(RUNNING_HWND_MARKER) { WindowAssociation::ExactHwnd } else { WindowAssociation::Exe },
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


fn dock_observed(w: &WindowInfo) -> DockWindowObservation {
    DockWindowObservation { hwnd: w.hwnd, pid: Some(w.pid), class_name: Some(w.class_name.clone()) }
}
fn dock_exe(exe: &str) -> DockTargetIdentity {
    DockTargetIdentity::Exe { path: exe.into(), existing_only: false }
}

#[test]
fn dock_single_foreground_minimizes_only_with_fresh_confirmed_identity() {
    let w = window(10, r"C:\Apps\Editor.exe", "Editor", "EditorWnd");
    let click = DockClickIntent { running:true, windows:vec![dock_observed(&w)] };
    let decision = decide_dock_click(&dock_exe(r"C:\Apps\Editor.exe"),&click,&[w.clone()],10,999);
    assert_eq!(decision,DockClickDecision::Window{index:0,may_minimize:true});
    assert!(window_manager::dock_should_minimize(true,true,false));
    let receipt=apply_dock_click_decision("editor",decision,&[w],|window,can_minimize| {
        assert_eq!(window.hwnd,10);assert!(can_minimize);
        Ok(window_manager::DockWindowAction::Minimized)
    }).unwrap();
    assert!(receipt.success);
    assert_eq!(receipt.verification_level,"window-minimized-confirmed");
}

#[test]
fn dock_iconic_or_other_foreground_focuses_and_restores_instead_of_minimizing() {
    let mut w=window(10,r"C:\Apps\Editor.exe","Editor","EditorWnd");w.is_minimized=true;
    let click=DockClickIntent{running:true,windows:vec![dock_observed(&w)]};
    let decision=decide_dock_click(&dock_exe(r"C:\Apps\Editor.exe"),&click,&[w.clone()],55,999);
    assert_eq!(decision,DockClickDecision::Window{index:0,may_minimize:true});
    assert!(!window_manager::dock_should_minimize(true,true,true));
    assert!(!window_manager::dock_should_minimize(true,false,false));
    let result=apply_dock_click_decision("editor",decision,&[w],|window,_| {
        assert!(window.is_minimized);Ok(window_manager::DockWindowAction::Focused)
    }).unwrap();
    assert!(result.success);assert_eq!(result.verification_level,"window-confirmed");
}

#[test]
fn dock_multiple_windows_preserve_cycle_without_toggle() {
    let a=window(10,r"C:\Apps\Editor.exe","A","EditorWnd");
    let b=window(11,r"C:\Apps\Editor.exe","B","EditorWnd");
    let intent=DockClickIntent{running:true,windows:vec![dock_observed(&a),dock_observed(&b)]};
    assert_eq!(decide_dock_click(&dock_exe(r"C:\Apps\Editor.exe"),&intent,&[a,b],10,999),
        DockClickDecision::Window{index:1,may_minimize:false});
    assert!(!window_manager::dock_should_minimize(false,true,false));
}

#[test]
fn dock_stale_running_and_unknown_enumeration_never_fall_back_to_launch() {
    let id=dock_exe(r"C:\Apps\Editor.exe");
    let stale=DockClickIntent{running:true,windows:vec![]};
    assert!(matches!(decide_dock_click(&id,&stale,&[],0,999),DockClickDecision::Reject(_)));
    let idle=DockClickIntent{running:false,windows:vec![]};
    assert_eq!(decide_dock_click(&id,&idle,&[],0,999),DockClickDecision::LaunchIdle);
    let mut unknown=window(20,"","Unknown","OtherWnd");unknown.exe_path=None;
    assert!(matches!(decide_dock_click(&id,&idle,&[unknown],0,999),DockClickDecision::Reject(_)));
}

#[test]
fn dock_replaced_identity_rejected_and_native_failure_never_launches() {
    let a=window(10,r"C:\Apps\Editor.exe","A","EditorWnd");
    let mut changed=a.clone();changed.pid=101;
    let intent=DockClickIntent{running:true,windows:vec![dock_observed(&a)]};
    assert!(matches!(decide_dock_click(&dock_exe(r"C:\Apps\Editor.exe"),&intent,&[changed],10,999),DockClickDecision::Reject(_)));
    let result=apply_dock_click_decision("editor",DockClickDecision::Window{index:0,may_minimize:true},&[a],
        |_,_|Err("未确认窗口最小化".into())).unwrap();
    assert!(!result.success);
}

#[test]
fn dock_shared_uwp_host_is_not_minimized_and_idle_stale_ui_only_focuses() {
    let host=window(10,r"C:\Windows\System32\ApplicationFrameHost.exe","App","ApplicationFrameWindow");
    let intent=DockClickIntent{running:true,windows:vec![dock_observed(&host)]};
    assert_eq!(decide_dock_click(&DockTargetIdentity::Hwnd(10),&intent,&[host],10,999),
        DockClickDecision::Window{index:0,may_minimize:false});
    let app=window(11,r"C:\Apps\Editor.exe","Editor","EditorWnd");
    let idle=DockClickIntent{running:false,windows:vec![]};
    assert_eq!(decide_dock_click(&dock_exe(r"C:\Apps\Editor.exe"),&idle,&[app],11,999),
        DockClickDecision::Window{index:0,may_minimize:false});
}

fn semantic_pin(key: &str, exe: &str, args: &str, dir: &str, aumid: &str) -> taskbar_pins::TaskbarPin {
    taskbar_pins::TaskbarPin { key: key.into(), shortcut_path: format!(r"C:\Pins\{key}"), display_name: "Editor".into(),
        exe_path: exe.into(), launch_args: args.into(), working_dir: dir.into(), app_user_model_id: aumid.into() }
}

#[test]
fn distinct_semantic_shortcuts_do_not_hide_running_group_or_reject_idle_shortcut_launch() {
    use super::super::apps::shell_apps_from_targets_with_running_and_pins;
    use super::super::running::RunningSnapshot;
    let exe = r"C:\Apps\editor.exe";
    let pins = [semantic_pin("A.lnk",exe,"--profile=A","",""),semantic_pin("B.lnk",exe,"--profile=B","",""),
        semantic_pin("Project.lnk",exe,"",r"D:\Workspace","")];
    let snapshot = RunningSnapshot { stems: HashSet::from(["editor".into()]), foreground: Some("editor".into()) };
    let mut apps = shell_apps_from_targets_with_running_and_pins(vec![], &snapshot, Some(&pins));
    let win = window(10,exe,"Editor","EditorWnd");
    let windows = vec![win.clone()];
    let real_group = shell_apps_from_running(collect_running_windows(windows.clone(),10,None));
    append_running_list(&mut apps.dock,&apps.pinned,real_group);
    attach_window_summaries(&mut apps.dock,&windows,10);
    assert_eq!(apps.dock.len(),4);
    for app in &apps.dock[..3] {
        assert_eq!(app.window_association,WindowAssociation::Delegated);
        assert!(!app.running && !app.is_foreground && app.windows.is_empty());
        assert!(exe_for_pinned_target(&apps.pinned,&apps.all,&app.target_id).is_none());
        let intent=DockClickIntent{running:app.running,windows:Vec::new()};
        let decision=decide_dock_click(&DockTargetIdentity::LaunchOnly,&intent,&windows,10,999);
        assert_eq!(decision,DockClickDecision::LaunchIdle);
        assert!(apply_dock_click_decision(&app.target_id,decision,&windows,|_,_|panic!("launch shortcut cannot act on unrelated window")).is_none());
    }
    let running=&apps.dock[3];
    assert!(running.running && running.is_foreground);
    assert_eq!(running.windows.len(),1);
    assert_eq!(running.windows[0].hwnd,10);
    let intent=DockClickIntent{running:true,windows:vec![dock_observed(&win)]};
    assert_eq!(decide_dock_click(&DockTargetIdentity::Exe{path:exe.into(),existing_only:true},&intent,&windows,10,999),DockClickDecision::Window{index:0,may_minimize:true});
    // A stale prior frontend observation still cannot trigger an implicit launch or act on another group.
    assert!(matches!(decide_dock_click(&DockTargetIdentity::LaunchOnly,&intent,&windows,10,999),DockClickDecision::Reject(_)));
}

#[test]
fn plain_exe_pin_owns_same_group_but_not_same_display_name_different_exe_or_shared_aumid_host() {
    use super::super::apps::shell_apps_from_targets_with_running_and_pins;
    use super::super::running::RunningSnapshot;
    let pins=[semantic_pin("Editor.lnk",r"C:\Apps\editor.exe","","",""),
        semantic_pin("Profile.lnk",r"C:\Apps\editor.exe","--profile=P","",""),
        semantic_pin("Package",r"C:\Windows\System32\ApplicationFrameHost.exe","","","Exact.Package!App")];
    let mut apps=shell_apps_from_targets_with_running_and_pins(vec![],&RunningSnapshot::default(),Some(&pins));
    let windows=vec![window(11,r"C:\Apps\editor.exe","Editor","EditorWnd"),
        window(12,r"D:\Other\editor.exe","Editor","EditorWnd"),
        window(21,r"C:\Windows\System32\ApplicationFrameHost.exe","Package","ApplicationFrameWindow"),
        window(22,r"C:\Windows\System32\ApplicationFrameHost.exe","Second","ApplicationFrameWindow")];
    append_running_list(&mut apps.dock,&apps.pinned,shell_apps_from_running(collect_running_windows(windows.clone(),12,None)));
    attach_window_summaries(&mut apps.dock,&windows,12);
    assert_eq!(apps.dock.len(),6); // 3 pins + other editor + both actual shared host windows
    assert_eq!(apps.dock[0].windows.iter().map(|w|w.hwnd).collect::<Vec<_>>(),vec![11]);
    assert!(apps.dock[0].running && !apps.dock[0].is_foreground);
    assert_eq!(apps.dock[1].window_association,WindowAssociation::Delegated);
    assert_eq!(apps.dock[2].window_association,WindowAssociation::Delegated);
    assert!(apps.dock[1..3].iter().all(|a| !a.running && a.windows.is_empty()));
    assert_eq!(apps.dock[3].windows[0].hwnd,12);
    assert!(apps.dock[3].is_foreground);
    assert_eq!(apps.dock[4].windows[0].hwnd,21);
    assert_eq!(apps.dock[5].windows[0].hwnd,22);
    // Failed/old UI projections cannot retain a false running flag on delegated entries.
    apps.dock[1].running=true; apps.dock[1].is_foreground=true;
    apps.dock[1].windows=apps.dock[0].windows.clone();
    attach_window_summaries(&mut apps.dock,&windows,12);
    assert!(!apps.dock[1].running && !apps.dock[1].is_foreground && apps.dock[1].windows.is_empty());
}


#[test]
fn framed_target_token_parser_never_downgrades_malformed_or_stale_identity() {
    let token = "a".repeat(64);
    let other = "b".repeat(64);
    let id = target_id_for_qualified_hwnd(7, &token);
    assert_eq!(parse_hwnd_target(&id), Some((7, Some(token.as_str()))));
    assert!(matches_qualified_token(&id, 7, &token));
    assert!(!matches_qualified_token(&id, 8, &token));
    assert!(!matches_qualified_token(&id, 7, &other));
    assert_eq!(parse_hwnd_target("running:hwnd:7"), Some((7, None)));
    assert!(!matches_qualified_token("running:hwnd:7", 7, &token));
    for malformed in [
        format!("running:hwnd:07:v1:{token}"), format!("running:hwnd:0:v1:{token}"),
        format!("running:hwnd:7:v2:{token}"), format!("running:hwnd:7:v1:{}", token.to_uppercase()),
        format!("running:hwnd:7:v1:{token}:extra"), "running:hwnd:7:v1:bad".into(),
    ] { assert!(parse_hwnd_target(&malformed).is_none(), "{malformed}"); }
}

#[test]
fn framed_group_and_live_summary_preserve_qualified_token_and_refuse_replacement() {
    let token = "a".repeat(64);
    let other = "b".repeat(64);
    let rows = vec![window(7, r"C:\Windows\System32\ApplicationFrameHost.exe", "calculator", "ApplicationFrameWindow")];
    let matching = HashMap::from([(7, token.clone())]);
    let replacement = HashMap::from([(7, other)]);
    let groups = collect_running_windows_with_tokens(rows.clone(), 7, None, &matching);
    assert_eq!(groups.len(), 1);
    assert_eq!(groups[0].target_id, target_id_for_qualified_hwnd(7, &token));
    let mut apps = shell_apps_from_running(groups);
    attach_window_summaries_with_tokens(&mut apps, &rows, 7, &matching);
    assert_eq!(apps[0].windows.len(), 1);
    assert!(apps[0].running);
    attach_window_summaries_with_tokens(&mut apps, &rows, 7, &replacement);
    assert!(apps[0].windows.is_empty());
    assert!(!apps[0].running);
    assert!(!apps[0].is_foreground);
    let legacy = collect_running_windows_with_tokens(rows, 7, None, &HashMap::new());
    assert_eq!(legacy[0].target_id, target_id_for_hwnd(7));
}
