//! 任务栏「已运行应用」：枚举可见顶层窗口（复用 `window_manager`），按应用 exe 分组
//! 生成 `running:` 合成条目；点击只聚焦仍存在的窗口（或窗口句柄），不执行任意路径。

use std::collections::HashSet;
use std::path::Path;

use crate::navigation::window_manager::{self, WindowInfo};

use super::apps::{build_search_keys, ShellApp};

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

fn is_frame_host(exe: &str) -> bool {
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
            target_id_for_hwnd(window.hwnd)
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
    let windows = window_manager::top_windows_force();
    let foreground = window_manager::foreground_window();
    let own = std::env::current_exe()
        .ok()
        .map(|path| path.to_string_lossy().to_string());
    collect_running_windows(windows, foreground, own.as_deref())
}

pub fn shell_apps_from_running(apps: Vec<RunningWindowApp>) -> Vec<ShellApp> {
    apps.into_iter()
        .map(|app| ShellApp {
            target_id: app.target_id,
            display_name: app.display_name.clone(),
            exe_path: app.exe_path.clone(),
            category: "运行中".to_string(),
            favorite: false,
            search_keys: build_search_keys(&app.display_name, &app.exe_path, "运行中"),
            last_used_at: None,
            use_count: 0,
            running: true,
            is_foreground: app.is_foreground,
        })
        .collect()
}

pub fn running_shell_apps() -> Vec<ShellApp> {
    shell_apps_from_running(running_window_apps())
}

fn match_keys(app: &ShellApp) -> Vec<String> {
    let mut keys = vec![format!("id:{}", app.target_id)];
    // UWP 宿主窗口共用 ApplicationFrameHost.exe，只能按窗口级 target_id 区分。
    if app.target_id.starts_with(RUNNING_HWND_MARKER) {
        return keys;
    }
    let exe = normalize_exe(&app.exe_path);
    if !exe.is_empty() {
        keys.push(format!("exe:{exe}"));
    }
    let name = app.display_name.trim().to_lowercase();
    if !name.is_empty() {
        keys.push(format!("name:{name}"));
    }
    keys
}

/// 把未固定的运行中应用追加到 Dock 列表末尾（固定项/已追加项按 exe、名称、target_id 去重）。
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

fn focus_hwnd(hwnd: isize) -> Result<(), String> {
    let windows = window_manager::top_windows_force();
    if !windows.iter().any(|window| window.hwnd == hwnd) {
        return Err("应用窗口已关闭或已切换，请重试".into());
    }
    window_manager::focus_window(hwnd)
        .map(|_| ())
        .map_err(|error| error.reason_cn().to_string())
}

/// 聚焦运行中应用：按 exe 查找仍存在的窗口，或按句柄定位（UWP 宿主窗口）。
pub fn focus_app(target_id: &str) -> Result<(), String> {
    if let Some(hwnd_raw) = target_id.strip_prefix(RUNNING_HWND_MARKER) {
        let hwnd = hwnd_raw
            .parse::<isize>()
            .map_err(|_| "无效的运行中窗口标识".to_string())?;
        return focus_hwnd(hwnd);
    }
    let Some(exe) = exe_from_target_id(target_id) else {
        return Err("无效的运行中应用标识".into());
    };
    let windows = window_manager::windows_for_exe(exe);
    if windows.is_empty() {
        return Err("应用窗口已关闭或已切换，请重试".into());
    }
    let foreground = window_manager::foreground_window();
    let chosen = windows
        .iter()
        .find(|window| window.hwnd == foreground)
        .or_else(|| windows.first())
        .ok_or_else(|| "应用窗口已关闭或已切换，请重试".to_string())?;
    window_manager::focus_window(chosen.hwnd)
        .map(|_| ())
        .map_err(|error| error.reason_cn().to_string())
}

#[cfg(test)]
mod tests {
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
            category: "应用".into(),
            favorite: false,
            search_keys: vec![],
            last_used_at: None,
            use_count: 0,
            running,
            is_foreground: false,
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
                shell_app("installed:code", "Visual Studio Code", "C:/Apps/Code.exe", true),
                shell_app(
                    "running:C:\\Windows\\System32\\notepad.exe",
                    "记事本",
                    "C:\\Windows\\System32\\notepad.exe",
                    true,
                ),
                shell_app("running:hwnd:7", "设置", "C:\\Windows\\SystemApps\\FrameHost.exe", true),
                shell_app("running:hwnd:8", "照片", "C:\\Windows\\SystemApps\\FrameHost.exe", true),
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
}
