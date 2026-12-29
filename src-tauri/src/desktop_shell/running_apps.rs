//! 任务栏「已运行应用」：枚举可见顶层窗口（复用 `window_manager`），按应用 exe 分组
//! 生成 `running:` 合成条目；点击只聚焦仍存在的窗口（或窗口句柄），不执行任意路径。

use std::collections::{HashMap, HashSet};
use std::path::Path;

use crate::db::Db;
use crate::navigation::window_manager::{self, WindowInfo};
use crate::navigation::{NavigationResult, ACTION_FOCUS_WINDOW};

use super::apps::{build_search_keys, pin_window_association, shell_apps, ShellApp, ShellWindowInfo, WindowAssociation};
use super::taskbar_pins;

pub const RUNNING_TARGET_PREFIX: &str = "running:";
const RUNNING_HWND_MARKER: &str = "running:hwnd:";

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct RunningWindowApp {
    pub target_id: String,
    pub exe_path: String,
    pub display_name: String,
    pub window_title: String,
    pub hwnd: isize,
    pub is_foreground: bool,
}

fn normalize_exe(raw: &str) -> String {
    raw.trim()
        .replace('/', "\\")
        .trim_end_matches('\\')
        .to_ascii_lowercase()
}

fn exe_file_name(exe: &str) -> String {
    Path::new(exe)
        .file_name()
        .and_then(|name| name.to_str())
        .unwrap_or("")
        .to_ascii_lowercase()
}

fn is_ignored_window(window: &WindowInfo) -> bool {
    if matches!(
        window.class_name.as_str(),
        "Progman" | "WorkerW" | "Shell_TrayWnd" | "Shell_SecondaryTrayWnd"
    ) {
        return true;
    }
    let exe = window.exe_path.as_deref().unwrap_or("");
    matches!(
        exe_file_name(exe).as_str(),
        "searchhost.exe"
            | "startmenuexperiencehost.exe"
            | "shellexperiencehost.exe"
            | "textinputhost.exe"
            | "lockapp.exe"
            | "screenclippinghost.exe"
    )
}

pub(super) fn is_frame_host(exe: &str) -> bool {
    exe_file_name(exe) == "applicationframehost.exe"
}

fn friendly_name(exe_path: &str, title: &str) -> String {
    let friendly = match Path::new(exe_path)
        .file_stem()
        .and_then(|stem| stem.to_str())
        .unwrap_or("")
        .to_ascii_lowercase()
        .as_str()
    {
        "explorer" => "文件资源管理器",
        "taskmgr" => "任务管理器",
        "chrome" => "Google Chrome",
        "msedge" => "Microsoft Edge",
        "code" => "Visual Studio Code",
        "windowsterminal" => "Windows Terminal",
        "wt" => "Windows Terminal",
        "notepad" => "记事本",
        "wechat" | "weixin" => "微信",
        "qq" => "QQ",
        "dingtalk" => "钉钉",
        "douyin" => "抖音",
        "thunder" | "thunderstart" => "迅雷",
        "kugou" => "酷狗音乐",
        "doubaowork" => "豆包工作",
        _ => "",
    };
    if !friendly.is_empty() {
        return friendly.to_string();
    }
    let title = title.trim();
    if !title.is_empty() && !title.to_ascii_lowercase().ends_with(".exe") {
        let trimmed: String = title.chars().take(40).collect();
        return trimmed;
    }
    let stem = Path::new(exe_path)
        .file_stem()
        .and_then(|value| value.to_str())
        .unwrap_or("应用");
    let mut chars = stem.chars();
    match chars.next() {
        Some(first) => format!("{}{}", first.to_uppercase(), chars.as_str()),
        None => "应用".to_string(),
    }
}

pub fn target_id_for_exe(exe_path: &str) -> String {
    format!("{RUNNING_TARGET_PREFIX}{}", exe_path.trim())
}

pub fn target_id_for_hwnd(hwnd: isize) -> String {
    format!("{RUNNING_HWND_MARKER}{hwnd}")
}

fn target_id_for_qualified_hwnd(hwnd: isize, token: &str) -> String {
    format!("{RUNNING_HWND_MARKER}{hwnd}:v1:{token}")
}

/// Numeric legacy ids still work for existing activation, never for close.
/// No malformed v1 id can silently fall back to raw HWND semantics.
fn parse_hwnd_target(target_id: &str) -> Option<(isize, Option<&str>)> {
    let raw = target_id.strip_prefix(RUNNING_HWND_MARKER)?;
    if let Some((hwnd_raw, token)) = raw.split_once(":v1:") {
        let hwnd = hwnd_raw.parse::<isize>().ok()?;
        if hwnd == 0 || hwnd.to_string() != hwnd_raw || token.len() != 64
            || !token.bytes().all(|b| b.is_ascii_digit() || (b'a'..=b'f').contains(&b))
        { return None; }
        Some((hwnd, Some(token)))
    } else {
        raw.parse::<isize>().ok().filter(|hwnd| *hwnd != 0).map(|hwnd| (hwnd, None))
    }
}

fn matches_qualified_token(target_id: &str, hwnd: isize, token: &str) -> bool {
    matches!(parse_hwnd_target(target_id), Some((expected, Some(digest))) if hwnd == expected && digest == token)
}

fn qualified_frame_candidate(hwnd: isize) -> Option<window_manager::CloseCandidate> {
    let candidate = window_manager::qualify_running_window(hwnd)?;
    if is_ignored_window(&candidate.window) || !candidate.window.exe_path.as_deref().is_some_and(is_frame_host) {
        return None;
    }
    Some(candidate)
}

fn candidate_for_token(target_id: &str) -> Result<window_manager::CloseCandidate, String> {
    let Some((hwnd, Some(_))) = parse_hwnd_target(target_id) else {
        return Err("无效或缺少原始身份的窗口标识，请刷新后重试".into());
    };
    qualified_frame_candidate(hwnd)
        .filter(|candidate| matches_qualified_token(target_id, candidate.window.hwnd, &candidate.token()))
        .ok_or_else(|| "应用窗口身份已变化或无法确认，请刷新后重试".into())
}

/// Existing ordinary rows are preserved. Only framed rows need the additional
/// native identity read, and a token-bearing row always comes from that exact
/// fresh qualified observation, not the older numeric row.
fn running_rows_with_frame_tokens() -> (Vec<WindowInfo>, HashMap<isize, String>) {
    let mut rows = window_manager::top_windows_force();
    let mut tokens = HashMap::new();
    let mut seen = HashSet::new();
    let mut ambiguous = HashSet::new();
    for row in &mut rows {
        if !row.exe_path.as_deref().is_some_and(is_frame_host) { continue; }
        if !seen.insert(row.hwnd) {
            tokens.remove(&row.hwnd);
            ambiguous.insert(row.hwnd);
            continue;
        }
        if let Some(candidate) = qualified_frame_candidate(row.hwnd) {
            if !ambiguous.contains(&row.hwnd) { tokens.insert(candidate.window.hwnd, candidate.token()); }
            *row = candidate.window;
        }
    }
    (rows, tokens)
}

/// 纯函数：任务栏点击同一应用的多个窗口时按 Z 序循环：
/// 当前前台窗口属于该应用则切到下一个窗口，否则聚焦首个窗口。
pub fn cycle_target_hwnd(hwnds: &[isize], foreground: isize) -> Option<isize> {
    if hwnds.is_empty() {
        return None;
    }
    let next = hwnds
        .iter()
        .position(|hwnd| *hwnd == foreground)
        .map(|index| (index + 1) % hwnds.len())
        .unwrap_or(0);
    Some(hwnds[next])
}

/// 纯函数：从固定项/全部应用清单里解析 target_id 对应的可执行文件路径，用于点击时先聚焦运行窗口。
pub fn exe_for_pinned_target(
    pinned: &[ShellApp],
    all: &[ShellApp],
    target_id: &str,
) -> Option<String> {
    pinned
        .iter()
        .chain(all.iter())
        .filter(|app| app.target_id == target_id && app.window_association == WindowAssociation::Exe)
        .map(|app| app.exe_path.trim().to_string())
        .find(|exe| !exe.is_empty())
}

/// 解析 `running:` 非句柄目标的 exe 路径；句柄目标或非 running 前缀返回 None。
pub fn exe_from_target_id(target_id: &str) -> Option<&str> {
    target_id
        .strip_prefix(RUNNING_TARGET_PREFIX)
        .filter(|raw| !raw.starts_with("hwnd:"))
        .map(str::trim)
        .filter(|exe| !exe.is_empty())
}

/// 纯函数：从窗口快照收集运行中应用（保留首次出现顺序；同 exe 合并，UWP 宿主按窗口独立）。
pub fn collect_running_windows(
    windows: Vec<WindowInfo>,
    foreground_hwnd: isize,
    own_exe: Option<&str>,
) -> Vec<RunningWindowApp> {
    collect_running_windows_with_tokens(windows, foreground_hwnd, own_exe, &HashMap::new())
}

fn collect_running_windows_with_tokens(
    windows: Vec<WindowInfo>,
    foreground_hwnd: isize,
    own_exe: Option<&str>,
    tokens: &HashMap<isize, String>,
) -> Vec<RunningWindowApp> {
    let own = own_exe.map(normalize_exe).unwrap_or_default();
    let mut seen: HashSet<String> = HashSet::new();
    let mut out: Vec<RunningWindowApp> = Vec::new();
    for window in windows {
        let Some(exe) = window
            .exe_path
            .as_deref()
            .filter(|path| !path.trim().is_empty())
        else {
            continue;
        };
        let normalized = normalize_exe(exe);
        if normalized.is_empty() || (!own.is_empty() && normalized == own) {
            continue;
        }
        if is_ignored_window(&window) {
            continue;
        }
        let framed = is_frame_host(exe);
        let group_key = if framed {
            format!("hwnd:{}", window.hwnd)
        } else {
            normalized.clone()
        };
        let target_id = if framed {
            tokens.get(&window.hwnd).map(|token| target_id_for_qualified_hwnd(window.hwnd, token))
                .unwrap_or_else(|| target_id_for_hwnd(window.hwnd))
        } else {
            target_id_for_exe(exe)
        };
        if !seen.insert(group_key) {
            // 同 exe 多窗口：若前台窗口不是该组首个窗口，把前台标记补到已分组条目上。
            if window.hwnd == foreground_hwnd {
                if let Some(existing) = out.iter_mut().find(|app| app.target_id == target_id) {
                    existing.is_foreground = true;
                    existing.hwnd = window.hwnd;
                }
            }
            continue;
        }
        let display_name = friendly_name(exe, &window.title);
        out.push(RunningWindowApp {
            target_id,
            exe_path: exe.to_string(),
            display_name,
            window_title: window.title.clone(),
            hwnd: window.hwnd,
            is_foreground: window.hwnd == foreground_hwnd,
        });
    }
    out
}

pub fn running_window_apps() -> Vec<RunningWindowApp> {
    let (windows, tokens) = running_rows_with_frame_tokens();
    let foreground = window_manager::foreground_window();
    let own = std::env::current_exe()
        .ok()
        .map(|path| path.to_string_lossy().to_string());
    collect_running_windows_with_tokens(windows, foreground, own.as_deref(), &tokens)
}

pub fn shell_apps_from_running(apps: Vec<RunningWindowApp>) -> Vec<ShellApp> {
    apps.into_iter()
        .map(|app| ShellApp {
            window_association: if app.target_id.starts_with(RUNNING_HWND_MARKER) { WindowAssociation::ExactHwnd } else { WindowAssociation::Exe },
            target_id: app.target_id,
            display_name: app.display_name.clone(),
            exe_path: app.exe_path.clone(),
            app_user_model_id: String::new(),
            category: "运行中".to_string(),
            favorite: false,
            search_keys: build_search_keys(&app.display_name, &app.exe_path, "运行中"),
            last_used_at: None,
            use_count: 0,
            running: true,
            is_foreground: app.is_foreground,
            is_pinned: false,
            windows: Vec::new(),
        })
        .collect()
}

pub fn running_shell_apps() -> Vec<ShellApp> {
    shell_apps_from_running(running_window_apps())
}

fn match_keys(app: &ShellApp) -> Vec<String> {
    let mut keys = vec![format!("id:{}", app.target_id)];
    // Launch-only pins do not own an observed running group. A shared host is
    // identified only by its actual HWND target. Display names are never identity.
    if app.window_association == WindowAssociation::Exe && !app.target_id.starts_with(RUNNING_HWND_MARKER) {
        let exe = normalize_exe(&app.exe_path);
        if !exe.is_empty() { keys.push(format!("exe:{exe}")); }
    }
    keys
}

/// Append real unmatched window groups; only proven full exe or exact target IDs dedupe.

pub fn append_running_list(dock: &mut Vec<ShellApp>, pinned: &[ShellApp], running: Vec<ShellApp>) {
    let mut seen: HashSet<String> = HashSet::new();
    for app in pinned.iter().chain(dock.iter()) {
        for key in match_keys(app) {
            seen.insert(key);
        }
    }
    for app in running {
        let keys = match_keys(&app);
        if keys.iter().any(|key| seen.contains(key)) {
            continue;
        }
        for key in keys {
            seen.insert(key);
        }
        dock.push(app);
    }
}

pub fn append_running_to_dock(dock: &mut Vec<ShellApp>, pinned: &[ShellApp]) {
    append_running_list(dock, pinned, running_shell_apps());
}

/// 纯函数：按应用目标（固定项 target_id 或 `running:` 目标）过滤仍存在的顶层窗口。
fn windows_matching_exe<'a>(windows: &'a [WindowInfo], exe: &str) -> Vec<&'a WindowInfo> {
    let want = normalize_exe(exe);
    if want.is_empty() {
        return Vec::new();
    }
    windows
        .iter()
        .filter(|window| {
            if is_ignored_window(window) {
                return false;
            }
            window
                .exe_path
                .as_deref()
                .map(normalize_exe)
                .map(|got| got == want)
                .unwrap_or(false)
        })
        .collect()
}

/// 纯函数：为单个 ShellApp 生成运行窗口摘要（句柄目标按 hwnd 精确匹配，其余按 exe 匹配）。
pub fn window_summaries_for_app(
    app: &ShellApp,
    windows: &[WindowInfo],
    foreground: isize,
) -> Vec<ShellWindowInfo> {
    window_summaries_with_tokens(app, windows, foreground, &HashMap::new())
}

fn window_summaries_with_tokens(
    app: &ShellApp,
    windows: &[WindowInfo],
    foreground: isize,
    tokens: &HashMap<isize, String>,
) -> Vec<ShellWindowInfo> {
    let matched: Vec<&WindowInfo> = match app.window_association {
        WindowAssociation::Delegated => return Vec::new(),
        WindowAssociation::ExactHwnd => {
            let Some((hwnd, token)) = parse_hwnd_target(&app.target_id) else { return Vec::new(); };
            if token.is_some() && !tokens.get(&hwnd).is_some_and(|observed| matches_qualified_token(&app.target_id, hwnd, observed)) {
                return Vec::new();
            }
            windows.iter().filter(|w| w.hwnd == hwnd && !is_ignored_window(w)
                && w.exe_path.as_deref().is_some_and(is_frame_host)).collect()
        }
        WindowAssociation::Exe => windows_matching_exe(windows, &app.exe_path),
    };
    matched
        .into_iter()
        .map(|window| {
            let title = if window.title.trim().is_empty() {
                app.display_name.clone()
            } else {
                window.title.clone()
            };
            ShellWindowInfo {
                hwnd: window.hwnd,
                pid: window.pid,
                class_name: window.class_name.clone(),
                title,
                is_foreground: window.hwnd == foreground,
                is_minimized: window.is_minimized,
            }
        })
        .collect()
}

/// 纯函数：给 Dock 条目填充窗口摘要，并用窗口枚举结果校正运行 / 前台标记。
pub fn attach_window_summaries(apps: &mut [ShellApp], windows: &[WindowInfo], foreground: isize) {
    attach_window_summaries_with_tokens(apps, windows, foreground, &HashMap::new())
}

fn attach_window_summaries_with_tokens(
    apps: &mut [ShellApp],
    windows: &[WindowInfo],
    foreground: isize,
    tokens: &HashMap<isize, String>,
) {
    for app in apps.iter_mut() {
        if app.window_association == WindowAssociation::Delegated {
            // Explicitly clear stale/falsely associated summaries and flags even
            // if an identically named process or same exe is running elsewhere.
            app.running = false;
            app.is_foreground = false;
            app.windows.clear();
            continue;
        }
        let summaries = window_summaries_with_tokens(app, windows, foreground, tokens);
        if app.target_id.starts_with(RUNNING_HWND_MARKER)
            && !matches!(parse_hwnd_target(&app.target_id), Some((_, None)))
            && summaries.is_empty() {
            app.running = false;
            app.is_foreground = false;
        }
        if !summaries.is_empty() {
            app.running = true;
            app.is_foreground = summaries.iter().any(|window| window.is_foreground);
        }
        app.windows = summaries;
    }
}

/// 命令入口：一次枚举同时刷新全部 Dock 条目的窗口摘要。
pub fn attach_window_summaries_live(apps: &mut [ShellApp]) {
    let (windows, tokens) = running_rows_with_frame_tokens();
    let foreground = window_manager::foreground_window();
    attach_window_summaries_with_tokens(apps, &windows, foreground, &tokens);
}

/// 纯函数：按持久化的 Dock 顺序重排固定项；未固定的运行中应用始终排在固定项之后。
pub fn apply_dock_order(dock: &mut Vec<ShellApp>, order: &[String]) {
    let mut pinned: Vec<ShellApp> = Vec::new();
    let mut rest: Vec<ShellApp> = Vec::new();
    for app in dock.drain(..) {
        if app.is_pinned {
            pinned.push(app);
        } else {
            rest.push(app);
        }
    }
    let mut ordered: Vec<ShellApp> = Vec::with_capacity(pinned.len());
    for id in order {
        if let Some(index) = pinned.iter().position(|app| app.target_id == *id) {
            ordered.push(pinned.remove(index));
        }
    }
    ordered.extend(pinned);
    ordered.extend(rest);
    *dock = ordered;
}

fn resolve_target_exe(db: &Db, target_id: &str) -> Option<String> {
    if let Some(key) = taskbar_pins::pin_key_from_target_id(target_id) {
        let pins = taskbar_pins::list_taskbar_pins()?;
        let pin = pins.into_iter().find(|pin| pin.key == key)?;
        if pin_window_association(&pin) != WindowAssociation::Exe {
            return None;
        }
        return Some(pin.exe_path);
    }
    if let Some(exe) = exe_from_target_id(target_id) {
        return Some(exe.to_string());
    }
    let apps = shell_apps(db).ok()?;
    exe_for_pinned_target(&apps.pinned, &apps.all, target_id)
}

/// 关闭某个应用目标的窗口（`hwnd = Some` 只关闭指定窗口；`None` 关闭该目标全部窗口）。
/// 只操作当前枚举得到的可见顶层窗口，返回投递关闭后已消失的窗口数。
pub fn close_app_windows(db: &Db, target_id: &str, hwnd: Option<isize>) -> Result<usize, String> {
    if target_id.starts_with(RUNNING_HWND_MARKER) {
        let Some((target_hwnd, Some(_))) = parse_hwnd_target(target_id) else {
            return Err("仅有易变窗口句柄，无法核验原始窗口身份；请从应用内关闭".into());
        };
        if hwnd.is_some_and(|value| value != target_hwnd) {
            return Err("窗口句柄与应用目标不匹配".into());
        }
        let candidate = candidate_for_token(target_id)?;
        return Ok(window_manager::close_windows(&[candidate]).iter().filter(|outcome| outcome.closed).count());
    }
    let exe = resolve_target_exe(db, target_id)
        .ok_or_else(|| "未找到可关闭的应用窗口".to_string())?;
    let candidates = window_manager::close_candidates()?;
    let rows: Vec<_> = candidates.iter().map(|c| c.window.clone()).collect();
    let matching: std::collections::HashSet<isize> = windows_matching_exe(&rows, &exe)
        .into_iter().filter(|w| hwnd.map(|value| value == w.hwnd).unwrap_or(true))
        .map(|w| w.hwnd).collect();
    let targets: Vec<_> = candidates.into_iter().filter(|c| matching.contains(&c.window.hwnd)).collect();
    if targets.is_empty() {
        return Err("应用窗口已关闭或已切换，请重试".into());
    }
    let outcomes = window_manager::close_windows(&targets);
    Ok(outcomes.iter().filter(|outcome| outcome.closed).count())
}

fn focus_hwnd(hwnd: isize) -> Result<(), String> {
    let windows = window_manager::top_windows_force();
    if !windows.iter().any(|window| window.hwnd == hwnd) {
        return Err("应用窗口已关闭或已切换，请重试".into());
    }
    window_manager::focus_window(hwnd)
        .map(|_| ())
        .map_err(|error| error.reason_cn().to_string())
}

fn focus_windows(windows: &[WindowInfo], foreground: isize) -> Result<(), String> {
    let hwnds: Vec<isize> = windows.iter().map(|window| window.hwnd).collect();
    let target = cycle_target_hwnd(&hwnds, foreground)
        .ok_or_else(|| "应用窗口已关闭或已切换，请重试".to_string())?;
    window_manager::focus_window(target)
        .map(|_| ())
        .map_err(|error| error.reason_cn().to_string())
}

/// 固定/应用库条目点击时尝试聚焦已运行窗口；返回 Ok(false) 表示当前没有该 exe 的窗口。
pub fn focus_exe_if_present(exe_path: &str) -> Result<bool, String> {
    let exe = exe_path.trim();
    if exe.is_empty() {
        return Ok(false);
    }
    let windows = window_manager::windows_for_exe(exe);
    if windows.is_empty() {
        return Ok(false);
    }
    focus_windows(&windows, window_manager::foreground_window())?;
    Ok(true)
}

/// 聚焦运行中应用：按 exe 查找仍存在的窗口（多窗口按 Z 序循环），或按句柄定位（UWP 宿主窗口）。
pub fn focus_app(target_id: &str) -> Result<(), String> {
    if target_id.starts_with(RUNNING_HWND_MARKER) {
        let (hwnd, token) = parse_hwnd_target(target_id)
            .ok_or_else(|| "无效的运行中窗口标识".to_string())?;
        if token.is_some() {
            return window_manager::qualified_dock_window_click(&candidate_for_token(target_id)?, false).map(|_| ());
        }
        return focus_hwnd(hwnd);
    }
    let Some(exe) = exe_from_target_id(target_id) else {
        return Err("无效的运行中应用标识".into());
    };
    let windows = window_manager::windows_for_exe(exe);
    if windows.is_empty() {
        return Err("应用窗口已关闭或已切换，请重试".into());
    }
    focus_windows(&windows, window_manager::foreground_window())
}

/// 构造“聚焦既有窗口”的导航结果（成功为 window-confirmed，失败带原因）。
pub fn focus_navigation_result(target_id: &str, outcome: Result<(), String>) -> NavigationResult {
    match outcome {
        Ok(()) => NavigationResult {
            success: true,
            requested_action: ACTION_FOCUS_WINDOW.to_string(),
            actual_action: Some(ACTION_FOCUS_WINDOW.to_string()),
            fallback_used: false,
            target_id: target_id.to_string(),
            reason: None,
            verification_level: "window-confirmed".into(),
        },
        Err(reason) => NavigationResult::failure(target_id, ACTION_FOCUS_WINDOW, reason),
    }
}

/// 纯函数：只有直启 exe 的固定项（无附加参数且 exe 非空）才适合按 exe 聚焦运行窗口。
pub fn pin_allows_exe_focus(launch_args: &str, exe_path: &str) -> bool {
    launch_args.trim().is_empty() && !exe_path.trim().is_empty()
}

/// 点击固定项或应用库条目时，若对应 exe 已有可见窗口则聚焦（多窗口循环），避免重复启动。
/// `winpin:` 快捷方式带启动参数（如 UWP 的 `shell:AppsFolder\...`）时不做 exe 聚焦，
/// 避免把 `explorer.exe` 宿主误当作目标应用。
pub fn focus_existing_for_target(db: &Db, target_id: &str) -> Option<NavigationResult> {
    if let Some(key) = taskbar_pins::pin_key_from_target_id(target_id) {
        let pins = taskbar_pins::list_taskbar_pins()?;
        let pin = pins.into_iter().find(|pin| pin.key == key)?;
        if pin_window_association(&pin) != WindowAssociation::Exe {
            return None;
        }
        return match focus_exe_if_present(pin.exe_path.trim()) {
            Ok(true) => Some(focus_navigation_result(target_id, Ok(()))),
            Ok(false) => None,
            Err(reason) => Some(focus_navigation_result(target_id, Err(reason))),
        };
    }
    let apps = shell_apps(db).ok()?;
    let exe = exe_for_pinned_target(&apps.pinned, &apps.all, target_id)?;
    match focus_exe_if_present(&exe) {
        Ok(true) => Some(focus_navigation_result(target_id, Ok(()))),
        Ok(false) => None,
        Err(reason) => Some(focus_navigation_result(target_id, Err(reason))),
    }
}

/// Only icon clicks carry this observation. Menu/preview launches retain their
/// original focus-only contract. These are hints, never an authority to act on
/// an arbitrary HWND or to infer foreground state.
#[derive(Debug, Clone, serde::Deserialize)]
pub struct DockClickIntent {
    pub running: bool,
    pub windows: Vec<DockWindowObservation>,
}

#[derive(Debug, Clone, serde::Deserialize)]
pub struct DockWindowObservation {
    pub hwnd: isize,
    pub pid: Option<u32>,
    pub class_name: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq)]
enum DockTargetIdentity {
    Exe { path: String, existing_only: bool },
    Hwnd(isize),
    LaunchOnly,
}

#[derive(Debug, Clone, PartialEq, Eq)]
enum DockClickDecision {
    LaunchIdle,
    Window { index: usize, may_minimize: bool },
    Reject(String),
}

fn eligible_dock_window(window: &WindowInfo, own_pid: u32) -> bool {
    window.hwnd != 0 && window.pid != 0 && window.pid != own_pid
        && !is_ignored_window(window)
}

fn observed_window_matches(observed: &DockWindowObservation, window: &WindowInfo) -> bool {
    observed.hwnd == window.hwnd
        && observed.pid == Some(window.pid)
        && observed.class_name.as_deref() == Some(window.class_name.as_str())
        && !window.class_name.is_empty()
}

/// Select from the freshly enumerated taskbar windows. An old running icon must
/// never turn into an implicit launch when its window disappeared. A stale
/// idle icon with an existing window focuses it instead of starting a duplicate.
fn decide_dock_click(
    identity: &DockTargetIdentity,
    intent: &DockClickIntent,
    windows: &[WindowInfo],
    foreground: isize,
    own_pid: u32,
) -> DockClickDecision {
    let reject = |reason: &str| DockClickDecision::Reject(reason.into());
    let observed_existing = intent.running || !intent.windows.is_empty() || matches!(identity, DockTargetIdentity::Hwnd(_) | DockTargetIdentity::Exe { existing_only: true, .. });
    if intent.windows.len() > 2048 {
        return reject("应用窗口观察数据超出范围，请刷新后重试");
    }
    if matches!(identity, DockTargetIdentity::LaunchOnly) {
        return if observed_existing || intent.running {
            reject("当前应用的运行窗口身份无法确认，未启动新实例")
        } else {
            // This is the existing explicit idle shortcut/AUMID launch contract,
            // not a failed existing-window toggle falling back to process launch.
            DockClickDecision::LaunchIdle
        };
    }
    let eligible: Vec<(usize, &WindowInfo)> = windows.iter().enumerate()
        .filter(|(_, window)| eligible_dock_window(window, own_pid))
        .collect();
    let unknown = eligible.iter().any(|(_, window)| {
        window.exe_path.as_deref().map(str::trim).filter(|exe| !exe.is_empty()).is_none()
            || window.class_name.is_empty()
    });
    let matched: Vec<(usize, &WindowInfo)> = eligible.into_iter()
        .filter(|(_, window)| {
            let Some(exe) = window.exe_path.as_deref().filter(|exe| !exe.trim().is_empty()) else { return false; };
            if window.class_name.is_empty() {
                return false;
            }
            match identity {
                DockTargetIdentity::Hwnd(hwnd) => window.hwnd == *hwnd && is_frame_host(exe),
                DockTargetIdentity::Exe { path: want, .. } => !is_frame_host(exe) && normalize_exe(exe) == normalize_exe(want),
                DockTargetIdentity::LaunchOnly => false,
            }
        }).collect();
    if matched.is_empty() {
        return if observed_existing || unknown {
            reject("应用窗口已关闭、已切换或当前身份不可确认，未启动新实例")
        } else {
            DockClickDecision::LaunchIdle
        };
    }
    if (!intent.windows.is_empty() || matches!(identity, DockTargetIdentity::Hwnd(_)))
        && !matched.iter().any(|(_, window)| {
            intent.windows.iter().any(|observed| observed_window_matches(observed, window))
        }) {
        return reject("应用窗口身份已变化，请刷新后再点击");
    }

    // Preserve the established multi-window Z-order cycle. Only a previously
    // and currently unique, fully known classic app window may be minimized.
    let hwnds: Vec<isize> = matched.iter().map(|(_, window)| window.hwnd).collect();
    let Some(selected) = cycle_target_hwnd(&hwnds, foreground) else {
        return reject("没有可确认的应用窗口");
    };
    let (index, window) = matched.iter().find(|(_, window)| window.hwnd == selected).unwrap();
    let unknown_same_process = windows.iter().any(|other| {
        other.pid == window.pid && other.hwnd != window.hwnd
            && eligible_dock_window(other, own_pid)
            && (other.exe_path.as_deref().map(str::trim).filter(|exe| !exe.is_empty()).is_none()
                || other.class_name.is_empty())
    });
    let may_minimize = matched.len() == 1 && intent.windows.len() == 1 && !unknown_same_process
        && matches!(identity, DockTargetIdentity::Exe { .. })
        && observed_window_matches(&intent.windows[0], window);
    DockClickDecision::Window { index: *index, may_minimize }
}

// One icon intent is allowed at a time across Dock and its overflow surface.
// Keep the permit through the original idle launch branch as well.
static DOCK_CLICK_LOCK: std::sync::Mutex<()> = std::sync::Mutex::new(());

pub(super) fn claim_dock_click() -> Result<std::sync::MutexGuard<'static, ()>, String> {
    DOCK_CLICK_LOCK.try_lock().map_err(|_| "上一次任务栏窗口操作尚未结束，请稍后再点击".into())
}

fn resolve_dock_click_identity(db: &Db, target_id: &str) -> Result<DockTargetIdentity, String> {
    if target_id.starts_with(RUNNING_HWND_MARKER) {
        return parse_hwnd_target(target_id).map(|(hwnd, _)| DockTargetIdentity::Hwnd(hwnd))
            .ok_or_else(|| "无效的运行中窗口标识".into());
    }
    if target_id.starts_with(RUNNING_TARGET_PREFIX) {
        let exe = exe_from_target_id(target_id).ok_or_else(|| "无效的运行中应用标识".to_string())?;
        if is_frame_host(exe) {
            return Err("宿主应用必须按具体窗口定位".into());
        }
        return Ok(DockTargetIdentity::Exe { path: exe.into(), existing_only: true });
    }
    if let Some(key) = taskbar_pins::pin_key_from_target_id(target_id) {
        let pins = taskbar_pins::list_taskbar_pins()
            .ok_or_else(|| "无法确认任务栏固定应用".to_string())?;
        let pin = pins.into_iter().find(|pin| pin.key == key)
            .ok_or_else(|| "任务栏固定应用已变化，请刷新后重试".to_string())?;
        return if pin_window_association(&pin) == WindowAssociation::Exe {
            Ok(DockTargetIdentity::Exe { path: pin.exe_path, existing_only: false })
        } else {
            Ok(DockTargetIdentity::LaunchOnly)
        };
    }
    if super::installed_apps::app_key_from_target_id(target_id).is_some() {
        // The existing installed-app launcher independently validates this key.
        return Ok(DockTargetIdentity::LaunchOnly);
    }
    let apps = shell_apps(db).map_err(|error| format!("无法确认应用目标：{error}"))?;
    if !apps.pinned.iter().chain(apps.all.iter()).any(|app| app.target_id == target_id) {
        return Err("应用目标已变化，请刷新后重试".into());
    }
    match exe_for_pinned_target(&apps.pinned, &apps.all, target_id) {
        Some(exe) if !is_frame_host(&exe) => Ok(DockTargetIdentity::Exe { path: exe, existing_only: false }),
        _ => Ok(DockTargetIdentity::LaunchOnly),
    }
}

fn dock_click_failure(target_id: &str, reason: impl Into<String>) -> NavigationResult {
    let reason: String = reason.into();
    NavigationResult::failure(target_id, "taskbar_click", reason)
}

fn apply_dock_click_decision(
    target_id: &str,
    decision: DockClickDecision,
    windows: &[WindowInfo],
    act: impl FnOnce(&WindowInfo, bool) -> Result<window_manager::DockWindowAction, String>,
) -> Option<NavigationResult> {
    let (index, may_minimize) = match decision {
        DockClickDecision::LaunchIdle => return None,
        DockClickDecision::Reject(reason) => return Some(dock_click_failure(target_id, reason)),
        DockClickDecision::Window { index, may_minimize } => (index, may_minimize),
    };
    // Any existing-window failure is a result, not a request to launch.
    Some(match act(&windows[index], may_minimize) {
        Ok(action) => NavigationResult {
            success: true,
            requested_action: "taskbar_click".into(),
            actual_action: Some(match action {
                window_manager::DockWindowAction::Minimized => "minimize_window".into(),
                window_manager::DockWindowAction::Focused => ACTION_FOCUS_WINDOW.into(),
            }),
            fallback_used: false,
            target_id: target_id.into(),
            reason: None,
            verification_level: match action {
                window_manager::DockWindowAction::Minimized => "window-minimized-confirmed".into(),
                window_manager::DockWindowAction::Focused => "window-confirmed".into(),
            },
        },
        Err(reason) => dock_click_failure(target_id, reason),
    })
}

pub(super) fn dock_click_for_target(db: &Db, target_id: &str, intent: &DockClickIntent) -> Option<NavigationResult> {
    let identity = match resolve_dock_click_identity(db, target_id) {
        Ok(identity) => identity,
        Err(reason) => return Some(dock_click_failure(target_id, reason)),
    };
    if matches!(parse_hwnd_target(target_id), Some((_, Some(_)))) {
        let candidate = match candidate_for_token(target_id) {
            Ok(candidate) => candidate,
            Err(reason) => return Some(dock_click_failure(target_id, reason)),
        };
        let windows = std::slice::from_ref(&candidate.window);
        let decision = decide_dock_click(
            &identity, intent, windows, window_manager::foreground_window(), std::process::id(),
        );
        return apply_dock_click_decision(target_id, decision, windows, |_, may_minimize|
            window_manager::qualified_dock_window_click(&candidate, may_minimize));
    }
    let windows = match window_manager::top_windows_for_dock() {
        Ok(windows) => windows,
        Err(reason) => return Some(dock_click_failure(target_id, reason)),
    };
    let decision = decide_dock_click(
        &identity, intent, &windows, window_manager::foreground_window(), std::process::id(),
    );
    apply_dock_click_decision(target_id, decision, &windows, window_manager::dock_window_click)
}

#[cfg(test)]
mod tests;
