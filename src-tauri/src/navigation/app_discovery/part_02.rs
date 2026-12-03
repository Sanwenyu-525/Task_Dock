use super::*;

/// 高级项：可启动但对日常使用没有意义的组件（更新器 / 崩溃报告 / 后台服务 / 维护工具）。
/// 只按「文件名独立语义 + 显示名完整短语」匹配，不做任意子串删除，
/// 因此开发工具、终端、软件管理器里的 update/service/setup 不会被误折叠。
pub fn is_advanced_candidate(display_name: &str, stem: &str) -> bool {
    let name = display_name.trim().to_ascii_lowercase();
    const NAME_MARKERS: &[&str] = &[
        "update service",
        "crash reporter",
        "crashpad",
        "background service",
        "maintenance tool",
        "uninstall helper",
    ];
    if NAME_MARKERS.iter().any(|m| name.contains(m)) {
        return true;
    }
    // 完整词尾：避免把 `CodeUpdater 调试工具` 这类名字里的子串当成更新器
    if name == "updater" || name.ends_with(" updater") {
        return true;
    }
    // 名称明确是卸载入口（快捷方式可能指向主程序+卸载参数），默认折叠但仍可展开
    if name.starts_with("uninstall") || display_name.starts_with("卸载") {
        return true;
    }
    // 中文短语（完整词，不做单字匹配）
    const CN_MARKERS: &[&str] = &[
        "更新服务",
        "更新程序",
        "后台服务",
        "崩溃报告",
        "维护工具",
        "卸载辅助",
        "驱动安装",
    ];
    if CN_MARKERS.iter().any(|m| display_name.contains(m)) {
        return true;
    }
    // 文件名级：只认独立后缀/精确名，`service-hub`、`update-checker` 之类开发工具不受影响。
    const STEM_SUFFIXES: &[&str] = &[
        "updater",
        "crashpad_handler",
        "crashreporter",
        "dismhost",
        "maintenancetool",
    ];
    if STEM_SUFFIXES.iter().any(|m| {
        stem == *m || stem.ends_with(&format!("_{}", m)) || stem.ends_with(&format!("-{}", m))
    }) {
        return true;
    }
    stem == "service" || stem.ends_with("_service") || stem.ends_with("-service")
}

/// 统一候选判定：各来源只负责收集，不再各自写一套卸载/更新过滤。
pub fn candidate_tier(display_name: &str, exe_lower: &str) -> CandidateTier {
    let stem = exe_stem(exe_lower);
    if is_uninstaller_stem(&stem) || is_installer_stem(&stem) {
        return CandidateTier::Invalid;
    }
    if is_advanced_candidate(display_name, &stem) {
        return CandidateTier::Advanced;
    }
    CandidateTier::Normal
}

/// Uninstall 注册表的 DisplayIcon 常写成 `"C:\App\app.exe",0`，也可能只是图标资源
///（.ico/.dll）。只有 .exe 才能当作可启动应用，其余一律不猜。
pub fn exe_from_display_icon(icon: &str) -> Option<String> {
    let raw = icon.split(',').next()?.trim().trim_matches('"').trim();
    if raw.is_empty() || !raw.to_ascii_lowercase().ends_with(".exe") {
        return None;
    }
    Some(raw.to_string())
}

/// App Paths：软件自己注册的启动入口（HKCU / HKLM 64 位与 32 位视图）。
/// 这是可靠系统来源，不猜测安装目录；与开始菜单/注册表按 app_key 去重。
#[cfg(windows)]
pub fn scan_app_paths<F>(c: &mut ScanCollector<'_, F>, diags: &mut HashMap<String, u32>)
where
    F: FnMut(&[DiscoveredApp], &str, usize, bool),
{
    use winreg::enums::HKEY_CURRENT_USER;
    use winreg::enums::HKEY_LOCAL_MACHINE;
    use winreg::RegKey;

    let roots = [
        (
            HKEY_LOCAL_MACHINE,
            "SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\App Paths",
        ),
        (
            HKEY_LOCAL_MACHINE,
            "SOFTWARE\\WOW6432Node\\Microsoft\\Windows\\CurrentVersion\\App Paths",
        ),
        (
            HKEY_CURRENT_USER,
            "Software\\Microsoft\\Windows\\CurrentVersion\\App Paths",
        ),
    ];
    for (root, sub) in roots {
        if c.cancelled() {
            return;
        }
        let key = match RegKey::predef(root).open_subkey(sub) {
            Ok(key) => key,
            Err(e) => {
                // 可选来源正常不存在（如系统从未登记 App Paths）不算发现不完整；
                // 权限拒绝/I/O 错误才是真实失败，不能伪装成「本机没有软件」。
                note_source_read_error(diags, "app_paths_unreadable", &e);
                continue;
            }
        };
        for name in key.enum_keys() {
            if c.cancelled() {
                return;
            }
            let name = match name {
                Ok(name) => name,
                Err(e) => {
                    // 枚举中途失败会漏掉所有后续子键，必须计入诊断。
                    note_source_read_error(diags, "app_paths_unreadable", &e);
                    continue;
                }
            };
            let sk = match key.open_subkey(&name) {
                Ok(sk) => sk,
                Err(e) => {
                    // 枚举与打开之间子键被卸载（NotFound）属正常竞态，不是读取失败。
                    note_source_read_error(diags, "app_paths_unreadable", &e);
                    continue;
                }
            };
            let exe: String = match sk.get_value("") {
                Ok(exe) => exe,
                Err(e) => {
                    // 默认值缺失 = 该项没有可启动路径，正常跳过；
                    // 权限/类型/IO 错误不能靠 unwrap_or_default 静默吞掉。
                    note_source_read_error(diags, "app_paths_unreadable", &e);
                    continue;
                }
            };
            let exe = exe.trim().trim_matches('"').to_string();
            // 含环境变量或空值无法可靠定位（不做猜测展开）
            if exe.is_empty() || exe.contains('%') || validate_exe_path(&exe).is_err() {
                continue;
            }
            let lower = exe.to_ascii_lowercase();
            let display_name = name
                .strip_suffix(".exe")
                .or_else(|| name.strip_suffix(".EXE"))
                .unwrap_or(&name)
                .trim()
                .to_string();
            if display_name.is_empty() {
                continue;
            }
            let tier = candidate_tier(&display_name, &lower);
            if tier == CandidateTier::Invalid {
                continue;
            }
            c.push(DiscoveredApp {
                app_key: lower.clone(),
                display_name,
                category: category_for_exe(&lower).to_string(),
                window_title_hint: title_hint_for_exe(&lower).to_string(),
                exe_path: exe,
                launch_args: String::new(),
                working_dir: String::new(),
                app_user_model_id: String::new(),
                source: "app_paths".into(),
                tier: tier.as_str().to_string(),
            });
        }
    }
}

/// 卸载注册表（HKLM 64/32 + HKCU）。
#[cfg(windows)]
pub fn scan_registry<F>(c: &mut ScanCollector<'_, F>, diags: &mut HashMap<String, u32>)
where
    F: FnMut(&[DiscoveredApp], &str, usize, bool),
{
    use winreg::enums::HKEY_CURRENT_USER;
    use winreg::enums::HKEY_LOCAL_MACHINE;
    use winreg::RegKey;

    let roots = [
        (
            HKEY_LOCAL_MACHINE,
            "SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\Uninstall",
        ),
        (
            HKEY_LOCAL_MACHINE,
            "SOFTWARE\\WOW6432Node\\Microsoft\\Windows\\CurrentVersion\\Uninstall",
        ),
        (
            HKEY_CURRENT_USER,
            "Software\\Microsoft\\Windows\\CurrentVersion\\Uninstall",
        ),
    ];
    for (root, sub) in roots {
        if c.cancelled() {
            return;
        }
        let key = match RegKey::predef(root).open_subkey(sub) {
            Ok(key) => key,
            Err(e) => {
                // 根路径不存在是正常缺失（例如 HKCU 下从未写过 Uninstall 项）；
                // 权限拒绝/I/O 错误必须保留为诊断。
                note_source_read_error(diags, "registry_unreadable", &e);
                continue;
            }
        };
        // enum_keys 只给子键名；逐个打开读取（winreg 0.55 语义）
        for name in key.enum_keys() {
            if c.cancelled() {
                return;
            }
            let name = match name {
                Ok(name) => name,
                Err(e) => {
                    // 枚举失败会中断后续子键的读取，不能静默丢弃。
                    note_source_read_error(diags, "registry_unreadable", &e);
                    continue;
                }
            };
            let sk = match key.open_subkey(&name) {
                Ok(sk) => sk,
                Err(e) => {
                    // 子键在枚举与打开之间被卸载（NotFound）属正常竞态。
                    note_source_read_error(diags, "registry_unreadable", &e);
                    continue;
                }
            };
            let display: String = sk.get_value("DisplayName").unwrap_or_default();
            if display.trim().is_empty() {
                continue;
            }
            // 系统组件 / 纯 MSI 登记项不作为可启动应用
            let sys_comp: u32 = sk.get_value("SystemComponent").unwrap_or(0);
            if sys_comp == 1 {
                continue;
            }
            // 更新补丁 / 父级条目不是独立应用
            let parent: String = sk.get_value("ParentKeyName").unwrap_or_default();
            if !parent.trim().is_empty() {
                continue;
            }
            let release: String = sk.get_value("ReleaseType").unwrap_or_default();
            let rel = release.to_ascii_lowercase();
            if rel.contains("update") || rel.contains("hotfix") || rel.contains("patch") {
                continue;
            }
            let icon: String = sk.get_value("DisplayIcon").unwrap_or_default();
            // DisplayIcon 常见写法：`"C:\App\app.exe",0`；也可能是 .ico/.dll，
            // 只有 exe 才能作为启动目标（图标文件不是可执行程序）。
            let Some(exe) = exe_from_display_icon(&icon) else {
                continue;
            };
            if validate_exe_path(&exe).is_err() {
                continue;
            }
            let lower = exe.to_ascii_lowercase();
            // 卸载程序不是可启动应用；更新/崩溃报告等归为高级项（默认折叠、可展开）。
            let tier = candidate_tier(display.trim(), &lower);
            if tier == CandidateTier::Invalid {
                continue;
            }
            c.push(DiscoveredApp {
                app_key: lower.clone(),
                display_name: display.trim().to_string(),
                category: category_for_exe(&lower).to_string(),
                window_title_hint: title_hint_for_exe(&lower).to_string(),
                exe_path: exe,
                launch_args: String::new(),
                working_dir: String::new(),
                app_user_model_id: String::new(),
                source: "registry".into(),
                tier: tier.as_str().to_string(),
            });
        }
    }
}

/// UWP / MSIX：Get-StartApps 中带「!」的应用身份（单次 PowerShell 调用，限时 8s）。
#[cfg(windows)]
pub fn scan_uwp<F>(c: &mut ScanCollector<'_, F>, diags: &mut HashMap<String, u32>)
where
    F: FnMut(&[DiscoveredApp], &str, usize, bool),
{
    // 输出统一 UTF-8：默认控制台编码会把中文应用名变成乱码（搜索与展示都会失效）
    let out = run_powershell_with_timeout(
        &[
            "-NoProfile",
            "-NonInteractive",
            "-ExecutionPolicy",
            "Bypass",
            "-Command",
            "[Console]::OutputEncoding=[System.Text.Encoding]::UTF8; Get-StartApps | Where-Object { $_.AppID -like '*!*' } | ConvertTo-Csv -NoTypeInformation",
        ],
        Duration::from_secs(8),
        c.cancel_token(),
    );
    let out = match out {
        PsOutcome::Output(out) => out,
        // 超时 / 启动失败 / 取消是三种不同结果：前两种计入诊断，
        // 取消由整体 cancelled 标志表达，不额外当成来源故障。
        PsOutcome::Timeout => {
            diags.insert("uwp_scan_timeout".into(), 1);
            return;
        }
        PsOutcome::Failed => {
            diags.insert("uwp_scan_failed".into(), 1);
            return;
        }
        PsOutcome::Cancelled => return,
    };
    let mut apps = Vec::new();
    let mut truncated = false;
    for line in out.lines().skip(1) {
        if c.cancelled() {
            return;
        }
        let line = line.trim();
        if line.is_empty() || line == "\"Name\",\"AppID\"" {
            continue;
        }
        // CSV："名称","AUMID"
        let parts: Vec<&str> = line.split("\",\"").collect();
        if parts.len() != 2 {
            continue;
        }
        let name = parts[0].trim_start_matches('"').to_string();
        let aumid = parts[1].trim_end_matches('"').to_string();
        if name.is_empty() || crate::navigation::validate_aumid(&aumid).is_err() {
            continue;
        }
        if apps.len() >= 200 {
            // 继续遍历只为准确判定「是否真的还有更多条目」，不产生假截断诊断。
            truncated = true;
            continue;
        }
        apps.push(DiscoveredApp {
            app_key: aumid.clone(),
            display_name: name,
            category: "uwp".into(),
            exe_path: String::new(),
            launch_args: String::new(),
            working_dir: String::new(),
            app_user_model_id: aumid,
            window_title_hint: String::new(),
            source: "uwp".into(),
            tier: CandidateTier::Normal.as_str().to_string(),
        });
    }
    if truncated {
        diags.insert("uwp_truncated".into(), 1);
    }
    for app in apps {
        c.push(app);
    }
}

/// PowerShell 调用结果：超时、启动/退出失败、被取消必须区分开，
/// 否则「扫描超时」会被误报成「本机没有商店应用」。
#[cfg(windows)]
pub enum PsOutcome {
    Output(String),
    Timeout,
    Cancelled,
    Failed,
}

/// 带超时与取消的子进程执行（防止 PowerShell 挂起阻塞扫描，也允许扫描中途取消）。
#[cfg(windows)]
pub fn run_powershell_with_timeout(
    args: &[&str],
    timeout: Duration,
    cancel: Option<&ScanCancel>,
) -> PsOutcome {
    use std::io::Read;
    use std::process::Stdio;
    let mut child = match crate::winproc::hidden("powershell.exe")
        .args(args)
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .stdin(Stdio::null())
        .spawn()
    {
        Ok(child) => child,
        Err(_) => return PsOutcome::Failed,
    };
    // 必须并发消费 stdout：等进程退出后才读管道，大输出会把管道写满并死锁，
    // 直到超时才被杀死。这里先起读线程，再轮询退出状态。
    let Some(stdout) = child.stdout.take() else {
        let _ = child.kill();
        let _ = child.wait();
        return PsOutcome::Failed;
    };
    let reader = std::thread::spawn(move || {
        let mut buf = String::new();
        let mut s = stdout;
        let _ = s.read_to_string(&mut buf);
        buf
    });
    let deadline = Instant::now() + timeout;
    let outcome = loop {
        // 取消检查放在轮询循环里：扫描取消后立即结束子进程，而不是等它自然退出。
        if cancel.map(|c| c.is_cancelled()).unwrap_or(false) {
            let _ = child.kill();
            let _ = child.wait();
            break PsOutcome::Cancelled;
        }
        match child.try_wait() {
            Ok(Some(status)) => {
                break if status.success() {
                    PsOutcome::Output(String::new())
                } else {
                    PsOutcome::Failed
                };
            }
            Ok(None) => {
                if Instant::now() > deadline {
                    let _ = child.kill();
                    let _ = child.wait();
                    break PsOutcome::Timeout;
                }
                std::thread::sleep(Duration::from_millis(120));
            }
            Err(_) => {
                let _ = child.kill();
                let _ = child.wait();
                break PsOutcome::Failed;
            }
        }
    };
    let buf = reader.join().unwrap_or_default();
    // 超时/取消/非零退出都视为「本次扫描不可用」，不得把半截或错误输出当结果。
    match outcome {
        PsOutcome::Output(_) => PsOutcome::Output(buf),
        other => other,
    }
}

/// `tasklist` 进程名（含 `.exe`、原样大小写）→ 小写、去扩展名的进程干集合。
///
/// 旧实现直接拿进程名（`Weixin.exe`）与 `Path::file_stem()`（`weixin`）比较，
/// 两者永远不相等，导致 `process_only` 分支**从未命中**：托盘驻留应用
/// （微信、Snipaste、Clash Verge 关闭窗口后）一律被误判为未运行，运行中区
/// 不出现、磁贴也不显示绿点。这里把进程名归一成「小写干」，与 app_key 的
/// `file_stem()`（同样转小写）同口径比较。
pub fn proc_stem_set(names: &[String]) -> std::collections::HashSet<String> {
    names
        .iter()
        .map(|n| {
            let lower = n.to_ascii_lowercase();
            lower.strip_suffix(".exe").unwrap_or(&lower).to_string()
        })
        .collect()
}

/// 纯函数：单个 app_key 的运行状态（窗口优先；UWP 无 exe 身份不猜）。
///
/// 配置为启动器（`... Launcher.exe`）时，启动器拉起主程序后自身退出：
/// 进程只以主程序名存在，按启动器文件名干匹配会永远判未运行。这里用
/// 家族名（`Qoder CN Launcher.exe` → `Qoder CN.exe`）做兜底身份。
pub fn state_for_key(
    key: &str,
    has_window: bool,
    proc_stems: &std::collections::HashSet<String>,
) -> RunningState {
    if has_window {
        return RunningState::HasWindow;
    }
    if key.contains('!') {
        // UWP：无 exe 身份，窗口匹配按标题提示；这里无提示则按未运行处理（不猜）
        return RunningState::NotRunning;
    }
    match Path::new(key).file_stem() {
        Some(stem) => {
            let stem = stem.to_string_lossy().to_ascii_lowercase();
            let family_running = crate::navigation::window_manager::launcher_family_stem(key)
                .is_some_and(|family| proc_stems.contains(&family));
            if proc_stems.contains(&stem) || family_running {
                RunningState::ProcessOnly
            } else {
                RunningState::NotRunning
            }
        }
        None => RunningState::NotRunning,
    }
}

/// 计算一批 app_key 的运行状态：有窗口 > 仅进程 > 未运行。
/// app_key 为 exe 路径（小写）或 AUMID（AUMID 只能判窗口标题）。
pub fn running_states(app_keys: &[String]) -> HashMap<String, RunningState> {
    let mut out: HashMap<String, RunningState> = HashMap::new();
    // 窗口身份判定：exe 直接命中或窗口 PID 祖先链命中（多进程宿主的子进程窗口），
    // 与 close/kill 的 windows_for_identity 同一套口径——否则酷狗类应用窗口明明
    // 开着，检测却报未运行，徽标与「关闭窗口」入口一起丢失。
    let has_window = crate::navigation::window_manager::identity_has_window(app_keys);
    // 进程快照（含后台/托盘进程）
    let proc_stems = proc_stem_set(&crate::agents::managed::process_snapshot_names());
    for key in app_keys {
        let state = state_for_key(
            key,
            has_window.get(key).copied().unwrap_or(false),
            &proc_stems,
        );
        out.insert(key.clone(), state);
    }
    out
}
