//! 根路径的本地盘与重解析点边界；在 canonicalize/read_dir 前运行。
use crate::error::{AppError, AppResult};
use std::path::Path;

#[cfg(windows)]
fn drive_root(path: &Path) -> AppResult<String> {
    let text = path.to_string_lossy();
    let bytes = text.as_bytes();
    if bytes.len() < 3
        || !bytes[0].is_ascii_alphabetic()
        || bytes[1] != b':'
        || !matches!(bytes[2], b'\\' | b'/')
    {
        return Err(AppError::Validation(
            "只能分析本地磁盘目录；不支持网络共享与映射网络盘".into(),
        ));
    }
    Ok(format!("{}:\\", (bytes[0] as char).to_ascii_uppercase()))
}

#[cfg(windows)]
fn require_local_type(kind: u32) -> AppResult<()> {
    // Win32 DRIVE_REMOVABLE/FIXED/CDROM/RAMDISK；未知、无根与网络盘一律拒绝。
    if matches!(kind, 2 | 3 | 5 | 6) {
        Ok(())
    } else {
        Err(AppError::Validation(
            "只能分析本地磁盘目录；不支持映射网络盘或不可用的驱动器".into(),
        ))
    }
}

#[cfg(windows)]
pub(super) fn ensure_local_root(path: &Path) -> AppResult<()> {
    use windows_sys::Win32::Storage::FileSystem::GetDriveTypeW;
    let root = drive_root(path)?;
    let wide: Vec<u16> = root.encode_utf16().chain(std::iter::once(0)).collect();
    require_local_type(unsafe { GetDriveTypeW(wide.as_ptr()) })?;
    // 逐段检查，绝不先 canonicalize 深路径穿过可能指向网络的重解析点。
    let mut current = std::path::PathBuf::new();
    for component in path.components() {
        current.push(component.as_os_str());
        if matches!(
            component,
            std::path::Component::Prefix(_) | std::path::Component::RootDir
        ) {
            continue;
        }
        let metadata = std::fs::symlink_metadata(&current)
            .map_err(|_| AppError::NotFound("目录不存在或不可读取".into()))?;
        if metadata.file_type().is_symlink() || crate::shelf::is_reparse_point(&metadata) {
            return Err(AppError::Validation(
                "不支持重解析点目录及其内部路径，请选择实际本地目录".into(),
            ));
        }
    }
    Ok(())
}

#[cfg(not(windows))]
pub(super) fn ensure_local_root(_path: &Path) -> AppResult<()> {
    Ok(())
}

#[cfg(all(test, windows))]
mod tests {
    use super::*;
    #[test]
    fn mapped_drive_deep_path_is_classified_by_its_drive_root() {
        assert_eq!(drive_root(Path::new(r"z:\nested\deep")).unwrap(), "Z:\\");
        assert_eq!(drive_root(Path::new("D:/local/deep")).unwrap(), "D:\\");
        assert!(require_local_type(4).is_err());
        assert!(require_local_type(0).is_err());
        assert!(require_local_type(1).is_err());
        for kind in [2, 3, 5, 6] {
            assert!(require_local_type(kind).is_ok());
        }
    }
}
