//! 桌面层布局偏好：分区手动归类 override 与图标排序顺序的校验、编解码。
//!
//! 均存于既有 `application_settings`（不建表、不加迁移）；读取时容错忽略损坏值，
//! 写入时整表校验、任一项非法整体拒绝。排序只影响图标视图顺序，不移动磁盘文件。

use std::collections::{HashMap, HashSet};
use std::path::{Path, PathBuf};

use serde::{Deserialize, Serialize};

use crate::error::{AppError, AppResult};

/// 分区手动归类 override 设置键。
pub const ZONE_OVERRIDES_KEY: &str = "desktop_layer_zone_overrides";
/// 手动归类最多保存条目数。
pub const MAX_ZONE_OVERRIDES: usize = 500;
/// 图标排序顺序设置键。
pub const ITEM_ORDER_KEY: &str = "desktop_layer_item_order";
/// 图标排序最多保存条目数（与桌面枚举上限一致）。
pub const MAX_ITEM_ORDER: usize = 500;
/// 桌面图标视图偏好设置键。
pub const VIEW_PREFS_KEY: &str = "desktop_layer_view_prefs";

fn default_snap_to_grid() -> bool {
    true
}

fn default_true() -> bool {
    true
}

/// 桌面图标排列方式（仅自动排列开启时生效）。
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Default)]
#[serde(rename_all = "lowercase")]
pub enum DesktopSortBy {
    #[default]
    Name,
    Type,
    Date,
}

/// 桌面图标尺寸档位。
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Default)]
#[serde(rename_all = "lowercase")]
pub enum DesktopIconSize {
    Small,
    #[default]
    Medium,
    Large,
}

/// 桌面图标视图偏好：自动排列、网格对齐、排序方式、图标尺寸与显示开关，仅影响视图，不移动磁盘文件。
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
pub struct DesktopViewPrefs {
    #[serde(default)]
    pub auto_arrange: bool,
    #[serde(default = "default_snap_to_grid")]
    pub snap_to_grid: bool,
    #[serde(default)]
    pub sort_by: DesktopSortBy,
    /// 排序方向覆盖：None 沿用各界面的 Windows 默认（名称/类型升序、日期最新优先），
    /// Some(true) 降序、Some(false) 升序；显式记录用户切换后的方向。
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub sort_desc: Option<bool>,
    #[serde(default)]
    pub icon_size: DesktopIconSize,
    #[serde(default = "default_true")]
    pub show_icons: bool,
}

impl Default for DesktopViewPrefs {
    fn default() -> Self {
        Self {
            auto_arrange: false,
            snap_to_grid: true,
            sort_by: DesktopSortBy::Name,
            sort_desc: None,
            icon_size: DesktopIconSize::Medium,
            show_icons: true,
        }
    }
}

/// 解析排序方式字符串；非法或缺失回退默认（按名称）。
pub fn parse_sort_by(value: Option<&str>) -> DesktopSortBy {
    match value.map(|raw| raw.trim().to_ascii_lowercase()).as_deref() {
        Some("type") => DesktopSortBy::Type,
        Some("date") => DesktopSortBy::Date,
        _ => DesktopSortBy::Name,
    }
}

/// 解析图标尺寸字符串；非法或缺失回退默认（中）。
pub fn parse_icon_size(value: Option<&str>) -> DesktopIconSize {
    match value.map(|raw| raw.trim().to_ascii_lowercase()).as_deref() {
        Some("small") => DesktopIconSize::Small,
        Some("large") => DesktopIconSize::Large,
        _ => DesktopIconSize::Medium,
    }
}

/// 序列化排序方式为前端 / 存储使用的字符串。
pub fn sort_by_str(value: DesktopSortBy) -> &'static str {
    match value {
        DesktopSortBy::Name => "name",
        DesktopSortBy::Type => "type",
        DesktopSortBy::Date => "date",
    }
}

/// 序列化图标尺寸为前端 / 存储使用的字符串。
pub fn icon_size_str(value: DesktopIconSize) -> &'static str {
    match value {
        DesktopIconSize::Small => "small",
        DesktopIconSize::Medium => "medium",
        DesktopIconSize::Large => "large",
    }
}

const ZONES: &[&str] = &["dev", "docs", "apps", "inbox"];

#[path = "desktop_partitions.rs"]
mod partitions;
pub use partitions::{DesktopPartition, DesktopPartitionKind, DesktopPartitionMutation, MAX_CUSTOM_PARTITIONS};
pub(super) use partitions::{builtin_catalog, edit_partition, parse_zone_document};

/// 路径键规范化：反斜杠、去尾分隔符、ASCII 小写（与 Windows 文件系统口径一致）。
pub fn normalize_path_key(raw: &str) -> String {
    raw.trim()
        .replace('/', "\\")
        .trim_end_matches('\\')
        .to_ascii_lowercase()
}

pub(crate) fn path_under_root(normalized_path: &str, root: &Path) -> bool {
    let root_key = normalize_path_key(&root.to_string_lossy());
    if root_key.is_empty() {
        return false;
    }
    normalized_path == root_key || normalized_path.starts_with(&format!("{root_key}\\"))
}

fn validate_desktop_path(raw_path: &str, roots: &[PathBuf]) -> AppResult<String> {
    let validated = crate::file_workspace::validate_abs_path(raw_path)?;
    let key = normalize_path_key(&validated.to_string_lossy());
    if !roots.iter().any(|root| path_under_root(&key, root)) {
        return Err(AppError::Validation(format!(
            "路径不在桌面目录内：{raw_path}"
        )));
    }
    Ok(key)
}

/// 校验前端提交的完整 override map：分区枚举合法、路径位于桌面目录内、总数上限；
/// 任一项失败整体拒绝，不做部分写入。
pub fn validate_zone_overrides(
    input: &HashMap<String, String>,
    roots: &[PathBuf],
) -> AppResult<HashMap<String, String>> {
    // Legacy pure helper remains restricted to the four original categories.
    for zone in input.values() {
        if !ZONES.contains(&zone.as_str()) {
            return Err(AppError::Validation(format!("未知的桌面分区：{zone}")));
        }
    }
    validate_zone_override_paths(input, roots)
}

/// Path and size validation independent of the live catalog. The store checks
/// destination membership and revision atomically with the replacement.
pub(super) fn validate_zone_override_paths(
    input: &HashMap<String, String>,
    roots: &[PathBuf],
) -> AppResult<HashMap<String, String>> {
    if input.len() > MAX_ZONE_OVERRIDES {
        return Err(AppError::Validation(format!(
            "手动归类最多保存 {MAX_ZONE_OVERRIDES} 项"
        )));
    }
    let mut out = HashMap::with_capacity(input.len());
    for (raw_path, zone) in input {
        let key = validate_desktop_path(raw_path, roots)?;
        if out.insert(key, zone.clone()).is_some() {
            return Err(AppError::Validation("手动归类包含重复路径".into()));
        }
    }
    Ok(out)
}

/// 读取持久化的 override JSON：`{ version: 1, zones: { path: zone } }`；
/// 损坏、未知分区或非对象一律忽略（不阻塞桌面文件读取）。
pub fn decode_zone_overrides(value: Option<&serde_json::Value>) -> HashMap<String, String> {
    let Some(zones) = value
        .and_then(|value| value.get("zones"))
        .and_then(|zones| zones.as_object())
    else {
        return HashMap::new();
    };
    let mut out = HashMap::new();
    for (path, zone) in zones {
        let Some(zone) = zone.as_str() else {
            continue;
        };
        if !ZONES.contains(&zone) || path.trim().is_empty() {
            continue;
        }
        if out.len() >= MAX_ZONE_OVERRIDES {
            break;
        }
        out.insert(normalize_path_key(path), zone.to_string());
    }
    out
}

/// 持久化格式：保留版本号，便于后续兼容扩展。
pub fn encode_zone_overrides(overrides: &HashMap<String, String>) -> serde_json::Value {
    serde_json::json!({ "version": 1, "zones": overrides })
}

/// 校验前端提交的完整图标顺序：路径位于桌面目录内、不重复、总数上限；
/// 任一项失败整体拒绝。返回规范化小写路径键数组。
pub fn validate_item_order(input: &[String], roots: &[PathBuf]) -> AppResult<Vec<String>> {
    if input.len() > MAX_ITEM_ORDER {
        return Err(AppError::Validation(format!(
            "桌面图标顺序最多保存 {MAX_ITEM_ORDER} 项"
        )));
    }
    let mut out = Vec::with_capacity(input.len());
    let mut seen = HashSet::with_capacity(input.len());
    for raw_path in input {
        let key = validate_desktop_path(raw_path, roots)?;
        if !seen.insert(key.clone()) {
            return Err(AppError::Validation("桌面图标顺序包含重复路径".into()));
        }
        out.push(key);
    }
    Ok(out)
}

/// 读取持久化的图标顺序 JSON：`{ version: 1, order: [key, ...] }`；
/// 损坏、非数组或空路径一律忽略（不阻塞桌面文件读取）。
pub fn decode_item_order(value: Option<&serde_json::Value>) -> Vec<String> {
    let Some(items) = value
        .and_then(|value| value.get("order"))
        .and_then(|order| order.as_array())
    else {
        return Vec::new();
    };
    let mut out = Vec::new();
    let mut seen = HashSet::new();
    for raw in items {
        let Some(raw) = raw.as_str() else {
            continue;
        };
        let key = normalize_path_key(raw);
        if key.is_empty() || !seen.insert(key.clone()) {
            continue;
        }
        if out.len() >= MAX_ITEM_ORDER {
            break;
        }
        out.push(key);
    }
    out
}

/// 持久化格式：保留版本号，便于后续兼容扩展。
pub fn encode_item_order(order: &[String]) -> serde_json::Value {
    serde_json::json!({ "version": 1, "order": order })
}

/// 读取持久化的视图偏好 JSON：`{ version: 1, auto_arrange, snap_to_grid, sort_by, icon_size, show_icons }`；
/// 缺失或损坏字段回到默认值（旧版本仅两项时其余取默认），不阻塞桌面文件读取。
pub fn decode_view_prefs(value: Option<&serde_json::Value>) -> DesktopViewPrefs {
    let Some(object) = value.and_then(|value| value.as_object()) else {
        return DesktopViewPrefs::default();
    };
    let defaults = DesktopViewPrefs::default();
    DesktopViewPrefs {
        auto_arrange: object
            .get("auto_arrange")
            .and_then(|entry| entry.as_bool())
            .unwrap_or(defaults.auto_arrange),
        snap_to_grid: object
            .get("snap_to_grid")
            .and_then(|entry| entry.as_bool())
            .unwrap_or(defaults.snap_to_grid),
        sort_by: parse_sort_by(object.get("sort_by").and_then(|entry| entry.as_str())),
        sort_desc: object.get("sort_desc").and_then(|entry| entry.as_bool()),
        icon_size: parse_icon_size(object.get("icon_size").and_then(|entry| entry.as_str())),
        show_icons: object
            .get("show_icons")
            .and_then(|entry| entry.as_bool())
            .unwrap_or(defaults.show_icons),
    }
}

/// 持久化格式：保留版本号，便于后续兼容扩展。
pub fn encode_view_prefs(prefs: &DesktopViewPrefs) -> serde_json::Value {
    let mut value = serde_json::json!({
        "version": 1,
        "auto_arrange": prefs.auto_arrange,
        "snap_to_grid": prefs.snap_to_grid,
        "sort_by": sort_by_str(prefs.sort_by),
        "icon_size": icon_size_str(prefs.icon_size),
        "show_icons": prefs.show_icons
    });
    if let Some(sort_desc) = prefs.sort_desc {
        value["sort_desc"] = serde_json::json!(sort_desc);
    }
    value
}

#[cfg(test)]
mod tests {
    use super::*;

    struct TempDir(PathBuf);

    impl TempDir {
        fn new() -> Self {
            let path = std::env::temp_dir().join(format!(
                "taskdock-layer-layout-{}",
                uuid::Uuid::new_v4()
            ));
            std::fs::create_dir_all(&path).unwrap();
            Self(path)
        }
    }

    impl Drop for TempDir {
        fn drop(&mut self) {
            let _ = std::fs::remove_dir_all(&self.0);
        }
    }

    #[test]
    fn zone_overrides_validate_paths_zones_and_cap() {
        let dir = TempDir::new();
        let desktop = dir.0.join("Desktop");
        std::fs::create_dir_all(&desktop).unwrap();
        let file = desktop.join("readme.md");
        std::fs::write(&file, "hello").unwrap();
        let roots = vec![desktop.clone()];

        let mut ok = HashMap::new();
        ok.insert(file.to_string_lossy().to_string(), "dev".to_string());
        let normalized = validate_zone_overrides(&ok, &roots).expect("合法 override");
        let key = normalize_path_key(&file.to_string_lossy());
        assert_eq!(normalized.get(&key).map(String::as_str), Some("dev"));

        let mut bad_zone = HashMap::new();
        bad_zone.insert(file.to_string_lossy().to_string(), "unknown".to_string());
        assert!(validate_zone_overrides(&bad_zone, &roots).is_err());

        let outside = dir.0.join("elsewhere.txt");
        let mut outside_map = HashMap::new();
        outside_map.insert(outside.to_string_lossy().to_string(), "docs".to_string());
        assert!(validate_zone_overrides(&outside_map, &roots).is_err());

        let too_many: HashMap<String, String> = (0..=MAX_ZONE_OVERRIDES)
            .map(|index| (format!("{}\\f{index}.txt", desktop.display()), "docs".into()))
            .collect();
        assert!(validate_zone_overrides(&too_many, &roots).is_err());
    }

    #[test]
    fn decode_zone_overrides_ignores_corrupt_values() {
        let decoded = decode_zone_overrides(Some(&serde_json::json!({
            "version": 1,
            "zones": {
                "C:\\Users\\Demo\\Desktop\\readme.md": "docs",
                "C:\\Users\\Demo\\Desktop\\bad.md": "nope",
                "C:\\x": 12
            }
        })));
        assert_eq!(decoded.len(), 1);
        assert_eq!(
            decoded.get("c:\\users\\demo\\desktop\\readme.md").map(String::as_str),
            Some("docs")
        );
        assert!(decode_zone_overrides(Some(&serde_json::json!("bad"))).is_empty());
    }

    #[test]
    fn item_order_validates_paths_duplicates_and_cap() {
        let dir = TempDir::new();
        let desktop = dir.0.join("Desktop");
        std::fs::create_dir_all(&desktop).unwrap();
        let a = desktop.join("a.md");
        let b = desktop.join("b.md");
        let roots = vec![desktop.clone()];

        let validated = validate_item_order(
            &[a.to_string_lossy().to_string(), b.to_string_lossy().to_string()],
            &roots,
        )
        .expect("合法顺序");
        assert_eq!(validated.len(), 2);
        assert!(validated[0].ends_with("a.md"));

        assert!(validate_item_order(
            &[a.to_string_lossy().to_string(), a.to_string_lossy().to_string()],
            &roots
        )
        .is_err());
        let outside = dir.0.join("elsewhere.txt");
        assert!(validate_item_order(&[outside.to_string_lossy().to_string()], &roots).is_err());
        let too_many: Vec<String> = (0..=MAX_ITEM_ORDER)
            .map(|index| format!("{}\\f{index}.txt", desktop.display()))
            .collect();
        assert!(validate_item_order(&too_many, &roots).is_err());
    }

    #[test]
    fn decode_item_order_ignores_corrupt_and_duplicate_entries() {
        let decoded = decode_item_order(Some(&serde_json::json!({
            "version": 1,
            "order": [
                "C:\\Users\\Demo\\Desktop\\b.md",
                "C:\\Users\\Demo\\Desktop\\b.md",
                12,
                "  ",
                "C:\\Users\\Demo\\Desktop\\A.md"
            ]
        })));
        assert_eq!(
            decoded,
            vec![
                "c:\\users\\demo\\desktop\\b.md".to_string(),
                "c:\\users\\demo\\desktop\\a.md".to_string()
            ]
        );
        assert!(decode_item_order(Some(&serde_json::json!({ "order": "bad" }))).is_empty());
        assert!(decode_item_order(None).is_empty());
    }

    #[test]
    fn item_order_round_trips_with_version() {
        let order = vec!["c:\\users\\demo\\desktop\\a.md".to_string()];
        let encoded = encode_item_order(&order);
        assert_eq!(encoded["version"], 1);
        assert_eq!(decode_item_order(Some(&encoded)), order);
    }

    #[test]
    fn view_prefs_decode_defaults_on_corrupt_and_round_trip() {
        assert_eq!(
            decode_view_prefs(None),
            DesktopViewPrefs {
                auto_arrange: false,
                snap_to_grid: true,
                sort_by: DesktopSortBy::Name,
                sort_desc: None,
                icon_size: DesktopIconSize::Medium,
                show_icons: true,
            }
        );
        let partial = serde_json::json!({ "auto_arrange": true });
        assert_eq!(
            decode_view_prefs(Some(&partial)),
            DesktopViewPrefs {
                auto_arrange: true,
                snap_to_grid: true,
                sort_by: DesktopSortBy::Name,
                sort_desc: None,
                icon_size: DesktopIconSize::Medium,
                show_icons: true,
            }
        );
        let corrupt = serde_json::json!({ "auto_arrange": "yes", "snap_to_grid": 0 });
        assert_eq!(decode_view_prefs(Some(&corrupt)), DesktopViewPrefs::default());
        assert_eq!(
            decode_view_prefs(Some(&serde_json::json!("bad"))),
            DesktopViewPrefs::default()
        );
        let prefs = DesktopViewPrefs {
            auto_arrange: true,
            snap_to_grid: false,
            sort_by: DesktopSortBy::Date,
            sort_desc: Some(true),
            icon_size: DesktopIconSize::Large,
            show_icons: false,
        };
        let encoded = encode_view_prefs(&prefs);
        assert_eq!(encoded["version"], 1);
        assert_eq!(encoded["sort_by"], "date");
        assert_eq!(encoded["sort_desc"], true);
        assert_eq!(encoded["icon_size"], "large");
        assert_eq!(encoded["show_icons"], false);
        assert_eq!(decode_view_prefs(Some(&encoded)), prefs);

        // 非法枚举值 / 非布尔开关逐项回默认，不影响其余合法字段。
        let mixed = serde_json::json!({
            "auto_arrange": true,
            "sort_by": "size",
            "icon_size": 3,
            "show_icons": "no"
        });
        assert_eq!(
            decode_view_prefs(Some(&mixed)),
            DesktopViewPrefs {
                auto_arrange: true,
                snap_to_grid: true,
                sort_by: DesktopSortBy::Name,
                sort_desc: None,
                icon_size: DesktopIconSize::Medium,
                show_icons: true,
            }
        );
        assert_eq!(parse_sort_by(Some("TYPE")), DesktopSortBy::Type);
        assert_eq!(parse_icon_size(Some(" small ")), DesktopIconSize::Small);
        assert_eq!(sort_by_str(DesktopSortBy::Type), "type");
        assert_eq!(icon_size_str(DesktopIconSize::Small), "small");
    }
}