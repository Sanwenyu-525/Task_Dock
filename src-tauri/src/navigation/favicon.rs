//! 网站真实 Favicon：抓取、格式校验与本地缓存。
//!
//! 边界：
//! - 网络请求只走 `shelf::url_download`（SSRF 防护、DNS 钉扎、逐跳重定向、超时与字节上限）；
//! - 只信任网站自身声明（`link rel="icon"` / `shortcut icon` / `apple-touch-icon`），
//!   声明候选失败才回退 `/favicon.ico`；不依赖第三方公共图标服务；
//! - 只接受 PNG/JPEG/GIF/WebP/ICO/BMP，SVG/HTML 等内容一律拒绝（不渲染不可信文本）；
//! - 缓存按 origin 共享，7 天有效期，手动刷新可强制绕过；删除网址后按引用清理。

use std::io::Cursor;
use std::path::{Path, PathBuf};
use std::sync::{Condvar, Mutex, OnceLock};
use std::time::Instant;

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
/// HTML 只读取头部前缀，避免把整页文档读进内存（大页面不再整包拒绝）。
const MAX_HTML_BYTES: u64 = 128 * 1024;
/// Web App Manifest 上限（只取图标声明，不下载图标本身）。
const MAX_MANIFEST_BYTES: u64 = 256 * 1024;
/// 后端同时进行的图标网络请求上限（跨窗口共享）。
const MAX_CONCURRENT: usize = 4;
/// 单次完整图标发现任务最多尝试的声明候选数（根目录回退另有独立名额）。
const MAX_CANDIDATES: usize = 6;
/// 单次图标发现的总耗时预算（候选请求各自的 20s 超时不能叠加成无限等待）。
const FAVICON_BUDGET_SECS: u64 = 25;
/// 解码校验的最大像素边长（防止解压炸弹）。
const MAX_ICON_DIMENSION: u32 = 4096;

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
    let sniffed = sniff_image_mime(&bytes)?;
    let (normalized, mime) = normalize_decodable_icon(&bytes, sniffed)?;
    if mime != meta.mime {
        return None;
    }
    Some(WebsiteFavicon {
        data_url: data_url(mime, &normalized),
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

/// 只接受安全栅格图；魔数正确还必须真正解码：损坏文件 / 伪造头 / 解压炸弹一律拒绝。
///
/// 返回规范化后的 `(bytes, mime)`：ICO 内最大的 PNG 子图会被单独取出
/// （WebView 对 `image/x-icon` 的渲染不一致，PNG 子图更可靠）。
fn normalize_decodable_icon(bytes: &[u8], mime: &'static str) -> Option<(Vec<u8>, &'static str)> {
    if mime == "image/x-icon" {
        return normalize_ico(bytes);
    }
    decode_dimensions(bytes).map(|_| (bytes.to_vec(), mime))
}

fn decode_dimensions(bytes: &[u8]) -> Option<(u32, u32)> {
    let cursor = Cursor::new(bytes);
    let mut reader = image::ImageReader::new(cursor).with_guessed_format().ok()?;
    let mut limits = image::Limits::default();
    limits.max_image_width = Some(MAX_ICON_DIMENSION);
    limits.max_image_height = Some(MAX_ICON_DIMENSION);
    limits.max_alloc = Some(64 * 1024 * 1024);
    reader.limits(limits);
    let decoded = reader.decode().ok()?;
    let (width, height) = (decoded.width(), decoded.height());
    if width == 0 || height == 0 || width > MAX_ICON_DIMENSION || height > MAX_ICON_DIMENSION {
        return None;
    }
    Some((width, height))
}

/// 按面积降序选择能解码的 ICO 条目，保留 PNG 或仅含所选 DIB 的 ICO。
fn normalize_ico(bytes: &[u8]) -> Option<(Vec<u8>, &'static str)> {
    const HEADER: usize = 6;
    const ROW: usize = 16;
    if bytes.len() < HEADER || bytes[..4] != [0, 0, 1, 0] {
        return None;
    }
    let count = u16::from_le_bytes([bytes[4], bytes[5]]) as usize;
    let directory_end = HEADER + count * ROW;
    if count == 0 || count > 64 || directory_end > bytes.len() {
        return None;
    }
    let dimension = |value: u8| if value == 0 { 256 } else { u32::from(value) };
    let mut candidates: Vec<_> = bytes[HEADER..directory_end].chunks_exact(ROW).collect();
    candidates.sort_by_key(|row| std::cmp::Reverse(dimension(row[0]) * dimension(row[1])));
    for row in candidates {
        let size = u32::from_le_bytes(row[8..12].try_into().ok()?) as usize;
        let offset = u32::from_le_bytes(row[12..16].try_into().ok()?) as usize;
        if size == 0 || offset < directory_end {
            continue;
        }
        let Some(data) = offset
            .checked_add(size)
            .and_then(|end| bytes.get(offset..end))
        else {
            continue;
        };
        let expected = (dimension(row[0]), dimension(row[1]));
        if data.starts_with(b"\x89PNG\r\n\x1a\n") {
            if decode_dimensions(data) == Some(expected) {
                return Some((data.to_vec(), "image/png"));
            }
        } else {
            let mut icon = Vec::with_capacity(HEADER + ROW + size);
            icon.extend_from_slice(&[0, 0, 1, 0, 1, 0]);
            icon.extend_from_slice(&row[..12]);
            icon.extend_from_slice(&((HEADER + ROW) as u32).to_le_bytes());
            icon.extend_from_slice(data);
            if decode_dimensions(&icon) == Some(expected) {
                return Some((icon, "image/x-icon"));
            }
        }
    }
    None
}

/// 从 HTML 中提取候选图标地址：普通 icon 优先，其次 apple-touch-icon。
///
/// - 支持属性顺序、单/双引号与无引号写法；
/// - 相对路径以文档 `<base href>`（若有）或重定向后的最终 URL 为基准；
/// - 不在这里截断：截断策略由 `fetch` 统一执行，保证 `/favicon.ico` 有独立名额；
/// - 只解析 `<head>` 前缀（调用方用 `get_prefix` 限量读取）。
pub fn extract_icon_candidates(html: &str, base: &reqwest::Url) -> Vec<reqwest::Url> {
    let effective = document_base(html, base);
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
        // SVG 声明不进入候选：后端没有可信栅格化流程时保持拒绝策略。
        let svg_type = attr_value(tag, "type")
            .is_some_and(|value| value.trim().eq_ignore_ascii_case("image/svg+xml"));
        if !href.trim().is_empty() && !is_mask && !svg_type && (is_icon || is_apple) {
            if let Some(url) = resolve_icon_url(&effective, &href) {
                if !url.path().to_ascii_lowercase().ends_with(".svg") {
                    if is_icon {
                        primary.push(url);
                    } else {
                        apple.push(url);
                    }
                }
            }
        }
        pos = end;
    }
    primary.extend(apple);
    primary
}

/// 文档声明的 `<base href>`：解析失败时回退到响应最终地址。
fn document_base(html: &str, base: &reqwest::Url) -> reqwest::Url {
    let lower = html.to_ascii_lowercase();
    let Some(start) = lower.find("<base") else {
        return base.clone();
    };
    let Some(offset) = lower[start..].find('>') else {
        return base.clone();
    };
    let tag = &html[start..start + offset + 1];
    let Some(href) = attr_value(tag, "href") else {
        return base.clone();
    };
    base.join(href.trim()).unwrap_or_else(|_| base.clone())
}

/// Web App Manifest 地址（`rel="manifest"`）；没有声明返回 None。
pub fn extract_manifest_url(html: &str, base: &reqwest::Url) -> Option<reqwest::Url> {
    let effective = document_base(html, base);
    let lower = html.to_ascii_lowercase();
    let mut pos = 0usize;
    while let Some(found) = lower[pos..].find("<link") {
        let start = pos + found;
        let end = start + lower[start..].find('>')?;
        let tag = &html[start..end + 1];
        let rel = attr_value(tag, "rel")
            .unwrap_or_default()
            .to_ascii_lowercase();
        if rel.split_whitespace().any(|token| token == "manifest") {
            if let Some(href) = attr_value(tag, "href") {
                if let Some(url) = resolve_icon_url(&effective, &href) {
                    return Some(url);
                }
            }
        }
        pos = end + 1;
    }
    None
}

/// 解析 Manifest 的 `icons[]`：按声明尺寸从大到小返回候选。
///
/// 只接受 http/https；跳过 `image/svg+xml` 与 `.svg`（保持 SVG 拒绝策略），
/// 单个 manifest 最多取 4 个候选，避免把发现任务拖成全量下载。
pub fn parse_manifest_icons(json: &str, manifest_url: &reqwest::Url) -> Vec<reqwest::Url> {
    let Ok(value) = serde_json::from_str::<serde_json::Value>(json) else {
        return Vec::new();
    };
    let Some(icons) = value.get("icons").and_then(|icons| icons.as_array()) else {
        return Vec::new();
    };
    let mut scored: Vec<(u32, reqwest::Url)> = Vec::new();
    for icon in icons {
        let Some(src) = icon.get("src").and_then(|src| src.as_str()) else {
            continue;
        };
        let icon_type = icon
            .get("type")
            .and_then(|t| t.as_str())
            .unwrap_or("")
            .to_ascii_lowercase();
        if icon_type.contains("svg") || src.to_ascii_lowercase().contains(".svg") {
            continue;
        }
        let size = icon
            .get("sizes")
            .and_then(|sizes| sizes.as_str())
            .unwrap_or("")
            .split_whitespace()
            .filter_map(|entry| entry.split('x').next())
            .filter_map(|width| width.parse::<u32>().ok())
            .max()
            .unwrap_or(0);
        if let Some(url) = resolve_icon_url(manifest_url, src) {
            scored.push((size, url));
        }
    }
    scored.sort_by(|a, b| b.0.cmp(&a.0));
    scored.into_iter().take(4).map(|(_, url)| url).collect()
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

/// 生成实际尝试列表：声明候选去重后占 `max_candidates - 1`，`/favicon.ico`
/// 始终占用最后一个独立名额。
///
/// 这是 7.1 的回归点：旧实现先截断声明候选、再追加根目录、最后又整体截断，
/// 6 个声明全部失败时根目录永远不会被请求。
fn plan_icon_attempts(
    candidates: Vec<reqwest::Url>,
    base: &reqwest::Url,
    max_candidates: usize,
) -> Vec<reqwest::Url> {
    let root = base
        .join("/favicon.ico")
        .ok()
        .filter(|url| matches!(url.scheme(), "http" | "https"));
    let mut declared: Vec<reqwest::Url> = candidates;
    for candidate in &mut declared {
        candidate.set_fragment(None);
    }
    if let Some(root) = &root {
        declared.retain(|candidate| candidate.as_str() != root.as_str());
    }
    let mut seen = std::collections::HashSet::new();
    declared.retain(|candidate| seen.insert(candidate.as_str().to_string()));
    let quota = if root.is_some() {
        max_candidates.saturating_sub(1)
    } else {
        max_candidates
    };
    let mut attempts: Vec<reqwest::Url> = declared.into_iter().take(quota).collect();
    if let Some(root) = root {
        attempts.push(root);
    }
    attempts
}

/// 获取网站图标：命中缓存直接返回；否则按声明 → Manifest → `/favicon.ico` 顺序安全抓取。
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

    let started = Instant::now();
    let mut download = url_download::FaviconDownload::new(
        force,
        started + std::time::Duration::from_secs(FAVICON_BUDGET_SECS),
    );
    // HTML 抓取失败不直接失败：仍尝试同 origin 的 /favicon.ico（很多站点拒绝整页抓取）。
    // 使用 `get_prefix`：大页面只读 head 前缀，不再因整页超过上限而整包拒绝。
    let html = download
        .get_prefix(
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
    let html_text = html
        .as_ref()
        .map(|fetched| String::from_utf8_lossy(&fetched.bytes).into_owned());

    let (bytes, mime, source_url) = discover_icon(
        html_text.as_deref(),
        &base,
        started,
        |url, accept, max_bytes, what| download.get(url, accept, max_bytes, what),
    )?;
    let fetched_at = write_cache(cache_dir, &origin, mime, &source_url, &bytes)
        .unwrap_or_else(crate::agents::now_iso);
    Ok(WebsiteFavicon {
        data_url: data_url(mime, &bytes),
        mime: mime.to_string(),
        source_url,
        fetched_at,
        cached: false,
    })
}

fn discover_icon(
    html_text: Option<&str>,
    base: &reqwest::Url,
    started: Instant,
    mut get: impl FnMut(&reqwest::Url, &str, u64, &str) -> AppResult<url_download::Fetched>,
) -> AppResult<(Vec<u8>, &'static str, String)> {
    let candidates = html_text
        .map(|text| extract_icon_candidates(text, base))
        .unwrap_or_default();
    let mut manifest_url = html_text.and_then(|text| extract_manifest_url(text, base));
    // 根目录回退保留独立名额：前面的声明候选再多也不能把它挤出尝试列表。
    let mut attempts: std::collections::VecDeque<_> =
        plan_icon_attempts(candidates, base, MAX_CANDIDATES).into();
    let mut seen = std::collections::HashSet::new();
    let mut last_error: Option<String> = None;
    let mut tried = 0usize;
    while let Some(candidate) = attempts.pop_front() {
        if started.elapsed().as_secs() >= FAVICON_BUDGET_SECS {
            last_error = Some("图标发现超过总耗时预算".into());
            break;
        }
        // 走到根回退前才按需读取一次 Manifest，避免清单超时抢占可用 HTML 图标的预算。
        if attempts.is_empty() && tried < MAX_CANDIDATES - 1 {
            if let Some(manifest_url) = manifest_url.take() {
                if let Ok(manifest) = get(
                    &manifest_url,
                    "application/manifest+json,application/json",
                    MAX_MANIFEST_BYTES,
                    "网站图标清单",
                ) {
                    attempts = plan_icon_attempts(
                        parse_manifest_icons(
                            &String::from_utf8_lossy(&manifest.bytes),
                            &manifest.final_url,
                        ),
                        base,
                        MAX_CANDIDATES,
                    )
                    .into();
                } else {
                    attempts.push_back(candidate);
                }
                continue;
            }
        }
        if (!attempts.is_empty() && tried >= MAX_CANDIDATES - 1)
            || !seen.insert(candidate.as_str().to_string())
        {
            continue;
        }
        tried += 1;
        let fetched = match get(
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
        let Some(sniffed) = sniff_image_mime(&fetched.bytes) else {
            last_error = Some("网站返回的内容不是受支持的图片格式".into());
            continue;
        };
        // 魔数正确不等于可显示：必须真实解码，并拒绝损坏文件与解压炸弹。
        let Some((bytes, mime)) = normalize_decodable_icon(&fetched.bytes, sniffed) else {
            last_error = Some("图片已损坏或尺寸超出安全上限".into());
            continue;
        };
        if bytes.len() as u64 > MAX_ICON_BYTES {
            last_error = Some("图片超过体积上限".into());
            continue;
        }
        let source_url = fetched.final_url.as_str().to_string();
        return Ok((bytes, mime, source_url));
    }

    Err(AppError::Unavailable(format!(
        "网站图标不可用{}",
        last_error
            .map(|reason| format!("（尝试 {tried} 个候选）：{reason}"))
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
mod tests;
