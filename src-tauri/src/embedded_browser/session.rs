//! 浏览器标签页会话：序列化、过滤与上限（纯函数，可单测）。
//!
//! 存放在 `application_settings.browser_session`（JSON），不建新表。
//! 只保留 http/https 网址，最多 [`MAX_SESSION_TABS`] 条，跳过空白页与重复 URL。

use serde::{Deserialize, Serialize};

use super::url::is_allowed_navigation;

pub const SESSION_SETTING_KEY: &str = "browser_session";
pub const SESSION_VERSION: u32 = 2;
pub const MAX_SESSION_TABS: usize = 20;
pub const MAX_TITLE_CHARS: usize = 200;
pub const MIN_ZOOM: f64 = 0.5;
pub const MAX_ZOOM: f64 = 2.0;

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct SessionTab {
    pub url: String,
    #[serde(default)]
    pub title: String,
    /// 页面缩放因子（1 = 100%，范围 0.5–2.0）；缺省按 1.0 处理。
    #[serde(default = "default_zoom")]
    pub zoom: f64,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct BrowserSession {
    #[serde(default = "default_version")]
    pub version: u32,
    #[serde(default)]
    pub tabs: Vec<SessionTab>,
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

/// 归一化会话：过滤非 http/https、空白 URL、重复 URL，限制条数与标题长度，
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
        tabs.push(SessionTab {
            url: canonical,
            title: truncate_title(&tab.title),
            zoom: clamp_zoom(tab.zoom),
        });
    }
    let active_index = if tabs.is_empty() {
        0
    } else {
        raw.active_index.min(tabs.len() - 1)
    };
    BrowserSession {
        version: SESSION_VERSION,
        tabs,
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
}