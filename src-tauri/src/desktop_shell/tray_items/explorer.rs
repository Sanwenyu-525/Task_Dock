//! Windows 11 原生任务栏托盘图标镜像（UI Automation）。
//!
//! 通过 `Shell_TrayWnd` 的 UI Automation 树读取常显的第三方托盘按钮，
//! 并临时打开隐藏图标溢出区读取其余按钮；点击时按相同枚举顺序调用对应
//! 按钮的 `Invoke` 模式，不注入 Explorer、不伪造动作。
//!
//! 桌面壳层接管时原生任务栏会被隐藏（隐藏窗口的 UIA 子树为空）。这里会
//! 临时把 `Shell_TrayWnd` 设为空窗口区域后以不激活方式显示，读取期间不会
//! 绘制任务栏，完成后按原状态隐藏并清空区域；原生任务栏本来就可见时不动它。

use super::TrayItem;

pub(super) const GROUP: &str = "explorer";
const PREFIX: &str = "explorer_tray:";

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum TrayScope {
    Visible,
    Overflow,
}

impl TrayScope {
    fn code(self) -> &'static str {
        match self {
            Self::Visible => "v",
            Self::Overflow => "o",
        }
    }

    fn from_code(code: &str) -> Option<Self> {
        match code {
            "v" => Some(Self::Visible),
            "o" => Some(Self::Overflow),
            _ => None,
        }
    }
}

pub(super) fn is_id(id: &str) -> bool {
    id.starts_with(PREFIX)
}

/// UIA 名称常带换行（例如流量监控器的实时速率、安全中心状态），只保留首行并收敛空白。
fn clean_label(raw: &str) -> String {
    let first = raw
        .split(['\r', '\n'])
        .map(str::trim)
        .find(|line| !line.is_empty())
        .unwrap_or("");
    let collapsed = first.split_whitespace().collect::<Vec<_>>().join(" ");
    let mut label: String = collapsed.chars().take(30).collect();
    if collapsed.chars().count() > 30 {
        label.push('…');
    }
    if label.is_empty() {
        "托盘应用".into()
    } else {
        label
    }
}

fn make_items(scope: TrayScope, raw_labels: &[String]) -> Vec<TrayItem> {
    raw_labels
        .iter()
        .enumerate()
        .map(|(index, raw)| TrayItem {
            id: format!("{PREFIX}{}:{index}", scope.code()),
            group: GROUP.into(),
            label: clean_label(raw),
            icon: "tray".into(),
            confirm: false,
        })
        .collect()
}

fn parse_item_id(id: &str) -> Option<(TrayScope, usize)> {
    let rest = id.strip_prefix(PREFIX)?;
    let (scope_code, index) = rest.split_once(':')?;
    let scope = TrayScope::from_code(scope_code)?;
    let index = index.parse::<usize>().ok()?;
    Some((scope, index))
}

/// 读取 Windows 原生任务栏当前托盘图标（常显 + 隐藏溢出区）；失败返回空列表。
pub(super) fn list_items() -> Vec<TrayItem> {
    #[cfg(windows)]
    {
        win::list_items()
    }
    #[cfg(not(windows))]
    {
        Vec::new()
    }
}

/// 点击指定托盘图标（重新枚举后按 scope + index 调用 UIA Invoke）。
pub(super) fn invoke(id: &str) -> Result<(), String> {
    #[cfg(windows)]
    {
        win::invoke(id)
    }
    #[cfg(not(windows))]
    {
        let _ = id;
        Err("Windows 托盘图标仅支持 Windows".into())
    }
}

#[cfg(windows)]
mod win;

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn cleans_labels_and_builds_stable_ids() {
        assert_eq!(
            clean_label("流量监控器\n上传: 38.9 KB/s\n下载: 27.8 KB/s\nCPU: 100 %"),
            "流量监控器"
        );
        assert_eq!(clean_label("  ego (lite)  "), "ego (lite)");
        assert_eq!(clean_label(" \n \t"), "托盘应用");
        assert_eq!(clean_label(&"长".repeat(40)).chars().count(), 31);

        let items = make_items(
            TrayScope::Overflow,
            &[
                "流量监控器\n上传: 1 KB/s".into(),
                "Clash Verge 2.5.10\n系统代理: on".into(),
            ],
        );
        assert_eq!(items[0].id, "explorer_tray:o:0");
        assert_eq!(items[0].label, "流量监控器");
        assert_eq!(items[1].id, "explorer_tray:o:1");
        assert_eq!(items[1].label, "Clash Verge 2.5.10");
        assert!(items
            .iter()
            .all(|item| item.group == GROUP && item.icon == "tray" && !item.confirm));
        assert!(is_id("explorer_tray:o:1"));
        assert!(!is_id("explorer_tray_bad"));
        assert_eq!(
            parse_item_id("explorer_tray:o:1"),
            Some((TrayScope::Overflow, 1))
        );
        assert_eq!(
            parse_item_id("explorer_tray:v:0"),
            Some((TrayScope::Visible, 0))
        );
        assert!(parse_item_id("explorer_tray:x:0").is_none());
        assert!(parse_item_id("explorer_tray:o:abc").is_none());
        assert!(parse_item_id("lock").is_none());
    }

    #[test]
    #[ignore = "真实桌面探针：会短暂读取 Windows 托盘 UI Automation 树"]
    fn probe_real_windows_explorer_tray() {
        let items = list_items();
        eprintln!("real explorer tray items: {}", items.len());
        for item in &items {
            eprintln!("  {} | {} | {}", item.id, item.label, item.group);
            assert!(item.id.starts_with(PREFIX));
            assert_eq!(item.group, GROUP);
            assert!(!item.label.is_empty());
        }
    }
}