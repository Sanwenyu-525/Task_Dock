//! 桌面壳层 v3：隐藏图标面板的真实系统项与 Task Dock 托盘项清单。
//!
//! 系统项与 Task Dock 自身托盘动作保持固定顺序；`list_with_explorer` 另外通过
//! `explorer` 子模块镜像 Windows 11 原生任务栏的托盘图标（含隐藏溢出区），
//! 危险动作带 `confirm` 标记。

mod explorer;

use serde::Serialize;

#[derive(Debug, Clone, Serialize, PartialEq)]
pub struct TrayItem {
    pub id: String,
    /// `system` | `taskdock`
    pub group: String,
    pub label: String,
    /// 前端 `ShellIconName` 图标键。
    pub icon: String,
    pub confirm: bool,
}

fn item(id: &str, group: &str, label: &str, icon: &str, confirm: bool) -> TrayItem {
    TrayItem {
        id: id.to_string(),
        group: group.to_string(),
        label: label.to_string(),
        icon: icon.to_string(),
        confirm,
    }
}

/// 当前可用的系统项 + Task Dock 托盘项（顺序固定，便于前端网格稳定）。
pub fn list() -> Vec<TrayItem> {
    vec![
        item("task_view", "system", "任务视图", "taskview", false),
        item("show_desktop", "system", "显示桌面", "windows", false),
        item("open_wifi_settings", "system", "网络设置", "wifi", false),
        item("open_bluetooth_settings", "system", "蓝牙设置", "bluetooth", false),
        item("open_sound_settings", "system", "声音设置", "volume", false),
        item("open_display_settings", "system", "显示设置", "sun", false),
        item("open_personalization_settings", "system", "个性化", "gear", false),
        item("lock", "system", "锁定", "lock", false),
        item("sleep", "system", "睡眠", "moon", true),
        item("taskdock_workspace", "taskdock", "Task Dock 工作台", "spark", false),
        item("taskdock_quit", "taskdock", "退出 Task Dock", "power", true),
    ]
}

#[derive(Debug, Clone, Copy, Serialize, PartialEq, Eq, Default)]
#[serde(rename_all = "snake_case")]
pub enum TrayCoverage {
    Read,
    Partial,
    #[default]
    Unavailable,
}

#[derive(Default)]
struct ExplorerSnapshot {
    items: Vec<TrayItem>,
    visible: TrayCoverage,
    overflow: TrayCoverage,
}

#[derive(Debug, Serialize)]
pub struct TrayItemsSnapshot {
    pub items: Vec<TrayItem>,
    pub visible: TrayCoverage,
    pub overflow: TrayCoverage,
}

fn combine_explorer(snapshot: ExplorerSnapshot) -> TrayItemsSnapshot {
    let mut items = list();
    items.extend(snapshot.items);
    TrayItemsSnapshot { items, visible: snapshot.visible, overflow: snapshot.overflow }
}

/// 固定项始终可见；Windows 镜像仅含被动读取成功的来源，覆盖范围单独返回。
pub fn list_with_explorer() -> TrayItemsSnapshot {
    combine_explorer(explorer::list_items())
}

pub fn is_explorer_tray_id(id: &str) -> bool {
    explorer::is_id(id)
}

/// 点击镜像的 Windows 托盘图标（重新读取并核对 UIA 身份后调用）。
pub fn invoke_explorer_tray(id: &str) -> Result<(), String> {
    explorer::invoke(id)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn unavailable_explorer_sources_keep_fixed_items_without_claiming_empty_mirror() {
        let snapshot = combine_explorer(ExplorerSnapshot::default());
        assert_eq!(snapshot.items, list());
        assert_eq!(snapshot.visible, TrayCoverage::Unavailable);
        assert_eq!(snapshot.overflow, TrayCoverage::Unavailable);
        let partial = combine_explorer(ExplorerSnapshot {
            items: vec![item("test", "explorer", "Observed", "tray", false)],
            visible: TrayCoverage::Read,
            overflow: TrayCoverage::Partial,
        });
        assert_eq!(partial.visible, TrayCoverage::Read);
        assert_eq!(partial.overflow, TrayCoverage::Partial);
        assert_eq!(partial.items.last().unwrap().label, "Observed");
    }

    #[test]
    fn tray_items_are_grouped_and_safe() {
        let items = list();
        assert!(items.iter().any(|i| i.group == "system" && i.id == "task_view"));
        assert!(items.iter().any(|i| i.group == "taskdock" && i.id == "taskdock_workspace"));
        assert!(items.iter().find(|i| i.id == "taskdock_quit").unwrap().confirm);
        assert!(!items.iter().any(|i| i.id.contains("third")));
    }
}