//! 浏览器标签页会话：序列化、过滤与上限（纯函数，可单测）。
//!
//! 存放在 `application_settings.browser_session`（JSON），不建新表。
//! 只保留 http/https 网址，最多 [`MAX_SESSION_TABS`] 条，跳过空白页与重复 URL。

use serde::{Deserialize, Serialize};

use super::url::is_allowed_navigation;

pub const SESSION_SETTING_KEY: &str = "browser_session";
pub const SESSION_VERSION: u32 = 3;
pub const MAX_SESSION_TABS: usize = 20;
pub const MAX_TITLE_CHARS: usize = 200;
pub const MIN_ZOOM: f64 = 0.5;
pub const MAX_ZOOM: f64 = 2.0;
/// 标签组上限（与前端 `tabGroups.ts::MAX_TAB_GROUPS` 对齐）。
pub const MAX_SESSION_GROUPS: usize = 12;
/// 组名长度上限（与前端 `tabGroups.ts::MAX_TAB_GROUP_NAME_CHARS` 对齐）。
pub const MAX_GROUP_NAME_CHARS: usize = 24;
/// 组 id 仅接受短 ASCII 标识（前端生成的 `g<base36><seq>` 满足）。
pub const MAX_GROUP_ID_CHARS: usize = 40;
pub const DEFAULT_GROUP_NAME: &str = "标签组";
pub const TAB_GROUP_COLORS: [&str; 9] = [
    "grey", "blue", "red", "yellow", "green", "pink", "purple", "cyan", "orange",
];

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct SessionTab {
    pub url: String,
    #[serde(default)]
    pub title: String,
    /// 页面缩放因子（1 = 100%，范围 0.5–2.0）；缺省按 1.0 处理。
    #[serde(default = "default_zoom")]
    pub zoom: f64,
    /// 所属标签组 id（v24）；未分组、缺省或指向无效组时为 None。
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub group_id: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct SessionTabGroup {
    pub id: String,
    #[serde(default)]
    pub name: String,
    /// 九个语义色名之一；非法/缺省回退 "grey"。
    #[serde(default)]
    pub color: String,
    #[serde(default)]
    pub collapsed: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct BrowserSession {
    #[serde(default = "default_version")]
    pub version: u32,
    #[serde(default)]
    pub tabs: Vec<SessionTab>,
    #[serde(default)]
    pub groups: Vec<SessionTabGroup>,
    #[serde(default)]
    pub active_index: usize,
    #[serde(default)]
    pub updated_at: String,
}

fn default_version() -> u32 {
    SESSION_VERSION
}

fn default_zoom() -> f64 {
    1.0
}

/// 缩放因子归一化：非有限值回退 1.0，限幅到 0.5–2.0 并保留两位小数。
fn clamp_zoom(raw: f64) -> f64 {
    if !raw.is_finite() {
        return 1.0;
    }
    (raw.clamp(MIN_ZOOM, MAX_ZOOM) * 100.0).round() / 100.0
}

impl Default for BrowserSession {
    fn default() -> Self {
        Self {
            version: SESSION_VERSION,
            tabs: Vec::new(),
            groups: Vec::new(),
            active_index: 0,
            updated_at: String::new(),
        }
    }
}

impl BrowserSession {
    pub fn empty() -> Self {
        Self::default()
    }
}

fn truncate_title(raw: &str) -> String {
    let trimmed = raw.trim();
    if trimmed.chars().count() <= MAX_TITLE_CHARS {
        return trimmed.to_string();
    }
    trimmed.chars().take(MAX_TITLE_CHARS).collect()
}

/// 标签组 id 只接受短 ASCII 标识（字母/数字/连字符/下划线）。
fn is_valid_group_id(raw: &str) -> bool {
    let trimmed = raw.trim();
    !trimmed.is_empty()
        && trimmed.chars().count() <= MAX_GROUP_ID_CHARS
        && trimmed
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '_')
}

/// 组名归一化：折叠空白、去首尾、按字符截断到 24 字；空名回退默认名。
fn normalize_group_name(raw: &str) -> String {
    let collapsed = raw.split_whitespace().collect::<Vec<_>>().join(" ");
    if collapsed.is_empty() {
        return DEFAULT_GROUP_NAME.to_string();
    }
    let chars: Vec<char> = collapsed.chars().collect();
    if chars.len() <= MAX_GROUP_NAME_CHARS {
        collapsed
    } else {
        chars[..MAX_GROUP_NAME_CHARS]
            .iter()
            .collect::<String>()
            .trim()
            .to_string()
    }
}

/// 组颜色归一化：仅接受九个语义色名，大小写不敏感；非法/空回退 "grey"。
fn normalize_group_color(raw: &str) -> String {
    let lower = raw.trim().to_ascii_lowercase();
    if TAB_GROUP_COLORS.contains(&lower.as_str()) {
        lower
    } else {
        "grey".to_string()
    }
}

/// 归一化会话：过滤非 http/https、空白 URL、重复 URL，限制条数与标题长度，
/// 归一化标签组（去重/限量/名称与颜色钳制、清理悬空引用、丢弃空组），
/// 并校正 `active_index`。绝不报错（损坏输入得到空/缩短的合法会话）。
pub fn normalize_session(raw: BrowserSession) -> BrowserSession {
    let mut tabs: Vec<SessionTab> = Vec::new();
    let mut seen: std::collections::HashSet<String> = std::collections::HashSet::new();
    for tab in raw.tabs {
        if tabs.len() >= MAX_SESSION_TABS {
            break;
        }
        let url = tab.url.trim();
        if url.is_empty() || !is_allowed_navigation(url) || url.eq_ignore_ascii_case("about:blank") {
            continue;
        }
        let canonical = tauri::Url::parse(url)
            .map(|u| u.to_string())
            .unwrap_or_else(|_| url.to_string());
        if !seen.insert(canonical.clone()) {
            continue;
        }
        let group_id = tab
            .group_id
            .as_deref()
            .map(str::trim)
            .filter(|id| is_valid_group_id(id))
            .map(str::to_string);
        tabs.push(SessionTab {
            url: canonical,
            title: truncate_title(&tab.title),
            zoom: clamp_zoom(tab.zoom),
            group_id,
        });
    }

    let mut groups: Vec<SessionTabGroup> = Vec::new();
    let mut group_ids: std::collections::HashSet<String> = std::collections::HashSet::new();
    for group in raw.groups {
        if groups.len() >= MAX_SESSION_GROUPS {
            break;
        }
        let id = group.id.trim().to_string();
        if !is_valid_group_id(&id) || !group_ids.insert(id.clone()) {
            continue;
        }
        groups.push(SessionTabGroup {
            id,
            name: normalize_group_name(&group.name),
            color: normalize_group_color(&group.color),
            collapsed: group.collapsed,
        });
    }
    // 只保留仍被至少一个有效标签引用的组；悬空的 groupId 清空。
    let referenced: std::collections::HashSet<String> = tabs
        .iter()
        .filter_map(|tab| tab.group_id.clone())
        .collect();
    let valid_group_ids: std::collections::HashSet<String> = groups
        .iter()
        .filter(|group| referenced.contains(group.id.as_str()))
        .map(|group| group.id.clone())
        .collect();
    for tab in &mut tabs {
        if let Some(group_id) = tab.group_id.as_deref() {
            if !valid_group_ids.contains(group_id) {
                tab.group_id = None;
            }
        }
    }
    groups.retain(|group| valid_group_ids.contains(&group.id));

    let active_index = if tabs.is_empty() {
        0
    } else {
        raw.active_index.min(tabs.len() - 1)
    };
    BrowserSession {
        version: SESSION_VERSION,
        tabs,
        groups,
        active_index,
        updated_at: raw.updated_at,
    }
}

/// 从设置值反序列化会话；损坏/缺失回退空会话。
pub fn session_from_value(value: Option<serde_json::Value>) -> BrowserSession {
    let Some(value) = value else {
        return BrowserSession::empty();
    };
    match serde_json::from_value::<BrowserSession>(value) {
        Ok(session) => normalize_session(session),
        Err(_) => BrowserSession::empty(),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn tab(url: &str, title: &str) -> SessionTab {
        SessionTab {
            url: url.to_string(),
            title: title.to_string(),
            zoom: 1.0,
            group_id: None,
        }
    }

    fn grouped_tab(url: &str, group_id: &str) -> SessionTab {
        SessionTab {
            url: url.to_string(),
            title: "T".to_string(),
            zoom: 1.0,
            group_id: Some(group_id.to_string()),
        }
    }

    fn group(id: &str, name: &str, color: &str, collapsed: bool) -> SessionTabGroup {
        SessionTabGroup {
            id: id.to_string(),
            name: name.to_string(),
            color: color.to_string(),
            collapsed,
        }
    }

    #[test]
    fn filters_non_http_blank_and_duplicates() {
        let session = normalize_session(BrowserSession {
            version: 99,
            tabs: vec![
                tab("https://example.com/", "Example"),
                tab("https://example.com", "Duplicate"),
                tab("", "Blank"),
                tab("about:blank", "About"),
                tab("file:///C:/secret.txt", "Local"),
                tab("javascript:alert(1)", "XSS"),
                tab("https://second.example.com/a", "Second"),
            ],
            groups: vec![],
            active_index: 10,
            updated_at: "t".into(),
        });
        assert_eq!(session.version, SESSION_VERSION);
        let urls: Vec<&str> = session.tabs.iter().map(|t| t.url.as_str()).collect();
        assert_eq!(
            urls,
            vec!["https://example.com/", "https://second.example.com/a"]
        );
        assert_eq!(session.active_index, 1);
    }

    #[test]
    fn caps_tab_count_at_limit() {
        let tabs = (0..40)
            .map(|i| tab(&format!("https://example.com/{i}"), "T"))
            .collect();
        let session = normalize_session(BrowserSession {
            version: 1,
            tabs,
            groups: vec![],
            active_index: 39,
            updated_at: String::new(),
        });
        assert_eq!(session.tabs.len(), MAX_SESSION_TABS);
        assert_eq!(session.active_index, MAX_SESSION_TABS - 1);
        assert_eq!(session.tabs[0].url, "https://example.com/0");
    }

    #[test]
    fn empty_session_has_zero_active_index() {
        let session = normalize_session(BrowserSession {
            version: 1,
            tabs: vec![],
            groups: vec![],
            active_index: 5,
            updated_at: String::new(),
        });
        assert!(session.tabs.is_empty());
        assert_eq!(session.active_index, 0);
    }

    #[test]
    fn truncates_long_title_on_char_boundary() {
        let long = "标题".repeat(300);
        let session = normalize_session(BrowserSession {
            version: 1,
            tabs: vec![tab("https://example.com/", &long)],
            groups: vec![],
            active_index: 0,
            updated_at: String::new(),
        });
        assert_eq!(session.tabs[0].title.chars().count(), MAX_TITLE_CHARS);
    }

    #[test]
    fn corrupt_settings_value_falls_back_to_empty_session() {
        assert_eq!(
            session_from_value(Some(serde_json::json!({ "tabs": "not-array" }))),
            BrowserSession::empty()
        );
        assert_eq!(session_from_value(None), BrowserSession::empty());
        assert_eq!(session_from_value(Some(serde_json::json!(null))), BrowserSession::empty());
    }

    #[test]
    fn zoom_defaults_and_clamps_when_restored() {
        // 旧版会话（缺 zoom 字段）按 1.0 处理；越界/异常值被限幅或回退。
        let parsed = session_from_value(Some(serde_json::json!({
            "version": 1,
            "tabs": [
                { "url": "https://a.example/", "title": "A" },
                { "url": "https://b.example/", "title": "B", "zoom": 9.5 },
                { "url": "https://c.example/", "title": "C", "zoom": 0.1 },
                { "url": "https://d.example/", "title": "D", "zoom": "bad" }
            ],
            "activeIndex": 0
        })));
        assert!(parsed.tabs.is_empty(), "异常 zoom 导致整段解析失败时回退空会话");

        let parsed = session_from_value(Some(serde_json::json!({
            "tabs": [
                { "url": "https://a.example/", "title": "A" },
                { "url": "https://b.example/", "title": "B", "zoom": 9.5 },
                { "url": "https://c.example/", "title": "C", "zoom": 0.1 }
            ]
        })));
        let zooms: Vec<f64> = parsed.tabs.iter().map(|t| t.zoom).collect();
        assert_eq!(zooms, vec![1.0, 2.0, 0.5]);
        assert_eq!(parsed.version, SESSION_VERSION);
    }

    #[test]
    fn v2_session_without_groups_upgrades_cleanly() {
        let parsed = session_from_value(Some(serde_json::json!({
            "version": 2,
            "tabs": [
                { "url": "https://a.example/", "title": "A", "zoom": 1.25 },
                { "url": "https://b.example/", "title": "B" }
            ],
            "activeIndex": 1,
            "updatedAt": "2026-01-01T00:00:00Z"
        })));
        assert_eq!(parsed.version, 3);
        assert_eq!(parsed.groups.len(), 0);
        assert_eq!(parsed.tabs.len(), 2);
        assert!(parsed.tabs.iter().all(|t| t.group_id.is_none()));
        assert_eq!(parsed.active_index, 1);
        // 未分组标签序列化时不写 groupId，保持 v2 兼容形状
        let value = serde_json::to_value(SessionTab {
            url: "https://a.example/".into(),
            title: "A".into(),
            zoom: 1.0,
            group_id: None,
        })
        .unwrap();
        assert!(value.get("groupId").is_none());
    }

    #[test]
    fn groups_drop_dangling_empty_and_duplicate_entries() {
        let session = normalize_session(BrowserSession {
            version: 2,
            tabs: vec![
                grouped_tab("https://a.example/", "g1"),
                grouped_tab("https://b.example/", "missing"),
                tab("https://c.example/", "C"),
            ],
            groups: vec![
                group("g1", "工作", "blue", true),
                group("g1", "重复", "red", false),
                group("g2", "空组", "green", false),
                group("bad id!", "非法", "pink", false),
            ],
            active_index: 0,
            updated_at: String::new(),
        });
        assert_eq!(session.version, SESSION_VERSION);
        let ids: Vec<&str> = session.groups.iter().map(|g| g.id.as_str()).collect();
        assert_eq!(ids, vec!["g1"]);
        assert_eq!(session.groups[0].name, "工作");
        assert_eq!(session.groups[0].color, "blue");
        assert!(session.groups[0].collapsed);
        let group_ids: Vec<Option<&str>> =
            session.tabs.iter().map(|t| t.group_id.as_deref()).collect();
        assert_eq!(group_ids, vec![Some("g1"), None, None]);
    }

    #[test]
    fn clamps_group_name_color_count_and_id() {
        let long_name = format!("  {}  ", "组".repeat(60));
        let mut groups = vec![
            group("g0", &long_name, "PINK", true),
            group("g1", "   ", "not-a-color", false),
            group("g2", "  a   b  ", "purple", false),
        ];
        for i in 3..20 {
            groups.push(group(&format!("g{i}"), "组", "cyan", false));
        }
        let tabs = (0..20)
            .map(|i| grouped_tab(&format!("https://example.com/{i}"), &format!("g{i}")))
            .collect();
        let session = normalize_session(BrowserSession {
            version: 1,
            tabs,
            groups,
            active_index: 0,
            updated_at: String::new(),
        });
        // 组数上限 12，只保留仍被引用且在首次出现的前 12 个
        assert_eq!(session.groups.len(), MAX_SESSION_GROUPS);
        assert_eq!(session.groups[0].name.chars().count(), MAX_GROUP_NAME_CHARS);
        assert_eq!(session.groups[0].color, "pink");
        assert_eq!(session.groups[1].name, DEFAULT_GROUP_NAME);
        assert_eq!(session.groups[1].color, "grey");
        assert_eq!(session.groups[2].name, "a b");
        // 超出上限组的标签引用被清空
        assert!(session.tabs[12].group_id.is_none());
        assert_eq!(session.tabs[11].group_id.as_deref(), Some("g11"));
        // 序列化键名为 camelCase，便于前端直接读取
        let json = serde_json::to_value(&session).unwrap();
        assert_eq!(json["version"], 3);
        assert_eq!(json["groups"][0]["collapsed"], true);
        assert_eq!(json["tabs"][0]["groupId"], "g0");
    }
}