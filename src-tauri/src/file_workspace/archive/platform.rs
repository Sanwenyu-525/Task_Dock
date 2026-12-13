use std::fs::{self, File, Metadata, OpenOptions};
use std::path::Path;

use super::{at_stage, invalid, io_at, AppResult};

pub(super) fn reparse(metadata: &Metadata) -> bool {
    #[cfg(windows)]
    {
        use std::os::windows::fs::MetadataExt;
        metadata.file_attributes() & 0x400 != 0
    }
    #[cfg(not(windows))]
    {
        metadata.file_type().is_symlink()
    }
}

/// Windows 祖先句柄禁止 DELETE 共享，防止检查后将目录替换为 junction。
/// Unix 同样拒绝现有 symlink；该平台不提供 Windows 共享锁语义。
pub(super) fn lock_directories(path: &Path) -> AppResult<Vec<File>> {
    let mut paths: Vec<_> = path.ancestors().collect();
    paths.reverse();
    paths.into_iter().map(lock_directory).collect()
}

pub(super) fn lock_directory(ancestor: &Path) -> AppResult<File> {
    let metadata =
        fs::symlink_metadata(ancestor).map_err(|error| io_at("directory.inspect", error))?;
    if !metadata.is_dir() || reparse(&metadata) {
        return Err(invalid("归档路径包含链接或非目录祖先"));
    }
    let mut options = OpenOptions::new();
    options.read(true);
    #[cfg(windows)]
    {
        use std::os::windows::fs::OpenOptionsExt;
        use windows_sys::Win32::Storage::FileSystem::{
            FILE_FLAG_BACKUP_SEMANTICS, FILE_FLAG_OPEN_REPARSE_POINT, FILE_READ_ATTRIBUTES,
            FILE_SHARE_READ, FILE_SHARE_WRITE,
        };
        options.access_mode(FILE_READ_ATTRIBUTES);
        options.share_mode(FILE_SHARE_READ | FILE_SHARE_WRITE);
        options.custom_flags(FILE_FLAG_BACKUP_SEMANTICS | FILE_FLAG_OPEN_REPARSE_POINT);
    }
    let guard = options
        .open(ancestor)
        .map_err(|error| io_at("directory.lock", error))?;
    let actual = guard
        .metadata()
        .map_err(|error| io_at("directory.verify-held-object", error))?;
    if !actual.is_dir() || reparse(&actual) {
        return Err(invalid("归档目录在检查期间发生变化"));
    }
    Ok(guard)
}

pub(super) struct Source {
    pub(super) file: File,
    _parents: Vec<File>,
}

pub(super) fn open_source(path: &Path) -> AppResult<Source> {
    let parent = path.parent().ok_or_else(|| invalid("归档源没有父目录"))?;
    let parents =
        lock_directories(parent).map_err(|error| at_stage("source.lock-parent", error))?;
    let metadata = fs::symlink_metadata(path).map_err(|error| io_at("source.inspect", error))?;
    if !metadata.is_file() || reparse(&metadata) {
        return Err(invalid("归档源必须是普通文件，不支持链接"));
    }
    let mut options = OpenOptions::new();
    options.read(true);
    #[cfg(windows)]
    {
        use std::os::windows::fs::OpenOptionsExt;
        use windows_sys::Win32::Storage::FileSystem::{
            FILE_FLAG_OPEN_REPARSE_POINT, FILE_SHARE_READ,
        };
        options.share_mode(FILE_SHARE_READ);
        options.custom_flags(FILE_FLAG_OPEN_REPARSE_POINT);
    }
    let file = options
        .open(path)
        .map_err(|error| io_at("source.open-locked", error))?;
    let actual = file
        .metadata()
        .map_err(|error| io_at("source.verify-held-object", error))?;
    if !actual.is_file() || reparse(&actual) {
        return Err(invalid("归档源在检查期间发生变化"));
    }
    Ok(Source {
        file,
        _parents: parents,
    })
}

pub(super) fn metadata(path: &Path) -> AppResult<Metadata> {
    let metadata =
        fs::symlink_metadata(path).map_err(|error| io_at("source.inspect-type", error))?;
    if reparse(&metadata) || (!metadata.is_file() && !metadata.is_dir()) {
        return Err(invalid("归档不支持链接、重解析点或特殊文件"));
    }
    Ok(metadata)
}
