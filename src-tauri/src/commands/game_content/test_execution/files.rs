//! Filesystem I/O lives outside Db closures. Windows checks the opened handle, not just its name.
use crate::error::{AppError, AppResult};
use sha2::{Digest, Sha256};
use std::fs::{File, Metadata, OpenOptions};
use std::io::Read;
use std::path::{Path, PathBuf};
use std::time::{Duration, Instant, UNIX_EPOCH};

pub(super) struct ArtifactObservation {
    // Retain the read handle through the receipt transaction; Windows denies concurrent write/delete.
    _file: File,
    pub sha256: String,
    pub path: String,
    pub size: i64,
    pub modified: String,
}

pub(super) fn modified_stamp(metadata: &Metadata) -> AppResult<String> {
    let elapsed = metadata
        .modified()?
        .duration_since(UNIX_EPOCH)
        .map_err(|_| AppError::Validation("构建文件时间无效".into()))?;
    Ok(elapsed.as_nanos().to_string())
}

fn within(root: &Path, target: &Path) -> bool {
    #[cfg(windows)]
    {
        let root = PathBuf::from(crate::fs_safety::normalized_windows_path(root));
        let target = PathBuf::from(crate::fs_safety::normalized_windows_path(target));
        target != root && target.starts_with(root)
    }
    #[cfg(not(windows))]
    {
        target != root && target.starts_with(root)
    }
}

pub(super) fn artifact_path(root: &str, path: &str) -> AppResult<(PathBuf, PathBuf)> {
    if root.is_empty()
        || path.is_empty()
        || !Path::new(root).is_absolute()
        || !Path::new(path).is_absolute()
    {
        return Err(AppError::Validation(
            "请先设置项目根目录和构建产物的绝对路径".into(),
        ));
    }
    let root = std::fs::canonicalize(root)?;
    let path = std::fs::canonicalize(path)?;
    if !root.is_dir() || !within(&root, &path) {
        return Err(AppError::Forbidden(
            "构建产物必须位于当前项目根目录内".into(),
        ));
    }
    Ok((root, path))
}

fn open_artifact(root: &Path, path: &Path) -> AppResult<File> {
    let mut options = OpenOptions::new();
    options.read(true);
    #[cfg(windows)]
    {
        use std::os::windows::fs::OpenOptionsExt;
        // Deny concurrent write/delete; do not follow a leaf reparse point introduced after canonicalization.
        options.share_mode(1).custom_flags(0x0020_0000);
    }
    let file = options.open(path)?;
    let metadata = file.metadata()?;
    if !metadata.is_file() {
        return Err(AppError::Validation("构建产物必须是普通文件".into()));
    }
    #[cfg(windows)]
    {
        use std::os::windows::fs::MetadataExt;
        use std::os::windows::io::AsRawHandle;
        let actual = crate::fs_safety::final_path_for_handle(file.as_raw_handle())
            .ok_or_else(|| AppError::Forbidden("无法核验构建文件句柄路径".into()))?;
        if metadata.file_attributes() & 0x400 != 0
            || !within(root, &actual)
            || crate::fs_safety::normalized_windows_path(&actual)
                != crate::fs_safety::normalized_windows_path(path)
        {
            return Err(AppError::Forbidden(
                "构建文件路径已变化或越出项目目录".into(),
            ));
        }
    }
    #[cfg(not(windows))]
    if !within(root, &std::fs::canonicalize(path)?) {
        return Err(AppError::Forbidden("构建文件路径已越出项目目录".into()));
    }
    Ok(file)
}

pub(super) fn observe_artifact(root: &str, path: &str) -> AppResult<ArtifactObservation> {
    let (canonical_root, canonical_path) = artifact_path(root, path)?;
    let mut file = open_artifact(&canonical_root, &canonical_path)?;
    let before = file.metadata()?;
    const MAX_BYTES: u64 = 2 * 1024 * 1024 * 1024;
    if before.len() > MAX_BYTES {
        return Err(AppError::Validation(
            "哈希校验目前支持不超过 2 GiB 的单个产物".into(),
        ));
    }
    let modified = modified_stamp(&before)?;
    let started = Instant::now();
    let mut digest = Sha256::new();
    let mut buffer = [0u8; 64 * 1024];
    let mut consumed = 0u64;
    loop {
        if started.elapsed() > Duration::from_secs(60) {
            return Err(AppError::Unavailable(
                "构建文件哈希校验超过 60 秒，请稍后重新创建请求".into(),
            ));
        }
        let size = file.read(&mut buffer)?;
        if size == 0 {
            break;
        }
        consumed += size as u64;
        if consumed > MAX_BYTES {
            return Err(AppError::Validation("构建产物超过读取上限".into()));
        }
        digest.update(&buffer[..size]);
    }
    let after = file.metadata()?;
    let current = std::fs::metadata(&canonical_path)?;
    if consumed != before.len()
        || after.len() != before.len()
        || modified_stamp(&after)? != modified
        || current.len() != before.len()
        || modified_stamp(&current)? != modified
        || artifact_path(root, path)? != (canonical_root, canonical_path.clone())
    {
        return Err(AppError::Conflict(
            "构建文件在校验中发生变化，未记录通过".into(),
        ));
    }
    Ok(ArtifactObservation {
        _file: file,
        sha256: format!("{:x}", digest.finalize()),
        path: canonical_path.to_string_lossy().into_owned(),
        size: consumed as i64,
        modified,
    })
}
