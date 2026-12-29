//! 壳层应用清单：
//! - `pinned` / `dock` 来自 Windows 任务栏固定项（`taskbar_pins.rs`）；
//! - `recent` / `all` 来自既有 `navigation_targets` 应用目标；
//! - 未匹配到应用库目标的 Windows 固定项保留为 `winpin:` 合成项，仍可搜索、显示图标与启动。

use std::cmp::Ordering;
use std::collections::HashSet;
use std::path::Path;

use serde::Serialize;

use crate::db::Db;
use crate::error::AppResult;
use crate::navigation::target_resolver::{list_targets_conn, NavTargetRow};

use super::pin_order::{self, PinOrderSnapshot};
use super::pinyin_keys::{pinyin_full, pinyin_initials};
use super::running::{self, RunningSnapshot};
use super::taskbar_pins::{self, pin_target_id, PinSource, TaskbarPin, TaskbarPinsRead};

/// 回退到应用库收藏时，「已固定」网格上限（多余的在菜单内滚动）。
/// 读取 Windows 任务栏固定项时不截断，保持与 Windows 固定列表数量一致。
pub const PINNED_LIMIT: usize = 12;
/// 「最近使用」条数。
pub const RECENT_LIMIT: usize = 4;

/// Dock 悬停预览 / 右键跳转列表使用的运行中窗口摘要（仅运行时数据，不落库）。
#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
pub struct ShellWindowInfo {
    pub hwnd: isize,
    pub pid: u32,
    pub class_name: String,
    pub title: String,
    pub is_foreground: bool,
    pub is_minimized: bool,
}

/// Server-only runtime association. A launch identity (native link, AUMID,
/// argument-specific shortcut, bound-window library target) is not proof that
/// any process sharing its executable/name belongs to that entry.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(super) enum WindowAssociation { Exe, ExactHwnd, Delegated }

#[derive(Debug, Clone, Serialize, PartialEq)]
pub struct ShellApp {
    #[serde(skip)]
    pub(super) window_association: WindowAssociation,
    pub target_id: String,
    pub display_name: String,
    /// 真实可执行文件路径（空字符串表示只有快捷方式或 UWP 打包应用，没有可直启的 exe）。
    pub exe_path: String,
    /// UWP / MSIX 打包应用的 AppUserModelID（`winpin:` 固定项图标走 `nav_app_icon(app_key)`）；
    /// 经典应用 / 快捷方式为空字符串。
    #[serde(default)]
    pub app_user_model_id: String,
    pub category: String,
    pub favorite: bool,
    /// 去重后的小写检索键：名称、exe 词干、拼音首字母、全拼、分类。
    pub search_keys: Vec<String>,
    pub last_used_at: Option<String>,
    pub use_count: i64,
    /// 当前有同名 exe 进程在运行（Dock / 开始菜单运行小点）。
    pub running: bool,
    /// 当前前台窗口属于该 exe（Dock 当前应用高亮）。
    pub is_foreground: bool,
    /// 是否来自任务栏固定项（Dock 拖拽重排只作用于固定项；未固定的运行中应用始终排在末尾）。
    pub is_pinned: bool,
    /// 当前运行窗口摘要（仅 Dock 条目填充，供悬停预览与右键跳转列表使用）。
    #[serde(default)]
    pub windows: Vec<ShellWindowInfo>,
}

#[derive(Debug, Clone, Serialize)]
pub struct DesktopShellApps {
    /// Dock 应用：全部 Windows 任务栏固定项（不再截断前 8 个），外加未固定的运行中应用。
    pub dock: Vec<ShellApp>,
    /// 菜单「已固定」（读取 Windows 任务栏固定项时与 Windows 数量一致；回退时为收藏前 12）。
    pub pinned: Vec<ShellApp>,
    /// 最近使用（按 last_used_at 倒序，不足用 use_count 补位）。
    pub recent: Vec<ShellApp>,
    /// 全部应用目标（搜索范围；含未匹配应用库的 Windows 固定项）。
    pub all: Vec<ShellApp>,
    pub total_apps: usize,
    /// 真实固定项来源；仅 ShellComplete 可认定原生列表完整（包括可信空）。
    pub pin_source: PinSource,
    pub dock_order_snapshot: PinOrderSnapshot,
    pub start_order_snapshot: PinOrderSnapshot,
}

/// 为一个应用目标生成检索键（全部小写、去重、保持稳定顺序）。
pub fn build_search_keys(display_name: &str, exe_path: &str, category: &str) -> Vec<String> {
    let name = display_name.trim().to_lowercase();
    let stem = Path::new(exe_path)
        .file_stem()
        .and_then(|s| s.to_str())
        .unwrap_or("")
        .trim()
        .to_lowercase();
    let initials = pinyin_initials(display_name);
    let full = pinyin_full(display_name);
    let cat = category.trim().to_lowercase();
    let mut keys: Vec<String> = Vec::new();
    for key in [name, stem, initials, full, cat] {
        if !key.is_empty() && !keys.iter().any(|existing| existing == &key) {
            keys.push(key);
        }
    }
    keys
}

fn to_shell_app(row: &NavTargetRow, snapshot: &RunningSnapshot) -> ShellApp {
    let window_association = if is_ordinary_library_target(row) {
        classic_window_association(&row.exe_path, &row.launch_args, &row.working_dir, &row.app_user_model_id)
    } else { WindowAssociation::Delegated };
    ShellApp {
        window_association,
        target_id: row.id.clone(),
        display_name: row.display_name.clone(),
        exe_path: row.exe_path.clone(),
        app_user_model_id: row.app_user_model_id.clone(),
        category: row.category.clone(),
        favorite: row.favorite,
        search_keys: build_search_keys(&row.display_name, &row.exe_path, &row.category),
        last_used_at: row.last_used_at.clone(),
        use_count: row.use_count,
        running: window_association == WindowAssociation::Exe && running::is_app_running(snapshot, &row.exe_path),
        is_foreground: window_association == WindowAssociation::Exe && running::is_app_foreground(snapshot, &row.exe_path),
        is_pinned: false,
        windows: Vec::new(),
    }
}

fn normalize_exe_path(raw: &str) -> String {
    raw.trim()
        .replace('/', "\\")
        .trim_end_matches('\\')
        .to_ascii_lowercase()
}

fn is_ordinary_library_target(row: &NavTargetRow) -> bool {
    matches!(row.shortcut_kind.as_str(), "" | "app") && row.bound_window_identity.is_none()
}

/// Classic executable windows can be grouped only when the launch is not
/// argument/profile-specific, not an AUMID/shared host, and the starting
/// directory is either unspecified or the executable's ordinary directory.
fn classic_window_association(exe: &str, args: &str, working_dir: &str, aumid: &str) -> WindowAssociation {
    if !super::running_apps::pin_allows_exe_focus(args, exe) || !aumid.trim().is_empty()
        || super::running_apps::is_frame_host(exe) { return WindowAssociation::Delegated; }
    let path = normalize_exe_path(exe);
    let full = path.as_bytes().get(0).is_some_and(u8::is_ascii_alphabetic)
        && path.as_bytes().get(1) == Some(&b':') && path.as_bytes().get(2) == Some(&b'\\');
    if !full && !path.starts_with("\\\\") { return WindowAssociation::Delegated; }
    let start = normalize_exe_path(working_dir);
    if !start.is_empty() && path.rsplit_once('\\').map(|(parent, _)| parent) != Some(start.as_str()) {
        return WindowAssociation::Delegated;
    }
    WindowAssociation::Exe
}

pub(super) fn pin_window_association(pin: &TaskbarPin) -> WindowAssociation {
    classic_window_association(&pin.exe_path, &pin.launch_args, &pin.working_dir, &pin.app_user_model_id)
}

fn find_target_for_pin<'a>(pin: &TaskbarPin, apps: &'a [NavTargetRow]) -> Option<&'a NavTargetRow> {
    // Always retain an argument-bearing .lnk's original launch identity. A
    // generic library target with the same exe would lose its launch arguments.
    if !pin.launch_args.trim().is_empty() { return None; }
    let pin_aumid = pin.app_user_model_id.trim().to_lowercase();
    let pin_exe = normalize_exe_path(&pin.exe_path);
    let pin_dir = normalize_exe_path(&pin.working_dir);
    let mut exact = apps.iter().filter(|row| {
        if !is_ordinary_library_target(row) || !row.launch_args.trim().is_empty() { return false; }
        if !pin_aumid.is_empty() {
            // The packaged collector has no .lnk arguments; retain the established exact AUMID match.
            return pin_dir.is_empty() && row.working_dir.trim().is_empty()
                && row.app_user_model_id.trim().to_lowercase() == pin_aumid;
        }
        // No display-name fallback, no path-only alias that drops working_dir.
        pin_window_association(pin) == WindowAssociation::Exe && row.app_user_model_id.trim().is_empty()
            && normalize_exe_path(&row.exe_path) == pin_exe
            && normalize_exe_path(&row.working_dir) == pin_dir
    });
    let matched = exact.next()?;
    // Multiple library rows with equivalent launch identity are not a unique
    // alias. Preserve the native pin rather than guess which row to invoke.
    exact.next().is_none().then_some(matched)
}

fn append_search_keys(keys: &mut Vec<String>, term: &str) {
    for key in build_search_keys(term, "", "") {
        if !keys.iter().any(|existing| existing == &key) {
            keys.push(key);
        }
    }
}

/// 为 Windows 固定项补充检索别名：原快捷方式名、常见英文别名、英文名紧凑形式与首字母缩写。
fn append_pin_search_aliases(keys: &mut Vec<String>, pin: &TaskbarPin, friendly_name: &str) {
    if pin.display_name != friendly_name {
        append_search_keys(keys, &pin.display_name);
    }
    let exe_name = Path::new(&pin.exe_path)
        .file_name()
        .and_then(|name| name.to_str())
        .unwrap_or("")
        .to_ascii_lowercase();
    let common_aliases: &[&str] = match exe_name.as_str() {
        "code.exe" => &["vscode", "vs code", "vsc"],
        "explorer.exe" => &["explorer", "资源管理器", "文件资源管理器", "我的电脑"],
        "taskmgr.exe" => &["taskmgr", "task manager", "任务管理器"],
        "chrome.exe" => &["chrome", "谷歌浏览器"],
        "thunder.exe" => &["thunder"],
        _ => &[],
    };
    for alias in common_aliases {
        append_search_keys(keys, alias);
    }

    let trimmed = friendly_name.trim();
    let words: Vec<&str> = trimmed.split_whitespace().collect();
    if words.len() >= 2 && words.iter().all(|word| word.is_ascii()) {
        let compact = words.concat().to_ascii_lowercase();
        append_search_keys(keys, &compact);
        let acronym: String = words
            .iter()
            .filter_map(|word| word.chars().next())
            .map(|ch| ch.to_ascii_lowercase())
            .collect();
        append_search_keys(keys, &acronym);
    }
}

/// 未入库 Windows 固定项的中文友好显示名（仅替换系统内置英文快捷方式名）。
fn pin_friendly_name(pin: &TaskbarPin) -> String {
    let exe_name = Path::new(&pin.exe_path)
        .file_name()
        .and_then(|name| name.to_str())
        .unwrap_or("")
        .to_ascii_lowercase();
    match exe_name.as_str() {
        "explorer.exe"
            if pin.display_name.eq_ignore_ascii_case("file explorer")
                || pin.display_name == "文件资源管理器" =>
        {
            "文件资源管理器".to_string()
        }
        "taskmgr.exe" if pin.display_name.eq_ignore_ascii_case("task manager") => {
            "任务管理器".to_string()
        }
        _ => pin.display_name.clone(),
    }
}

fn pin_to_shell_app(pin: &TaskbarPin, snapshot: &RunningSnapshot) -> ShellApp {
    let category = "Windows 固定".to_string();
    let display_name = pin_friendly_name(pin);
    let mut search_keys = build_search_keys(&display_name, &pin.exe_path, &category);
    append_pin_search_aliases(&mut search_keys, pin, &display_name);
    let window_association = pin_window_association(pin);
    ShellApp {
        window_association,
        target_id: pin_target_id(&pin.key),
        display_name,
        exe_path: pin.exe_path.clone(),
        app_user_model_id: pin.app_user_model_id.clone(),
        search_keys,
        category,
        favorite: true,
        last_used_at: None,
        use_count: 0,
        running: window_association == WindowAssociation::Exe && running::is_app_running(snapshot, &pin.exe_path),
        is_foreground: window_association == WindowAssociation::Exe && running::is_app_foreground(snapshot, &pin.exe_path),
        is_pinned: true,
        windows: Vec::new(),
    }
}

/// 按持久化的开始菜单固定项顺序重排；未出现在 order 中的项保持原相对顺序排在末尾。
/// 与 Dock 顺序相互独立（只作用于 `DesktopShellApps.pinned`）。
pub fn apply_pinned_order(pinned: &mut Vec<ShellApp>, order: &[String]) {
    let mut remaining = std::mem::take(pinned);
    let mut ordered: Vec<ShellApp> = Vec::with_capacity(remaining.len());
    for id in order {
        if let Some(index) = remaining.iter().position(|app| app.target_id == *id) {
            ordered.push(remaining.remove(index));
        }
    }
    ordered.extend(remaining);
    *pinned = ordered;
}

fn by_usage(a: &NavTargetRow, b: &NavTargetRow) -> Ordering {
    b.use_count
        .cmp(&a.use_count)
        .then_with(|| b.last_used_at.cmp(&a.last_used_at))
        .then_with(|| {
            a.display_name
                .to_lowercase()
                .cmp(&b.display_name.to_lowercase())
        })
}

/// 纯函数：由应用目标列表派生壳层清单（不访问数据库，便于单测）。
pub fn shell_apps_from_targets(targets: Vec<NavTargetRow>) -> DesktopShellApps {
    shell_apps_from_targets_with_running(targets, &RunningSnapshot::default())
}

/// 纯函数：由应用目标列表 + 运行态快照派生壳层清单（不读取 Windows 固定项，回退到应用库收藏）。
pub fn shell_apps_from_targets_with_running(
    targets: Vec<NavTargetRow>,
    snapshot: &RunningSnapshot,
) -> DesktopShellApps {
    shell_apps_from_targets_with_running_and_pins(targets, snapshot, None)
}

/// 纯函数兼容入口：调用方只提供快捷方式列表时不能声称来自完整原生枚举。
pub fn shell_apps_from_targets_with_running_and_pins(
    targets: Vec<NavTargetRow>,
    snapshot: &RunningSnapshot,
    pins: Option<&[TaskbarPin]>,
) -> DesktopShellApps {
    let source = if pins.is_some() {
        PinSource::Unknown
    } else {
        PinSource::LibraryFallback
    };
    derive_shell_apps(targets, snapshot, pins, source)
}

/// 生产入口：来源由真实 collector 提供，映射漏项自动降级为部分读取。
pub(super) fn shell_apps_from_pin_read(
    targets: Vec<NavTargetRow>,
    snapshot: &RunningSnapshot,
    read: Option<&TaskbarPinsRead>,
) -> DesktopShellApps {
    let source = read.map_or(PinSource::LibraryFallback, |result| result.source);
    let pins = read.map(|result| result.pins.as_slice());
    derive_shell_apps(targets, snapshot, pins, source)
}

fn derive_shell_apps(
    targets: Vec<NavTargetRow>,
    snapshot: &RunningSnapshot,
    pins: Option<&[TaskbarPin]>,
    source: PinSource,
) -> DesktopShellApps {
    let mut apps: Vec<NavTargetRow> = targets
        .into_iter()
        .filter(|t| t.target_type == "application" && !t.hidden)
        .collect();

    // all：收藏优先、再按使用频率。
    apps.sort_by(|a, b| b.favorite.cmp(&a.favorite).then_with(|| by_usage(a, b)));

    // recent：有 last_used_at 的按时间倒序在前，不足 RECENT_LIMIT 用使用次数靠前的补位。
    let mut used: Vec<&NavTargetRow> = apps.iter().filter(|t| t.last_used_at.is_some()).collect();
    used.sort_by(|a, b| {
        b.last_used_at
            .cmp(&a.last_used_at)
            .then_with(|| by_usage(a, b))
    });
    let mut recent_rows: Vec<&NavTargetRow> = used.into_iter().take(RECENT_LIMIT).collect();
    if recent_rows.len() < RECENT_LIMIT {
        let mut others: Vec<&NavTargetRow> = apps
            .iter()
            .filter(|t| !recent_rows.iter().any(|r| r.id == t.id))
            .collect();
        others.sort_by(|a, b| by_usage(a, b));
        recent_rows.extend(others.into_iter().take(RECENT_LIMIT - recent_rows.len()));
    }
    let recent: Vec<ShellApp> = recent_rows.iter().map(|r| to_shell_app(r, snapshot)).collect();

    let mut sample_pins: Vec<ShellApp> = Vec::new();
    let pinned: Vec<ShellApp> = if let Some(pin_list) = pins {
        let mut seen_targets: HashSet<String> = HashSet::new();
        let mut seen_keys: HashSet<String> = HashSet::new();
        let mut out: Vec<ShellApp> = Vec::new();
        for pin in pin_list {
            if let Some(row) = find_target_for_pin(pin, &apps) {
                if seen_targets.insert(row.id.clone()) {
                    let mut app = to_shell_app(row, snapshot);
                    app.is_pinned = true;
                    if !pin.app_user_model_id.is_empty() {
                        app.app_user_model_id = pin.app_user_model_id.clone();
                    }
                    // A verified native alias shares only proven runtime association.
                    // Do not substitute a name-matched executable or promote an AUMID to an exe group.
                    app.window_association = pin_window_association(pin);
                    if !pin.exe_path.is_empty() { app.exe_path = pin.exe_path.clone(); }
                    app.running = app.window_association == WindowAssociation::Exe && running::is_app_running(snapshot, &app.exe_path);
                    app.is_foreground = app.window_association == WindowAssociation::Exe && running::is_app_foreground(snapshot, &app.exe_path);
                    let friendly = app.display_name.clone();
                    append_pin_search_aliases(&mut app.search_keys, pin, &friendly);
                    out.push(app);
                }
            } else if seen_keys.insert(pin.key.to_lowercase()) {
                let app = pin_to_shell_app(pin, snapshot);
                sample_pins.push(app.clone());
                out.push(app);
            }
        }
        out
    } else {
        let mut pinned_rows: Vec<&NavTargetRow> = apps.iter().filter(|t| t.favorite).collect();
        pinned_rows.sort_by(|a, b| by_usage(a, b));
        pinned_rows
            .iter()
            .take(PINNED_LIMIT)
            .map(|r| {
                let mut app = to_shell_app(r, snapshot);
                app.is_pinned = true;
                app
            })
            .collect()
    };
    // Dock 固定项不再截断前 8 个：全部固定项都渲染，超出宽度时由前端横向滚动展示。
    let dock: Vec<ShellApp> = pinned.clone();

    let mut all: Vec<ShellApp> = apps.iter().map(|r| to_shell_app(r, snapshot)).collect();
    all.extend(sample_pins);
    let total_apps = all.len();

    let unique = pinned.iter().map(|app| &app.target_id).collect::<HashSet<_>>().len() == pinned.len();
    let pin_source = source.after_projection(
        pins.map_or(0, <[TaskbarPin]>::len),
        pinned.len(),
        unique,
    );
    let active_ids = pinned.iter().map(|app| app.target_id.clone()).collect::<Vec<_>>();
    let order_snapshot = PinOrderSnapshot::read_only(pin_source, active_ids);
    DesktopShellApps {
        dock,
        pinned,
        recent,
        all,
        total_apps,
        pin_source,
        dock_order_snapshot: order_snapshot.clone(),
        start_order_snapshot: order_snapshot,
    }
}

/// 原生只读扫描在数据库锁外；查询应用库、映射与读取两个表面的排序修订使用同一数据库连接。
pub fn shell_apps(db: &Db) -> AppResult<DesktopShellApps> {
    let snapshot = running::snapshot();
    let pins = taskbar_pins::read_taskbar_pins(false);
    db.with_conn(|conn| {
        let targets = list_targets_conn(conn, false)?;
        let mut apps = shell_apps_from_pin_read(targets, &snapshot, pins.as_ref());
        pin_order::apply_saved_orders(conn, &mut apps)?;
        Ok(apps)
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    fn target(id: &str, name: &str, favorite: bool, used: Option<&str>, count: i64) -> NavTargetRow {
        NavTargetRow {
            id: id.to_string(),
            display_name: name.to_string(),
            target_type: "application".to_string(),
            app_key: id.to_string(),
            exe_path: format!("C:\\Apps\\{id}.exe"),
            launch_args: String::new(),
            working_dir: String::new(),
            app_user_model_id: String::new(),
            url: String::new(),
            path: String::new(),
            agent_source_id: String::new(),
            agent_session_id: String::new(),
            window_title_hint: String::new(),
            icon: String::new(),
            category: "工具".to_string(),
            favorite,
            hidden: false,
            last_used_at: used.map(|s| s.to_string()),
            use_count: count,
            created_at: String::new(),
            updated_at: String::new(),
            shortcut_kind: "app".to_string(),
            bound_window_identity: None,
            browser_target_id: None,
            browser_group_id: None,
            browser_sort_order: 0,
        }
    }

    #[test]
    fn pinned_dock_and_recent_derive_from_existing_targets() {
        let rows = vec![
            target("a", "微信", true, Some("2026-12-18T10:00:00Z"), 3),
            target("b", "VS Code", true, Some("2026-12-18T09:00:00Z"), 9),
            target("c", "飞书", false, Some("2026-12-17T09:00:00Z"), 1),
            target("d", "终端", true, None, 2),
            target("hidden", "隐藏项", true, None, 99),
            target("url", "网页", false, None, 50),
        ];
        let mut rows = rows;
        rows[4].hidden = true;
        rows[5].target_type = "url".into();

        let apps = shell_apps_from_targets(rows);
        assert_eq!(apps.total_apps, 4);
        // dock 与 pinned 只含 favorite，按使用次数排序
        assert_eq!(apps.dock.iter().map(|a| a.target_id.as_str()).collect::<Vec<_>>(), vec!["b", "a", "d"]);
        assert_eq!(apps.pinned.len(), 3);
        // recent：先按最近使用时间，再补位
        assert_eq!(apps.recent[0].target_id, "a");
        assert_eq!(apps.recent[1].target_id, "b");
        assert_eq!(apps.recent[2].target_id, "c");
        assert_eq!(apps.recent[3].target_id, "d");
        // 搜索键含名称、拼音首字母与 exe 词干
        let wechat = apps.all.iter().find(|a| a.target_id == "a").unwrap();
        assert!(wechat.search_keys.iter().any(|k| k == "wx"));
        assert!(wechat.search_keys.iter().any(|k| k == "a"));
        assert!(wechat.search_keys.iter().any(|k| k == "微信"));
    }

    #[test]
    fn windows_taskbar_pins_drive_pinned_and_dock_and_keep_unmatched_shortcuts() {
        let rows = vec![
            target("wechat", "微信", false, None, 1),
            target("ding", "钉钉", false, None, 1),
        ];
        let mut pins = vec![
            TaskbarPin {
                key: "微信.lnk".into(),
                shortcut_path: r"C:\Pins\微信.lnk".into(),
                display_name: "微信".into(),
                exe_path: r"C:\Apps\WeChat.exe".into(),
                launch_args: "--scene=taskbarpins".into(),
                working_dir: String::new(),
                app_user_model_id: String::new(),
            },
            TaskbarPin {
                key: "钉钉.lnk".into(),
                shortcut_path: r"C:\Pins\钉钉.lnk".into(),
                display_name: "钉钉".into(),
                exe_path: r"D:\Other\DingTalk.exe".into(),
                launch_args: String::new(),
                working_dir: String::new(),
                app_user_model_id: String::new(),
            },
            TaskbarPin {
                key: "Visual Studio Code.lnk".into(),
                shortcut_path: r"C:\Pins\Visual Studio Code.lnk".into(),
                display_name: "Visual Studio Code".into(),
                exe_path: r"D:\VsCode\Code.exe".into(),
                launch_args: String::new(),
                working_dir: String::new(),
                app_user_model_id: String::new(),
            },
        ];
        // 13 个固定项：验证读取 Windows 固定项时不按旧上限 12 截断。
        for index in 0..10 {
            pins.push(TaskbarPin {
                key: format!("Extra{index}.lnk"),
                shortcut_path: format!(r"C:\Pins\Extra{index}.lnk"),
                display_name: format!("Extra {index}"),
                exe_path: format!(r"C:\Apps\extra{index}.exe"),
                launch_args: String::new(),
                working_dir: String::new(),
                app_user_model_id: String::new(),
            });
        }

        let apps = shell_apps_from_targets_with_running_and_pins(
            rows,
            &RunningSnapshot::default(),
            Some(&pins),
        );
        assert_eq!(apps.pinned.len(), 13);
        // Dock 展示全部固定项（不再按旧上限 8 截断）。
        assert_eq!(apps.dock.len(), 13);
        assert_eq!(apps.dock[0].target_id, "winpin:微信.lnk");
        assert_eq!(apps.dock[12].target_id, "winpin:Extra9.lnk");
        assert!(apps.dock.iter().all(|app| app.is_pinned));
        // Old expectation collapsed args-WeChat and same-name different-path DingTalk.
        // Preserve real native launch identities instead; ordinary exact exe is tested separately.
        assert_eq!(apps.pinned[0].target_id, "winpin:微信.lnk");
        assert_eq!(apps.pinned[0].display_name, "微信");
        assert_eq!(apps.pinned[0].window_association, WindowAssociation::Delegated);
        assert_eq!(apps.pinned[1].target_id, "winpin:钉钉.lnk");
        // 未匹配应用库的快捷方式使用 winpin: 合成 id，并进入搜索范围。
        assert_eq!(apps.pinned[2].target_id, "winpin:Visual Studio Code.lnk");
        assert!(apps.pinned[2].search_keys.iter().any(|key| key == "vscode"));
        assert!(apps.pinned[2].search_keys.iter().any(|key| key == "visualstudiocode"));
        assert!(apps.pinned[2].search_keys.iter().any(|key| key == "vsc"));
        assert!(apps.all.iter().any(|a| a.target_id == "winpin:Visual Studio Code.lnk"));
        assert_eq!(apps.total_apps, 15);
    }

    fn fixture_pin(key: &str, exe: &str, args: &str, working_dir: &str) -> TaskbarPin {
        TaskbarPin { key: key.into(), shortcut_path: format!(r"C:\Pins\{key}"), display_name: "Editor".into(),
            exe_path: exe.into(), launch_args: args.into(), working_dir: working_dir.into(), app_user_model_id: String::new() }
    }

    #[test]
    fn plain_pin_reuses_unique_exact_exe_but_not_name_or_bound_window_shortcut() {
        let row = target("editor", "Editor", true, None, 1);
        let pin = fixture_pin("Editor.lnk", r"c:/apps/EDITOR.exe", "", "");
        let apps = shell_apps_from_targets_with_running_and_pins(vec![row.clone()], &RunningSnapshot::default(), Some(&[pin.clone()]));
        assert_eq!(apps.pinned[0].target_id, "editor");
        assert_eq!(apps.pinned[0].window_association, WindowAssociation::Exe);
        let json = serde_json::to_value(&apps.pinned[0]).unwrap();
        assert!(json.get("window_association").is_none()); // public DTO remains unchanged
        assert_eq!(json["target_id"], "editor");
        let mut bound = row.clone(); bound.shortcut_kind = "window".into();
        let apps = shell_apps_from_targets_with_running_and_pins(vec![bound], &RunningSnapshot::default(), Some(&[pin.clone()]));
        assert_eq!(apps.pinned[0].target_id, "winpin:Editor.lnk");
        assert_eq!(apps.all.iter().find(|app| app.target_id == "editor").unwrap().window_association, WindowAssociation::Delegated);
        let unrelated = fixture_pin("Other.lnk", r"D:\Other\editor.exe", "", "");
        assert!(find_target_for_pin(&unrelated, &[row.clone()]).is_none());
        let mut duplicate = row.clone(); duplicate.id = "editor-second".into();
        assert!(find_target_for_pin(&pin, &[row, duplicate]).is_none());
    }

    #[test]
    fn distinct_argument_and_workdir_pin_launch_identity_is_preserved_without_running_claim() {
        let generic = target("editor", "Editor", true, None, 1);
        let pins = [fixture_pin("ProfileA.lnk", r"C:\Apps\editor.exe", "--profile=A", ""),
            fixture_pin("ProfileB.lnk", r"C:\Apps\editor.exe", "--profile=B", ""),
            fixture_pin("Workspace.lnk", r"C:\Apps\editor.exe", "", r"D:\Project")];
        let snapshot = RunningSnapshot { stems: HashSet::from(["editor".to_string()]), foreground: Some("editor".into()) };
        let apps = shell_apps_from_targets_with_running_and_pins(vec![generic], &snapshot, Some(&pins));
        assert_eq!(apps.pinned.iter().map(|a|a.target_id.as_str()).collect::<Vec<_>>(),
            vec!["winpin:ProfileA.lnk", "winpin:ProfileB.lnk", "winpin:Workspace.lnk"]);
        assert!(apps.pinned.iter().all(|a| a.window_association == WindowAssociation::Delegated && !a.running && !a.is_foreground));
        assert_eq!(apps.pinned.iter().map(|a|a.exe_path.as_str()).collect::<Vec<_>>(),vec![r"C:\Apps\editor.exe";3]);
        let parent = fixture_pin("Normal.lnk", r"C:\Apps\editor.exe", "", r"C:\Apps");
        assert_eq!(pin_window_association(&parent), WindowAssociation::Exe);
        let mut row = target("editor", "Editor", true, None, 1);
        assert!(find_target_for_pin(&parent, &[row.clone()]).is_none()); // don't drop explicit start directory
        row.working_dir = r"c:/apps".into();
        assert_eq!(find_target_for_pin(&parent, &[row]).unwrap().id, "editor");
    }

    #[test]
    fn windows_builtin_pin_uses_chinese_name_and_aliases() {
        let rows = vec![target("wechat", "微信", false, None, 1)];
        let pins = vec![
            TaskbarPin {
                key: "File Explorer.lnk".into(),
                shortcut_path: r"C:\Pins\File Explorer.lnk".into(),
                display_name: "File Explorer".into(),
                exe_path: r"C:\Windows\explorer.exe".into(),
                launch_args: String::new(),
                working_dir: String::new(),
                app_user_model_id: String::new(),
            },
            TaskbarPin {
                key: "Task Manager.lnk".into(),
                shortcut_path: r"C:\Pins\Task Manager.lnk".into(),
                display_name: "Task Manager".into(),
                exe_path: r"C:\Windows\System32\Taskmgr.exe".into(),
                launch_args: String::new(),
                working_dir: String::new(),
                app_user_model_id: String::new(),
            },
        ];
        let apps = shell_apps_from_targets_with_running_and_pins(
            rows,
            &RunningSnapshot::default(),
            Some(&pins),
        );
        assert_eq!(apps.pinned[0].display_name, "文件资源管理器");
        assert_eq!(apps.pinned[1].display_name, "任务管理器");
        let explorer = &apps.pinned[0];
        for key in ["资源管理器", "explorer", "zyglq", "file explorer"] {
            assert!(
                explorer.search_keys.iter().any(|item| item == key),
                "missing explorer alias {key}: {:?}",
                explorer.search_keys
            );
        }
        let taskmgr = &apps.pinned[1];
        for key in ["taskmgr", "task manager", "任务管理器"] {
            assert!(
                taskmgr.search_keys.iter().any(|item| item == key),
                "missing taskmgr alias {key}: {:?}",
                taskmgr.search_keys
            );
        }
    }

    #[test]
    fn packaged_pins_keep_aumid_and_match_library_by_aumid() {
        let mut store_row = target("store", "Microsoft Store", false, None, 1);
        store_row.exe_path = String::new();
        store_row.app_user_model_id = "Microsoft.WindowsStore_8wekyb3d8bbwe!App".into();
        let rows = vec![store_row];
        let pins = vec![
            // 应用库已登记同 AUMID：复用库条目 target_id 并带上 aumid。
            TaskbarPin {
                key: "Microsoft.WindowsStore_8wekyb3d8bbwe!App".into(),
                shortcut_path: String::new(),
                display_name: "Microsoft Store".into(),
                exe_path: String::new(),
                launch_args: String::new(),
                working_dir: String::new(),
                app_user_model_id: "Microsoft.WindowsStore_8wekyb3d8bbwe!App".into(),
            },
            // 未入库的打包应用：保留 winpin:<AUMID> 合成项，并携带 aumid 供图标提取。
            TaskbarPin {
                key: "B9ECED6F.ArmouryCrate_qmba6cd70vzyy!App".into(),
                shortcut_path: String::new(),
                display_name: "ARMOURY CRATE".into(),
                exe_path: String::new(),
                launch_args: String::new(),
                working_dir: String::new(),
                app_user_model_id: "B9ECED6F.ArmouryCrate_qmba6cd70vzyy!App".into(),
            },
        ];
        let apps = shell_apps_from_targets_with_running_and_pins(
            rows,
            &RunningSnapshot::default(),
            Some(&pins),
        );
        assert_eq!(apps.pinned.len(), 2);
        assert_eq!(apps.pinned[0].target_id, "store");
        assert_eq!(apps.pinned[0].window_association, WindowAssociation::Delegated);
        assert_eq!(
            apps.pinned[0].app_user_model_id,
            "Microsoft.WindowsStore_8wekyb3d8bbwe!App"
        );
        assert_eq!(
            apps.pinned[1].target_id,
            "winpin:B9ECED6F.ArmouryCrate_qmba6cd70vzyy!App"
        );
        assert_eq!(
            apps.pinned[1].app_user_model_id,
            "B9ECED6F.ArmouryCrate_qmba6cd70vzyy!App"
        );
        assert!(apps.pinned[1].exe_path.is_empty());
        assert!(!apps.pinned[1].running);
        assert!(apps
            .all
            .iter()
            .any(|app| app.target_id == "winpin:B9ECED6F.ArmouryCrate_qmba6cd70vzyy!App"));
    }

    #[test]
    fn search_keys_are_deduped_lowercase_and_stable() {
        let keys = build_search_keys("Chrome", "C:\\Program Files\\chrome.exe", "浏览器");
        assert_eq!(keys[0], "chrome");
        assert_eq!(keys.iter().filter(|k| k.as_str() == "chrome").count(), 1);
        assert!(keys.iter().any(|k| k == "浏览器"));
    }

    #[test]
    fn apply_pinned_order_keeps_missing_items_and_ignores_unknown_ids() {
        let app = |id: &str| ShellApp {
            window_association: WindowAssociation::Exe,
            target_id: id.into(),
            display_name: id.into(),
            exe_path: format!("C:\\Apps\\{id}.exe"),
            app_user_model_id: String::new(),
            category: "Windows 固定".into(),
            favorite: true,
            search_keys: Vec::new(),
            last_used_at: None,
            use_count: 0,
            running: false,
            is_foreground: false,
            is_pinned: true,
            windows: Vec::new(),
        };
        let mut pinned = vec![app("a"), app("b"), app("c")];
        apply_pinned_order(
            &mut pinned,
            &["c".into(), "ghost".into(), "a".into(), "c".into()],
        );
        let ids: Vec<&str> = pinned.iter().map(|item| item.target_id.as_str()).collect();
        assert_eq!(ids, vec!["c", "a", "b"]);
        apply_pinned_order(&mut pinned, &[]);
        assert_eq!(
            pinned.iter().map(|item| item.target_id.as_str()).collect::<Vec<_>>(),
            vec!["c", "a", "b"]
        );
    }
}