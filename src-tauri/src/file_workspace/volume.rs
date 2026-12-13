//! 真实存储卷判定（2026-11-16，第四轮 P0 补缺）。
//!
//! 仅靠盘符无法区分目录挂载点、符号链接、网络共享：同一盘符下可能挂着
//! 另一个卷。这里用 Win32 的 `GetVolumePathNameW` 找到路径所属的卷挂载根，
//! 再用 `GetVolumeNameForVolumeMountPointW` 取 Volume GUID。无法确认 GUID
//! 时返回未知；本地盘符和网络共享前缀都不是同卷证据。

use std::path::Path;

/// 批量返回每个路径的卷键；`None` 表示无法判定（前端默认复制）。
pub fn volume_keys(paths: &[String]) -> Vec<Option<String>> {
    paths.iter().map(|path| volume_key(path)).collect()
}

fn volume_key(raw: &str) -> Option<String> {
    let path = crate::file_workspace::validate_abs_path(raw).ok()?;
    volume_key_from_path(&path)
}

#[cfg(windows)]
fn volume_key_from_path(path: &Path) -> Option<String> {
    use std::os::windows::ffi::OsStrExt;
    use windows_sys::Win32::Storage::FileSystem::{
        GetVolumeNameForVolumeMountPointW, GetVolumePathNameW,
    };

    let wide: Vec<u16> = path
        .as_os_str()
        .encode_wide()
        .chain(std::iter::once(0))
        .collect();
    let mut mount = [0u16; 260];
    let ok = unsafe { GetVolumePathNameW(wide.as_ptr(), mount.as_mut_ptr(), mount.len() as u32) };
    if ok == 0 || mount[0] == 0 || !mount.contains(&0) {
        return None;
    }
    let mut guid = [0u16; 260];
    let ok = unsafe {
        GetVolumeNameForVolumeMountPointW(mount.as_ptr(), guid.as_mut_ptr(), guid.len() as u32)
    };
    if ok == 0 {
        return None;
    }
    let len = guid.iter().position(|c| *c == 0)?;
    (len != 0).then(|| String::from_utf16_lossy(&guid[..len]).to_ascii_lowercase())
}

#[cfg(not(windows))]
fn volume_key_from_path(_path: &Path) -> Option<String> {
    None
}

#[cfg(test)]
mod tests {
    use super::*;

    #[cfg(windows)]
    #[test]
    fn unresolved_volume_has_no_key() {
        let missing = r"\\?\Volume{00000000-0000-0000-0000-000000000000}\";
        assert_eq!(volume_key_from_path(Path::new(missing)), None);
    }

    #[cfg(windows)]
    #[test]
    fn existing_temp_dir_has_a_volume_key() {
        let dir = std::env::temp_dir();
        assert!(volume_key(&dir.to_string_lossy()).is_some());
    }

    #[cfg(windows)]
    #[test]
    fn different_drives_resolve_to_different_volume_keys() {
        if !Path::new("C:\\").exists() || !Path::new("D:\\").exists() {
            return;
        }
        let c = volume_key_from_path(Path::new("C:\\"));
        let d = volume_key_from_path(Path::new("D:\\"));
        assert!(c.is_some() && d.is_some(), "C/D volume key missing");
        assert_ne!(c, d, "C: and D: must not share a volume key");
        let c_sub = volume_key_from_path(Path::new("C:\\Windows"));
        assert_eq!(c, c_sub, "subdirectory must inherit its volume key");
    }

    #[cfg(not(windows))]
    #[test]
    fn unsupported_probe_returns_unknown() {
        assert_eq!(volume_key_from_path(&std::env::temp_dir()), None);
    }
}
