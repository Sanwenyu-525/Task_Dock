//! Windows 编辑句柄与保留原文件元数据的替换；失败不销毁旧字节。

use std::fs::{self, File, Metadata, OpenOptions};
use std::io;
use std::path::{Path, PathBuf};

use crate::error::{AppError, AppResult};

pub(super) fn open_source(path: &Path, write: bool) -> io::Result<File> {
    let mut options = OpenOptions::new();
    options.read(true).write(write);
    #[cfg(windows)]
    {
        use std::os::windows::fs::OpenOptionsExt;
        use windows_sys::Win32::Storage::FileSystem::{
            FILE_FLAG_OPEN_REPARSE_POINT, FILE_SHARE_DELETE, FILE_SHARE_READ,
        };
        // 读快照期间禁止改写/换名；保存允许原子替换，但始终禁止原地改写。
        options.share_mode(FILE_SHARE_READ | if write { FILE_SHARE_DELETE } else { 0 });
        options.custom_flags(FILE_FLAG_OPEN_REPARSE_POINT);
    }
    options.open(path)
}

pub(super) fn is_reparse(meta: &Metadata) -> bool {
    #[cfg(windows)]
    {
        use std::os::windows::fs::MetadataExt;
        meta.file_attributes() & 0x400 != 0
    }
    #[cfg(not(windows))]
    {
        meta.file_type().is_symlink()
    }
}

/// 写入第一字节之前即沿用原 DACL/EFS，避免临时文件短暂放宽权限或明文落盘。
pub(super) fn create_temp(path: &Path, source: &File) -> io::Result<File> {
    #[cfg(windows)]
    {
        use std::os::windows::fs::MetadataExt;
        use std::os::windows::io::{AsRawHandle, FromRawHandle};
        use std::ptr::null_mut;
        use windows_sys::Win32::Foundation::{
            LocalFree, GENERIC_READ, GENERIC_WRITE, INVALID_HANDLE_VALUE,
        };
        use windows_sys::Win32::Security::Authorization::{GetSecurityInfo, SE_FILE_OBJECT};
        use windows_sys::Win32::Security::{DACL_SECURITY_INFORMATION, SECURITY_ATTRIBUTES};
        use windows_sys::Win32::Storage::FileSystem::{
            CreateFileW, CREATE_NEW, FILE_ATTRIBUTE_ENCRYPTED, FILE_ATTRIBUTE_NORMAL,
        };
        let mut descriptor = null_mut();
        let status = unsafe {
            GetSecurityInfo(
                source.as_raw_handle() as _,
                SE_FILE_OBJECT,
                DACL_SECURITY_INFORMATION,
                null_mut(),
                null_mut(),
                null_mut(),
                null_mut(),
                &mut descriptor,
            )
        };
        if status != 0 {
            return Err(io::Error::from_raw_os_error(status as i32));
        }
        let result = (|| {
            let attributes = if source.metadata()?.file_attributes() & FILE_ATTRIBUTE_ENCRYPTED != 0
            {
                FILE_ATTRIBUTE_ENCRYPTED
            } else {
                FILE_ATTRIBUTE_NORMAL
            };
            let security = SECURITY_ATTRIBUTES {
                nLength: std::mem::size_of::<SECURITY_ATTRIBUTES>() as u32,
                lpSecurityDescriptor: descriptor,
                bInheritHandle: 0,
            };
            let name = wide(path);
            let handle = unsafe {
                CreateFileW(
                    name.as_ptr(),
                    GENERIC_READ | GENERIC_WRITE,
                    0,
                    &security,
                    CREATE_NEW,
                    attributes,
                    null_mut(),
                )
            };
            if handle == INVALID_HANDLE_VALUE {
                return Err(io::Error::last_os_error());
            }
            Ok(unsafe { File::from_raw_handle(handle) })
        })();
        unsafe {
            LocalFree(descriptor);
        }
        result
    }
    #[cfg(not(windows))]
    {
        let _ = (path, source);
        Err(io::Error::new(
            io::ErrorKind::Unsupported,
            "当前平台不支持保留权限的安全暂存",
        ))
    }
}

/// 不忽略权限/属性合并错误，保留 NTFS ADS（包括来源标记）、DACL、加密与压缩。
/// https://learn.microsoft.com/en-us/windows/win32/api/winbase/nf-winbase-replacefilew
pub(super) fn replace(temp: &Path, target: &Path) -> AppResult<Option<PathBuf>> {
    #[cfg(windows)]
    {
        use std::ptr::null;
        use windows_sys::Win32::Storage::FileSystem::ReplaceFileW;
        let backup =
            target.with_file_name(format!(".taskdock-edit-{}.recovery", uuid::Uuid::new_v4()));
        let from = wide(temp);
        let to = wide(target);
        let recovery = wide(&backup);
        let ok = unsafe {
            ReplaceFileW(
                to.as_ptr(),
                from.as_ptr(),
                recovery.as_ptr(),
                0,
                null(),
                null(),
            )
        };
        if ok == 0 {
            let error = io::Error::last_os_error();
            return recover_failed_replace(&backup, target, error);
        }
        match fs::remove_file(&backup) {
            Ok(()) => Ok(None),
            // 保存已成功；清理失败保留恢复副本并让界面显示，不把成功变成保存失败。
            Err(_) => Ok(Some(backup)),
        }
    }
    #[cfg(not(windows))]
    {
        let _ = (temp, target);
        Err(AppError::Validation(
            "当前平台不支持保留文件元数据的安全替换".into(),
        ))
    }
}

#[cfg(windows)]
fn wide(path: &Path) -> Vec<u16> {
    use std::os::windows::ffi::OsStrExt;
    path.as_os_str().encode_wide().chain([0]).collect()
}

/// ReplaceFile 1177 会把原文件留在备份名；恢复绝不覆盖提交期间出现的新文件。
#[cfg(windows)]
pub(super) fn recover_failed_replace(
    backup: &Path,
    target: &Path,
    error: io::Error,
) -> AppResult<Option<PathBuf>> {
    use windows_sys::Win32::Storage::FileSystem::{MoveFileExW, MOVEFILE_WRITE_THROUGH};
    if backup.try_exists().unwrap_or(true) {
        let from = wide(backup);
        let to = wide(target);
        if unsafe { MoveFileExW(from.as_ptr(), to.as_ptr(), MOVEFILE_WRITE_THROUGH) } == 0 {
            let name = backup.file_name().unwrap_or_default().to_string_lossy();
            return Err(AppError::Unavailable(format!(
                "保存替换未完成，原文件恢复副本「{name}」已保留在原目录；请先检查恢复副本"
            )));
        }
    }
    Err(AppError::Io(error))
}
