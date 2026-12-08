//! 当前数据库旁的受管文件；不接收调用方路径，不覆盖或按陌生路径清理文件。
use std::fs::{self, File, Metadata, OpenOptions};
use std::io::{Read, Write};
use std::path::{Path, PathBuf};

use crate::error::{AppError, AppResult};

use super::types::NovelExportRecord;

/// 仅桌面显式操作使用：再次核对批次文件身份、字节数与正文哈希后交给 opener。
pub fn export_file_path_impl(db: &crate::db::Db, project: &str, id: &str) -> AppResult<PathBuf> {
    let detail = super::store::get_export_impl(db, project, id)?;
    Ok(read_verified_file(&detail.record, false)?.0)
}

/// 返回同一受管文件句柄中完成摘要校验的字节，不重新按路径打开。
pub fn read_export_file(record: &NovelExportRecord) -> AppResult<Vec<u8>> {
    Ok(read_verified_file(record, true)?.1)
}

fn read_verified_file(record: &NovelExportRecord, retain: bool) -> AppResult<(PathBuf, Vec<u8>)> {
    use sha2::{Digest, Sha256};
    if !record.file_exists || record.file_path.is_empty() {
        return Err(AppError::NotFound(
            "导出文件已移动、删除或路径不可用，历史清单仍然保留".into(),
        ));
    }
    let path = PathBuf::from(&record.file_path);
    let mut options = OpenOptions::new();
    options.read(true);
    #[cfg(windows)]
    {
        use std::os::windows::fs::OpenOptionsExt;
        use windows_sys::Win32::Storage::FileSystem::{
            FILE_FLAG_OPEN_REPARSE_POINT, FILE_SHARE_READ,
        };
        options
            .custom_flags(FILE_FLAG_OPEN_REPARSE_POINT)
            .share_mode(FILE_SHARE_READ);
    }
    let mut file = options.open(&path)?;
    let metadata = file.metadata()?;
    if is_link(&metadata) || !metadata.is_file() || metadata.len() != record.byte_count as u64 {
        return Err(AppError::Conflict(
            "导出文件已变化，不能作为原交付文件打开".into(),
        ));
    }
    let mut hasher = Sha256::new();
    let mut buffer = [0u8; 65536];
    let mut bytes = 0;
    let mut content = Vec::new();
    loop {
        let count = file.read(&mut buffer)?;
        if count == 0 {
            break;
        }
        bytes += count;
        if bytes > super::types::MAX_EXPORT_BYTES {
            return Err(AppError::Conflict("导出文件已超出原交付大小".into()));
        }
        hasher.update(&buffer[..count]);
        if retain {
            content.extend_from_slice(&buffer[..count]);
        }
    }
    if bytes as i64 != record.byte_count
        || format!("{:x}", hasher.finalize()) != record.content_sha256
    {
        return Err(AppError::Conflict(
            "导出文件内容已变化，历史清单仍然保留".into(),
        ));
    }
    Ok((path, content))
}

#[derive(Default)]
pub struct ExportFileGuard {
    file: Option<File>,
    path: PathBuf,
    // Windows 在整个数据库事务期间禁止受管祖先目录被重命名/替换。
    directory_handles: Vec<File>,
}

impl ExportFileGuard {
    /// 仅在包含业务记录、Operation 和响应的最外层事务成功提交后调用。
    pub fn commit(&mut self) {
        self.file.take();
        self.directory_handles.clear();
    }

    pub(super) fn write(&mut self, db_path: &Path, relative: &str, bytes: &[u8]) -> AppResult<()> {
        if self.file.is_some() {
            return Err(AppError::Conflict("导出文件守卫已被使用".into()));
        }
        let base = database_dir(db_path)?;
        let parts = relative_parts(relative)?;
        let mut current = base.clone();
        self.lock_directory(&current)?;
        for (index, part) in parts[..3].iter().enumerate() {
            current.push(part);
            match fs::create_dir(&current) {
                Ok(()) => {}
                Err(error) if error.kind() == std::io::ErrorKind::AlreadyExists && index < 2 => {}
                Err(error) => return Err(error.into()),
            }
            self.lock_directory(&current)?;
        }
        self.path = current.join(parts[3]);
        let file = create_file(&self.path)?;
        self.file = Some(file);
        let file = self.file.as_mut().expect("刚创建的导出文件");
        file.write_all(bytes)?;
        file.sync_all()?;
        if file.metadata()?.len() != bytes.len() as u64 {
            return Err(AppError::Validation("导出文件写入不完整".into()));
        }
        // 受管路径在写入完成时再次检查，不把路径前置检查当成永久授权。
        checked_path(db_path, relative)?;
        Ok(())
    }

    fn lock_directory(&mut self, path: &Path) -> AppResult<()> {
        let metadata = fs::symlink_metadata(path)?;
        if is_link(&metadata) || !metadata.is_dir() {
            return Err(AppError::Validation(
                "导出目录包含链接或不是普通目录".into(),
            ));
        }
        #[cfg(windows)]
        {
            use std::os::windows::fs::OpenOptionsExt;
            use windows_sys::Win32::Storage::FileSystem::{
                FILE_FLAG_BACKUP_SEMANTICS, FILE_FLAG_OPEN_REPARSE_POINT, FILE_READ_ATTRIBUTES,
                FILE_SHARE_READ, FILE_SHARE_WRITE,
            };
            let handle = OpenOptions::new()
                .read(true)
                .access_mode(FILE_READ_ATTRIBUTES)
                .share_mode(FILE_SHARE_READ | FILE_SHARE_WRITE)
                .custom_flags(FILE_FLAG_BACKUP_SEMANTICS | FILE_FLAG_OPEN_REPARSE_POINT)
                .open(path)?;
            let metadata = handle.metadata()?;
            if is_link(&metadata) || !metadata.is_dir() {
                return Err(AppError::Validation("导出目录已变化，请重试".into()));
            }
            self.directory_handles.push(handle);
        }
        Ok(())
    }
}

impl Drop for ExportFileGuard {
    fn drop(&mut self) {
        if let Some(file) = self.file.take() {
            cleanup_file(file, &self.path);
        }
    }
}

fn database_dir(db_path: &Path) -> AppResult<PathBuf> {
    fs::canonicalize(db_path)?
        .parent()
        .map(Path::to_path_buf)
        .ok_or_else(|| AppError::Validation("数据库没有可用的数据目录".into()))
}

fn component_ok(value: &str) -> bool {
    !value.is_empty()
        && value != "."
        && value != ".."
        && value.encode_utf16().count() <= 180
        && !value.ends_with(['.', ' '])
        && !value
            .chars()
            .any(|c| c.is_control() || "/\\:*?\"<>|".contains(c))
        && !is_device_name(value)
}

fn is_device_name(value: &str) -> bool {
    let stem = value.split('.').next().unwrap_or_default().to_uppercase();
    matches!(stem.as_str(), "CON" | "PRN" | "AUX" | "NUL")
        || ["COM", "LPT"].iter().any(|prefix| {
            stem.strip_prefix(prefix).is_some_and(|tail| {
                matches!(
                    tail,
                    "1" | "2" | "3" | "4" | "5" | "6" | "7" | "8" | "9" | "¹" | "²" | "³"
                )
            })
        })
}

fn project_component(project_id: &str) -> String {
    if component_ok(project_id) {
        project_id.to_string()
    } else {
        format!(
            "project-{}",
            super::super::novel_revisions::content_hash(project_id)
        )
    }
}

pub(super) fn output_names(project: &str, id: &str, title: &str) -> (String, String) {
    let safe_title: String = title
        .chars()
        .take(64)
        .map(|c| {
            if c.is_control() || "/\\:*?\"<>|".contains(c) {
                '_'
            } else {
                c
            }
        })
        .collect();
    let file_name = format!("书稿-{}.txt", safe_title.trim_end_matches(['.', ' ']));
    let relative = format!(
        "novel-exports/{}/{id}/{file_name}",
        project_component(project)
    );
    (file_name, relative)
}

fn relative_parts(relative: &str) -> AppResult<Vec<&str>> {
    let parts: Vec<_> = relative.split('/').collect();
    if parts.len() != 4
        || parts[0] != "novel-exports"
        || parts.iter().any(|part| !component_ok(part))
        || uuid::Uuid::parse_str(parts[2]).is_err()
        || !parts[3].ends_with(".txt")
    {
        return Err(AppError::Validation("导出文件路径非法".into()));
    }
    Ok(parts)
}

fn is_link(metadata: &Metadata) -> bool {
    #[cfg(windows)]
    {
        use std::os::windows::fs::MetadataExt;
        if metadata.file_attributes() & 0x400 != 0 {
            return true;
        }
    }
    metadata.file_type().is_symlink()
}

fn checked_path(db_path: &Path, relative: &str) -> AppResult<PathBuf> {
    let mut path = database_dir(db_path)?;
    for part in relative_parts(relative)? {
        path.push(part);
        match fs::symlink_metadata(&path) {
            Ok(metadata) if is_link(&metadata) => {
                return Err(AppError::Validation("导出路径包含链接".into()))
            }
            Ok(metadata) if !metadata.is_dir() && !metadata.is_file() => {
                return Err(AppError::Validation("导出路径类型非法".into()))
            }
            Ok(_) => {}
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => {}
            Err(error) => return Err(error.into()),
        }
    }
    Ok(path)
}

pub(super) fn hydrate_file(db_path: &Path, record: &mut NovelExportRecord) {
    let expected = format!(
        "novel-exports/{}/{}/{}",
        project_component(&record.project_id),
        record.id,
        record.file_name
    );
    if record.relative_path != expected {
        return;
    }
    if let Ok(path) = checked_path(db_path, &record.relative_path) {
        record.file_exists = fs::symlink_metadata(&path).is_ok_and(|m| m.is_file() && !is_link(&m));
        #[cfg(windows)]
        let path = crate::file_workspace::normalize_lexical(&path);
        record.file_path = path.to_string_lossy().into_owned();
    }
}

fn create_file(path: &Path) -> std::io::Result<File> {
    let mut options = OpenOptions::new();
    options.write(true).create_new(true);
    #[cfg(windows)]
    {
        use std::os::windows::fs::OpenOptionsExt;
        use windows_sys::Win32::Storage::FileSystem::{
            DELETE, FILE_GENERIC_WRITE, FILE_SHARE_READ,
        };
        options
            .access_mode(FILE_GENERIC_WRITE | DELETE)
            .share_mode(FILE_SHARE_READ);
    }
    options.open(path)
}

fn cleanup_file(file: File, path: &Path) {
    #[cfg(windows)]
    {
        use std::os::windows::io::AsRawHandle;
        use windows_sys::Win32::Storage::FileSystem::{
            FileDispositionInfo, SetFileInformationByHandle, FILE_DISPOSITION_INFO,
        };
        // 对仍持有的本次 create_new 文件句柄标记删除；不按路径删后来替换的对象。
        let info = FILE_DISPOSITION_INFO { DeleteFile: true };
        let ok = unsafe {
            SetFileInformationByHandle(
                file.as_raw_handle() as _,
                FileDispositionInfo,
                &info as *const _ as *const _,
                std::mem::size_of_val(&info) as u32,
            )
        };
        if ok == 0 {
            tracing::warn!(
                "小说导出回滚无法清理本次文件，保留现场：{}",
                std::io::Error::last_os_error()
            );
        }
    }
    #[cfg(unix)]
    {
        use std::os::unix::fs::MetadataExt;
        if let (Ok(created), Ok(current)) = (file.metadata(), fs::symlink_metadata(path)) {
            if (created.dev(), created.ino()) == (current.dev(), current.ino()) {
                let _ = fs::remove_file(path);
            }
        }
    }
    let _ = path;
    drop(file);
}
