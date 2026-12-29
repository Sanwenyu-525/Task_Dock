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
    collect_badge_batch(targets, force)
}

#[cfg(not(windows))]
fn collect_badge_batch(
    targets: Vec<(String, PathBuf)>,
    force: bool,
) -> AppResult<HashMap<String, String>> {
    Ok(collect_validated_badges(targets, force))
}

#[cfg(windows)]
#[derive(Debug, PartialEq, Eq)]
enum BadgeComDisposition {
    Own,
    ChangedMode,
    Failed,
}

#[cfg(windows)]
fn badge_com_disposition(hr: windows::core::HRESULT) -> BadgeComDisposition {
    if hr.is_ok() {
        BadgeComDisposition::Own
    } else if hr == windows::Win32::Foundation::RPC_E_CHANGED_MODE {
        BadgeComDisposition::ChangedMode
    } else {
        BadgeComDisposition::Failed
    }
}

#[cfg(windows)]
struct BadgeApartment;

#[cfg(windows)]
impl Drop for BadgeApartment {
    fn drop(&mut self) {
        unsafe { windows::Win32::System::Com::CoUninitialize() };
    }
}

#[cfg(windows)]
fn begin_badge_sta() -> BadgeComDisposition {
    use windows::Win32::System::Com::{CoInitializeEx, COINIT_APARTMENTTHREADED};
    badge_com_disposition(unsafe { CoInitializeEx(None, COINIT_APARTMENTTHREADED) })
}

#[cfg(windows)]
fn collect_badge_batch(
    targets: Vec<(String, PathBuf)>,
    force: bool,
) -> AppResult<HashMap<String, String>> {
    match begin_badge_sta() {
        BadgeComDisposition::Own => {
            // Each successful initialization (S_OK or S_FALSE) is balanced.
            let _apartment = BadgeApartment;
            Ok(collect_validated_badges(targets, force))
        }
        BadgeComDisposition::ChangedMode => {
            // Tauri uses a shared blocking pool; another job may already
            // have initialized MTA here. Do not uninitialize its apartment.
            // Retry the entire validated batch on one fresh STA thread,
            // never create a thread per desktop item.
            std::thread::Builder::new()
                .name("desktop-layer-badges-sta".into())
                .spawn(move || {
                    if begin_badge_sta() != BadgeComDisposition::Own {
                        return Err(AppError::Agent("桌面角标 STA 初始化失败".into()));
                    }
                    let _apartment = BadgeApartment;
                    Ok(collect_validated_badges(targets, force))
                })
                .map_err(|e| AppError::Agent(format!("桌面角标线程启动失败: {e}")))?
                .join()
                .map_err(|_| AppError::Agent("桌面角标线程执行失败".into()))?
        }
        BadgeComDisposition::Failed => Err(AppError::Agent("桌面角标 COM 初始化失败".into())),
    }
}

fn collect_validated_badges(
    targets: Vec<(String, PathBuf)>,
    force: bool,
) -> HashMap<String, String> {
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
    out
}

/// Shell packs its one-based overlay slot into the high byte of iIcon.
/// The low 24 bits are the base application/file icon index, never a badge.
/// Missing/unavailable overlay data must remain absent rather than fall back
/// to a composed HICON (which would duplicate the main icon).
#[cfg(any(windows, test))]
fn read_overlay_slot<T>(packed_icon: i32, read: impl FnOnce(i32) -> Option<T>) -> Option<T> {
    let slot = ((packed_icon as u32) >> 24) as i32;
    if slot == 0 {
        return None;
    }
    read(slot)
}

#[cfg(windows)]
fn extract_overlay(path: &Path) -> Option<String> {
    use windows::Win32::UI::Controls::{IImageList, ILD_TRANSPARENT};
    use windows::Win32::UI::Shell::{SHGetImageList, SHIL_LARGE};
    use windows_sys::Win32::Storage::FileSystem::FILE_ATTRIBUTE_NORMAL;
    use windows_sys::Win32::UI::Shell::{
        SHGetFileInfoW, SHFILEINFOW, SHGFI_ICON, SHGFI_LARGEICON, SHGFI_SYSICONINDEX,
    };
    use windows_sys::Win32::UI::WindowsAndMessaging::DestroyIcon;

    // SHGFI_OVERLAYINDEX requires SHGFI_ICON. Shell's returned HICON can
    // contain the entire base icon plus overlay; only its packed index is
    // useful here. Fetch the actual overlay from the same-size system list.
    const SHGFI_ADDOVERLAYS: u32 = 0x0000_0020;
    const SHGFI_OVERLAYINDEX: u32 = 0x0000_0040;

    let raw = path.to_string_lossy();
    let wide: Vec<u16> = raw.encode_utf16().chain(std::iter::once(0)).collect();
    unsafe {
        // collect_badge_batch has already initialized the owning STA.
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
        // Never encode this composition; it is precisely the duplicate logo.
        if !info.hIcon.is_null() {
            DestroyIcon(info.hIcon);
        }
        if ok == 0 {
            return None;
        }

        read_overlay_slot(info.iIcon, |slot| {
            // SHGetImageList avoids reliance on HIMAGELIST_QueryInterface,
            // which is unavailable without the appropriate common-controls
            // activation context. IImageList releases the COM reference.
            let list: IImageList = SHGetImageList(SHIL_LARGE as i32).ok()?;
            let index = list.GetOverlayImage(slot).ok()?;
            if index < 0 {
                return None;
            }
            let icon = list.GetIcon(index, ILD_TRANSPARENT.0).ok()?;
            if icon.0.is_null() {
                return None;
            }
            let result = crate::navigation::app_icons::hicon_png_data_url(icon.0);
            DestroyIcon(icon.0);
            result
        })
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
    fn badge_com_initialization_distinguishes_owned_apartment_changed_mode_and_failure() {
        use windows::Win32::Foundation::{E_FAIL, RPC_E_CHANGED_MODE, S_FALSE, S_OK};
        assert_eq!(badge_com_disposition(S_OK), BadgeComDisposition::Own);
        assert_eq!(badge_com_disposition(S_FALSE), BadgeComDisposition::Own);
        assert_eq!(badge_com_disposition(RPC_E_CHANGED_MODE), BadgeComDisposition::ChangedMode);
        assert_eq!(badge_com_disposition(E_FAIL), BadgeComDisposition::Failed);
    }

    #[test]
    fn packed_base_icon_without_overlay_does_not_fetch_a_badge() {
        let icon = 0x00ab_cdef;
        let result: Option<()> = read_overlay_slot(icon, |_| panic!("base icon must not be used as a badge"));
        assert!(result.is_none());
    }

    #[test]
    fn packed_overlay_reads_the_one_based_slot_not_the_base_index() {
        let icon = 0x0200_0042;
        let result = read_overlay_slot(icon, |slot| {
            assert_eq!(slot, 2);
            Some("independent overlay")
        });
        assert_eq!(result, Some("independent overlay"));
    }

    #[test]
    fn unreadable_overlay_is_absent_instead_of_reusing_composed_icon() {
        let icon = 0x0300_00ff;
        let mut calls = 0;
        let result: Option<()> = read_overlay_slot(icon, |slot| {
            assert_eq!(slot, 3);
            calls += 1;
            None
        });
        assert_eq!(calls, 1);
        assert!(result.is_none());
    }

    #[cfg(windows)]
    #[test]
    #[ignore = "需要真实 Shell overlay（.lnk / 同步文件），通过 TASK_DOCK_BADGE_TEST_PATH 指定路径后手动运行"]
    fn live_shell_overlay_returns_png_data_url() {
        let Some(path) = std::env::var_os("TASK_DOCK_BADGE_TEST_PATH").map(PathBuf::from) else {
            eprintln!("未设置 TASK_DOCK_BADGE_TEST_PATH，跳过 live shell overlay 验证");
            return;
        };
        let key = normalize_path_key(&path.to_string_lossy());
        let overlay = collect_badge_batch(vec![(key.clone(), path)], true)
            .expect("Shell 叠标读取成功")
            .remove(&key)
            .expect("指定路径应返回 Shell 叠标 PNG data URL");
        assert!(overlay.starts_with("data:image/png;base64,"));
    }
}