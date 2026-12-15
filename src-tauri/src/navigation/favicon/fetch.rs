//! 抓取编排：并发额度、候选尝试、总耗时预算与 `/favicon.ico` 回退。

use std::path::Path;
use std::sync::{Condvar, Mutex, OnceLock};
use std::time::Instant;

use crate::error::{AppError, AppResult};
use crate::shelf::url_download;

use super::cache::{data_url, read_cache, write_cache};
use super::discover::{
    extract_icon_candidates, extract_manifest_url, parse_manifest_icons, plan_icon_attempts,
};
use super::image::{normalize_decodable_icon, sniff_image_mime};
use super::{
    origin_of, WebsiteFavicon, FAVICON_BUDGET_SECS, MAX_CANDIDATES, MAX_CONCURRENT, MAX_HTML_BYTES,
    MAX_ICON_BYTES, MAX_MANIFEST_BYTES,
};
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
    let mut html = download
        .get_prefix(
            &url,
            "text/html,application/xhtml+xml",
            MAX_HTML_BYTES,
            "网站",
        )
        .ok();
    // 页面本身 404/拒绝抓取时，退回同 origin 根页取图标声明：登录页、单页应用
    // 的子路由常没有独立 HTML，图标只声明在站点根页；只多花一次同源请求。
    if html.is_none() {
        if let Ok(root) = url.join("/") {
            if root != url {
                html = download
                    .get_prefix(
                        &root,
                        "text/html,application/xhtml+xml",
                        MAX_HTML_BYTES,
                        "网站",
                    )
                    .ok();
            }
        }
    }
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

pub(super) fn discover_icon(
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
