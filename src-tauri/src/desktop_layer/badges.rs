//! 桌面图标第三方叠标（Windows Shell overlay）：快捷方式小箭头、云同步状态等。
//!
//! 只读调用 Shell，不自行绘制假角标；Shell 未返回叠标索引时返回空。结果缓存按
//! `规范化路径 + 文件修改时间 + 短 TTL` 失效，`force` 用于手动刷新时跳过缓存。

use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Mutex, OnceLock};
use std::time::{SystemTime, UNIX_EPOCH};

use crate::desktop_layer::desktop_layout::{normalize_path_key, path_under_root};
use crate::error::{AppError, AppResult};

/// 单次最多查询的桌面项数量（与桌面枚举上限同量级）。
pub const MAX_BADGES: usize = 200;
const CACHE_CAP: usize = 256;
const CACHE_TTL_MS: u64 = 5000;

struct CacheEntry {
    stamp: i64,
    overlay: Option<String>,
    fetched_ms: u64,
    inserted: u64,
}

fn cache() -> &'static Mutex<HashMap<String, CacheEntry>> {
    static CACHE: OnceLock<Mutex<HashMap<String, CacheEntry>>> = OnceLock::new();
    CACHE.get_or_init(|| Mutex::new(HashMap::new()))
}

fn cache_seq() -> u64 {
    static SEQ: AtomicU64 = AtomicU64::new(1);
    SEQ.fetch_add(1, Ordering::Relaxed)
}

fn now_ms() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|value| value.as_millis() as u64)
        .unwrap_or(0)
}

fn stamp_ms(path: &Path) -> i64 {
    std::fs::metadata(path)
        .ok()
        .and_then(|meta| meta.modified().ok())
        .and_then(|time| time.duration_since(UNIX_EPOCH).ok())
        .map(|duration| duration.as_millis().min(i64::MAX as u128) as i64)
        .unwrap_or(0)
}

/// 校验请求路径：绝对路径、位于桌面目录内、去重、数量上限；任一项非法整表拒绝。
fn validate_badge_paths(paths: &[String], roots: &[PathBuf]) -> AppResult<Vec<(String, PathBuf)>> {
    if paths.len() > MAX_BADGES {
        return Err(AppError::Validation(format!(
            "桌面角标一次最多查询 {MAX_BADGES} 项"
        )));
    }
    let mut out = Vec::with_capacity(paths.len());
    let mut seen = HashMap::new();
    for raw in paths {
        let validated = crate::file_workspace::validate_abs_path(raw)?;
        let key = normalize_path_key(&validated.to_string_lossy());
        if !roots.iter().any(|root| path_under_root(&key, root)) {
            return Err(AppError::Validation(format!(
                "路径不在桌面目录内：{raw}"
            )));
        }
        if seen.insert(key.clone(), ()).is_some() {
            return Err(AppError::Validation("桌面角标请求包含重复路径".into()));
        }
        out.push((key, validated));
    }
    Ok(out)
}

fn insert_cache(key: String, entry: CacheEntry) {
    let mut guard = cache().lock().unwrap_or_else(|poisoned| poisoned.into_inner());
    if !guard.contains_key(&key) && guard.len() >= CACHE_CAP {
        if let Some(oldest) = guard
            .iter()
            .min_by_key(|(_, value)| value.inserted)
            .map(|(key, _)| key.clone())
        {
            guard.remove(&oldest);
        }
    }
    guard.insert(key, entry);
}

fn lookup_cache(key: &str, stamp: i64, now: u64) -> Option<Option<String>> {
    let guard = cache().lock().unwrap_or_else(|poisoned| poisoned.into_inner());
    let entry = guard.get(key)?;
    if entry.stamp == stamp && now.saturating_sub(entry.fetched_ms) < CACHE_TTL_MS {
        Some(entry.overlay.clone())
    } else {
        None
    }
}

/// 批量读取桌面项叠标：key 为规范化小写路径，value 为 PNG data URL；无叠标不返回。
pub fn collect_shell_badges(
    paths: &[String],
    roots: &[PathBuf],
    force: bool,
) -> AppResult<HashMap<String, String>> {
    let targets = validate_badge_paths(paths, roots)?;
    let mut out = HashMap::new();
    for (key, path) in targets {
        let stamp = stamp_ms(&path);
        let now = now_ms();
        let cached = if force {
            None
        } else {
            lookup_cache(&key, stamp, now)
        };
        let overlay = match cached {
            Some(value) => value,
            None => {
                let value = extract_overlay(&path);
                insert_cache(
                    key.clone(),
                    CacheEntry {
                        stamp,
                        overlay: value.clone(),
                        fetched_ms: now_ms(),
                        inserted: cache_seq(),
                    },
                );
                value
            }
        };
        if let Some(url) = overlay {
            out.insert(key, url);
        }
    }
    Ok(out)
}

#[cfg(windows)]
fn extract_overlay(path: &Path) -> Option<String> {
    use windows_sys::Win32::Storage::FileSystem::FILE_ATTRIBUTE_NORMAL;
    use windows_sys::Win32::UI::Shell::{
        SHGetFileInfoW, SHFILEINFOW, SHGFI_ICON, SHGFI_LARGEICON, SHGFI_SYSICONINDEX,
    };
    use windows_sys::Win32::UI::WindowsAndMessaging::DestroyIcon;

    // SHGFI_ADDOVERLAYS：让 Shell 把快捷方式箭头 / 同步状态等叠标合成进 HICON；
    // SHGFI_OVERLAYINDEX：iIcon 高字节为叠标索引，0 表示没有叠标（不返回基础图标）。
    const SHGFI_ADDOVERLAYS: u32 = 0x0000_0020;
    const SHGFI_OVERLAYINDEX: u32 = 0x0000_0040;

    let raw = path.to_string_lossy();
    let wide: Vec<u16> = raw.encode_utf16().chain(std::iter::once(0)).collect();
    unsafe {
        let mut info: SHFILEINFOW = std::mem::zeroed();
        let flags = SHGFI_ICON
            | SHGFI_LARGEICON
            | SHGFI_SYSICONINDEX
            | SHGFI_ADDOVERLAYS
            | SHGFI_OVERLAYINDEX;
        let ok = SHGetFileInfoW(
            wide.as_ptr(),
            FILE_ATTRIBUTE_NORMAL,
            &mut info,
            std::mem::size_of::<SHFILEINFOW>() as u32,
            flags,
        );
        if ok == 0 {
            return None;
        }
        let overlay_index = ((info.iIcon >> 24) & 0xFF) as u8;
        let icon = info.hIcon;
        let result = if overlay_index != 0 && !icon.is_null() {
            crate::navigation::app_icons::hicon_png_data_url(icon)
        } else {
            None
        };
        if !icon.is_null() {
            DestroyIcon(icon);
        }
        result
    }
}

#[cfg(not(windows))]
fn extract_overlay(_path: &Path) -> Option<String> {
    None
}

#[cfg(test)]
mod tests {
    use super::*;

    struct TempDir(PathBuf);

    impl TempDir {
        fn new() -> Self {
            let path = std::env::temp_dir().join(format!(
                "taskdock-layer-badges-{}",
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
    fn validate_badge_paths_rejects_outside_duplicate_and_overflow() {
        let dir = TempDir::new();
        let desktop = dir.0.join("Desktop");
        std::fs::create_dir_all(&desktop).unwrap();
        let file = desktop.join("readme.md");
        std::fs::write(&file, "hello").unwrap();
        let roots = vec![desktop.clone()];
        let raw = file.to_string_lossy().to_string();

        let validated = validate_badge_paths(&[raw.clone()], &roots).expect("合法路径");
        assert_eq!(validated.len(), 1);
        assert!(validated[0].0.ends_with("readme.md"));

        assert!(validate_badge_paths(&[raw.clone(), raw.clone()], &roots).is_err());
        let outside = dir.0.join("elsewhere.txt");
        assert!(
            validate_badge_paths(&[outside.to_string_lossy().to_string()], &roots).is_err()
        );
        let too_many: Vec<String> = (0..=MAX_BADGES)
            .map(|index| format!("{}\\f{index}.txt", desktop.display()))
            .collect();
        assert!(validate_badge_paths(&too_many, &roots).is_err());
    }

    #[test]
    fn lookup_cache_expires_with_ttl_and_respects_stamp() {
        let key = "c:\\users\\demo\\desktop\\a.txt".to_string();
        insert_cache(
            key.clone(),
            CacheEntry {
                stamp: 10,
                overlay: Some("data:image/png;base64,AA==".into()),
                fetched_ms: 1000,
                inserted: 1,
            },
        );
        assert_eq!(
            lookup_cache(&key, 10, 4000),
            Some(Some("data:image/png;base64,AA==".into()))
        );
        assert_eq!(lookup_cache(&key, 11, 4000), None);
        assert_eq!(lookup_cache(&key, 10, 7000), None);
    }

    #[cfg(windows)]
    #[test]
    #[ignore = "需要真实 Shell overlay（.lnk / 同步文件），通过 TASK_DOCK_BADGE_TEST_PATH 指定路径后手动运行"]
    fn live_shell_overlay_returns_png_data_url() {
        let Some(path) = std::env::var_os("TASK_DOCK_BADGE_TEST_PATH").map(PathBuf::from) else {
            eprintln!("未设置 TASK_DOCK_BADGE_TEST_PATH，跳过 live shell overlay 验证");
            return;
        };
        let overlay = extract_overlay(&path).expect("指定路径应返回 Shell 叠标 PNG data URL");
        assert!(overlay.starts_with("data:image/png;base64,"));
    }
}