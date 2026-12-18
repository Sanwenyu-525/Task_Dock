//! 内嵌浏览器浏览历史（持久化到设置键 `browser_history`）。
//!
//! 只记录允许内嵌打开的 http(s) 页面；同一 URL 只保留最新一条，最多保留
//! `MAX_HISTORY_ENTRIES` 条，按最近访问时间倒序排列。数据结构与前端
//! `BrowserHistoryEntry` 保持一致（camelCase）。

use std::collections::HashSet;

use serde::{Deserialize, Serialize};
use serde_json::Value;

use super::url::is_allowed_navigation;

pub const HISTORY_SETTING_KEY: &str = "browser_history";
pub const HISTORY_VERSION: u32 = 1;
pub const MAX_HISTORY_ENTRIES: usize = 200;
pub const MAX_TITLE_CHARS: usize = 200;

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct HistoryEntry {
    pub url: String,
    #[serde(default)]
    pub title: String,
    #[serde(default)]
    pub visited_at: String,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BrowserHistory {
    #[serde(default = "default_version")]
    pub version: u32,
    #[serde(default)]
    pub entries: Vec<HistoryEntry>,
}

fn default_version() -> u32 {
    HISTORY_VERSION
}

impl Default for BrowserHistory {
    fn default() -> Self {
        Self::empty()
    }
}

impl BrowserHistory {
    pub fn empty() -> Self {
        Self {
            version: HISTORY_VERSION,
            entries: Vec::new(),
        }
    }
}

fn host_fallback(url: &str) -> String {
    tauri::Url::parse(url)
        .ok()
        .and_then(|parsed| parsed.host_str().map(str::to_string))
        .unwrap_or_default()
}

/// 规范化历史记录：过滤非 http(s)/空 URL，按 URL 去重（保留先出现即更新的记录），
/// 标题为空时回退到 host，限制条目数与标题长度。
pub fn normalize_history(raw: BrowserHistory) -> BrowserHistory {
    let mut seen: HashSet<String> = HashSet::new();
    let mut entries: Vec<HistoryEntry> = Vec::new();
    for entry in raw.entries {
        if entries.len() >= MAX_HISTORY_ENTRIES {
            break;
        }
        let trimmed = entry.url.trim();
        if trimmed.is_empty() || !is_allowed_navigation(trimmed) {
            continue;
        }
        let Ok(parsed) = tauri::Url::parse(trimmed) else {
            continue;
        };
        let scheme = parsed.scheme();
        if scheme != "http" && scheme != "https" {
            continue;
        }
        let canonical = parsed.to_string();
        if !seen.insert(canonical.clone()) {
            continue;
        }
        let title = entry.title.trim().chars().take(MAX_TITLE_CHARS).collect::<String>();
        let title = if title.is_empty() {
            host_fallback(&canonical)
        } else {
            title
        };
        entries.push(HistoryEntry {
            url: canonical,
            title,
            visited_at: entry.visited_at.trim().to_string(),
        });
    }
    BrowserHistory {
        version: HISTORY_VERSION,
        entries,
    }
}

/// 从设置值解析历史；缺失或损坏时回退为空列表。
pub fn history_from_value(raw: Option<Value>) -> BrowserHistory {
    match raw {
        Some(value) => match serde_json::from_value::<BrowserHistory>(value) {
            Ok(parsed) => normalize_history(parsed),
            Err(_) => BrowserHistory::empty(),
        },
        None => BrowserHistory::empty(),
    }
}

/// 在现有历史前插入一次访问：同 URL 去重并移到最前，保留最新标题与时间。
pub fn add_entry(raw: BrowserHistory, url: &str, title: &str, visited_at: String) -> BrowserHistory {
    let mut next = raw;
    next.entries.insert(
        0,
        HistoryEntry {
            url: url.to_string(),
            title: title.to_string(),
            visited_at,
        },
    );
    normalize_history(next)
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn entry(url: &str, title: &str) -> HistoryEntry {
        HistoryEntry {
            url: url.to_string(),
            title: title.to_string(),
            visited_at: "2026-12-18T04:00:00Z".to_string(),
        }
    }

    #[test]
    fn filters_invalid_urls_and_dedupes_keeping_newest() {
        let raw = BrowserHistory {
            version: 1,
            entries: vec![
                entry("https://example.com/", "最新"),
                entry("javascript:alert(1)", "bad"),
                entry("about:blank", "blank"),
                entry("https://example.com/", "旧"),
                entry("http://example.com/B", "Second"),
            ],
        };
        let normalized = normalize_history(raw);
        assert_eq!(normalized.entries.len(), 2);
        assert_eq!(normalized.entries[0].title, "最新");
        assert_eq!(normalized.entries[1].url, "http://example.com/B");
    }

    #[test]
    fn add_entry_moves_existing_to_front_and_updates_title() {
        let current = BrowserHistory {
            version: 1,
            entries: vec![entry("https://example.com/", "旧标题")],
        };
        let updated = add_entry(
            current,
            "https://example.com/",
            "新标题",
            "2026-12-18T05:00:00Z".to_string(),
        );
        assert_eq!(updated.entries.len(), 1);
        assert_eq!(updated.entries[0].title, "新标题");
        assert_eq!(updated.entries[0].visited_at, "2026-12-18T05:00:00Z");
    }

    #[test]
    fn title_falls_back_to_host_and_caps_length() {
        let raw = BrowserHistory {
            version: 1,
            entries: vec![
                entry("https://example.com/", "   "),
                entry("https://example.com/long", &"长".repeat(500)),
            ],
        };
        let normalized = normalize_history(raw);
        assert_eq!(normalized.entries[0].title, "example.com");
        assert_eq!(normalized.entries[1].title.chars().count(), MAX_TITLE_CHARS);
    }

    #[test]
    fn caps_entries_and_tolerates_corrupt_setting() {
        let mut raw = BrowserHistory::empty();
        for index in 0..(MAX_HISTORY_ENTRIES + 10) {
            raw.entries.push(entry(&format!("https://example.com/{index}"), "t"));
        }
        assert_eq!(normalize_history(raw).entries.len(), MAX_HISTORY_ENTRIES);

        assert!(history_from_value(None).entries.is_empty());
        assert!(history_from_value(Some(json!({"entries": "bad"}))).entries.len() <= MAX_HISTORY_ENTRIES);
        let missing_fields = history_from_value(Some(json!({"entries": [{"url": "https://example.com/"}]})));
        assert_eq!(missing_fields.entries.len(), 1);
        assert_eq!(missing_fields.entries[0].title, "example.com");
    }
}