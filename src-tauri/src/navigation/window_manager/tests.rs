use super::*;

#[test]
fn enumeration_preserves_legacy_partial_but_rejects_dock_incomplete() {
    // Synthetic Win32 callback: one real-looking record collected before native
    // enumeration reports failure. No process or window is opened.
    let snapshot = |complete| {
        WindowEnumeration::collect(
            |out| {
                out.push(win_at(11, 42, "fixture", None));
                complete
            },
            |pid| (pid == 42).then(|| "fixture.exe".to_string()),
        )
    };
    let legacy = snapshot(false).into_legacy();
    assert_eq!(legacy.len(), 1);
    assert_eq!(legacy[0].hwnd, 11);
    assert_eq!(legacy[0].exe_path.as_deref(), Some("fixture.exe"));
    assert!(snapshot(false).into_checked().is_err());
    let checked = snapshot(true).into_checked().unwrap();
    assert_eq!(checked.len(), 1);
    assert_eq!(checked[0].pid, 42);
    assert_eq!(checked[0].exe_path.as_deref(), Some("fixture.exe"));

    // A genuinely empty successful snapshot is not an enumeration failure.
    assert!(WindowEnumeration::collect(|_| true, |_| None)
        .into_checked().unwrap().is_empty());
    assert!(WindowEnumeration::collect(|_| false, |_| None)
        .into_checked().is_err());
}

#[cfg(windows)]
#[test]
fn enumeration_returns_structurally_valid_windows() {
    let wins = top_windows_force();
    if wins.is_empty() {
        // 无桌面会话环境下跳过，不视为失败
        eprintln!("跳过：当前会话无可枚举窗口");
        return;
    }
    for w in &wins {
        assert!(!w.title.trim().is_empty(), "窗口必须有标题");
        assert!(w.pid != 0, "窗口必须有 PID");
    }
    assert!(
        wins.iter().any(|w| w.exe_path.is_some()),
        "桌面会话下应至少有一个窗口可关联进程 exe"
    );
}

#[cfg(windows)]
#[test]
fn cache_returns_same_snapshot_within_ttl() {
    let a = top_windows();
    let b = top_windows();
    assert_eq!(a.len(), b.len(), "TTL 内应命中缓存");
}

#[test]
fn focus_dead_handle_reports_vanished() {
    // 0 永远不是有效窗口句柄
    let err = focus_window(0).unwrap_err();
    assert!(matches!(err, FocusError::WindowVanished));
}

#[test]
fn close_rejects_unverified_identity_and_posts_only_on_exact_match() {
    use std::cell::Cell;
    let identity = NativeCloseIdentity { hwnd: 123, pid: 17, thread: 19, process_created: 23,
        class_name: "Window".into(), exe_path: "app.exe".into() };
    let count = Cell::new(0);
    let post = || { count.set(count.get() + 1); true };
    for changed in [
        NativeCloseIdentity { pid: 18, ..identity.clone() },
        NativeCloseIdentity { thread: 20, ..identity.clone() },
        NativeCloseIdentity { process_created: 24, ..identity.clone() },
        NativeCloseIdentity { class_name: "Other".into(), ..identity.clone() },
        NativeCloseIdentity { exe_path: "other.exe".into(), ..identity.clone() },
    ] {
        assert_eq!(begin_close(&identity, CloseObservation::Present { identity: changed.clone(), visible: true }, post), CloseProgress::Unconfirmed);
        assert_eq!(verify_close(&identity, CloseObservation::Present { identity: changed, visible: false }), CloseProgress::Unconfirmed);
    }
    assert_eq!(begin_close(&identity, CloseObservation::Absent, post), CloseProgress::Unconfirmed);
    assert_eq!(begin_close(&identity, CloseObservation::Unknown, post), CloseProgress::Unconfirmed);
    assert_eq!(begin_close(&identity, CloseObservation::Present { identity: identity.clone(), visible: false }, post), CloseProgress::Unconfirmed);
    assert_eq!(count.get(), 0);
    assert_eq!(begin_close(&identity, CloseObservation::Present { identity: identity.clone(), visible: true }, || false), CloseProgress::Unconfirmed);
    assert_eq!(begin_close(&identity, CloseObservation::Present { identity: identity.clone(), visible: true }, post), CloseProgress::Waiting);
    assert_eq!(count.get(), 1);
    assert_eq!(verify_close(&identity, CloseObservation::Unknown), CloseProgress::Unconfirmed);
    assert_eq!(verify_close(&identity, CloseObservation::Present { identity: identity.clone(), visible: true }), CloseProgress::Waiting);
    assert_eq!(verify_close(&identity, CloseObservation::Present { identity: identity.clone(), visible: false }), CloseProgress::Closed);
    assert_eq!(verify_close(&identity, CloseObservation::Absent), CloseProgress::Closed);
}

#[cfg(windows)]
#[test]
fn close_windows_gracefully_closes_a_real_window() {
    use std::sync::mpsc;
    use windows_sys::Win32::Foundation::{HWND, LPARAM, WPARAM};
    use windows_sys::Win32::System::LibraryLoader::GetModuleHandleW;
    use windows_sys::Win32::System::Threading::GetCurrentThreadId;
    use windows_sys::Win32::UI::WindowsAndMessaging::{
        CreateWindowExW, DefWindowProcW, DispatchMessageW, GetMessageW, PostThreadMessageW,
        RegisterClassW, ShowWindow, TranslateMessage, MSG, SW_SHOWNA, WM_QUIT, WNDCLASSW, WS_POPUP,
    };

    // 独立线程创建真实可见窗口（零尺寸弹窗，不会真的出现在屏幕上）并跑消息泵：
    // WM_CLOSE 由 DefWindowProc 处理为 DestroyWindow，主线程的轮询因此能看到
    // 句柄真实消失。窗口必须可见，才能覆盖「句柄消失 = 关闭成功」这条路径。
    let (ready_tx, ready_rx) = mpsc::channel::<(isize, u32)>();
    let worker = std::thread::spawn(move || {
        unsafe {
            let class_name: Vec<u16> = "taskdock_close_test\0".encode_utf16().collect();
            let mut wc: WNDCLASSW = std::mem::zeroed();
            wc.lpfnWndProc = Some(DefWindowProcW);
            wc.hInstance = GetModuleHandleW(std::ptr::null());
            wc.lpszClassName = class_name.as_ptr();
            if RegisterClassW(&wc) == 0 {
                return;
            }
            let hwnd = CreateWindowExW(
                0,
                class_name.as_ptr(),
                std::ptr::null(),
                WS_POPUP,
                0,
                0,
                0,
                0,
                std::ptr::null_mut(),
                std::ptr::null_mut(),
                wc.hInstance,
                std::ptr::null(),
            );
            if hwnd.is_null() {
                return;
            }
            // SW_SHOWNA：置 WS_VISIBLE 但不激活；零尺寸，不会干扰桌面
            ShowWindow(hwnd, SW_SHOWNA);
            if ready_tx
                .send((hwnd as isize, GetCurrentThreadId()))
                .is_err()
            {
                return;
            }
            let mut msg: MSG = std::mem::zeroed();
            while GetMessageW(&mut msg, std::ptr::null_mut(), 0, 0) > 0 {
                TranslateMessage(&msg);
                DispatchMessageW(&msg);
            }
        }
    });
    let Ok((hwnd, thread_id)) = ready_rx.recv_timeout(Duration::from_secs(5)) else {
        eprintln!("跳过：测试窗口创建失败（无窗口站或类注册被拒）");
        let _ = worker.join();
        return;
    };

    let wins = vec![imp::qualify_close_test_window(win_at(
        hwnd,
        std::process::id(),
        "taskdock 关闭测试窗口",
        None,
    )).expect("fixture window identity")];
    let out = close_windows(&wins);
    assert_eq!(out.len(), 1);
    assert!(out[0].closed, "WM_CLOSE 投递后消息泵应销毁窗口");

    // 收尾：窗口已销毁，GetMessage 不会自行返回，投 WM_QUIT 结束消息泵
    unsafe {
        PostThreadMessageW(thread_id, WM_QUIT, 0 as WPARAM, 0 as LPARAM);
    }
    worker.join().ok();
}

#[cfg(windows)]
#[test]
fn close_windows_counts_tray_hide_as_closed() {
    use std::sync::mpsc;
    use windows_sys::Win32::Foundation::{HWND, LPARAM, LRESULT, WPARAM};
    use windows_sys::Win32::System::LibraryLoader::GetModuleHandleW;
    use windows_sys::Win32::System::Threading::GetCurrentThreadId;
    use windows_sys::Win32::UI::WindowsAndMessaging::{
        CreateWindowExW, DefWindowProcW, DestroyWindow, DispatchMessageW, GetMessageW,
        PostThreadMessageW, RegisterClassW, ShowWindow, TranslateMessage, MSG, SW_HIDE, SW_SHOWNA,
        WM_CLOSE, WM_QUIT, WNDCLASSW, WS_POPUP,
    };

    // 托盘驻留应用的典型处理：收到 WM_CLOSE 不销毁窗口，只隐藏到托盘
    // （句柄保留）。用户视角窗口已经关闭，不能因为 IsWindow 仍为真就
    // 报「还有窗口未关闭」。
    unsafe extern "system" fn hide_on_close(
        hwnd: HWND,
        msg: u32,
        wparam: WPARAM,
        lparam: LPARAM,
    ) -> LRESULT {
        if msg == WM_CLOSE {
            ShowWindow(hwnd, SW_HIDE);
            return 0;
        }
        DefWindowProcW(hwnd, msg, wparam, lparam)
    }

    let (ready_tx, ready_rx) = mpsc::channel::<(isize, u32)>();
    let worker = std::thread::spawn(move || {
        unsafe {
            let class_name: Vec<u16> = "taskdock_tray_test\0".encode_utf16().collect();
            let mut wc: WNDCLASSW = std::mem::zeroed();
            wc.lpfnWndProc = Some(hide_on_close);
            wc.hInstance = GetModuleHandleW(std::ptr::null());
            wc.lpszClassName = class_name.as_ptr();
            if RegisterClassW(&wc) == 0 {
                return;
            }
            let hwnd = CreateWindowExW(
                0,
                class_name.as_ptr(),
                std::ptr::null(),
                WS_POPUP,
                0,
                0,
                0,
                0,
                std::ptr::null_mut(),
                std::ptr::null_mut(),
                wc.hInstance,
                std::ptr::null(),
            );
            if hwnd.is_null() {
                return;
            }
            // 零尺寸 + 不激活：只为拿到 WS_VISIBLE，不干扰桌面
            ShowWindow(hwnd, SW_SHOWNA);
            if ready_tx
                .send((hwnd as isize, GetCurrentThreadId()))
                .is_err()
            {
                return;
            }
            let mut msg: MSG = std::mem::zeroed();
            while GetMessageW(&mut msg, std::ptr::null_mut(), 0, 0) > 0 {
                TranslateMessage(&msg);
                DispatchMessageW(&msg);
            }
            // 消息泵退出后清理仍存活的隐藏窗口
            DestroyWindow(hwnd);
        }
    });
    let Ok((hwnd, thread_id)) = ready_rx.recv_timeout(Duration::from_secs(5)) else {
        eprintln!("跳过：测试窗口创建失败（无窗口站或类注册被拒）");
        let _ = worker.join();
        return;
    };

    let wins = vec![imp::qualify_close_test_window(win_at(
        hwnd,
        std::process::id(),
        "taskdock 托盘测试窗口",
        None,
    )).expect("fixture window identity")];
    let out = close_windows(&wins);
    assert_eq!(out.len(), 1);
    assert!(
        out[0].closed,
        "窗口从可见变为隐藏（关闭到托盘）应计为已关闭"
    );

    unsafe {
        PostThreadMessageW(thread_id, WM_QUIT, 0 as WPARAM, 0 as LPARAM);
    }
    worker.join().ok();
}

#[cfg(windows)]
#[test]
fn pids_for_identity_includes_own_test_process() {
    let exe = exe_path_of(std::process::id()).expect("测试进程应能解析自身 exe");
    let pids = pids_for_identity(&exe);
    assert!(
        pids.contains(&std::process::id()),
        "按 exe 身份应包含测试进程自身的 PID"
    );
}

#[cfg(windows)]
#[test]
fn kill_processes_terminates_spawned_child() {
    // 启动一个只活 30s 的无害子进程（ping），强制结束后应确认退出
    let mut child = std::process::Command::new("ping")
        .args(["-n", "30", "127.0.0.1"])
        .stdout(std::process::Stdio::null())
        .stderr(std::process::Stdio::null())
        .spawn()
        .expect("应能启动 ping 子进程");
    let pid = child.id();
    let out = kill_processes(&[pid]);
    assert_eq!(out.len(), 1);
    assert_eq!(out[0].pid, pid);
    assert!(out[0].killed, "存活子进程应能被 TerminateProcess 结束");
    let status = child.wait().expect("应能等待子进程退出");
    assert!(!status.success(), "被终止的子进程不应报成功退出");
}

#[cfg(windows)]
#[test]
fn kill_processes_refuses_to_terminate_itself() {
    let out = kill_processes(&[std::process::id()]);
    assert_eq!(out.len(), 1);
    assert!(!out[0].killed, "本进程 PID 必须拒绝终止（不自杀）");
}

#[cfg(windows)]
#[test]
fn post_quit_threads_ends_message_loop_thread() {
    use std::sync::mpsc;
    use windows_sys::Win32::Foundation::{HWND, LPARAM, WPARAM};
    use windows_sys::Win32::System::LibraryLoader::GetModuleHandleW;
    use windows_sys::Win32::System::Threading::GetCurrentThreadId;
    use windows_sys::Win32::UI::WindowsAndMessaging::{
        CreateWindowExW, DefWindowProcW, DispatchMessageW, GetMessageW, RegisterClassW,
        TranslateMessage, HWND_MESSAGE, MSG, WNDCLASSW,
    };

    // 本进程内起一个带消息泵的线程：WM_QUIT 到达后 GetMessage 返回 0，
    // 循环退出——验证「投递 WM_QUIT → 应用自行退出路径」这一机制本身。
    let (ready_tx, ready_rx) = mpsc::channel::<(isize, u32)>();
    let (done_tx, done_rx) = mpsc::channel::<()>();
    let worker = std::thread::spawn(move || unsafe {
        let class_name: Vec<u16> = "taskdock_quit_test\0".encode_utf16().collect();
        let mut wc: WNDCLASSW = std::mem::zeroed();
        wc.lpfnWndProc = Some(DefWindowProcW);
        wc.hInstance = GetModuleHandleW(std::ptr::null());
        wc.lpszClassName = class_name.as_ptr();
        if RegisterClassW(&wc) == 0 {
            return;
        }
        let hwnd = CreateWindowExW(
            0,
            class_name.as_ptr(),
            std::ptr::null(),
            0,
            0,
            0,
            0,
            0,
            HWND_MESSAGE,
            std::ptr::null_mut(),
            wc.hInstance,
            std::ptr::null(),
        );
        if hwnd.is_null() {
            return;
        }
        if ready_tx
            .send((hwnd as isize, GetCurrentThreadId()))
            .is_err()
        {
            return;
        }
        let mut msg: MSG = std::mem::zeroed();
        // GetMessage 返回 0（收到 WM_QUIT）即退出循环
        while GetMessageW(&mut msg, std::ptr::null_mut(), 0, 0) > 0 {
            TranslateMessage(&msg);
            DispatchMessageW(&msg);
        }
        done_tx.send(()).ok();
    });
    let Ok((_hwnd, thread_id)) = ready_rx.recv_timeout(Duration::from_secs(5)) else {
        eprintln!("跳过：测试窗口创建失败");
        return;
    };

    assert_eq!(
        post_quit_threads(&[thread_id]),
        1,
        "有消息队列的线程应能收到 WM_QUIT"
    );
    assert!(
        done_rx.recv_timeout(Duration::from_secs(3)).is_ok(),
        "消息泵收到 WM_QUIT 后应退出循环"
    );
    worker.join().ok();
}

#[cfg(windows)]
#[test]
fn request_processes_quit_reports_honest_failure_for_console_child() {
    // 控制台子进程（ping）没有消息队列：投递失败、不会退出——结果必须
    // 如实反映，不得虚报已退出；随后强杀清理。
    let mut child = std::process::Command::new("ping")
        .args(["-n", "30", "127.0.0.1"])
        .stdout(std::process::Stdio::null())
        .stderr(std::process::Stdio::null())
        .spawn()
        .expect("应能启动 ping 子进程");
    let pid = child.id();
    // threads_of_pids 应能扫到子进程的线程（无论有无消息队列）
    assert!(
        !threads_of_pids(&[pid]).is_empty(),
        "系统线程快照应包含子进程的线程"
    );
    let report = request_processes_quit(&[pid]);
    assert_eq!(report.process_total, 1);
    assert_eq!(report.posted_threads, 0, "无消息队列的线程投递应失败");
    assert_eq!(report.process_exited, 0, "控制台进程不应被 WM_QUIT 结束");
    // 清理：强杀子进程，避免测试残留 30s
    let _ = kill_processes(&[pid]);
    let _ = child.wait();
}

#[test]
fn uwp_family_parses_aumid_and_rejects_non_uwp() {
    assert_eq!(
        uwp_family("Microsoft.WindowsTerminal_8wekyb3d8bbwe!App").as_deref(),
        Some("microsoft.windowsterminal_8wekyb3d8bbwe")
    );
    assert_eq!(
        uwp_family("OpenAI.Codex_2p2nqsd0c76g0!App").as_deref(),
        Some("openai.codex_2p2nqsd0c76g0")
    );
    // 非 UWP：没有 '!' 不算包身份
    assert_eq!(uwp_family("c:\\program files\\kugou\\kugou.exe"), None);
    assert_eq!(uwp_family("!App"), None, "族名不能为空");
}

#[test]
fn launcher_family_stem_derives_main_app_name() {
    assert_eq!(
        launcher_family_stem(
            r"c:\users\asus\appdata\local\qoder cn\qoder cn launcher\qoder cn launcher.exe"
        )
        .as_deref(),
        Some("qoder cn")
    );
    assert_eq!(
        launcher_family_stem(r"d:\钉钉\dingding\dingtalklauncher.exe").as_deref(),
        Some("dingtalk")
    );
    assert_eq!(
        launcher_family_stem("C:\\App\\AppLauncher64.exe").as_deref(),
        Some("app")
    );
    // 真机快捷方式形态：QQ 的 ScLauncher、Blender 的 launcher
    assert_eq!(
        launcher_family_stem(r"c:\program files (x86)\tencent\qq\bin\qqsclauncher.exe").as_deref(),
        Some("qq")
    );
    assert_eq!(
        launcher_family_stem(
            r"c:\program files\blender foundation\blender 5.2\blender-launcher.exe"
        )
        .as_deref(),
        Some("blender")
    );
    // 非启动器、空名或纯数字名不推导，避免误伤正常应用
    assert_eq!(launcher_family_stem("C:\\App\\Qoder.exe"), None);
    assert_eq!(launcher_family_stem("C:\\App\\launcher.exe"), None);
    assert_eq!(launcher_family_stem("C:\\App\\123launcher.exe"), None);
    // UWP AUMID 没有 exe 文件名语义
    assert_eq!(
        launcher_family_stem("Microsoft.WindowsTerminal_8wekyb3d8bbwe!App"),
        None
    );
}

#[test]
fn windows_hit_families_matches_by_exe_path_containment() {
    let windows = vec![
            win_at(
                1,
                101,
                "终端",
                Some("C:\\Program Files\\WindowsApps\\Microsoft.WindowsTerminal_8wekyb3d8bbwe\\WindowsTerminal.exe"),
            ),
            win_at(2, 102, "记事本", Some("c:\\windows\\notepad.exe")),
        ];
    let families = vec![
        "microsoft.windowsterminal_8wekyb3d8bbwe".to_string(),
        "openai.codex_2p2nqsd0c76g0".to_string(),
    ];
    let out = windows_hit_families(&windows, &families);
    assert!(
        out["microsoft.windowsterminal_8wekyb3d8bbwe"],
        "打包应用窗口应按族名命中"
    );
    assert!(!out["openai.codex_2p2nqsd0c76g0"], "未运行的包不得误报");
}

#[test]
fn versioned_windowsapps_path_resolves_package_family() {
    // 真机路径形态（Windows Terminal 1.24）：目录名含版本与架构，
    // 旧实现用族名做子串永远匹配不到，UWP 目标因此永远没有绿点。
    let exe = r"C:\Program Files\WindowsApps\Microsoft.WindowsTerminal_1.24.12741.0_x64__8wekyb3d8bbwe\WindowsTerminal.exe";
    assert_eq!(
        package_family_from_windowsapps_exe(exe).as_deref(),
        Some("microsoft.windowsterminal_8wekyb3d8bbwe")
    );
    let windows = vec![win_at(1, 101, "终端", Some(exe))];
    let out = windows_hit_families(
        &windows,
        &["microsoft.windowsterminal_8wekyb3d8bbwe".to_string()],
    );
    assert!(out["microsoft.windowsterminal_8wekyb3d8bbwe"]);

    // 系统组件的 exe 不在 WindowsApps 下，路径无法推导族名（由进程 AUMID 兜底）
    assert_eq!(
        package_family_from_windowsapps_exe(r"C:\Windows\ImmersiveControlPanel\SystemSettings.exe"),
        None
    );
    // 结构不标准时不猜测
    assert_eq!(
        package_family_from_windowsapps_exe(r"C:\Program Files\WindowsApps\not-a-package\a.exe"),
        None
    );
    assert_eq!(
        package_family_from_windowsapps_exe(
            r"C:\Program Files\WindowsApps\App_1.0.0_x64_extra_8wekyb3d8bbwe\a.exe"
        ),
        None,
        "缺少标准双下划线分隔时不推导"
    );
}

#[cfg(windows)]
#[test]
fn aumid_family_uses_package_prefix() {
    assert_eq!(
        aumid_family("Microsoft.WindowsTerminal_8wekyb3d8bbwe!App").as_deref(),
        Some("microsoft.windowsterminal_8wekyb3d8bbwe")
    );
    assert_eq!(
        aumid_family(
            "windows.immersivecontrolpanel_cw5n1h2txyewy!Microsoft.Windows.ImmersiveControlPanel"
        )
        .as_deref(),
        Some("windows.immersivecontrolpanel_cw5n1h2txyewy")
    );
    assert_eq!(aumid_family(""), None);
}

#[cfg(windows)]
#[test]
fn identity_has_window_sees_own_process_window() {
    use windows_sys::Win32::System::LibraryLoader::GetModuleHandleW;
    use windows_sys::Win32::UI::WindowsAndMessaging::{
        CreateWindowExW, DefWindowProcW, DestroyWindow, DispatchMessageW, PeekMessageW,
        RegisterClassW, TranslateMessage, MSG, WNDCLASSW,
    };
    // 离屏 1×1 可见窗口：可被 EnumWindows 枚举（有标题、非工具窗口），
    // 又不会打扰桌面；属于本测试进程，用于验证「exe 身份 → 有窗口」。
    unsafe {
        let class_name: Vec<u16> = "taskdock_idw_test\0".encode_utf16().collect();
        let mut wc: WNDCLASSW = std::mem::zeroed();
        wc.lpfnWndProc = Some(DefWindowProcW);
        wc.hInstance = GetModuleHandleW(std::ptr::null());
        wc.lpszClassName = class_name.as_ptr();
        if RegisterClassW(&wc) == 0 {
            eprintln!("跳过：窗口类注册失败");
            return;
        }
        let title: Vec<u16> = "taskdock 身份检测测试窗口\0".encode_utf16().collect();
        let hwnd = CreateWindowExW(
            0,
            class_name.as_ptr(),
            title.as_ptr(),
            0x1000_0000, // WS_VISIBLE
            -32000,
            -32000,
            1,
            1,
            std::ptr::null_mut(),
            std::ptr::null_mut(),
            wc.hInstance,
            std::ptr::null(),
        );
        if hwnd.is_null() {
            eprintln!("跳过：测试窗口创建失败");
            return;
        }

        let exe = exe_path_of(std::process::id()).expect("测试进程应能解析自身 exe");
        let absent = "c:\\not\\a\\real\\app.exe".to_string();
        // 以本测试进程名伪造一个启动器身份：启动器拉起主程序后退出时，
        // 只剩主程序持有窗口，运行态必须能按家族名命中。
        let stem = std::path::Path::new(&exe)
            .file_stem()
            .expect("测试进程 exe 应有文件名")
            .to_string_lossy()
            .to_ascii_lowercase();
        let launcher_key = format!("c:\\not\\real\\{stem} launcher.exe");
        let keys = vec![exe.clone(), absent.clone(), launcher_key.clone()];
        let out = identity_has_window(&keys);
        assert!(out[&exe], "本进程持有的窗口应按 exe 身份命中");
        assert!(!out[&absent], "不存在的身份不得误报有窗口");
        assert!(
            out[&launcher_key],
            "启动器身份应按主程序家族名命中窗口（否则版本化安装的应用永远没有绿点）"
        );

        DestroyWindow(hwnd);
        let mut msg: MSG = std::mem::zeroed();
        while PeekMessageW(&mut msg, std::ptr::null_mut(), 0, 0, 1) != 0 {
            TranslateMessage(&msg);
            DispatchMessageW(&msg);
        }
    }
}

#[cfg(windows)]
#[test]
fn self_pid_resolves_to_test_binary() {
    let pid = std::process::id();
    let exe = exe_path_of(pid).expect("测试进程应能解析自身 exe");
    assert!(exe.ends_with(".exe"));
}

#[cfg(windows)]
#[test]
fn identity_pids_follows_launcher_family_to_main_process() {
    let pid = std::process::id();
    let exe = exe_path_of(pid).expect("测试进程应能解析自身 exe");
    let stem = std::path::Path::new(&exe)
        .file_stem()
        .expect("测试进程 exe 应有文件名")
        .to_string_lossy()
        .to_ascii_lowercase();
    let launcher = format!("c:\\not\\real\\{stem} launcher.exe");
    assert!(
        pids_for_identity(&launcher).contains(&pid),
        "退出/结束动作必须能沿启动器家族名找到主程序进程"
    );
}

#[test]
fn matchers_reject_empty_input() {
    assert!(windows_for_exe("").is_empty());
    assert!(windows_for_title("   ").is_empty());
}

// ── 问题 1：窗口身份误匹配（跨应用同名 / 多实例 / 路径变化）─────

fn win_at(hwnd: isize, pid: u32, title: &str, exe: Option<&str>) -> WindowInfo {
    WindowInfo {
        hwnd,
        pid,
        title: title.into(),
        class_name: "C".into(),
        is_minimized: false,
        exe_path: exe.map(str::to_string),
    }
}

#[test]
fn identity_windows_exclude_cross_app_same_title() {
    let target = "C:\\Program Files\\WeChat\\WeChat.exe";
    let mut related = HashSet::new();
    related.insert(9002u32);
    let windows = vec![
        // 其他应用恰好也叫「微信」（记事本窗口标题）
        win_at(1, 9001, "微信", Some("C:\\Windows\\notepad.exe")),
        win_at(2, 9002, "微信", Some(target)),
    ];
    let got = select_identity_windows(&windows, target, &related, Some("微信"));
    assert_eq!(got.len(), 1, "跨应用同名标题不得进入候选集");
    assert_eq!(got[0].hwnd, 2);
}

#[test]
fn identity_windows_keep_multi_instance_and_child_process_windows() {
    let target = "C:\\Program Files\\Tencent\\QQNT\\QQ.exe";
    let mut related = HashSet::new();
    related.insert(9103u32); // 子进程（宿主把窗口交给 helper）
    let windows = vec![
        win_at(1, 9101, "QQ", Some(target)),
        win_at(2, 9102, "QQ - 主面板", Some(target)),
        win_at(
            3,
            9103,
            "QQ - 聊天窗口",
            Some("C:\\Program Files\\Tencent\\QQNT\\QQHelper.exe"),
        ),
    ];
    // 多实例全部保留；标题提示只在同款多窗口时再收窄
    let all = select_identity_windows(&windows, target, &related, None);
    assert_eq!(all.len(), 3);
    let narrowed = select_identity_windows(&windows, target, &related, Some("聊天窗口"));
    assert_eq!(narrowed.len(), 1);
    assert_eq!(narrowed[0].hwnd, 3, "子进程持有的窗口应按进程树身份保留");
}

#[test]
fn close_exact_owner_matches_only_qualified_exe_and_narrows_title() {
    let target = r"C:\App\Main.exe";
    let candidate = |hwnd, owner: &str, title| CloseCandidate {
        window: win_at(hwnd, 12, title, Some(target)),
        identity: NativeCloseIdentity { hwnd, pid: 12, thread: 17, process_created: 23,
            class_name: "C".into(), exe_path: owner.into() },
    };
    let rows = vec![candidate(1, target, "home"), candidate(2, r"c:\app\MAIN.EXE", "chat"),
        candidate(3, r"D:\Other\Main.exe", "foreign"), candidate(4, r"C:\App\Helper.exe", "child")];
    let select = |exe, hint| super::part_01::select_exact_close_candidates(rows.clone(), exe, hint)
        .map(|r| r.iter().map(|c| c.window.hwnd).collect::<Vec<_>>());
    assert_eq!(select(" c:/app/Main.exe ", None).unwrap(), vec![1, 2]);
    assert_eq!(select(target, Some("CHAT")).unwrap(), vec![2]);
    assert_eq!(select(target, Some("foreign")).unwrap(), vec![1, 2]);
    assert!(select(r"C:\App\MainLauncher.exe", None).unwrap_err().contains("暂无可核对的窗口"));
    assert!(select("", None).is_err());
    assert!(super::part_01::select_exact_close_candidates(Vec::new(), target, None).is_err());
}

#[test]
fn title_hint_cannot_pull_in_foreign_window() {
    let target = "C:\\Program Files\\WeChat\\WeChat.exe";
    let related = HashSet::new();
    let windows = vec![
        win_at(1, 9201, "微信", Some(target)),
        win_at(
            2,
            9202,
            "微信开发文档 - 浏览器",
            Some("C:\\Program Files\\Chrome\\chrome.exe"),
        ),
    ];
    let got = select_identity_windows(&windows, target, &related, Some("微信开发文档"));
    assert_eq!(got.len(), 1, "标题命中也不得越过进程身份");
    assert_eq!(got[0].hwnd, 1);
}

#[test]
fn identity_windows_follow_exe_path_change() {
    let target = "C:\\Program Files\\WeChat\\WeChat.exe";
    let related = HashSet::new();
    let windows = vec![
        // 旧路径（软件升级/迁移后不再属于目标身份）
        win_at(1, 9301, "微信", Some("D:\\OldWeChat\\WeChat.exe")),
    ];
    assert!(select_identity_windows(&windows, target, &related, None).is_empty());
    // 新路径下的窗口可被识别
    let windows_new = vec![win_at(2, 9302, "微信", Some(target))];
    assert_eq!(
        select_identity_windows(&windows_new, target, &related, None).len(),
        1
    );
}

// ── 问题 10：多窗口选择与记忆 ─────────────────────────────

fn win(hwnd: isize, title: &str, class: &str) -> WindowInfo {
    WindowInfo {
        hwnd,
        pid: 1000 + hwnd as u32,
        title: title.into(),
        class_name: class.into(),
        is_minimized: false,
        exe_path: Some("c:\\app\\app.exe".into()),
    }
}

#[test]
fn pick_window_prefers_exact_memory_then_class_then_longest_title() {
    let wins = vec![
        win(1, "项目 A — 编辑器", "Chrome_WidgetWin_1"),
        win(2, "项目 B — 编辑器", "Chrome_WidgetWin_1"),
        win(3, "设置", "Chrome_WidgetWin_1"),
        win(4, "终端", "ConsoleWindowClass"),
    ];
    // 1) 记忆精确命中（同类名 + 同标题）
    let m = WindowMemory {
        class_name: "Chrome_WidgetWin_1".into(),
        title: "项目 B — 编辑器".into(),
        exe_path: String::new(),
        origin: MemoryOrigin::Auto,
    };
    assert_eq!(pick_window(&wins, Some(&m)).unwrap().hwnd, 2);
    // 2) 标题变了（用户切了标签）→ 仍按类名落到同一种窗口
    let m2 = WindowMemory {
        class_name: "ConsoleWindowClass".into(),
        title: "早已关闭的终端".into(),
        exe_path: String::new(),
        origin: MemoryOrigin::Auto,
    };
    assert_eq!(pick_window(&wins, Some(&m2)).unwrap().hwnd, 4);
    // 3) 类名也不认识 → 回退最长标题
    let m3 = WindowMemory {
        class_name: "Nope".into(),
        title: "nope".into(),
        exe_path: String::new(),
        origin: MemoryOrigin::Auto,
    };
    let picked = pick_window(&wins, Some(&m3)).unwrap();
    assert_eq!(
        picked.title.chars().count(),
        wins.iter().map(|w| w.title.chars().count()).max().unwrap()
    );
    // 4) 无记忆 → 最长标题；空集合 → None
    assert!(pick_window(&wins, None).is_some());
    assert!(pick_window(&[], Some(&m)).is_none());
}

#[test]
fn window_memory_persists_without_hwnd() {
    let db = Db::open_in_memory().unwrap();
    let w = win(424242, "我的项目 — 编辑器", "Chrome_WidgetWin_1");
    assert!(load_memory(&db, "t1").is_none(), "初始无记忆");
    save_memory(&db, "t1", &w).unwrap();
    let m = load_memory(&db, "t1").expect("应能读回记忆");
    assert_eq!(m.class_name, "Chrome_WidgetWin_1");
    assert_eq!(m.title, "我的项目 — 编辑器");
    assert_eq!(m.origin, MemoryOrigin::Auto, "自动记忆来源必须是 auto");
    // 落库内容里不得出现 HWND 数字（句柄是易变身份，绝不持久化）
    let raw = db
        .get_setting("nav_window_memory")
        .unwrap()
        .unwrap()
        .to_string();
    assert!(!raw.contains("424242"), "不得把 HWND 写入数据库: {}", raw);
    // 不同目标互不干扰
    assert!(load_memory(&db, "t2").is_none());
    forget_memory(&db, "t1").unwrap();
    assert!(load_memory(&db, "t1").is_none());
}

#[test]
fn user_memory_origin_persists_and_reads_back() {
    let db = Db::open_in_memory().unwrap();
    let w = win(777, "用户挑的窗口", "Chrome_WidgetWin_1");
    save_user_memory(&db, "t1", &w).unwrap();
    let m = load_memory(&db, "t1").expect("显式选择应能读回");
    assert_eq!(m.origin, MemoryOrigin::User, "显式选择来源必须是 user");
    assert_eq!(m.title, "用户挑的窗口");
    // 旧数据（无 origin 字段）→ 反序列化为 Auto，绝不误判成用户显式选择
    db.set_setting(
        "nav_window_memory",
        serde_json::json!({ "t2": { "class_name": "C", "title": "T" } }),
    )
    .unwrap();
    assert_eq!(load_memory(&db, "t2").unwrap().origin, MemoryOrigin::Auto);
}

#[test]
fn automatic_memory_does_not_replace_user_choice() {
    let db = Db::open_in_memory().unwrap();
    save_user_memory(&db, "t1", &win(1, "用户窗口", "Class")).unwrap();
    save_memory(&db, "t1", &win(2, "其他窗口", "Class")).unwrap();
    let m = load_memory(&db, "t1").unwrap();
    assert_eq!(m.origin, MemoryOrigin::User);
    assert_eq!(m.title, "用户窗口");
}

#[test]
fn missing_explicit_window_must_not_select_another_of_same_class() {
    let selected = WindowMemory {
        class_name: "Class".into(),
        title: "窗口 A".into(),
        exe_path: String::new(),
        origin: MemoryOrigin::User,
    };
    assert!(pick_window(&[win(2, "窗口 B", "Class")], Some(&selected)).is_none());
}

#[test]
fn window_memory_survives_corrupted_value() {
    let db = Db::open_in_memory().unwrap();
    // 人为写入损坏结构：必须安全降级为「无记忆」，不能 panic
    db.set_setting(
        "nav_window_memory",
        serde_json::json!({ "t1": "not-an-object" }),
    )
    .unwrap();
    assert!(load_memory(&db, "t1").is_none());
    // 损坏后仍可正常写入新记忆
    save_memory(&db, "t1", &win(1, "X", "Y")).unwrap();
    assert_eq!(load_memory(&db, "t1").unwrap().title, "X");
}
