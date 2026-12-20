//! Windows 任务栏固定项：读取 `%APPDATA%\Microsoft\Internet Explorer\Quick Launch\
//! User Pinned\TaskBar\*.lnk`，作为桌面壳层「已固定」与 Dock 固定磁贴的唯一来源。
//!
//! - 只用公开文件系统目录，不注入 Explorer、不读未公开二进制；
//! - 顺序按快捷方式创建时间升序（近似 Windows 任务栏从左到右的固定顺序）；
//! - 目标 exe 解析优先复用 `app_icons::resolve_shortcut`（IShellLinkW），失败时回退
//!   `lnk` 解析库；仍无法解析的快捷方式保留为「仅快捷方式」项（点击用 ShellExecute
//!   打开 .lnk），保证数量与 Windows 任务栏固定项一致。

use std::path::Path;

/// 任务栏固定快捷方式目标 id 前缀（未匹配到 Task Dock 应用库目标时使用）。
pub const WINPIN_TARGET_PREFIX: &str = "winpin:";

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct TaskbarPin {
    /// 任务栏固定目录内的 .lnk 文件名（稳定 key，同时用于拼接 target_id）。
    pub key: String,
    pub shortcut_path: String,
    pub display_name: String,
    /// 解析出的真实 exe；空字符串表示只能通过快捷方式本身启动。
    pub exe_path: String,
    pub launch_args: String,
    pub working_dir: String,
}

/// 生成未匹配应用库目标的壳层 target_id。
pub fn pin_target_id(key: &str) -> String {
    format!("{WINPIN_TARGET_PREFIX}{key}")
}

/// 从 target_id 提取任务栏固定快捷方式 key。
pub fn pin_key_from_target_id(target_id: &str) -> Option<&str> {
    target_id
        .strip_prefix(WINPIN_TARGET_PREFIX)
        .map(str::trim)
        .filter(|key| !key.is_empty())
}

#[cfg(windows)]
fn taskbar_pin_dir() -> Option<std::path::PathBuf> {
    let appdata = std::env::var_os("APPDATA")?;
    Some(
        std::path::PathBuf::from(appdata)
            .join(r"Microsoft\Internet Explorer\Quick Launch\User Pinned\TaskBar"),
    )
}

#[cfg(windows)]
fn windir_explorer() -> String {
    let windir = std::env::var("WINDIR").unwrap_or_else(|_| r"C:\Windows".to_string());
    format!(
        r"{}\explorer.exe",
        windir.trim_end_matches(|c| c == '\\' || c == '/')
    )
}

/// 目录签名：快捷方式文件名 + 创建/修改时间；用于缓存命中与变更检测（不读 COM）。
#[cfg(windows)]
fn dir_signature(dir: &Path) -> Option<u64> {
    use std::collections::hash_map::DefaultHasher;
    use std::hash::{Hash, Hasher};

    let entries = std::fs::read_dir(dir).ok()?;
    let mut rows: Vec<(String, u64, u64)> = Vec::new();
    for entry in entries.flatten() {
        let path = entry.path();
        let is_lnk = path
            .extension()
            .map(|ext| ext.eq_ignore_ascii_case("lnk"))
            .unwrap_or(false);
        if !is_lnk {
            continue;
        }
        let Some(name) = path.file_name().and_then(|s| s.to_str()) else {
            continue;
        };
        let Ok(meta) = entry.metadata() else {
            continue;
        };
        let created = meta
            .created()
            .ok()
            .and_then(|time| time.duration_since(std::time::UNIX_EPOCH).ok())
            .map(|d| d.as_nanos() as u64)
            .unwrap_or(0);
        let modified = meta
            .modified()
            .ok()
            .and_then(|time| time.duration_since(std::time::UNIX_EPOCH).ok())
            .map(|d| d.as_nanos() as u64)
            .unwrap_or(0);
        rows.push((name.to_string(), created, modified));
    }
    rows.sort_by(|a, b| a.0.to_lowercase().cmp(&b.0.to_lowercase()));
    let mut hasher = DefaultHasher::new();
    rows.hash(&mut hasher);
    Some(hasher.finish())
}

/// 进程内缓存：目录签名未变化时复用上次解析结果，供 Dock 定时刷新低成本调用。
#[cfg(windows)]
static PIN_CACHE: std::sync::OnceLock<std::sync::Mutex<Option<(u64, Vec<TaskbarPin>)>>> =
    std::sync::OnceLock::new();

/// 读取当前用户的 Windows 任务栏固定项。
/// 返回 `None` 表示目录不可用（非 Windows / 无 APPDATA / 读取失败），调用方应回退旧逻辑；
/// 返回 `Some(vec![])` 表示目录存在但当前没有任何固定项。
#[cfg(windows)]
pub fn list_taskbar_pins() -> Option<Vec<TaskbarPin>> {
    let dir = taskbar_pin_dir()?;
    if !dir.is_dir() {
        return None;
    }
    let signature = dir_signature(&dir)?;
    let cache = PIN_CACHE.get_or_init(|| std::sync::Mutex::new(None));
    if let Ok(guard) = cache.lock() {
        if let Some((cached_signature, pins)) = guard.as_ref() {
            if *cached_signature == signature {
                return Some(pins.clone());
            }
        }
    }
    let pins = read_pins_from_dir(&dir)?;
    if let Ok(mut guard) = cache.lock() {
        *guard = Some((signature, pins.clone()));
    }
    Some(pins)
}

#[cfg(windows)]
fn read_pins_from_dir(dir: &Path) -> Option<Vec<TaskbarPin>> {
    let entries = std::fs::read_dir(dir).ok()?;
    let mut links: Vec<(Option<std::time::SystemTime>, String, std::path::PathBuf)> = Vec::new();
    for entry in entries.flatten() {
        let path = entry.path();
        let is_lnk = path
            .extension()
            .map(|ext| ext.eq_ignore_ascii_case("lnk"))
            .unwrap_or(false);
        if !is_lnk {
            continue;
        }
        let Some(file_name) = path.file_name().and_then(|s| s.to_str()) else {
            continue;
        };
        if file_name.trim().is_empty() {
            continue;
        }
        let created = entry.metadata().ok().and_then(|meta| meta.created().ok());
        links.push((created, file_name.to_string(), path));
    }
    // 创建时间升序近似 Windows 任务栏固定顺序；同时间按文件名稳定排序。
    links.sort_by(|a, b| {
        a.0.cmp(&b.0)
            .then_with(|| a.1.to_lowercase().cmp(&b.1.to_lowercase()))
    });
    Some(
        links
            .into_iter()
            .filter_map(|(_, key, path)| read_pin(&path, &key))
            .collect(),
    )
}

#[cfg(windows)]
fn read_pin(path: &Path, key: &str) -> Option<TaskbarPin> {
    let lnk_str = path.to_string_lossy().to_string();
    let mut target = String::new();
    let mut launch_args = String::new();
    let mut working_dir = String::new();

    if let Some((resolved_target, args, cwd)) =
        crate::navigation::app_icons::resolve_shortcut(&lnk_str)
    {
        target = resolved_target.trim().to_string();
        launch_args = args.trim().to_string();
        working_dir = cwd.trim().to_string();
    }

    if target.is_empty() {
        let fallback = std::panic::catch_unwind(|| lnk::ShellLink::open(path).ok()).ok().flatten();
        if let Some(sl) = fallback {
            if let Some(li) = sl.link_info().as_ref() {
                if let Some(local) = li.local_base_path().as_ref() {
                    target = local.trim().to_string();
                }
            }
            if target.is_empty() {
                if let Some(relative) = sl.relative_path().as_ref() {
                    target = relative.trim().to_string();
                }
            }
            launch_args = sl
                .arguments()
                .as_ref()
                .map(|s| s.trim().to_string())
                .unwrap_or_default();
            working_dir = sl
                .working_dir()
                .as_ref()
                .map(|s| s.trim().to_string())
                .unwrap_or_default();
        }
    }

    let display_name = path
        .file_stem()
        .map(|stem| stem.to_string_lossy().trim().to_string())
        .filter(|name| !name.is_empty())
        .unwrap_or_else(|| key.trim_end_matches(".lnk").trim().to_string());

    // 文件资源管理器是 shell 命名空间链接，IShellLinkW 的 GetPath 可能为空；
    // 用系统 explorer.exe 作为图标/运行态身份，实际启动仍走快捷方式本身。
    if target.is_empty()
        && (key.eq_ignore_ascii_case("File Explorer.lnk") || display_name == "文件资源管理器")
    {
        target = windir_explorer();
    }

    if target.is_empty() && launch_args.is_empty() && !path.is_file() {
        return None;
    }

    let working_dir = if !working_dir.is_empty() && Path::new(&working_dir).is_dir() {
        working_dir
    } else {
        String::new()
    };

    Some(TaskbarPin {
        key: key.to_string(),
        shortcut_path: lnk_str,
        display_name,
        exe_path: target,
        launch_args,
        working_dir,
    })
}

#[cfg(not(windows))]
pub fn list_taskbar_pins() -> Option<Vec<TaskbarPin>> {
    None
}

/// 按快捷方式 key 启动 Windows 任务栏固定项（ShellExecuteW 打开 .lnk）。
/// 只允许打开任务栏固定目录内真实存在的 .lnk，避免把任意路径当命令执行。
#[cfg(windows)]
pub fn launch_pin_by_key(key: &str) -> Result<(), String> {
    use windows_sys::Win32::UI::Shell::ShellExecuteW;
    use windows_sys::Win32::UI::WindowsAndMessaging::SW_SHOWNORMAL;

    if key.trim().is_empty()
        || key
            .chars()
            .any(|c| c == '\\' || c == '/' || c == '\0')
        || !key.to_ascii_lowercase().ends_with(".lnk")
    {
        return Err("无效的固定项快捷方式".into());
    }
    let dir = taskbar_pin_dir().ok_or_else(|| "找不到 Windows 任务栏固定目录".to_string())?;
    let path = dir.join(key);
    if !path.is_file() {
        return Err("该应用已不在 Windows 任务栏固定列表中".into());
    }
    let operation: Vec<u16> = "open".encode_utf16().chain(std::iter::once(0)).collect();
    let target: Vec<u16> = path
        .to_string_lossy()
        .encode_utf16()
        .chain(std::iter::once(0))
        .collect();
    let result = unsafe {
        ShellExecuteW(
            std::ptr::null_mut(),
            operation.as_ptr(),
            target.as_ptr(),
            std::ptr::null(),
            std::ptr::null(),
            SW_SHOWNORMAL,
        )
    };
    if result as isize > 32 {
        Ok(())
    } else {
        Err(format!("启动固定应用失败（ShellExecute={}）", result as isize))
    }
}

#[cfg(not(windows))]
pub fn launch_pin_by_key(_key: &str) -> Result<(), String> {
    Err("仅 Windows 支持启动任务栏固定应用".into())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn winpin_prefix_roundtrip_and_validation() {
        assert_eq!(pin_target_id("微信.lnk"), "winpin:微信.lnk");
        assert_eq!(pin_key_from_target_id("winpin:微信.lnk"), Some("微信.lnk"));
        assert_eq!(pin_key_from_target_id("winpin:  "), None);
        assert_eq!(pin_key_from_target_id("wechat"), None);
    }

    #[cfg(windows)]
    #[test]
    fn real_taskbar_pin_dir_reads_safely() {
        if let Some(pins) = list_taskbar_pins() {
            println!("taskbar_pins count={}", pins.len());
            for pin in &pins {
                assert!(!pin.key.is_empty());
                assert!(pin.key.to_ascii_lowercase().ends_with(".lnk"));
                assert!(!pin.display_name.is_empty());
                println!("  pin {:?} => exe {:?}", pin.key, pin.exe_path);
            }
        }
    }
}