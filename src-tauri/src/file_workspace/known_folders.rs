//! Windows Known Folders：用系统 API 解析桌面、文档、下载、图片等真实位置。
//!
//! 语义边界：
//! - 只读解析，不创建目录、不回落 `%USERPROFILE%` 拼接；
//! - 每个 Known Folder 独立返回状态：API 失败、路径不存在、非目录、无权限都
//!   以 `available=false` + 稳定 `errorCode` 表达；仅 API 无法解析时 path 为 null；
//! - 中文/英文显示名只是默认文案，前端仍可按 `kind` 做本地化；
//! - 非 Windows 返回空列表，不引用 Windows 类型。

#[cfg(any(windows, test))]
use std::path::Path;

#[cfg(any(windows, test))]
mod service;

use serde::Serialize;

/// 稳定的来源标记；前端据此区分系统 API 与手工配置。
pub const SOURCE: &str = "windows_known_folder";

/// `FsKnownFolder` 的 Rust 侧契约（规范 §3.2）。
#[derive(Serialize, Clone, Debug, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct KnownFolder {
    /// 稳定 ID（与 `kind` 一一对应，不随显示语言变化）。
    pub id: &'static str,
    /// desktop / documents / downloads / pictures / music / videos / links / saved_games
    pub kind: &'static str,
    pub display_name: &'static str,
    /// API 失败或不可解析时为 `null`，绝不回落到猜测路径。
    pub path: Option<String>,
    /// 路径是否存在（目录或文件）。
    pub exists: bool,
    /// 是否存在且为目录；只有 true 时可直接作为导航目标。
    pub available: bool,
    pub source: &'static str,
    /// Retained last path for context only; stale folders cannot be opened.
    pub stale: bool,
    pub captured_at: i64,
    /// 稳定错误码；可用时为 `None`。
    #[serde(skip_serializing_if = "Option::is_none")]
    pub error_code: Option<String>,
}

/// 列出全部支持的 Known Folders；不可用项也保留，供 UI 展示原因而不是静默隐藏。
pub async fn list() -> Vec<KnownFolder> {
    #[cfg(windows)]
    {
        service::list().await
    }

    #[cfg(not(windows))]
    {
        Vec::new()
    }
}

#[cfg(windows)]
fn windows_folder_path(index: usize) -> Result<String, &'static str> {
    use windows::Win32::UI::Shell::{
        FOLDERID_Desktop, FOLDERID_Documents, FOLDERID_Downloads, FOLDERID_Links, FOLDERID_Music,
        FOLDERID_Pictures, FOLDERID_SavedGames, FOLDERID_Videos,
    };
    let ids = [
        FOLDERID_Desktop,
        FOLDERID_Documents,
        FOLDERID_Downloads,
        FOLDERID_Pictures,
        FOLDERID_Music,
        FOLDERID_Videos,
        FOLDERID_Links,
        FOLDERID_SavedGames,
    ];
    resolve(&ids[index])
}

/// App-independent per-user root for native recovery records shared by builds.
#[cfg(windows)]
pub(crate) fn local_app_data_path() -> Result<std::path::PathBuf, String> {
    resolve(&windows::Win32::UI::Shell::FOLDERID_LocalAppData)
        .map(std::path::PathBuf::from)
        .map_err(|error| format!("无法解析当前用户的 LocalAppData：{error}"))
}

#[cfg(windows)]
fn resolve(folder_id: &windows::core::GUID) -> Result<String, &'static str> {
    use windows::Win32::System::Com::CoTaskMemFree;
    use windows_sys::Win32::UI::Shell::{SHGetKnownFolderPath, KF_FLAG_DONT_VERIFY};

    struct Allocation(*mut u16);
    impl Drop for Allocation {
        fn drop(&mut self) {
            if !self.0.is_null() {
                // The Shell owns allocation, caller owns freeing, even for a failing HRESULT.
                unsafe { CoTaskMemFree(Some(self.0.cast())) };
            }
        }
    }

    let id = windows_sys::core::GUID::from_u128(folder_id.to_u128());
    let mut path = Allocation(std::ptr::null_mut());
    // Resolve the registered location without verifying (or creating) it. classify_path
    // separately checks the directory so inaccessible redirect targets preserve error/path.
    let result = unsafe {
        SHGetKnownFolderPath(
            &id,
            KF_FLAG_DONT_VERIFY as u32,
            std::ptr::null_mut(),
            &mut path.0,
        )
    };
    if result < 0 || path.0.is_null() {
        return Err("FS_KNOWN_FOLDER_API_FAILED");
    }
    unsafe { windows::core::PWSTR(path.0).to_string() }
        .ok()
        .filter(|text| !text.is_empty())
        .ok_or("FS_KNOWN_FOLDER_API_FAILED")
}

/// 只读检查路径状态；不创建目录、不尝试修复权限。
#[cfg(any(windows, test))]
fn classify_path(path: &Path) -> (bool, bool, Option<String>) {
    match std::fs::metadata(path) {
        Ok(meta) if meta.is_dir() => (true, true, None),
        Ok(_) => (
            true,
            false,
            Some("FS_KNOWN_FOLDER_NOT_DIRECTORY".to_string()),
        ),
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => {
            (false, false, Some("FS_KNOWN_FOLDER_NOT_FOUND".to_string()))
        }
        Err(error) if error.kind() == std::io::ErrorKind::PermissionDenied => (
            false,
            false,
            Some("FS_KNOWN_FOLDER_ACCESS_DENIED".to_string()),
        ),
        Err(_) => (false, false, Some("FS_KNOWN_FOLDER_IO_ERROR".to_string())),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn temp_path(tag: &str) -> std::path::PathBuf {
        let mut path = std::env::temp_dir();
        path.push(format!(
            "taskdock-known-folder-{tag}-{}-{}",
            std::process::id(),
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .map(|value| value.as_nanos())
                .unwrap_or_default()
        ));
        path
    }

    #[test]
    fn existing_directory_is_available() {
        let path = temp_path("dir");
        std::fs::create_dir_all(&path).unwrap();
        let (exists, available, code) = classify_path(&path);
        assert!(exists);
        assert!(available);
        assert!(code.is_none());
        std::fs::remove_dir_all(path).unwrap();
    }

    #[test]
    fn missing_path_keeps_path_but_marks_unavailable() {
        let path = temp_path("missing");
        let (exists, available, code) = classify_path(&path);
        assert!(!exists);
        assert!(!available);
        assert_eq!(code.as_deref(), Some("FS_KNOWN_FOLDER_NOT_FOUND"));
    }

    #[test]
    fn regular_file_is_not_a_navigation_target() {
        let path = temp_path("file.txt");
        std::fs::write(&path, "x").unwrap();
        let (exists, available, code) = classify_path(&path);
        assert!(exists);
        assert!(!available);
        assert_eq!(code.as_deref(), Some("FS_KNOWN_FOLDER_NOT_DIRECTORY"));
        std::fs::remove_file(path).unwrap();
    }

    #[cfg(windows)]
    #[tokio::test]
    async fn known_folder_list_is_stable_and_does_not_fake_paths() {
        let folders = list().await;
        assert_eq!(folders.len(), 8);
        assert!(folders.iter().all(|folder| folder.source == SOURCE));
        assert!(folders.iter().all(|folder| !folder.display_name.is_empty()));
        for folder in &folders {
            if folder.available {
                assert!(folder.path.is_some());
                assert!(folder.error_code.is_none());
            } else {
                assert!(folder.error_code.is_some());
            }
        }
        // 桌面/文档在当前用户上下文下通常可用；只做宽松检查，避免把测试绑死到某台机器。
        assert!(folders.iter().any(|folder| folder.available));
    }
}
