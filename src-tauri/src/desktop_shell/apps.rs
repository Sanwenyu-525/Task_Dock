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
use crate::navigation::target_resolver::{list_targets, NavTargetRow};

use super::pinyin_keys::{pinyin_full, pinyin_initials};
use super::running::{self, RunningSnapshot};
use super::taskbar_pins::{self, pin_target_id, TaskbarPin};

/// 回退到应用库收藏时，「已固定」网格上限（多余的在菜单内滚动）。
/// 读取 Windows 任务栏固定项时不截断，保持与 Windows 固定列表数量一致。
pub const PINNED_LIMIT: usize = 12;
/// 「最近使用」条数。
pub const RECENT_LIMIT: usize = 4;

/// Dock 悬停预览 / 右键跳转列表使用的运行中窗口摘要（仅运行时数据，不落库）。
#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
pub struct ShellWindowInfo {
    pub hwnd: isize,
    pub title: String,
    pub is_foreground: bool,
    pub is_minimized: bool,
}

#[derive(Debug, Clone, Serialize, PartialEq)]
pub struct ShellApp {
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
    ShellApp {
        target_id: row.id.clone(),
        display_name: row.display_name.clone(),
        exe_path: row.exe_path.clone(),
        app_user_model_id: row.app_user_model_id.clone(),
        category: row.category.clone(),
        favorite: row.favorite,
        search_keys: build_search_keys(&row.display_name, &row.exe_path, &row.category),
        last_used_at: row.last_used_at.clone(),
        use_count: row.use_count,
        running: running::is_app_running(snapshot, &row.exe_path),
        is_foreground: running::is_app_foreground(snapshot, &row.exe_path),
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

fn find_target_for_pin<'a>(pin: &TaskbarPin, apps: &'a [NavTargetRow]) -> Option<&'a NavTargetRow> {
    // UWP / MSIX 打包应用固定项：按 AppUserModelID 匹配应用库登记的同款应用。
    let pin_aumid = pin.app_user_model_id.trim().to_lowercase();
    if !pin_aumid.is_empty() {
        if let Some(row) = apps
            .iter()
            .find(|row| row.app_user_model_id.trim().to_lowercase() == pin_aumid)
        {
            return Some(row);
        }
    }
    let pin_exe = normalize_exe_path(&pin.exe_path);
    if !pin_exe.is_empty() {
        if let Some(row) = apps
            .iter()
            .find(|row| normalize_exe_path(&row.exe_path) == pin_exe)
        {
            return Some(row);
        }
    }
    let pin_name = pin.display_name.trim().to_lowercase();
    if pin_name.is_empty() {
        return None;
    }
    apps.iter()
        .find(|row| row.display_name.trim().to_lowercase() == pin_name)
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
    ShellApp {
        target_id: pin_target_id(&pin.key),
        display_name,
        exe_path: pin.exe_path.clone(),
        app_user_model_id: pin.app_user_model_id.clone(),
        search_keys,
        category,
        favorite: true,
        last_used_at: None,
        use_count: 0,
        running: !pin.exe_path.is_empty() && running::is_app_running(snapshot, &pin.exe_path),
        is_foreground: !pin.exe_path.is_empty()
            && running::is_app_foreground(snapshot, &pin.exe_path),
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

/// 纯函数：由应用目标列表 + 运行态快照 + Windows 任务栏固定项派生壳层清单。
/// `pins = None` 表示任务栏固定目录不可用，回退到应用库收藏；`Some(list)` 则严格按
/// Windows 固定项顺序输出（不截断数量）。
pub fn shell_apps_from_targets_with_running_and_pins(
    targets: Vec<NavTargetRow>,
    snapshot: &RunningSnapshot,
    pins: Option<&[TaskbarPin]>,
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
                    // 快捷方式解析出的真实 exe 可能比应用库登记的启动器/旧路径更准确
                    // （例如钉钉：库内是 launcher，固定快捷方式指向 main\current_new\DingTalk.exe）。
                    if !pin.exe_path.is_empty() {
                        app.exe_path = pin.exe_path.clone();
                        app.running = running::is_app_running(snapshot, &pin.exe_path);
                        app.is_foreground = running::is_app_foreground(snapshot, &pin.exe_path);
                    }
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

    DesktopShellApps {
        dock,
        pinned,
        recent,
        all,
        total_apps,
    }
}

/// 查询本机应用库与 Windows 任务栏固定项并派生壳层清单。
pub fn shell_apps(db: &Db) -> AppResult<DesktopShellApps> {
    let targets = list_targets(db, false)?;
    let snapshot = running::snapshot();
    let pins = taskbar_pins::list_taskbar_pins();
    Ok(shell_apps_from_targets_with_running_and_pins(
        targets,
        &snapshot,
        pins.as_deref(),
    ))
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
        assert_eq!(apps.dock[0].target_id, "wechat");
        assert_eq!(apps.dock[12].target_id, "winpin:Extra9.lnk");
        assert!(apps.dock.iter().all(|app| app.is_pinned));
        // exe 路径大小写不同也能匹配应用库目标；目标名回退到应用库显示名与 target_id。
        assert_eq!(apps.pinned[0].target_id, "wechat");
        assert_eq!(apps.pinned[0].display_name, "微信");
        assert_eq!(apps.pinned[1].target_id, "ding");
        // 未匹配应用库的快捷方式使用 winpin: 合成 id，并进入搜索范围。
        assert_eq!(apps.pinned[2].target_id, "winpin:Visual Studio Code.lnk");
        assert!(apps.pinned[2].search_keys.iter().any(|key| key == "vscode"));
        assert!(apps.pinned[2].search_keys.iter().any(|key| key == "visualstudiocode"));
        assert!(apps.pinned[2].search_keys.iter().any(|key| key == "vsc"));
        assert!(apps.all.iter().any(|a| a.target_id == "winpin:Visual Studio Code.lnk"));
        assert_eq!(apps.total_apps, 13);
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