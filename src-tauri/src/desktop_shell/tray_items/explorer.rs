//! Read-only Windows tray mirror. A hidden root is unavailable, not empty.

use super::{ExplorerSnapshot, TrayCoverage, TrayItem};

pub(super) const GROUP: &str = "explorer";
const PREFIX: &str = "explorer_tray:";

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum TrayScope { Visible, Overflow }

impl TrayScope {
    fn code(self) -> &'static str {
        match self { Self::Visible => "v", Self::Overflow => "o" }
    }
}

pub(super) fn is_id(id: &str) -> bool { id.starts_with(PREFIX) }

fn clean_label(raw: &str) -> String {
    let first = raw.split(['\r', '\n']).map(str::trim).find(|line| !line.is_empty()).unwrap_or("");
    let collapsed = first.split_whitespace().collect::<Vec<_>>().join(" ");
    let mut label: String = collapsed.chars().take(30).collect();
    if collapsed.chars().count() > 30 { label.push('…'); }
    if label.is_empty() { "托盘应用".into() } else { label }
}

fn make_item(scope: TrayScope, pid: i32, runtime: &[i32], label: &str) -> TrayItem {
    let runtime = runtime.iter().map(i32::to_string).collect::<Vec<_>>().join(",");
    let label_token = label.as_bytes().iter().map(|b| format!("{b:02x}")).collect::<Vec<_>>().join("");
    TrayItem {
        id: format!("{PREFIX}{}:{pid}:{runtime}:{label_token}", scope.code()),
        group: GROUP.into(),
        label: label.into(),
        icon: "tray".into(),
        confirm: false,
    }
}

fn parse_item_scope(id: &str) -> Option<TrayScope> {
    let (scope, rest) = id.strip_prefix(PREFIX)?.split_once(':')?;
    // Old ordinal IDs cannot identify a fresh UIA element.
    let (pid, rest) = rest.split_once(':')?;
    let (runtime, label) = rest.split_once(':')?;
    if pid.parse::<i32>().ok()? <= 0 || runtime.is_empty() || label.is_empty()
        || !runtime.split(',').all(|part| part.parse::<i32>().is_ok())
        || !label.bytes().all(|b| b.is_ascii_hexdigit()) { return None; }
    match scope { "v" => Some(TrayScope::Visible), "o" => Some(TrayScope::Overflow), _ => None }
}

pub(super) fn list_items() -> ExplorerSnapshot {
    #[cfg(windows)] { win::list_items() }
    #[cfg(not(windows))] { ExplorerSnapshot::default() }
}

pub(super) fn invoke(id: &str) -> Result<(), String> {
    #[cfg(windows)] { win::invoke(id) }
    #[cfg(not(windows))] { let _ = id; Err("Windows 托盘图标仅支持 Windows".into()) }
}

#[cfg(windows)]
mod win;

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn cleans_labels_and_builds_stable_ids() {
        assert_eq!(clean_label("流量监控器\n上传: 38.9 KB/s\nCPU: 100 %"), "流量监控器");
        assert_eq!(clean_label("  ego (lite)  "), "ego (lite)");
        assert_eq!(clean_label(" \n \t"), "托盘应用");
        assert_eq!(clean_label(&"长".repeat(40)).chars().count(), 31);
        let old = make_item(TrayScope::Overflow, 12, &[42, 6], "Clash");
        let same = make_item(TrayScope::Overflow, 12, &[42, 6], "Clash");
        assert_eq!(old.id, same.id);
        assert_eq!(old.label, "Clash");
        assert_eq!(old.group, GROUP);
        assert_eq!(old.icon, "tray");
        assert!(!old.confirm);
        assert!(is_id(&old.id));
        assert!(!is_id("explorer_tray_bad"));
        assert_eq!(parse_item_scope(&old.id), Some(TrayScope::Overflow));
        assert_eq!(parse_item_scope(&make_item(TrayScope::Visible, 12, &[42, 6], "Clash").id), Some(TrayScope::Visible));
        assert_ne!(old.id, make_item(TrayScope::Overflow, 12, &[42, 7], "Clash").id);
        assert_ne!(old.id, make_item(TrayScope::Overflow, 13, &[42, 6], "Clash").id);
        assert_ne!(old.id, make_item(TrayScope::Overflow, 12, &[42, 6], "Other").id);
        assert!(parse_item_scope("explorer_tray:o:1").is_none());
        assert!(parse_item_scope("explorer_tray:x:0").is_none());
        assert!(parse_item_scope("explorer_tray:o:abc").is_none());
        assert!(parse_item_scope("lock").is_none());
    }

    #[test]
    #[ignore = "真实桌面探针：仅被动读取 Windows 托盘 UI Automation，不改变窗口状态"]
    fn probe_real_windows_explorer_tray() {
        let snapshot = list_items();
        eprintln!("real explorer tray items: {} ({:?}/{:?})", snapshot.items.len(), snapshot.visible, snapshot.overflow);
        for item in &snapshot.items {
            eprintln!("  {} | {} | {}", item.id, item.label, item.group);
            assert!(item.id.starts_with(PREFIX));
            assert_eq!(item.group, GROUP);
            assert!(!item.label.is_empty());
            assert!(parse_item_scope(&item.id).is_some());
        }
    }
}
