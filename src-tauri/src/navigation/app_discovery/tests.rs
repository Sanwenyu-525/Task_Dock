use super::*;

/// tasklist 返回「Weixin.exe」这类带扩展名、原样大小写的进程名，
/// app_key 的 `file_stem()` 是「weixin」：归一后必须能命中 process_only。
/// 回归：旧实现直接比较两者（含/不含 .exe）永远不相等，托盘应用全被误判未运行，
/// 表现为「微信 / Snipaste 在运行却没有绿点」。
#[test]
fn process_only_matches_tasklist_names_with_extension() {
    let stems = proc_stem_set(&[
        "Weixin.exe".to_string(),
        "SNIPASTE.EXE".to_string(),
        "clash-verge.exe".to_string(),
    ]);
    assert!(stems.contains("weixin"));
    assert!(stems.contains("snipaste"));
    assert_eq!(
        state_for_key(r"d:\微信\weixin\weixin.exe", false, &stems),
        RunningState::ProcessOnly
    );
    // app_key 保留原始大小写（手工添加的目标）也要命中
    assert_eq!(
        state_for_key(r"D:\Tools\Snipaste.exe", false, &stems),
        RunningState::ProcessOnly
    );
    assert_eq!(
        state_for_key(r"d:\develop\clash verge\clash-verge.exe", false, &stems),
        RunningState::ProcessOnly
    );
    // 进程不在 → 未运行
    assert_eq!(
        state_for_key(r"d:\tools\other.exe", false, &stems),
        RunningState::NotRunning
    );
    // 有窗口优先
    assert_eq!(
        state_for_key(r"d:\微信\weixin\weixin.exe", true, &stems),
        RunningState::HasWindow
    );
    // UWP 无 exe 身份：没有窗口就不猜
    assert_eq!(
        state_for_key("family!app", false, &stems),
        RunningState::NotRunning
    );
}

/// 启动器外壳：配置的是 `Qoder CN Launcher.exe` / `DingtalkLauncher.exe`，
/// 启动器拉起主程序后自身退出，运行中的进程只有主程序名。
/// 回归：只按启动器文件名干匹配会把「应用明明开着」误判为未运行（无绿点）。
#[test]
fn launcher_key_matches_running_main_process_family() {
    let stems = proc_stem_set(&["Qoder CN.exe".to_string(), "DingTalk.exe".to_string()]);
    assert_eq!(
        state_for_key(
            r"c:\users\asus\appdata\local\qoder cn\qoder cn launcher\qoder cn launcher.exe",
            false,
            &stems
        ),
        RunningState::ProcessOnly,
        "启动器目标必须能匹配到主程序同名进程"
    );
    assert_eq!(
        state_for_key(r"d:\钉钉\dingding\dingtalklauncher.exe", false, &stems),
        RunningState::ProcessOnly,
        "无分隔符的 Launcher 词尾同样要能匹配主程序"
    );
    // 家族名只做完整文件名干比较：相近但不同的应用不得被误判为运行
    assert_eq!(
        state_for_key(r"c:\tools\qoder-cn-launcher\qoder-cn.exe", false, &stems),
        RunningState::NotRunning
    );
    // 有窗口优先于进程判定
    assert_eq!(
        state_for_key(
            r"c:\users\asus\appdata\local\qoder cn\qoder cn launcher\qoder cn launcher.exe",
            true,
            &stems
        ),
        RunningState::HasWindow
    );
}

/// 真机取消时序：开始菜单首个分块到达后取消——
/// 该来源不得被标记完成，后续来源（注册表/UWP）不得启动，结果必须是 cancelled。
#[cfg(windows)]
#[test]
#[ignore = "真机扫描（取消时序，访问开始菜单）"]
fn cancelling_inside_source_keeps_source_incomplete() {
    let cancel = ScanCancel::default();
    let mut done_sources: Vec<String> = Vec::new();
    let mut saw_startmenu_chunk = false;
    let result = scan_installed_apps_streaming(true, Some(&cancel), |apps, source, _d, done| {
        if source == "startmenu" && !apps.is_empty() && !saw_startmenu_chunk {
            saw_startmenu_chunk = true;
            cancel.cancel();
        }
        if done {
            done_sources.push(source.to_string());
        }
    });
    if !saw_startmenu_chunk {
        eprintln!("skip: 本机开始菜单首个分块无应用，无法复现中途取消");
        return;
    }
    assert!(result.cancelled, "中途取消必须标记 cancelled");
    assert!(
        !done_sources.iter().any(|s| s == "startmenu"),
        "取消中的来源不得推进 sources_done：{:?}",
        done_sources
    );
    assert!(
        !result.counts.contains_key("known")
            && !result.counts.contains_key("registry")
            && !result.counts.contains_key("uwp"),
        "取消后不得启动后续来源：{:?}",
        result.counts
    );
    assert!(!result.apps.is_empty(), "取消前已发现的应用不得丢失");
}

/// 真机取消时序：一个来源完整结束后取消——
/// 已完成的来源仍计一次，后续来源不得启动，结果 cancelled。
#[cfg(windows)]
#[test]
#[ignore = "真机扫描（来源间取消时序）"]
fn cancelling_between_sources_keeps_completed_source_count() {
    let cancel = ScanCancel::default();
    let mut done_sources: Vec<String> = Vec::new();
    let result = scan_installed_apps_streaming(true, Some(&cancel), |_apps, source, _d, done| {
        if done {
            done_sources.push(source.to_string());
            if source == "startmenu" {
                cancel.cancel();
            }
        }
    });
    assert!(result.cancelled, "来源间取消必须标记 cancelled");
    assert_eq!(
        done_sources,
        vec!["startmenu".to_string()],
        "已完成来源保留完成事件，后续来源不得出现"
    );
    assert!(result.counts.contains_key("startmenu"));
    assert!(!result.counts.contains_key("registry"));
}

/// 真机验证渐进扫描：来源批次按顺序到达、批间 app_key 不重复、累计数单调且等于最终结果；
/// 同一来源内的中间批次不得推进 sources_done。
#[cfg(windows)]
#[test]
#[ignore = "真机扫描（访问开始菜单/注册表/应用商店，耗时数秒）"]
fn streaming_scan_emits_source_batches_and_final_result() {
    use std::collections::HashSet;
    let mut seen: HashSet<String> = HashSet::new();
    let mut batches = 0usize;
    let mut last_discovered = 0usize;
    let mut monotonic = true;
    let mut no_cross_batch_dupes = true;
    let mut last_done_source = String::new();
    let mut sources_done = 0usize;
    let started = std::time::Instant::now();
    let result =
        scan_installed_apps_streaming(true, None, |apps, source, discovered, source_done| {
            batches += 1;
            println!(
                "batch {} source={} new={} discovered={} done={} at {:?}",
                batches,
                source,
                apps.len(),
                discovered,
                source_done,
                started.elapsed()
            );
            for a in apps {
                if !seen.insert(a.app_key.clone()) {
                    no_cross_batch_dupes = false;
                }
            }
            if discovered < last_discovered {
                monotonic = false;
            }
            last_discovered = discovered;
            if source_done {
                assert_ne!(last_done_source, source, "同一来源不能重复推送完成事件");
                last_done_source = source.to_string();
                sources_done += 1;
            }
        });
    assert!(batches > 0, "至少应有来源批次");
    assert!(no_cross_batch_dupes, "同一 app_key 不得跨批重复推送");
    assert!(monotonic, "累计发现数必须单调不减");
    assert_eq!(result.apps.len(), last_discovered, "最终结果与累计数应一致");
    assert_eq!(sources_done, SCAN_SOURCES_TOTAL, "完整扫描应完成全部来源");
    assert!(!result.cancelled, "未取消的扫描不得标记取消");
}

/// 测试用候选构造器。
fn test_app(key: &str, name: &str, tier: &str) -> DiscoveredApp {
    DiscoveredApp {
        app_key: key.into(),
        display_name: name.into(),
        category: "other".into(),
        exe_path: key.into(),
        launch_args: String::new(),
        working_dir: String::new(),
        app_user_model_id: String::new(),
        window_title_hint: String::new(),
        source: "startmenu".into(),
        tier: tier.into(),
    }
}

/// 分块：来源内超过上限时按 60 条一片推送，最后一片才标记来源完成。
#[test]
fn collector_chunks_large_sources_and_marks_only_last_chunk_done() {
    let mut emitted: Vec<(usize, bool, usize)> = Vec::new();
    {
        let mut on_batch =
            |apps: &[DiscoveredApp], _source: &str, discovered: usize, done: bool| {
                emitted.push((apps.len(), done, discovered));
            };
        let mut c = ScanCollector::new(&mut on_batch, None);
        c.begin_source("startmenu");
        for i in 0..130 {
            c.push(test_app(
                &format!("k{}", i),
                &format!("App {}", i),
                "normal",
            ));
        }
        assert_eq!(c.end_source(true), 130);
    }
    let sizes: Vec<usize> = emitted.iter().map(|(n, _, _)| *n).collect();
    assert_eq!(sizes, vec![60, 60, 10], "大批次必须按上限切片");
    assert_eq!(
        emitted.iter().filter(|(_, done, _)| *done).count(),
        1,
        "只有最后一片标记来源完成"
    );
    assert!(emitted.last().unwrap().1, "最后一片必须是完成片");
    assert_eq!(emitted.last().unwrap().2, 130, "累计发现数等于总数");
}

/// 空来源也要推送一次完成事件，否则前端进度停在 x/y 不动。
#[test]
fn collector_emits_completion_for_empty_source() {
    let mut calls: Vec<(usize, bool)> = Vec::new();
    {
        let mut on_batch = |apps: &[DiscoveredApp], _s: &str, _d: usize, done: bool| {
            calls.push((apps.len(), done));
        };
        let mut c = ScanCollector::new(&mut on_batch, None);
        c.begin_source("known");
        assert_eq!(c.end_source(true), 0);
    }
    assert_eq!(calls, vec![(0, true)]);
}

/// 取消中的来源：已发现的真实条目照常分批推送，但**任何一片都不得标记完成**。
#[test]
fn cancelled_source_publishes_discovered_apps_without_completion() {
    let cancel = ScanCancel::default();
    let mut emitted: Vec<(usize, usize, bool)> = Vec::new();
    {
        let mut on_batch = |apps: &[DiscoveredApp], _s: &str, discovered: usize, done: bool| {
            emitted.push((apps.len(), discovered, done));
        };
        let mut c = ScanCollector::new(&mut on_batch, Some(&cancel));
        c.begin_source("startmenu");
        for i in 0..65 {
            c.push(test_app(
                &format!("k{}", i),
                &format!("App {}", i),
                "normal",
            ));
        }
        cancel.cancel();
        assert_eq!(c.end_source(!c.cancelled()), 65);
        assert_eq!(c.apps.len(), 65, "取消不得丢失已发现的应用");
    }
    assert_eq!(
        emitted,
        vec![(60, 60, false), (5, 65, false)],
        "取消来源只推送数据，不发送完成片；剩余 5 条必须补发"
    );
    assert!(
        emitted.iter().all(|(_, _, done)| !done),
        "取消来源不得推进 sources_done"
    );
}

/// 恰好整批（60 条）后取消：不产生任何空完成片。
#[test]
fn cancelled_source_at_exact_chunk_boundary_emits_no_completion() {
    let cancel = ScanCancel::default();
    let mut emitted: Vec<(usize, bool)> = Vec::new();
    {
        let mut on_batch = |apps: &[DiscoveredApp], _s: &str, _d: usize, done: bool| {
            emitted.push((apps.len(), done));
        };
        let mut c = ScanCollector::new(&mut on_batch, Some(&cancel));
        c.begin_source("known");
        for i in 0..60 {
            c.push(test_app(&format!("b{}", i), &format!("B {}", i), "normal"));
        }
        cancel.cancel();
        assert_eq!(c.end_source(!c.cancelled()), 60);
    }
    assert_eq!(
        emitted,
        vec![(60, false)],
        "边界取消不得补发空完成片，也不得把已满的一批标成完成"
    );
}

/// 取消后没有任何新增：不推送任何批次（避免无意义的空事件）。
#[test]
fn cancelled_source_without_apps_emits_nothing() {
    let cancel = ScanCancel::default();
    cancel.cancel();
    let mut batches = 0usize;
    {
        let mut on_batch = |_: &[DiscoveredApp], _: &str, _: usize, _: bool| batches += 1;
        let mut c = ScanCollector::new(&mut on_batch, Some(&cancel));
        c.begin_source("app_paths");
        assert_eq!(c.end_source(!c.cancelled()), 0);
    }
    assert_eq!(batches, 0, "取消的空来源不得发送完成片");
}

/// 正常完成且恰好整批：补发一个空完成片推进进度，且只补一次。
#[test]
fn completed_source_at_exact_chunk_boundary_emits_one_completion() {
    let mut emitted: Vec<(usize, bool)> = Vec::new();
    {
        let mut on_batch = |apps: &[DiscoveredApp], _s: &str, _d: usize, done: bool| {
            emitted.push((apps.len(), done));
        };
        let mut c = ScanCollector::new(&mut on_batch, None);
        c.begin_source("registry");
        for i in 0..120 {
            c.push(test_app(&format!("r{}", i), &format!("R {}", i), "normal"));
        }
        assert_eq!(c.end_source(true), 120);
    }
    assert_eq!(
        emitted,
        vec![(60, false), (60, false), (0, true)],
        "正好整批完成时只需一个空完成片"
    );
}

/// 取消令牌：在途请求可取消、Drop 注销；取消先到扫描后到时注册即生效；
/// 待取消意图只消费一次，不会污染同 id 的后续注册（实际 id 每次唯一）。
#[test]
fn cancel_token_lifecycle_and_pre_cancel() {
    let guard = ScanGuard::register("scan-cancel-test").expect("合法 scan_id 应注册");
    assert!(request_cancel("scan-cancel-test"), "在途请求应可取消");
    assert!(guard.token().is_cancelled());
    drop(guard);

    assert!(
        request_cancel("scan-early-cancel"),
        "扫描尚未注册时取消也必须被记录"
    );
    let guard = ScanGuard::register("scan-early-cancel").expect("合法 scan_id 应注册");
    assert!(
        guard.token().is_cancelled(),
        "先到的取消必须在注册时立即生效"
    );
    drop(guard);
    let late = ScanGuard::register("scan-early-cancel").expect("合法 scan_id 应注册");
    assert!(!late.token().is_cancelled(), "待取消意图只能消费一次");

    assert!(!request_cancel("  "), "空 scan_id 不接受取消");
    assert!(ScanGuard::register("   ").is_none(), "空 scan_id 不注册");
}

#[test]
fn pre_cancelled_scan_reports_cancelled_without_batches() {
    let cancel = ScanCancel::default();
    cancel.cancel();
    let mut batches = 0usize;
    let result = scan_installed_apps_streaming(true, Some(&cancel), |_, _, _, _| batches += 1);
    assert!(result.cancelled);
    assert_eq!(batches, 0, "已取消的扫描不得推送批次");
    assert_eq!(result.diagnostics.get("scan_cancelled"), Some(&1));
    assert!(result.apps.is_empty());
}

/// 同 exe 去重时普通项必须顶替先到的高级项（例如「卸载 Foo」先被遍历到）。
#[test]
fn normal_tier_replaces_earlier_advanced_entry() {
    let mut apps = Vec::new();
    push_unique(
        &mut apps,
        test_app("c:\\app\\foo.exe", "卸载 Foo", "advanced"),
    );
    push_unique(&mut apps, test_app("c:\\app\\foo.exe", "Foo", "normal"));
    assert_eq!(apps.len(), 1);
    assert_eq!(apps[0].tier, "normal");
    assert_eq!(apps[0].display_name, "Foo");
    // 反向顺序：普通项先到，后续高级项不得覆盖。
    let mut apps = Vec::new();
    push_unique(&mut apps, test_app("c:\\app\\bar.exe", "Bar", "normal"));
    push_unique(
        &mut apps,
        test_app("c:\\app\\bar.exe", "卸载 Bar", "advanced"),
    );
    assert_eq!(apps.len(), 1);
    assert_eq!(apps[0].display_name, "Bar");
}

/// 同名不同程序必须保持两条（不按显示名合并）。
#[test]
fn same_display_name_different_exe_stays_separate() {
    let mut apps = Vec::new();
    push_unique(&mut apps, test_app("c:\\a\\wechat.exe", "微信", "normal"));
    push_unique(&mut apps, test_app("c:\\b\\wechat.exe", "微信", "normal"));
    push_unique(
        &mut apps,
        test_app("c:\\c\\devtools.exe", "微信开发者工具", "normal"),
    );
    assert_eq!(apps.len(), 3);
}

#[test]
fn categories_match_common_apps() {
    assert_eq!(category_for_exe("c:\\chrome\\chrome.exe"), "browser");
    assert_eq!(category_for_exe("c:\\edge\\msedge.exe"), "browser");
    assert_eq!(category_for_exe("c:\\tencent\\wechat\\wechat.exe"), "im");
    assert_eq!(category_for_exe("c:\\kugou\\kugou.exe"), "music");
    assert_eq!(category_for_exe("c:\\cloud music\\cloudmusic.exe"), "music");
    assert_eq!(category_for_exe("c:\\ide\\code.exe"), "dev");
    assert_eq!(category_for_exe("c:\\something\\weird.exe"), "other");
}

#[test]
fn title_hints_for_cn_apps() {
    assert_eq!(
        title_hint_for_exe("c:\\tencent\\wechat\\wechat.exe"),
        "微信"
    );
    assert_eq!(title_hint_for_exe("c:\\kugou\\kugou.exe"), "酷狗");
    assert_eq!(title_hint_for_exe("c:\\app\\unknown.exe"), "");
}

#[test]
fn push_unique_dedupes_by_app_key() {
    let mut apps = Vec::new();
    push_unique(
        &mut apps,
        DiscoveredApp {
            app_key: "a".into(),
            display_name: "A".into(),
            category: "other".into(),
            exe_path: String::new(),
            launch_args: String::new(),
            working_dir: String::new(),
            app_user_model_id: String::new(),
            window_title_hint: String::new(),
            source: "startmenu".into(),
            tier: "normal".into(),
        },
    );
    push_unique(
        &mut apps,
        DiscoveredApp {
            app_key: "a".into(),
            display_name: "A dup".into(),
            category: "other".into(),
            exe_path: String::new(),
            launch_args: String::new(),
            working_dir: String::new(),
            app_user_model_id: String::new(),
            window_title_hint: String::new(),
            source: "registry".into(),
            tier: "normal".into(),
        },
    );
    push_unique(
        &mut apps,
        DiscoveredApp {
            app_key: String::new(),
            display_name: "empty key".into(),
            category: "other".into(),
            exe_path: String::new(),
            launch_args: String::new(),
            working_dir: String::new(),
            app_user_model_id: String::new(),
            window_title_hint: String::new(),
            source: "startmenu".into(),
            tier: "normal".into(),
        },
    );
    assert_eq!(apps.len(), 1, "同 key 与空 key 不得重复入库");
    assert_eq!(
        apps[0].display_name, "A",
        "先到者保留（来源优先级由调用顺序决定）"
    );
}

#[cfg(windows)]
#[test]
fn scan_returns_only_valid_targets() {
    let r = scan_installed_apps(true);
    for a in &r.apps {
        if a.source == "uwp" {
            assert!(!a.app_user_model_id.is_empty());
            assert!(super::super::validate_aumid(&a.app_user_model_id).is_ok());
        } else {
            assert!(
                !a.exe_path.is_empty(),
                "非 UWP 发现项必须有 exe：{:?}",
                a.display_name
            );
            assert!(
                super::super::validate_exe_path(&a.exe_path).is_ok(),
                "发现项必须通过安全校验：{} -> {}",
                a.display_name,
                a.exe_path
            );
        }
        assert!(!a.display_name.trim().is_empty());
        assert!(
            a.tier == "normal" || a.tier == "advanced",
            "扫描候选只能是普通项或高级项：{} -> {}",
            a.display_name,
            a.tier
        );
    }
}

#[cfg(windows)]
#[test]
fn running_states_distinguish_levels() {
    // 本测试进程自身：exe 在运行（进程存在），但无顶层窗口。
    // 必须是 ProcessOnly——旧实现拿 file_stem（无 .exe）去比 tasklist 全名，
    // 这里会退化成 NotRunning，「托盘应用没有绿点」就是这么来的。
    let exe = std::env::current_exe()
        .unwrap()
        .to_string_lossy()
        .to_ascii_lowercase();
    let map = running_states(&[exe]);
    let s = map.values().next().unwrap();
    assert_eq!(
        *s,
        RunningState::ProcessOnly,
        "测试进程在运行且无 GUI 窗口，应判定为仅进程"
    );
}

#[test]
fn display_icon_only_accepts_exe_without_arguments() {
    // 带引号 + 图标索引：取 exe 本身
    assert_eq!(
        exe_from_display_icon("\"C:\\Program Files\\App\\app.exe\",0"),
        Some("C:\\Program Files\\App\\app.exe".to_string())
    );
    assert_eq!(
        exe_from_display_icon("C:\\App\\app.exe,-1"),
        Some("C:\\App\\app.exe".to_string())
    );
    // 图标资源 / DLL / 空值不能当启动目标
    assert_eq!(exe_from_display_icon("C:\\App\\icon.ico"), None);
    assert_eq!(exe_from_display_icon("C:\\App\\res.dll,2"), None);
    assert_eq!(exe_from_display_icon("   "), None);
}

#[test]
fn uninstallers_and_setup_helpers_are_invalid() {
    // 无效：卸载/安装例程本身不是可交互应用，不进候选
    assert_eq!(
        candidate_tier("Foo", "c:\\app\\unins000.exe"),
        CandidateTier::Invalid
    );
    assert_eq!(
        candidate_tier("Foo", "c:\\app\\uninstall.exe"),
        CandidateTier::Invalid
    );
    assert_eq!(
        candidate_tier("Foo", "c:\\app\\setup.exe"),
        CandidateTier::Invalid
    );
    assert_eq!(
        candidate_tier("Foo", "c:\\app\\setup64.exe"),
        CandidateTier::Invalid
    );
    assert_eq!(
        candidate_tier("Foo", "c:\\app\\installer.exe"),
        CandidateTier::Invalid
    );
    // 正常应用不能被误杀（开发工具、通讯、便携程序）
    assert_eq!(
        candidate_tier(
            "Visual Studio Code",
            "c:\\program files\\microsoft vs code\\code.exe"
        ),
        CandidateTier::Normal
    );
    assert_eq!(
        candidate_tier("企业微信", "c:\\tencent\\wxwork\\wxwork.exe"),
        CandidateTier::Normal
    );
    assert_eq!(
        candidate_tier("便携工具", "d:\\portable\\tool.exe"),
        CandidateTier::Normal
    );
}

#[test]
fn updater_and_service_components_are_advanced_not_deleted() {
    // 高级项：可展开查看，不能被当作无效直接删除
    assert_eq!(
        candidate_tier("Google Update", "c:\\app\\updater.exe"),
        CandidateTier::Advanced
    );
    assert_eq!(
        candidate_tier("Acme 更新服务", "c:\\app\\acme_service.exe"),
        CandidateTier::Advanced
    );
    assert_eq!(
        candidate_tier("Crash Reporter", "c:\\app\\crashpad_handler.exe"),
        CandidateTier::Advanced
    );
    assert_eq!(
        candidate_tier("Background Service", "c:\\app\\agent.exe"),
        CandidateTier::Advanced
    );
    // 卸载入口指向主程序时（名称而非安装器文件）默认折叠，仍可展开
    assert_eq!(
        candidate_tier("Uninstall Foo", "c:\\app\\foo.exe"),
        CandidateTier::Advanced
    );
    // 开发工具文件名含 update/service 但语义独立，不得误折叠
    assert_eq!(
        candidate_tier("CodeUpdater 调试工具", "c:\\dev\\update-checker.exe"),
        CandidateTier::Normal
    );
    assert_eq!(
        candidate_tier("ServiceHub", "c:\\jetbrains\\servicehub.exe"),
        CandidateTier::Normal
    );
    assert_eq!(
        candidate_tier("Windows Terminal", "c:\\terminal\\windows-terminal.exe"),
        CandidateTier::Normal
    );
}

#[cfg(windows)]
#[test]
fn lnk_budget_truncation_is_accurate() {
    let dir = std::env::temp_dir().join(format!("task-dock-lnk-budget-{}", std::process::id()));
    let _ = std::fs::create_dir_all(&dir);
    for name in ["a.lnk", "b.lnk"] {
        std::fs::write(dir.join(name), b"broken").unwrap();
    }
    let mut diags = HashMap::new();
    let mut truncated = false;
    let mut budget = 2usize;
    {
        let mut on_batch = |_: &[DiscoveredApp], _: &str, _: usize, _: bool| {};
        let mut c = ScanCollector::new(&mut on_batch, None);
        walk_lnk_dir(&dir, 0, &mut budget, &mut c, &mut truncated, &mut diags);
    }
    assert!(!truncated, "预算恰好覆盖全部条目时不得报截断");
    assert_eq!(
        diags.get("startmenu_lnk_unreadable"),
        Some(&2),
        "无法解析的快捷方式必须计入诊断，不能当成「没有应用」"
    );
    let mut diags = HashMap::new();
    let mut truncated = false;
    let mut budget = 1usize;
    {
        let mut on_batch = |_: &[DiscoveredApp], _: &str, _: usize, _: bool| {};
        let mut c = ScanCollector::new(&mut on_batch, None);
        walk_lnk_dir(&dir, 0, &mut budget, &mut c, &mut truncated, &mut diags);
    }
    assert!(truncated, "仍有未处理条目时必须报截断");
    let _ = std::fs::remove_dir_all(&dir);
}

/// 开始菜单目录不存在：属于可选来源正常缺失，不能误报「发现不完整」。
#[cfg(windows)]
#[test]
fn missing_start_menu_dir_is_not_diagnosed() {
    let dir = std::env::temp_dir().join(format!(
        "task-dock-lnk-missing-{}-{}",
        std::process::id(),
        std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .unwrap()
            .as_nanos()
    ));
    let mut diags = HashMap::new();
    let mut truncated = false;
    let mut budget = 10usize;
    {
        let mut on_batch = |_: &[DiscoveredApp], _: &str, _: usize, _: bool| {};
        let mut c = ScanCollector::new(&mut on_batch, None);
        walk_lnk_dir(&dir, 0, &mut budget, &mut c, &mut truncated, &mut diags);
    }
    assert!(
        diags.is_empty(),
        "目录正常不存在是可选来源缺失，不得计入来源诊断: {diags:?}"
    );
    assert!(!truncated, "目录不存在不是预算截断");
}

/// 路径存在但无法按目录读取（这里是「文件占位」）：真实读取失败仍要进入诊断。
#[cfg(windows)]
#[test]
fn unreadable_start_menu_path_is_diagnosed() {
    let file = std::env::temp_dir().join(format!(
        "task-dock-lnk-not-a-dir-{}-{}",
        std::process::id(),
        std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .unwrap()
            .as_nanos()
    ));
    std::fs::write(&file, b"not a directory").unwrap();
    let mut diags = HashMap::new();
    let mut truncated = false;
    let mut budget = 10usize;
    {
        let mut on_batch = |_: &[DiscoveredApp], _: &str, _: usize, _: bool| {};
        let mut c = ScanCollector::new(&mut on_batch, None);
        walk_lnk_dir(&file, 0, &mut budget, &mut c, &mut truncated, &mut diags);
    }
    let _ = std::fs::remove_file(&file);
    assert_eq!(
        diags.get("startmenu_dir_unreadable"),
        Some(&1),
        "非 NotFound 的读取错误必须计入诊断，不能伪装成空目录"
    );
}

/// 来源错误分类：正常缺失不计诊断；权限拒绝 / I/O 错误必须计数。
/// 使用真实 Win32 错误码构造错误，验证 `io::ErrorKind` 映射与诊断键。
#[cfg(windows)]
#[test]
fn optional_source_errors_are_classified_by_cause() {
    let mut diags = HashMap::new();
    // ERROR_FILE_NOT_FOUND / ERROR_PATH_NOT_FOUND：可选来源正常缺失。
    for code in [2, 3] {
        let missing = std::io::Error::from_raw_os_error(code);
        assert!(!note_source_read_error(
            &mut diags,
            "registry_unreadable",
            &missing
        ));
    }
    assert!(diags.is_empty(), "正常缺失不得产生诊断: {diags:?}");

    // ERROR_ACCESS_DENIED：真实权限失败。
    let denied = std::io::Error::from_raw_os_error(5);
    assert!(note_source_read_error(
        &mut diags,
        "registry_unreadable",
        &denied
    ));
    assert_eq!(diags.get("registry_unreadable"), Some(&1));

    // 枚举中途再次失败：同一诊断累加，不被覆盖。
    assert!(note_source_read_error(
        &mut diags,
        "registry_unreadable",
        &denied
    ));
    assert_eq!(diags.get("registry_unreadable"), Some(&2));

    // 其他 I/O 错误：同样必须可见。
    let io_err = std::io::Error::from(std::io::ErrorKind::Other);
    assert!(note_source_read_error(
        &mut diags,
        "app_paths_unreadable",
        &io_err
    ));
    assert_eq!(diags.get("app_paths_unreadable"), Some(&1));
}

/// 真实注册表读取：不存在的可选根路径必须被 winreg 映射为 NotFound。
/// 只读取一个必然不存在的测试路径，不修改用户注册表。
#[cfg(windows)]
#[test]
fn real_missing_registry_source_maps_to_not_found() {
    use winreg::enums::HKEY_CURRENT_USER;
    use winreg::RegKey;
    let sub = format!(
        "Software\\TaskDock-Acceptance-{}-not-installed\\Uninstall",
        std::process::id()
    );
    let err = RegKey::predef(HKEY_CURRENT_USER)
        .open_subkey(&sub)
        .unwrap_err();
    assert!(
        is_optional_source_missing(&err),
        "不存在的可选注册表路径必须归类为正常缺失（实际: {err:?}）"
    );
}

/// 真机权限边界（只读）：非管理员会话读取 HKLM\SECURITY 应得到 ACCESS_DENIED，
/// 该错误不得被归类为「可选来源正常缺失」。管理员会话下无法稳定复现，跳过并如实说明。
#[cfg(windows)]
#[test]
#[ignore = "真机权限边界：需要非管理员会话"]
fn real_access_denied_registry_is_not_optional_missing() {
    use winreg::enums::HKEY_LOCAL_MACHINE;
    use winreg::RegKey;
    match RegKey::predef(HKEY_LOCAL_MACHINE).open_subkey("SECURITY") {
        Ok(_) => eprintln!("当前会话可读取 HKLM\\SECURITY（管理员），未复现权限拒绝，跳过断言"),
        Err(e) => {
            assert!(
                !is_optional_source_missing(&e),
                "权限拒绝不得当作正常缺失: {e:?}"
            );
            let mut diags = HashMap::new();
            assert!(note_source_read_error(
                &mut diags,
                "registry_unreadable",
                &e
            ));
            assert_eq!(diags.get("registry_unreadable"), Some(&1));
        }
    }
}

/// 真机扫描（只读）：APPDATA 指向不存在的开始菜单目录时，该可选来源属于正常缺失，
/// 不得产生 `startmenu_dir_unreadable`；公共开始菜单仍按真实情况扫描。
/// 必须单独运行（会临时改写进程环境变量，测试结束恢复）。
#[cfg(windows)]
#[test]
#[ignore = "真机扫描：临时 APPDATA + 真实公共开始菜单（单独运行）"]
fn real_missing_optional_start_menu_dir_is_not_diagnosed() {
    let saved = std::env::var_os("APPDATA");
    let fake =
        std::env::temp_dir().join(format!("task-dock-missing-appdata-{}", std::process::id()));
    std::env::set_var("APPDATA", &fake);
    let mut diags = HashMap::new();
    {
        let mut on_batch = |_: &[DiscoveredApp], _: &str, _: usize, _: bool| {};
        let mut c = ScanCollector::new(&mut on_batch, None);
        scan_start_menu(&mut c, &mut diags);
    }
    match saved {
        Some(v) => std::env::set_var("APPDATA", v),
        None => std::env::remove_var("APPDATA"),
    }
    assert!(
        diags.get("startmenu_dir_unreadable").is_none(),
        "可选开始菜单目录正常缺失不得计入诊断: {diags:?}"
    );
}

#[cfg(windows)]
#[test]
fn invalid_shortcut_is_ignored_without_panic() {
    let dir = std::env::temp_dir().join(format!("task-dock-lnk-test-{}", std::process::id()));
    let _ = std::fs::create_dir_all(&dir);
    let path = dir.join("broken.lnk");
    std::fs::write(&path, b"not a real shortcut").unwrap();
    let parsed = parse_lnk(&path);
    assert!(
        parsed.is_err(),
        "非法快捷方式必须被忽略并标记为不可读，且不能 panic"
    );
    let _ = std::fs::remove_file(&path);
    let _ = std::fs::remove_dir(&dir);
}

/// 真机可复现样本：微信的 .lnk 的 LinkInfo 指向已删除的旧路径，
/// 真实目标在 LinkTargetIDList 中。未安装微信时跳过（不伪造结果）。
#[cfg(windows)]
#[test]
fn stale_link_info_shortcut_resolves_to_existing_target() {
    let lnk =
        Path::new("C:\\ProgramData\\Microsoft\\Windows\\Start Menu\\Programs\\微信\\微信.lnk");
    if !lnk.exists() {
        eprintln!("skip: 本机未安装微信（{} 不存在）", lnk.display());
        return;
    }
    let resolved = super::super::app_icons::resolve_shortcut(&lnk.to_string_lossy())
        .expect("Shell 应能解析 IDList 中的真实目标");
    assert!(
        super::super::validate_exe_path(&resolved.0).is_ok(),
        "解析出的目标必须是现有 exe：{}",
        resolved.0
    );
}
