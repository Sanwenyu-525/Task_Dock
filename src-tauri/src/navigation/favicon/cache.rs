//! 图标缓存：按 origin 落盘、读取校验、过期判断与删除清理。
//!
//! 缓存文件与元数据同目录（`favicon-cache/<sha256>.bin|json`），写入先临时文件
//! 再原子重命名；读取时重新做魔数与解码校验，损坏/超限/过期一律视为未命中。

use std::path::{Path, PathBuf};

use base64::Engine as _;
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};

use super::image::{normalize_decodable_icon, sniff_image_mime};
use super::{origin_of, WebsiteFavicon, CACHE_TTL_SECS, MAX_ICON_BYTES};
use crate::db::Db;
use crate::error::AppError;
use crate::shelf::url_download;
#[derive(Debug, Clone, Serialize, Deserialize)]
pub(super) struct CacheMeta {
    pub(super) origin: String,
    pub(super) mime: String,
    pub(super) source_url: String,
    pub(super) fetched_at: String,
    pub(super) bytes: u64,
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

pub(super) fn cache_paths(cache_dir: &Path, origin: &str) -> (PathBuf, PathBuf) {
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
pub(super) fn read_cache(cache_dir: &Path, origin: &str) -> Option<WebsiteFavicon> {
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
pub(super) fn write_cache(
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

pub(super) fn data_url(mime: &str, bytes: &[u8]) -> String {
    format!(
        "data:{};base64,{}",
        mime,
        base64::engine::general_purpose::STANDARD.encode(bytes)
    )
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
