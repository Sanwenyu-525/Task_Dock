//! 网站真实 Favicon：抓取、格式校验与本地缓存。
//!
//! 边界：
//! - 网络请求只走 `shelf::url_download`（SSRF 防护、DNS 钉扎、逐跳重定向、超时与字节上限）；
//! - 只信任网站自身声明（`link rel="icon"` / `shortcut icon` / `apple-touch-icon`），
//!   没有声明才回退 `/favicon.ico`；不依赖第三方公共图标服务；
//! - 只接受 PNG/JPEG/GIF/WebP/ICO/BMP，SVG/HTML 等内容一律拒绝（不渲染不可信文本）；
//! - 缓存按 origin 共享，7 天有效期，手动刷新可强制绕过；删除网址后按引用清理。

use std::path::{Path, PathBuf};
use std::sync::{Condvar, Mutex, OnceLock};

use base64::Engine as _;
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};

use crate::db::Db;
use crate::error::{AppError, AppResult};
use crate::shelf::url_download;

/// 缓存有效期：7 天（读取时判断，过期重新抓取）。
const CACHE_TTL_SECS: i64 = 7 * 24 * 60 * 60;
/// 图标字节上限 256 KiB。
const MAX_ICON_BYTES: u64 = 256 * 1024;
/// HTML 只读取头部，避免把整页文档读进内存。
const MAX_HTML_BYTES: u64 = 128 * 1024;
/// 后端同时进行的图标网络请求上限（跨窗口共享）。
const MAX_CONCURRENT: usize = 4;
/// 单次最多尝试的候选图标数（声明 + 回退），避免恶意页面堆叠大量 link。
const MAX_CANDIDATES: usize = 6;

/// 前端展示所需的最小结果：只回传 data URL 与来源信息，不回传抓取细节。
#[derive(Debug, Clone, Serialize)]
pub struct WebsiteFavicon {
    pub data_url: String,
    pub mime: String,
    /// 实际命中的图标地址（本地诊断用，不写日志）；失败时为空。
    pub source_url: String,
    pub fetched_at: String,
    /// true = 命中本地缓存，本轮未发起网络请求。
    pub cached: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
struct CacheMeta {
    origin: String,
    mime: String,
    source_url: String,
    fetched_at: String,
    bytes: u64,
}

/// 规范化 origin：scheme + 小写 host + 端口（默认端口显式补齐），
/// 同一站点的不同路径共享图标缓存。
pub fn origin_of(url: &reqwest::Url) -> String {
    let host = url.host_str().unwrap_or("").to_ascii_lowercase();
    let port = url.port_or_known_default().unwrap_or(0);
    format!("{}://{}:{}", url.scheme(), host, port)
}

fn cache_key(origin: &str) -> String {
    let mut hasher = Sha256::new();
    hasher.update(origin.as_bytes());
    hasher
        .finalize()
        .iter()
        .map(|b| format!("{b:02x}"))
        .collect()
}

fn cache_paths(cache_dir: &Path, origin: &str) -> (PathBuf, PathBuf) {
    let key = cache_key(origin);
    (
        cache_dir.join(format!("{key}.bin")),
        cache_dir.join(format!("{key}.json")),
    )
}

fn is_fresh(fetched_at: &str) -> bool {
    chrono::DateTime::parse_from_rfc3339(fetched_at)
        .map(|t| {
            chrono::Utc::now()
                .signed_duration_since(t.with_timezone(&chrono::Utc))
                .num_seconds()
                < CACHE_TTL_SECS
        })
        .unwrap_or(false)
}

/// 读取缓存；文件缺失/损坏/超限/过期都视为未命中（不返回错误）。
fn read_cache(cache_dir: &Path, origin: &str) -> Option<WebsiteFavicon> {
    let (bin_path, meta_path) = cache_paths(cache_dir, origin);
    let raw_meta = std::fs::read_to_string(&meta_path).ok()?;
    let meta: CacheMeta = serde_json::from_str(&raw_meta).ok()?;
    if meta.origin != origin || !is_fresh(&meta.fetched_at) {
        return None;
    }
    let bytes = std::fs::read(&bin_path).ok()?;
    if bytes.is_empty() || bytes.len() as u64 > MAX_ICON_BYTES {
        return None;
    }
    let mime = sniff_image_mime(&bytes)?;
    if mime != meta.mime {
        return None;
    }
    Some(WebsiteFavicon {
        data_url: data_url(mime, &bytes),
        mime: mime.to_string(),
        source_url: meta.source_url,
        fetched_at: meta.fetched_at,
        cached: true,
    })
}

/// 写缓存：先写临时文件再重命名，避免半截文件被下一次读取当成有效图标。
fn write_cache(
    cache_dir: &Path,
    origin: &str,
    mime: &str,
    source_url: &str,
    bytes: &[u8],
) -> Option<String> {
    std::fs::create_dir_all(cache_dir).ok()?;
    let (bin_path, meta_path) = cache_paths(cache_dir, origin);
    let fetched_at = crate::agents::now_iso();
    let token = uuid::Uuid::new_v4().to_string();
    let bin_tmp = bin_path.with_extension(format!("bin.{token}.tmp"));
    let meta_tmp = meta_path.with_extension(format!("json.{token}.tmp"));
    std::fs::write(&bin_tmp, bytes).ok()?;
    let meta = CacheMeta {
        origin: origin.to_string(),
        mime: mime.to_string(),
        source_url: source_url.to_string(),
        fetched_at: fetched_at.clone(),
        bytes: bytes.len() as u64,
    };
    let meta_json = serde_json::to_string(&meta).ok()?;
    std::fs::write(&meta_tmp, meta_json).ok()?;
    std::fs::rename(&bin_tmp, &bin_path).ok()?;
    std::fs::rename(&meta_tmp, &meta_path).ok()?;
    Some(fetched_at)
}

fn data_url(mime: &str, bytes: &[u8]) -> String {
    format!(
        "data:{};base64,{}",
        mime,
        base64::engine::general_purpose::STANDARD.encode(bytes)
    )
}

/// 只接受安全的栅格图片格式；SVG/HTML/未知内容返回 None。
pub fn sniff_image_mime(bytes: &[u8]) -> Option<&'static str> {
    if bytes.len() >= 8 && &bytes[..8] == b"\x89PNG\r\n\x1a\n" {
        return Some("image/png");
    }
    if bytes.len() >= 3 && &bytes[..3] == [0xFF, 0xD8, 0xFF] {
        return Some("image/jpeg");
    }
    if bytes.len() >= 6 && (&bytes[..6] == b"GIF87a" || &bytes[..6] == b"GIF89a") {
        return Some("image/gif");
    }
    if bytes.len() >= 12 && &bytes[..4] == b"RIFF" && &bytes[8..12] == b"WEBP" {
        return Some("image/webp");
    }
    if bytes.len() >= 6 && &bytes[..4] == [0x00, 0x00, 0x01, 0x00] {
        return Some("image/x-icon");
    }
    if bytes.len() >= 2 && &bytes[..2] == b"BM" {
        return Some("image/bmp");
    }
    None
}

/// 从 HTML 中提取候选图标地址：普通 icon 优先，其次 apple-touch-icon。
/// 相对/绝对/协议相对路径都以重定向后的最终 URL 为基准解析。
pub fn extract_icon_candidates(html: &str, base: &reqwest::Url) -> Vec<reqwest::Url> {
    let lower = html.to_ascii_lowercase();
    let mut primary: Vec<reqwest::Url> = Vec::new();
    let mut apple: Vec<reqwest::Url> = Vec::new();
    let mut pos = 0usize;
    while let Some(found) = lower[pos..].find("<link") {
        let start = pos + found;
        let end = match lower[start..].find('>') {
            Some(offset) => start + offset + 1,
            None => break,
        };
        let tag = &html[start..end];
        let rel = attr_value(tag, "rel")
            .unwrap_or_default()
            .to_ascii_lowercase();
        let href = attr_value(tag, "href").unwrap_or_default();
        let is_icon = rel.split_whitespace().any(|token| token == "icon");
        let is_apple = rel.contains("apple-touch-icon");
        let is_mask = rel.contains("mask-icon");
        if !href.trim().is_empty() && !is_mask && (is_icon || is_apple) {
            if let Some(url) = resolve_icon_url(base, &href) {
                if is_icon {
                    primary.push(url);
                } else {
                    apple.push(url);
                }
            }
        }
        pos = end;
    }
    primary.extend(apple);
    primary.truncate(MAX_CANDIDATES);
    primary
}

/// 轻量属性解析：只处理 `name="v"` / `name='v'` / `name=v`，不做完整 HTML 解析。
/// 按字节扫描，避免非 ASCII 文本触发出界切片。
fn attr_value(tag: &str, name: &str) -> Option<String> {
    let bytes = tag.as_bytes();
    let needle = name.as_bytes();
    let n = needle.len();
    let mut i = 0usize;
    while i + n <= bytes.len() {
        if bytes[i..i + n].eq_ignore_ascii_case(needle) {
            let prev_ok = i == 0 || bytes[i - 1].is_ascii_whitespace() || bytes[i - 1] == b'<';
            let mut j = i + n;
            while j < bytes.len() && bytes[j].is_ascii_whitespace() {
                j += 1;
            }
            if prev_ok && j < bytes.len() && bytes[j] == b'=' {
                j += 1;
                while j < bytes.len() && bytes[j].is_ascii_whitespace() {
                    j += 1;
                }
                if j >= bytes.len() {
                    return None;
                }
                let quote = bytes[j];
                if quote == b'"' || quote == b'\'' {
                    let start = j + 1;
                    let remainder = &bytes[start..];
                    let offset = remainder.iter().position(|b| *b == quote)?;
                    return Some(
                        String::from_utf8_lossy(&remainder[..offset]).replace("&amp;", "&"),
                    );
                }
                let start = j;
                let mut end = j;
                while end < bytes.len() && !bytes[end].is_ascii_whitespace() && bytes[end] != b'>' {
                    end += 1;
                }
                return Some(String::from_utf8_lossy(&bytes[start..end]).replace("&amp;", "&"));
            }
        }
        i += 1;
    }
    None
}

fn resolve_icon_url(base: &reqwest::Url, raw: &str) -> Option<reqwest::Url> {
    let raw = raw.trim();
    if raw.is_empty() || raw.starts_with("data:") || raw.starts_with("javascript:") {
        return None;
    }
    let joined = base.join(raw).ok()?;
    if !matches!(joined.scheme(), "http" | "https") {
        return None;
    }
    if !joined.username().is_empty() || joined.password().is_some() {
        return None;
    }
    Some(joined)
}

// ── 并发限制 ────────────────────────────────────────────────

static FETCH_SLOTS: OnceLock<(Mutex<usize>, Condvar)> = OnceLock::new();

fn fetch_slots() -> &'static (Mutex<usize>, Condvar) {
    FETCH_SLOTS.get_or_init(|| (Mutex::new(0), Condvar::new()))
}

struct FetchPermit;

fn acquire_fetch_slot() -> FetchPermit {
    let (lock, cond) = fetch_slots();
    let mut active = lock.lock().unwrap_or_else(|e| e.into_inner());
    while *active >= MAX_CONCURRENT {
        active = cond.wait(active).unwrap_or_else(|e| e.into_inner());
    }
    *active += 1;
    FetchPermit
}

impl Drop for FetchPermit {
    fn drop(&mut self) {
        let (lock, cond) = fetch_slots();
        let mut active = lock.lock().unwrap_or_else(|e| e.into_inner());
        *active = active.saturating_sub(1);
        cond.notify_one();
    }
}

// ── 抓取 ────────────────────────────────────────────────────

/// 获取网站图标：命中缓存直接返回；否则按声明 → `/favicon.ico` 顺序安全抓取。
pub fn fetch(cache_dir: &Path, raw_url: &str, force: bool) -> AppResult<WebsiteFavicon> {
    let url = url_download::validate_http_url(raw_url, "网站")?;
    let origin = origin_of(&url);
    if !force {
        if let Some(hit) = read_cache(cache_dir, &origin) {
            return Ok(hit);
        }
    }
    let _permit = acquire_fetch_slot();
    // 等待并发额度期间，其他请求可能已经写好同一 origin 的缓存。
    if !force {
        if let Some(hit) = read_cache(cache_dir, &origin) {
            return Ok(hit);
        }
    }

    // HTML 抓取失败不直接失败：仍尝试同 origin 的 /favicon.ico（很多站点拒绝整页抓取）。
    let html = url_download::get(
        &url,
        "text/html,application/xhtml+xml",
        MAX_HTML_BYTES,
        "网站",
    )
    .ok();
    let base = html
        .as_ref()
        .map(|fetched| fetched.final_url.clone())
        .unwrap_or_else(|| url.clone());

    let mut candidates: Vec<reqwest::Url> = html
        .as_ref()
        .map(|fetched| {
            extract_icon_candidates(&String::from_utf8_lossy(&fetched.bytes), &fetched.final_url)
        })
        .unwrap_or_default();
    if let Ok(fallback) = base.join("/favicon.ico") {
        if matches!(fallback.scheme(), "http" | "https") {
            candidates.push(fallback);
        }
    }
    let mut seen = std::collections::HashSet::new();
    candidates.retain(|candidate| seen.insert(candidate.as_str().to_string()));

    let mut last_error: Option<String> = None;
    for candidate in candidates.into_iter().take(MAX_CANDIDATES) {
        let fetched = match url_download::get(
            &candidate,
            "image/*,image/x-icon;q=0.9,*/*;q=0.5",
            MAX_ICON_BYTES,
            "网站图标",
        ) {
            Ok(fetched) => fetched,
            Err(error) => {
                last_error = Some(error.to_string());
                continue;
            }
        };
        let Some(mime) = sniff_image_mime(&fetched.bytes) else {
            last_error = Some("网站返回的内容不是受支持的图片格式".into());
            continue;
        };
        let source_url = fetched.final_url.as_str().to_string();
        let fetched_at = write_cache(cache_dir, &origin, mime, &source_url, &fetched.bytes)
            .unwrap_or_else(crate::agents::now_iso);
        return Ok(WebsiteFavicon {
            data_url: data_url(mime, &fetched.bytes),
            mime: mime.to_string(),
            source_url,
            fetched_at,
            cached: false,
        });
    }

    Err(AppError::Unavailable(format!(
        "网站图标不可用{}",
        last_error
            .map(|reason| format!("：{reason}"))
            .unwrap_or_default()
    )))
}

// ── 清理 ────────────────────────────────────────────────────

/// 删除网址后按 origin 引用计数清理：仍有其他网址使用同一 origin 时保留缓存。
/// 数据库读取失败时保守不删（宁可留一份缓存，也不误删其他网址的图标）。
pub fn cleanup_after_url_delete(db: &Db, cache_dir: &Path, raw_url: &str) {
    let Ok(url) = url_download::validate_http_url(raw_url, "网站") else {
        return;
    };
    let origin = origin_of(&url);
    let still_used = db
        .with_read(|conn| {
            let mut stmt =
                conn.prepare("SELECT url FROM navigation_targets WHERE target_type = 'url'")?;
            let rows = stmt.query_map([], |row| row.get::<_, String>(0))?;
            for row in rows {
                let raw = row?;
                if let Ok(parsed) = reqwest::Url::parse(raw.trim()) {
                    if origin_of(&parsed) == origin {
                        return Ok::<bool, AppError>(true);
                    }
                }
            }
            Ok(false)
        })
        .unwrap_or(true);
    if still_used {
        return;
    }
    let (bin_path, meta_path) = cache_paths(cache_dir, &origin);
    let _ = std::fs::remove_file(bin_path);
    let _ = std::fs::remove_file(meta_path);
}

/// 测试/诊断用：缓存目录下该 origin 的文件是否存在。
pub fn cache_exists(cache_dir: &Path, raw_url: &str) -> bool {
    let Ok(url) = url_download::validate_http_url(raw_url, "网站") else {
        return false;
    };
    let (bin_path, meta_path) = cache_paths(cache_dir, &origin_of(&url));
    bin_path.is_file() && meta_path.is_file()
}

#[cfg(test)]
mod tests {
    use super::*;

    fn base() -> reqwest::Url {
        reqwest::Url::parse("https://example.com/docs/page").unwrap()
    }

    #[test]
    fn origin_normalizes_port_and_case() {
        let url = reqwest::Url::parse("HTTPS://Example.COM/a/b?x=1").unwrap();
        assert_eq!(origin_of(&url), "https://example.com:443");
        let other = reqwest::Url::parse("https://example.com:8443/x").unwrap();
        assert_eq!(origin_of(&other), "https://example.com:8443");
    }

    #[test]
    fn extracts_icon_and_shortcut_icon() {
        let html = r#"
          <html><head>
            <link rel="shortcut icon" href="/static/fav.ico">
            <link rel="icon" type="image/png" href="icon.png">
            <link rel="apple-touch-icon" href="//cdn.example.com/touch.png">
          </head></html>
        "#;
        let urls = extract_icon_candidates(html, &base());
        assert_eq!(urls[0].as_str(), "https://example.com/static/fav.ico");
        assert_eq!(urls[1].as_str(), "https://example.com/docs/icon.png");
        assert_eq!(urls[2].as_str(), "https://cdn.example.com/touch.png");
    }

    #[test]
    fn skips_mask_icon_and_unsafe_schemes() {
        let html = r#"
          <link rel="mask-icon" href="/mask.svg">
          <link rel="icon" href="javascript:alert(1)">
          <link rel="icon" href="data:image/png;base64,AAA">
        "#;
        assert!(extract_icon_candidates(html, &base()).is_empty());
    }

    #[test]
    fn handles_unquoted_and_uppercase_attributes() {
        let html = r#"<LINK REL=icon HREF=/favicon.png>"#;
        let urls = extract_icon_candidates(html, &base());
        assert_eq!(urls[0].as_str(), "https://example.com/favicon.png");
    }

    #[test]
    fn sniff_accepts_raster_and_rejects_text() {
        assert_eq!(
            sniff_image_mime(b"\x89PNG\r\n\x1a\nrest"),
            Some("image/png")
        );
        assert_eq!(
            sniff_image_mime(&[0xFF, 0xD8, 0xFF, 0x00]),
            Some("image/jpeg")
        );
        assert_eq!(sniff_image_mime(b"GIF89a...."), Some("image/gif"));
        assert_eq!(sniff_image_mime(&[0, 0, 1, 0, 1, 0]), Some("image/x-icon"));
        assert_eq!(sniff_image_mime(b"<svg xmlns=\"...\">"), None);
        assert_eq!(sniff_image_mime(b"<html><body>"), None);
        assert_eq!(sniff_image_mime(b""), None);
    }

    #[test]
    fn cache_roundtrip_and_ttl() {
        let dir = std::env::temp_dir().join(format!("td-fav-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(&dir).unwrap();
        let origin = "https://example.com:443";
        let bytes = b"\x89PNG\r\n\x1a\npayload";
        let at = write_cache(
            &dir,
            origin,
            "image/png",
            "https://example.com/i.png",
            bytes,
        )
        .expect("写缓存");
        let hit = read_cache(&dir, origin).expect("应命中缓存");
        assert_eq!(hit.fetched_at, at);
        assert!(hit.cached);
        assert!(hit.data_url.starts_with("data:image/png;base64,"));
        // 过期 = 未命中
        let (_, meta_path) = cache_paths(&dir, origin);
        let mut meta: CacheMeta =
            serde_json::from_str(&std::fs::read_to_string(&meta_path).unwrap()).unwrap();
        meta.fetched_at = "2000-01-01T00:00:00+00:00".into();
        std::fs::write(&meta_path, serde_json::to_string(&meta).unwrap()).unwrap();
        assert!(read_cache(&dir, origin).is_none());
        // 内容与 mime 不一致 = 未命中
        meta.fetched_at = crate::agents::now_iso();
        meta.mime = "image/jpeg".into();
        std::fs::write(&meta_path, serde_json::to_string(&meta).unwrap()).unwrap();
        assert!(read_cache(&dir, origin).is_none());
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn cleanup_respects_other_urls_on_same_origin() {
        let dir = std::env::temp_dir().join(format!("td-fav-clean-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(&dir).unwrap();
        let db = Db::open_in_memory().unwrap();
        let now = crate::agents::now_iso();
        // 两个同 origin 的网址
        db.with_conn(|conn| {
            for (id, url) in [
                ("a", "https://example.com/a"),
                ("b", "https://example.com/b"),
            ] {
                conn.execute(
                    "INSERT INTO navigation_targets
                       (id, display_name, target_type, app_key, url, created_at, updated_at)
                     VALUES (?1, ?2, 'url', ?3, ?3, ?4, ?4)",
                    rusqlite::params![id, id, url, now],
                )?;
            }
            Ok::<_, crate::error::AppError>(())
        })
        .unwrap();
        let bytes = b"\x89PNG\r\n\x1a\nx";
        write_cache(&dir, "https://example.com:443", "image/png", "u", bytes).unwrap();
        assert!(cache_exists(&dir, "https://example.com/a"));
        // 还有一个同 origin 网址：不删
        cleanup_after_url_delete(&db, &dir, "https://example.com/a");
        assert!(cache_exists(&dir, "https://example.com/b"));
        // 删除最后一个后清理
        db.with_conn(|conn| {
            conn.execute("DELETE FROM navigation_targets WHERE id = 'b'", [])?;
            Ok::<_, crate::error::AppError>(())
        })
        .unwrap();
        cleanup_after_url_delete(&db, &dir, "https://example.com/b");
        assert!(!cache_exists(&dir, "https://example.com/b"));
        let _ = std::fs::remove_dir_all(&dir);
    }
}
