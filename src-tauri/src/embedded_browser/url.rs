//! 内嵌浏览器地址栏输入归一化与导航协议白名单（纯函数，可单测）。
//!
//! 规则（与 `docs/features/embedded-browser/README.md` 一致）：
//! - 显式 `http://` / `https://`：校验后原样规范化返回；
//! - 其他显式协议（`javascript:` / `file:` / `data:` / `about:` 等）：拒绝；
//! - 无协议但像主机（含 `.`、`localhost`、IPv4、`[IPv6]`，可带端口/路径）：
//!   补 `https://`（本机回环地址补 `http://`）再校验；
//! - 其余输入：拼当前搜索引擎（默认 Google；见 [`super::search::SearchEngine`]）。

use crate::error::{AppError, AppResult};
use tauri::Url;

use super::search::SearchEngine;

pub const MAX_INPUT_CHARS: usize = 2048;

fn invalid(message: &str) -> AppError {
    AppError::Validation(message.to_string())
}

/// 校验并规范化一个只允许 http/https 的网址；拒绝账号密码与空主机。
pub fn validate_http_url(raw: &str) -> AppResult<String> {
    let trimmed = raw.trim();
    if trimmed.is_empty() || trimmed.chars().count() > MAX_INPUT_CHARS {
        return Err(invalid("网址为空或过长"));
    }
    if trimmed.chars().any(|c| c.is_control()) {
        return Err(invalid("网址包含非法控制字符"));
    }
    let parsed = Url::parse(trimmed).map_err(|_| invalid("网址格式无效"))?;
    match parsed.scheme() {
        "http" | "https" => {}
        _ => return Err(invalid("仅支持 http/https 网址")),
    }
    if parsed.host_str().map(|host| host.is_empty()).unwrap_or(true) {
        return Err(invalid("网址缺少主机名"));
    }
    if !parsed.username().is_empty() || parsed.password().is_some() {
        return Err(invalid("网址不能包含账号密码"));
    }
    Ok(parsed.to_string())
}

/// 页面跳转（`on_navigation`）白名单：仅 http/https 与 about:blank。
pub fn is_allowed_navigation(raw: &str) -> bool {
    let trimmed = raw.trim();
    if trimmed.eq_ignore_ascii_case("about:blank") {
        return true;
    }
    match Url::parse(trimmed) {
        Ok(parsed) => {
            matches!(parsed.scheme(), "http" | "https")
                && parsed.host_str().map(|host| !host.is_empty()).unwrap_or(false)
        }
        Err(_) => false,
    }
}

/// 两个网址是否指向同一规范化地址（用于网址库目标匹配）。
pub fn urls_match(a: &str, b: &str) -> bool {
    let canonical = |raw: &str| -> Option<String> {
        Url::parse(raw.trim()).ok().and_then(|u| {
            if matches!(u.scheme(), "http" | "https") {
                Some(u.to_string())
            } else {
                None
            }
        })
    };
    match (canonical(a), canonical(b)) {
        (Some(x), Some(y)) => x == y,
        _ => a.trim() == b.trim(),
    }
}

fn build_search(engine: SearchEngine, query: &str) -> AppResult<String> {
    let q = query.trim();
    if q.is_empty() {
        return Err(invalid("请输入搜索内容"));
    }
    let mut url = Url::parse(engine.search_base()).map_err(|_| invalid("搜索地址无效"))?;
    url.query_pairs_mut().append_pair(engine.query_param(), q);
    Ok(url.to_string())
}

/// 是否带 http/https 显式协议（大小写不敏感）。
fn has_web_scheme(input: &str) -> bool {
    let lower = input.to_ascii_lowercase();
    lower.starts_with("http://") || lower.starts_with("https://")
}

/// 提取 `scheme:` 前缀（仅当冒号前是合法 scheme 字符才返回）。
fn scheme_prefix(input: &str) -> Option<&str> {
    let bytes = input.as_bytes();
    if bytes.is_empty() || !bytes[0].is_ascii_alphabetic() {
        return None;
    }
    for (i, b) in bytes.iter().enumerate() {
        if *b == b':' {
            return Some(&input[..i]);
        }
        if !(b.is_ascii_alphanumeric() || *b == b'+' || *b == b'-' || *b == b'.') {
            return None;
        }
    }
    None
}

/// `host:port` 形式：冒号后（到 `/ ? #` 为止）全为数字。
fn looks_like_host_with_port(input: &str, colon: usize) -> bool {
    let rest = &input[colon + 1..];
    let port_part = rest.split(['/', '?', '#']).next().unwrap_or("");
    !port_part.is_empty() && port_part.chars().all(|c| c.is_ascii_digit())
}

fn is_local_host(host: &str) -> bool {
    let lower = host.to_ascii_lowercase();
    lower == "localhost"
        || lower == "127.0.0.1"
        || lower == "[::1]"
        || lower == "::1"
        || lower.starts_with("127.")
}

/// 地址栏输入 → 可打开 URL（页面/搜索），默认使用 Google 搜索（兼容旧调用）。
pub fn normalize_address_input(raw: &str) -> AppResult<String> {
    normalize_address_input_for_engine(raw, SearchEngine::Google)
}

/// 地址栏输入 → 可打开 URL（页面/搜索），非网址输入使用指定搜索引擎。
pub fn normalize_address_input_for_engine(raw: &str, engine: SearchEngine) -> AppResult<String> {
    let input = raw.trim();
    if input.is_empty() {
        return Err(invalid("请输入网址或搜索内容"));
    }
    if input.chars().count() > MAX_INPUT_CHARS {
        return Err(invalid("输入过长"));
    }
    if input.chars().any(|c| c.is_control()) {
        return Err(invalid("输入包含非法控制字符"));
    }

    if has_web_scheme(input) {
        return validate_http_url(input);
    }
    if input.contains("://") {
        return Err(invalid("仅支持 http/https 网址"));
    }
    if let Some(scheme) = scheme_prefix(input) {
        let colon = scheme.len();
        if !looks_like_host_with_port(input, colon) {
            return Err(invalid("仅支持 http/https 网址"));
        }
    }

    let has_whitespace = input.chars().any(|c| c.is_whitespace());
    if !has_whitespace {
        let host_part = input.split(['/', '?', '#']).next().unwrap_or("");
        let host_without_userinfo = host_part.rsplit('@').next().unwrap_or(host_part);
        let host_only = if host_without_userinfo.starts_with('[') {
            host_without_userinfo
                .split(']')
                .next()
                .map(|inner| format!("{inner}]"))
                .unwrap_or_default()
        } else {
            host_without_userinfo
                .split(':')
                .next()
                .unwrap_or("")
                .to_string()
        };
        let looks_like_host = !host_only.is_empty()
            && (host_only.eq_ignore_ascii_case("localhost")
                || host_only.contains('.')
                || host_only.starts_with('[')
                || host_only.parse::<std::net::Ipv4Addr>().is_ok());
        if looks_like_host {
            let scheme = if is_local_host(&host_only) { "http" } else { "https" };
            return validate_http_url(&format!("{scheme}://{input}"));
        }
    }

    build_search(engine, input)
}

/// 下载未给文件名时的 URL 回退名（取末段路径，空则 download.bin）。
pub fn fallback_file_name_from_url(raw: &str) -> String {
    if let Ok(url) = Url::parse(raw) {
        if let Some(segment) = url
            .path_segments()
            .and_then(|mut segs| segs.next_back().map(|s| s.to_string()))
        {
            let decoded = percent_decode(&segment);
            let trimmed = decoded.trim();
            if !trimmed.is_empty() {
                return trimmed.to_string();
            }
        }
    }
    "download.bin".to_string()
}

/// 最小百分号解码（只用于下载回退文件名，失败时原样保留）。
fn percent_decode(input: &str) -> String {
    let bytes = input.as_bytes();
    let mut out: Vec<u8> = Vec::with_capacity(bytes.len());
    let mut i = 0;
    while i < bytes.len() {
        if bytes[i] == b'%' && i + 2 < bytes.len() {
            let hex = std::str::from_utf8(&bytes[i + 1..i + 3]).ok();
            if let Some(value) = hex.and_then(|h| u8::from_str_radix(h, 16).ok()) {
                out.push(value);
                i += 3;
                continue;
            }
        }
        out.push(bytes[i]);
        i += 1;
    }
    String::from_utf8(out).unwrap_or_else(|_| input.to_string())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn explicit_http_urls_are_normalized() {
        assert_eq!(
            normalize_address_input("https://example.com").unwrap(),
            "https://example.com/"
        );
        assert_eq!(
            normalize_address_input(" http://localhost:5173/a?b=1#c ").unwrap(),
            "http://localhost:5173/a?b=1#c"
        );
    }

    #[test]
    fn bare_domains_get_https_and_loopback_gets_http() {
        assert_eq!(
            normalize_address_input("example.com/docs").unwrap(),
            "https://example.com/docs"
        );
        assert_eq!(
            normalize_address_input("localhost:5173").unwrap(),
            "http://localhost:5173/"
        );
        assert_eq!(
            normalize_address_input("127.0.0.1:8080/x").unwrap(),
            "http://127.0.0.1:8080/x"
        );
    }

    #[test]
    fn non_url_text_uses_google_search() {
        let url = normalize_address_input("rust tauri 内嵌").unwrap();
        assert!(url.starts_with("https://www.google.com/search?q="));
        assert!(url.contains("rust+tauri"));
        assert!(url.contains("%E5%86%85%E5%B5%8C"));
    }

    #[test]
    fn non_url_text_uses_selected_search_engine() {
        let bing = normalize_address_input_for_engine("task dock", SearchEngine::Bing).unwrap();
        assert!(bing.starts_with("https://www.bing.com/search?q=task+dock"), "{bing}");

        let baidu = normalize_address_input_for_engine("测试 query", SearchEngine::Baidu).unwrap();
        assert!(baidu.starts_with("https://www.baidu.com/s?wd="), "{baidu}");
        assert!(baidu.contains("%E6%B5%8B%E8%AF%95"), "{baidu}");
        assert!(baidu.contains("+query") || baidu.contains("%20query"), "{baidu}");

        let duck =
            normalize_address_input_for_engine("rust tauri", SearchEngine::DuckDuckGo).unwrap();
        assert!(duck.starts_with("https://duckduckgo.com/?q=rust+tauri"), "{duck}");

        // 显式 URL / 裸域名在任意引擎下仍按网址处理，不进入搜索
        assert_eq!(
            normalize_address_input_for_engine("example.com/docs", SearchEngine::Bing).unwrap(),
            "https://example.com/docs"
        );
        assert_eq!(
            normalize_address_input_for_engine("https://example.com", SearchEngine::Baidu)
                .unwrap(),
            "https://example.com/"
        );
        assert!(
            normalize_address_input_for_engine("javascript:alert(1)", SearchEngine::Bing).is_err()
        );
    }

    #[test]
    fn dangerous_schemes_are_rejected() {
        for input in [
            "javascript:alert(1)",
            "file:///C:/Windows/win.ini",
            "data:text/html,<h1>x</h1>",
            "about:blank",
            "ftp://example.com/a",
            "mailto:a@b.com",
        ] {
            assert!(normalize_address_input(input).is_err(), "{input} 必须被拒绝");
        }
    }

    #[test]
    fn credentials_in_url_are_rejected() {
        assert!(normalize_address_input("https://user:pass@example.com").is_err());
    }

    #[test]
    fn navigation_whitelist_only_allows_http_https_and_blank() {
        assert!(is_allowed_navigation("https://example.com/"));
        assert!(is_allowed_navigation("http://127.0.0.1:3000/"));
        assert!(is_allowed_navigation("about:blank"));
        assert!(!is_allowed_navigation("file:///C:/a.txt"));
        assert!(!is_allowed_navigation("javascript:void(0)"));
        assert!(!is_allowed_navigation("data:text/html,hi"));
        assert!(!is_allowed_navigation("chrome://settings"));
    }

    #[test]
    fn urls_match_ignores_trailing_slash_difference() {
        assert!(urls_match("https://example.com", "https://example.com/"));
        assert!(!urls_match("https://example.com/a", "https://example.com/b"));
    }

    #[test]
    fn fallback_file_name_extracts_last_path_segment() {
        assert_eq!(
            fallback_file_name_from_url("https://example.com/files/report.pdf?x=1"),
            "report.pdf"
        );
        assert_eq!(
            fallback_file_name_from_url("https://example.com/files/%E6%8A%A5%E5%91%8A.txt"),
            "报告.txt"
        );
        assert_eq!(fallback_file_name_from_url("https://example.com/"), "download.bin");
    }
}