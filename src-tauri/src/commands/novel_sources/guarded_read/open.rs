//! Windows 持有边界内目录锁；Unix 逐级 openat(NO FOLLOW)，不重新按路径打开叶子。
use std::fs::File;
use std::path::{Path, PathBuf};

use super::{invalid, modified_ms, GuardedFile};
use crate::error::AppResult;

pub(super) fn same_path(left: &Path, right: &Path) -> bool {
    #[cfg(windows)]
    {
        crate::fs_safety::normalized_windows_path(left)
            == crate::fs_safety::normalized_windows_path(right)
    }
    #[cfg(not(windows))]
    {
        left == right
    }
}

#[cfg(windows)]
fn final_path(file: &File) -> AppResult<PathBuf> {
    use std::os::windows::io::AsRawHandle;
    crate::fs_safety::final_path_for_handle(file.as_raw_handle() as _).ok_or_else(invalid)
}

#[cfg(windows)]
fn open_directory(path: &Path) -> AppResult<File> {
    use std::os::windows::fs::{MetadataExt, OpenOptionsExt};
    use windows_sys::Win32::Storage::FileSystem::{
        FILE_ATTRIBUTE_REPARSE_POINT, FILE_FLAG_BACKUP_SEMANTICS, FILE_FLAG_OPEN_REPARSE_POINT,
        FILE_READ_ATTRIBUTES, FILE_SHARE_READ,
    };
    let directory = std::fs::OpenOptions::new()
        .access_mode(FILE_READ_ATTRIBUTES)
        .share_mode(FILE_SHARE_READ)
        .custom_flags(FILE_FLAG_BACKUP_SEMANTICS | FILE_FLAG_OPEN_REPARSE_POINT)
        .open(path)?;
    let metadata = directory.metadata()?;
    if !metadata.is_dir()
        || metadata.file_attributes() & FILE_ATTRIBUTE_REPARSE_POINT != 0
        || !same_path(&final_path(&directory)?, path)
    {
        return Err(invalid());
    }
    Ok(directory)
}

#[cfg(windows)]
pub(super) fn open(root: &Path, parts: &[&str]) -> AppResult<GuardedFile> {
    use std::os::windows::fs::{MetadataExt, OpenOptionsExt};
    use std::os::windows::io::AsRawHandle;
    use windows_sys::Win32::Storage::FileSystem::{
        GetFileInformationByHandle, BY_HANDLE_FILE_INFORMATION, FILE_ATTRIBUTE_REPARSE_POINT,
        FILE_FLAG_OPEN_REPARSE_POINT, FILE_SHARE_READ,
    };
    let mut current = root.to_path_buf();
    let mut directories = vec![(current.clone(), open_directory(&current)?)];
    for part in &parts[..parts.len() - 1] {
        current.push(part);
        directories.push((current.clone(), open_directory(&current)?));
    }
    current.push(parts[parts.len() - 1]);
    let file = std::fs::OpenOptions::new()
        .read(true)
        .share_mode(FILE_SHARE_READ)
        .custom_flags(FILE_FLAG_OPEN_REPARSE_POINT)
        .open(&current)?;
    let metadata = file.metadata()?;
    if !metadata.is_file()
        || metadata.file_attributes() & FILE_ATTRIBUTE_REPARSE_POINT != 0
        || !same_path(&final_path(&file)?, &current)
    {
        return Err(invalid());
    }
    let mut info = std::mem::MaybeUninit::<BY_HANDLE_FILE_INFORMATION>::zeroed();
    if unsafe { GetFileInformationByHandle(file.as_raw_handle() as _, info.as_mut_ptr()) } == 0 {
        return Err(std::io::Error::last_os_error().into());
    }
    let info = unsafe { info.assume_init() };
    let identity = ((info.dwVolumeSerialNumber as u128) << 64)
        | ((info.nFileIndexHigh as u128) << 32)
        | info.nFileIndexLow as u128;
    // Retain the leaf path so verify checks the same handle again before and after reading.
    directories.push((current, file.try_clone()?));
    let opened = GuardedFile {
        file,
        directories,
        identity: identity.to_string(),
        size: metadata.len(),
        modified_ms: modified_ms(&metadata),
    };
    verify(&opened)?;
    Ok(opened)
}

#[cfg(windows)]
pub(super) fn verify(opened: &GuardedFile) -> AppResult<()> {
    use std::os::windows::fs::MetadataExt;
    for (expected, handle) in &opened.directories {
        if handle.metadata()?.file_attributes() & 0x400 != 0
            || !same_path(&final_path(handle)?, expected)
        {
            return Err(invalid());
        }
    }
    Ok(())
}

#[cfg(unix)]
pub(super) fn open(root: &Path, parts: &[&str]) -> AppResult<GuardedFile> {
    use rustix::fs::{open, openat, Mode, OFlags};
    use std::os::unix::fs::MetadataExt;
    let flags = OFlags::RDONLY | OFlags::DIRECTORY | OFlags::NOFOLLOW | OFlags::CLOEXEC;
    let mut current = PathBuf::from("/");
    let mut directory =
        File::from(open(&current, flags, Mode::empty()).map_err(std::io::Error::from)?);
    let mut directories = vec![(current.clone(), directory.try_clone()?)];
    for part in root.components().filter_map(|p| match p {
        std::path::Component::Normal(name) => Some(name),
        _ => None,
    }) {
        directory = File::from(
            openat(&directory, part, flags, Mode::empty()).map_err(std::io::Error::from)?,
        );
        current.push(part);
        directories.push((current.clone(), directory.try_clone()?));
    }
    for part in &parts[..parts.len() - 1] {
        directory = File::from(
            openat(&directory, *part, flags, Mode::empty()).map_err(std::io::Error::from)?,
        );
        current.push(part);
        directories.push((current.clone(), directory.try_clone()?));
    }
    let file = File::from(
        openat(
            &directory,
            parts[parts.len() - 1],
            OFlags::RDONLY | OFlags::NOFOLLOW | OFlags::NONBLOCK | OFlags::CLOEXEC,
            Mode::empty(),
        )
        .map_err(std::io::Error::from)?,
    );
    let metadata = file.metadata()?;
    if !metadata.is_file() {
        return Err(invalid());
    }
    current.push(parts[parts.len() - 1]);
    directories.push((current, file.try_clone()?));
    let identity = ((metadata.dev() as u128) << 64) | metadata.ino() as u128;
    let opened = GuardedFile {
        file,
        directories,
        identity: identity.to_string(),
        size: metadata.len(),
        modified_ms: modified_ms(&metadata),
    };
    verify(&opened)?;
    Ok(opened)
}

#[cfg(unix)]
pub(super) fn verify(opened: &GuardedFile) -> AppResult<()> {
    use rustix::fs::{statat, AtFlags};
    use std::os::unix::fs::MetadataExt;
    for pair in opened.directories.windows(2) {
        let (_, parent) = &pair[0];
        let (path, handle) = &pair[1];
        let stat = statat(
            parent,
            path.file_name().ok_or_else(invalid)?,
            AtFlags::SYMLINK_NOFOLLOW,
        )
        .map_err(std::io::Error::from)?;
        let metadata = handle.metadata()?;
        if stat.st_dev as u64 != metadata.dev() || stat.st_ino as u64 != metadata.ino() {
            return Err(invalid());
        }
    }
    Ok(())
}

#[cfg(not(any(windows, unix)))]
pub(super) fn open(_: &Path, _: &[&str]) -> AppResult<GuardedFile> {
    Err(invalid())
}
#[cfg(not(any(windows, unix)))]
pub(super) fn verify(_: &GuardedFile) -> AppResult<()> {
    Err(invalid())
}
