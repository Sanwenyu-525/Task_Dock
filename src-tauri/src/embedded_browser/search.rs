//! 搜索引擎（v21）：内置引擎表、名称与查询参数映射（纯逻辑，可独立单测）。
//!
//! 设置键 `browser_search_engine` 只存规范 id（见 [`SearchEngine::id`]）；
//! 读取缺失/损坏/未知值时由调用方回退 [`SearchEngine::Google`]。

pub const SEARCH_ENGINE_SETTING_KEY: &str = "browser_search_engine";
pub const DEFAULT_SEARCH_ENGINE_ID: &str = "google";

/// 内置搜索引擎。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum SearchEngine {
    Google,
    Bing,
    Baidu,
    DuckDuckGo,
}

impl SearchEngine {
    /// 界面展示顺序（菜单与校验共用）。
    pub const ALL: [SearchEngine; 4] = [
        SearchEngine::Google,
        SearchEngine::Bing,
        SearchEngine::Baidu,
        SearchEngine::DuckDuckGo,
    ];

    /// 把设置值/命令参数解析为引擎：trim + 忽略大小写；未知或空返回 `None`。
    pub fn from_id(raw: &str) -> Option<Self> {
        match raw.trim().to_ascii_lowercase().as_str() {
            "google" => Some(Self::Google),
            "bing" => Some(Self::Bing),
            "baidu" => Some(Self::Baidu),
            "duckduckgo" => Some(Self::DuckDuckGo),
            _ => None,
        }
    }

    /// 规范 id（小写 kebab，无空格）。
    pub fn id(self) -> &'static str {
        match self {
            Self::Google => "google",
            Self::Bing => "bing",
            Self::Baidu => "baidu",
            Self::DuckDuckGo => "duckduckgo",
        }
    }

    /// 搜索页基址（不含查询参数）。
    pub fn search_base(self) -> &'static str {
        match self {
            Self::Google => "https://www.google.com/search",
            Self::Bing => "https://www.bing.com/search",
            Self::Baidu => "https://www.baidu.com/s",
            Self::DuckDuckGo => "https://duckduckgo.com/",
        }
    }

    /// 查询词参数名。
    pub fn query_param(self) -> &'static str {
        match self {
            Self::Google | Self::Bing | Self::DuckDuckGo => "q",
            Self::Baidu => "wd",
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn default_engine_is_google() {
        assert_eq!(
            SearchEngine::from_id(DEFAULT_SEARCH_ENGINE_ID),
            Some(SearchEngine::Google)
        );
    }

    #[test]
    fn all_engines_have_unique_ids_and_expected_url_parts() {
        let mut ids: Vec<&str> = SearchEngine::ALL.iter().map(|engine| engine.id()).collect();
        ids.sort_unstable();
        ids.dedup();
        assert_eq!(ids.len(), 4);

        let google = SearchEngine::Google;
        assert_eq!(google.search_base(), "https://www.google.com/search");
        assert_eq!(google.query_param(), "q");
        let bing = SearchEngine::Bing;
        assert_eq!(bing.search_base(), "https://www.bing.com/search");
        assert_eq!(bing.query_param(), "q");
        let baidu = SearchEngine::Baidu;
        assert_eq!(baidu.search_base(), "https://www.baidu.com/s");
        assert_eq!(baidu.query_param(), "wd");
        let duck = SearchEngine::DuckDuckGo;
        assert_eq!(duck.search_base(), "https://duckduckgo.com/");
        assert_eq!(duck.query_param(), "q");
    }

    #[test]
    fn from_id_trims_and_ignores_case() {
        assert_eq!(SearchEngine::from_id("  Bing "), Some(SearchEngine::Bing));
        assert_eq!(SearchEngine::from_id("DUCKDUCKGO"), Some(SearchEngine::DuckDuckGo));
        assert_eq!(SearchEngine::from_id("BaiDu"), Some(SearchEngine::Baidu));
    }

    #[test]
    fn from_id_rejects_unknown_or_empty_values() {
        for raw in ["", "   ", "yahoo", "google2", "google/extra", "搜索引擎"] {
            assert!(SearchEngine::from_id(raw).is_none(), "{raw:?} 不应被识别");
        }
    }

    #[test]
    fn every_engine_has_non_empty_base_and_param() {
        for engine in SearchEngine::ALL {
            assert!(engine.search_base().starts_with("https://"));
            assert!(!engine.query_param().is_empty());
            assert!(!engine.id().is_empty());
        }
    }
}