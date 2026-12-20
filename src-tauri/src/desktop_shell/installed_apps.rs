//! 开始菜单全量应用索引：复用 `navigation::app_discovery`（开始菜单快捷方式 / 注册表 /
//! UWP / 常用路径，带进程内 5 分钟缓存与图标身份登记），为「全部应用」与全量搜索提供
//! 条目；启动时按索引复核应用身份，不执行前端传入的任意路径。

use std::collections::HashSet;
use std::path::Path;

use serde::Serialize;

use crate::navigation::app_discovery::{scan_installed_apps, DiscoveredApp};
use crate::navigation::{
    split_launch_args, validate_aumid, validate_exe_path, validate_launch_args,
};

use super::apps::build_search_keys;
use super::running::{self, RunningSnapshot};

/// 已安装应用条目 target_id 前缀（区别于应用库目标与 `winpin:` 固定项）。
pub const INSTALLED_TARGET_PREFIX: &str = "installed:";

#[derive(Debug, Clone, Serialize, PartialEq)]
pub struct InstalledShellApp {
    pub target_id: String,
    pub app_key: String,
    pub display_name: String,
    pub exe_path: String,
    pub category: String,
    pub source: String,
    pub favorite: bool,
    pub search_keys: Vec<String>,
    pub last_used_at: Option<String>,
    pub use_count: i64,
    pub running: bool,
    pub is_foreground: bool,
}

/// 由扫描索引的 app_key 生成壳层 target_id。
pub fn target_id_for(app_key: &str) -> String {
    format!("{INSTALLED_TARGET_PREFIX}{}", app_key.trim())
}

/// 从壳层 target_id 提取已安装应用 app_key；非该前缀返回 None。
pub fn app_key_from_target_id(target_id: &str) -> Option<&str> {
    target_id
        .strip_prefix(INSTALLED_TARGET_PREFIX)
        .map(str::trim)
        .filter(|key| !key.is_empty())
}

fn map_discovered_app(app: DiscoveredApp, snapshot: &RunningSnapshot) -> InstalledShellApp {
    let app_key = app.app_key.trim().to_string();
    let display_name = app.display_name.trim().to_string();
    let exe_path = app.exe_path.trim().to_string();
    let category = app.category.trim().to_string();
    let running = !exe_path.is_empty() && running::is_app_running(snapshot, &exe_path);
    let is_foreground = !exe_path.is_empty() && running::is_app_foreground(snapshot, &exe_path);
    InstalledShellApp {
        target_id: target_id_for(&app_key),
        app_key,
        search_keys: build_search_keys(&display_name, &exe_path, &category),
        display_name,
        exe_path,
        category,
        source: app.source,
        favorite: false,
        last_used_at: None,
        use_count: 0,
        running,
        is_foreground,
    }
}

/// 纯函数：过滤默认展示项并映射为开始菜单条目（按显示名排序、app_key 去重）。
/// 卸载/安装例程等 `advanced` 项不进开始菜单，与扫描发现页默认口径一致。
pub fn installed_shell_apps_from(
    apps: impl IntoIterator<Item = DiscoveredApp>,
    snapshot: &RunningSnapshot,
) -> Vec<InstalledShellApp> {
    let mut seen: HashSet<String> = HashSet::new();
    let mut out: Vec<InstalledShellApp> = Vec::new();
    for app in apps {
        if app.tier == "advanced" {
            continue;
        }
        let app_key = app.app_key.trim();
        if app_key.is_empty()
            || app.display_name.trim().is_empty()
            || (app.exe_path.trim().is_empty() && app.app_user_model_id.trim().is_empty())
        {
            continue;
        }
        if !seen.insert(app_key.to_lowercase()) {
            continue;
        }
        out.push(map_discovered_app(app, snapshot));
    }
    out.sort_by(|a, b| {
        a.display_name
            .to_lowercase()
            .cmp(&b.display_name.to_lowercase())
            .then_with(|| a.app_key.cmp(&b.app_key))
    });
    out
}

/// 读取开始菜单全量应用（复用 `app_discovery` 的扫描缓存，不重复扫描）。
pub fn installed_shell_apps() -> Vec<InstalledShellApp> {
    let scan = scan_installed_apps(false);
    let snapshot = running::snapshot();
    installed_shell_apps_from(scan.apps, &snapshot)
}

/// 按 app_key 启动扫描索引中的应用：先复核当前索引，再走 exe 或 explorer shell:AppsFolder。
pub fn launch_app(app_key: &str) -> Result<(), String> {
    let key = app_key.trim();
    if key.is_empty() {
        return Err("应用身份为空".into());
    }
    let scan = scan_installed_apps(false);
    let app = scan
        .apps
        .into_iter()
        .find(|item| item.app_key.trim() == key)
        .ok_or_else(|| "未在当前应用索引中找到该应用，请重新打开开始菜单".to_string())?;

    if !app.app_user_model_id.trim().is_empty() {
        validate_aumid(&app.app_user_model_id).map_err(|error| error.to_string())?;
        // 与工作台应用启动一致：explorer.exe shell:AppsFolder\<AUMID>。
        let arg = format!("shell:AppsFolder\\{}", app.app_user_model_id.trim());
        return std::process::Command::new("explorer.exe")
            .arg(arg)
            .spawn()
            .map(|_| ())
            .map_err(|error| format!("启动应用失败：{error}"));
    }

    let exe = validate_exe_path(&app.exe_path).map_err(|error| error.to_string())?;
    validate_launch_args(&app.launch_args).map_err(|error| error.to_string())?;
    let mut command = std::process::Command::new(exe);
    command.args(split_launch_args(&app.launch_args));
    if !app.working_dir.trim().is_empty() && Path::new(&app.working_dir).is_dir() {
        command.current_dir(&app.working_dir);
    }
    command
        .spawn()
        .map(|_| ())
        .map_err(|error| format!("启动应用失败：{error}"))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn discovered(app_key: &str, name: &str, exe: &str, aumid: &str, tier: &str) -> DiscoveredApp {
        DiscoveredApp {
            app_key: app_key.to_string(),
            display_name: name.to_string(),
            category: "dev".to_string(),
            exe_path: exe.to_string(),
            launch_args: String::new(),
            working_dir: String::new(),
            app_user_model_id: aumid.to_string(),
            window_title_hint: String::new(),
            source: "startmenu".to_string(),
            tier: tier.to_string(),
        }
    }

    #[test]
    fn maps_normal_apps_and_marks_running_and_search_keys() {
        let mut snapshot = RunningSnapshot::default();
        snapshot.stems.insert("code".to_string());
        snapshot.foreground = Some("code".to_string());
        let apps = installed_shell_apps_from(
            vec![
                discovered(
                    "c:\\apps\\code.exe",
                    "Visual Studio Code",
                    "C:\\Apps\\Code.exe",
                    "",
                    "normal",
                ),
                discovered(
                    "c:\\apps\\uninstall.exe",
                    "卸载 Foo",
                    "C:\\Apps\\uninstall.exe",
                    "",
                    "advanced",
                ),
                discovered("", "无身份", "C:\\Apps\\none.exe", "", "normal"),
                discovered("c:\\apps\\no-target.exe", "无目标", "", "", "normal"),
                discovered(
                    "c:\\apps\\code.exe",
                    "Visual Studio Code",
                    "C:\\Apps\\Code.exe",
                    "",
                    "normal",
                ),
                discovered(
                    "calc",
                    "计算器",
                    "",
                    "Microsoft.WindowsCalculator_8wekyb3d8bbwe!App",
                    "normal",
                ),
            ],
            &snapshot,
        );
        assert_eq!(apps.len(), 2);
        let code = apps
            .iter()
            .find(|a| a.app_key == "c:\\apps\\code.exe")
            .unwrap();
        assert_eq!(code.target_id, "installed:c:\\apps\\code.exe");
        assert!(code.running);
        assert!(code.is_foreground);
        assert!(!code.favorite);
        assert_eq!(code.category, "dev");
        assert_eq!(code.source, "startmenu");
        assert!(
            code.search_keys.contains(&"vscode".to_string())
                || code.search_keys.contains(&"visual studio code".to_string())
        );
        assert!(code.search_keys.contains(&"code".to_string()));
        let calc = apps.iter().find(|a| a.app_key == "calc").unwrap();
        assert_eq!(calc.display_name, "计算器");
        assert!(calc.search_keys.contains(&"jsq".to_string()));
        assert!(!calc.running);
    }

    #[test]
    fn sorts_alphabetically_and_parses_target_id_prefix() {
        let apps = installed_shell_apps_from(
            vec![
                discovered("zeta", "Zeta", "C:\\Apps\\Zeta.exe", "", "normal"),
                discovered("alpha", "alpha", "C:\\Apps\\Alpha.exe", "", "normal"),
            ],
            &RunningSnapshot::default(),
        );
        assert_eq!(
            apps.iter()
                .map(|a| a.display_name.as_str())
                .collect::<Vec<_>>(),
            vec!["alpha", "Zeta"]
        );
        assert_eq!(target_id_for("alpha"), "installed:alpha");
        assert_eq!(app_key_from_target_id("installed:alpha"), Some("alpha"));
        assert_eq!(app_key_from_target_id("installed:  "), None);
        assert_eq!(app_key_from_target_id("winpin:code.lnk"), None);
        assert_eq!(app_key_from_target_id("wechat"), None);
    }
}
