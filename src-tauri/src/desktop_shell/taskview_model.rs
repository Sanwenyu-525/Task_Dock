//! 任务视图纯函数：窗口过滤规则、应用友好名、缩略图限幅、标题截断、网格列数与 Z 序排序。
//! 不依赖 Tauri/Win32 句柄，便于独立单测。

use std::path::Path;

use serde::Serialize;

/// 缩略图目标尺寸（物理像素，等比限幅后填充）。
pub const THUMB_MAX_WIDTH: i32 = 480;
pub const THUMB_MAX_HEIGHT: i32 = 270;

/// 任务视图内展示的一个真实顶层窗口。
#[derive(Debug, Clone, Serialize)]
pub struct TaskViewWindow {
    /// 窗口句柄（整数传递，跨 FFI 不持有指针）。
    pub hwnd: isize,
    pub title: String,
    /// 应用友好名（exe 词干或标题回退）。
    pub app_name: String,
    /// 所属进程 exe 完整路径（小写；查询失败为 None）。
    pub exe_path: Option<String>,
    pub is_foreground: bool,
    pub is_minimized: bool,
    /// 窗口画面缩略图 PNG data URL；抓取失败/无权限为 None（前端占位，不伪造图）。
    pub thumbnail_data_url: Option<String>,
}

/// 桌面/任务栏等系统层窗口类名（不进入任务视图）。
const IGNORED_CLASSES: &[&str] = &[
    "Progman",
    "WorkerW",
    "Shell_TrayWnd",
    "Shell_SecondaryTrayWnd",
];

/// 系统宿主/搜索体验进程（不进入任务视图；UWP 的 ApplicationFrameHost 保留）。
const IGNORED_EXE_NAMES: &[&str] = &[
    "searchhost.exe",
    "startmenuexperiencehost.exe",
    "shellexperiencehost.exe",
    "textinputhost.exe",
    "lockapp.exe",
    "screenclippinghost.exe",
];

/// 按窗口类名判定是否为应排除的桌面/任务栏系统窗口。
pub fn is_ignored_class(class_name: &str) -> bool {
    IGNORED_CLASSES.contains(&class_name)
}

fn exe_file_name(exe: &str) -> String {
    Path::new(exe.trim())
        .file_name()
        .and_then(|name| name.to_str())
        .unwrap_or("")
        .to_ascii_lowercase()
}

/// 按 exe 文件名判定是否为应排除的系统宿主进程。
pub fn is_ignored_exe(exe_path: &str) -> bool {
    let name = exe_file_name(exe_path);
    IGNORED_EXE_NAMES.contains(&name.as_str())
}

/// exe 词干（小写，不含 `.exe`）。
fn exe_stem(exe_path: &str) -> String {
    Path::new(exe_path.trim())
        .file_stem()
        .and_then(|stem| stem.to_str())
        .unwrap_or("")
        .to_ascii_lowercase()
}

/// 已知应用的友好名映射；未命中时用标题或 exe 词干回退。
pub fn friendly_name(exe_path: &str, title: &str) -> String {
    let friendly = match exe_stem(exe_path).as_str() {
        "explorer" => "文件资源管理器",
        "taskmgr" => "任务管理器",
        "chrome" => "Google Chrome",
        "msedge" => "Microsoft Edge",
        "code" => "Visual Studio Code",
        "windowsterminal" | "wt" => "Windows Terminal",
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
        return title.chars().take(40).collect();
    }
    let stem = exe_stem(exe_path);
    let mut chars = stem.chars();
    match chars.next() {
        Some(first) => format!("{}{}", first.to_uppercase(), chars.as_str()),
        None => "应用".to_string(),
    }
}

/// Bound the original bitmap allocation before any GDI calls. Use the same
/// source edge/area admission limits as the file thumbnail decoder.
pub fn thumbnail_source_size(left: i32, top: i32, right: i32, bottom: i32) -> Option<(i32, i32)> {
    const MAX_EDGE: i64 = 16_384;
    const MAX_PIXELS: i64 = 16_000_000;
    let w = i64::from(right) - i64::from(left);
    let h = i64::from(bottom) - i64::from(top);
    if !(80..=MAX_EDGE).contains(&w) || !(60..=MAX_EDGE).contains(&h) || w*h > MAX_PIXELS {
        return None;
    }
    Some((w as i32, h as i32))
}

/// 缩略图等比限幅：把原始 (w, h) 适配到 `THUMB_MAX_WIDTH × THUMB_MAX_HEIGHT` 内，保持比例。
pub fn fit_thumbnail(width: u32, height: u32) -> (u32, u32) {
    let max_w = THUMB_MAX_WIDTH as u32;
    let max_h = THUMB_MAX_HEIGHT as u32;
    if width == 0 || height == 0 {
        return (max_w, max_h);
    }
    let ratio = (max_w as f64 / width as f64).min(max_h as f64 / height as f64);
    let w = ((width as f64 * ratio).round() as u32).max(1);
    let h = ((height as f64 * ratio).round() as u32).max(1);
    (w, h)
}

/// 标题按字符数截断（超出加省略号）。
pub fn truncate_title(title: &str, max_chars: usize) -> String {
    let chars: Vec<char> = title.chars().collect();
    if chars.len() <= max_chars {
        return title.trim().to_string();
    }
    let head: String = chars.iter().take(max_chars.saturating_sub(1)).collect();
    format!("{head}…")
}

/// 网格列数：按可用宽度与卡片目标宽度（含间距）推导，最小 2、最大 6。
pub fn grid_columns(available_width_css: f64, card_width_css: f64, gap_css: f64) -> usize {
    if available_width_css <= 0.0 || card_width_css <= 0.0 {
        return 2;
    }
    let slot = card_width_css + gap_css;
    let by_width = ((available_width_css + gap_css) / slot).floor() as usize;
    by_width.clamp(2, 6)
}

/// 纯排序：保持枚举返回的 Z 序（最近使用在前），前台窗口置顶；稳定排序不改组内相对顺序。
pub fn sort_by_z_order(mut windows: Vec<TaskViewWindow>) -> Vec<TaskViewWindow> {
    windows.sort_by_key(|window| !window.is_foreground);
    windows
}
