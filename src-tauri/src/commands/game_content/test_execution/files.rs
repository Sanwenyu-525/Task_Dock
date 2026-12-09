//! Safe opened-file observations. Hashing is streaming, cancellable, and outside DB closures.
use crate::error::{AppError, AppResult};
use sha2::{Digest, Sha256};
use std::fs::{File, Metadata, OpenOptions};
use std::io::Read;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::time::{Duration, Instant, UNIX_EPOCH};

const MAX_BYTES: u64 = 2 * 1024 * 1024 * 1024;
const CHECK_TIMEOUT: Duration = Duration::from_secs(60);

#[derive(Debug)]
pub(crate) struct ArtifactReadError {
    pub status: &'static str,
    pub error: AppError,
}

impl ArtifactReadError {
    fn blocked(message: &str) -> Self {
        Self {
            status: "blocked",
            error: AppError::Unavailable(message.into()),
        }
    }
    fn untrusted(message: &str) -> Self {
        Self {
            status: "untrusted",
            error: AppError::Forbidden(message.into()),
        }
    }
}

fn io_status(error: &std::io::Error) -> &'static str {
    if matches!(error.raw_os_error(), Some(32 | 33)) && cfg!(windows) {
        "blocked"
    } else if error.kind() == std::io::ErrorKind::WouldBlock {
        "blocked"
    } else {
        "missing"
    }
}

impl From<std::io::Error> for ArtifactReadError {
    fn from(error: std::io::Error) -> Self {
        Self {
            status: io_status(&error),
            error: AppError::Io(error),
        }
    }
}

impl From<AppError> for ArtifactReadError {
    fn from(error: AppError) -> Self {
        let status = match &error {
            AppError::Io(io) => io_status(io),
            AppError::Forbidden(_) => "untrusted",
            _ => "blocked",
        };
        Self { status, error }
    }
}

type ReadResult<T> = Result<T, ArtifactReadError>;

pub(crate) struct PreparedArtifact {
    file: File,
    // Held through the caller's short commit phase. Windows excludes write/delete sharing.
    _directories: Vec<File>,
    root: PathBuf,
    path: PathBuf,
    registered_root: String,
    registered_path: String,
    size: u64,
    modified: String,
    pub identity: String,
    pub reusable: bool,
}

pub(crate) struct ArtifactObservation {
    prepared: PreparedArtifact,
    pub sha256: String,
    pub path: String,
    pub size: i64,
    pub modified: String,
    pub identity: String,
    pub reusable: bool,
}

impl PreparedArtifact {
    /// No bytes are hashed here. This compares the held object and current registered namespace.
    pub(crate) fn ensure_current(&self, root: &str, path: &str) -> ReadResult<()> {
        validate_handle_path(&self.file, &self.root, &self.path)?;
        if identity_for(&self.file, &self.root, &self.path)?
            != (self.identity.clone(), self.reusable)
        {
            return Err(changed());
        }
        let current = prepare_artifact(root, path)?;
        if current.identity != self.identity || current.reusable != self.reusable {
            return Err(changed());
        }
        Ok(())
    }

    pub(crate) fn observe(self, cancel: &AtomicBool) -> ReadResult<ArtifactObservation> {
        self.observe_until(cancel, Instant::now() + CHECK_TIMEOUT)
    }

    pub(crate) fn observe_until(
        self,
        cancel: &AtomicBool,
        deadline: Instant,
    ) -> ReadResult<ArtifactObservation> {
        self.observe_with(
            cancel,
            deadline.min(Instant::now() + CHECK_TIMEOUT),
            Instant::now,
            || {},
        )
    }

    fn observe_with(
        mut self,
        cancel: &AtomicBool,
        deadline: Instant,
        now: impl Fn() -> Instant,
        mut after_chunk: impl FnMut(),
    ) -> ReadResult<ArtifactObservation> {
        check_control(cancel, deadline, now())?;
        if self.size > MAX_BYTES {
            return Err(ArtifactReadError::blocked(
                "哈希校验目前支持不超过 2 GiB 的单个产物",
            ));
        }
        let mut digest = Sha256::new();
        let mut buffer = [0u8; 64 * 1024];
        let mut consumed = 0u64;
        loop {
            check_control(cancel, deadline, now())?;
            let size = self.file.read(&mut buffer)?;
            check_control(cancel, deadline, now())?;
            if size == 0 {
                break;
            }
            consumed += size as u64;
            if consumed > MAX_BYTES {
                return Err(ArtifactReadError::blocked("构建产物超过读取上限"));
            }
            digest.update(&buffer[..size]);
            after_chunk();
        }
        if consumed != self.size {
            return Err(changed());
        }
        self.ensure_current(&self.registered_root, &self.registered_path)?;
        check_control(cancel, deadline, now())?;
        Ok(ArtifactObservation {
            sha256: format!("{:x}", digest.finalize()),
            path: self.path.to_string_lossy().into_owned(),
            size: consumed as i64,
            modified: self.modified.clone(),
            identity: self.identity.clone(),
            reusable: self.reusable,
            prepared: self,
        })
    }
}

impl ArtifactObservation {
    pub(crate) fn ensure_current(&self, root: &str, path: &str) -> ReadResult<()> {
        self.prepared.ensure_current(root, path)
    }
}

fn check_control(cancel: &AtomicBool, deadline: Instant, now: Instant) -> ReadResult<()> {
    if cancel.load(Ordering::Acquire) {
        return Err(ArtifactReadError::blocked("构建产物校验已取消"));
    }
    if now >= deadline {
        return Err(ArtifactReadError::blocked("构建文件哈希校验超过 60 秒"));
    }
    Ok(())
}

fn changed() -> ArtifactReadError {
    ArtifactReadError::blocked("构建文件在校验期间发生变化，无法取得稳定摘要")
}

pub(super) fn modified_stamp(metadata: &Metadata) -> AppResult<String> {
    let elapsed = metadata
        .modified()?
        .duration_since(UNIX_EPOCH)
        .map_err(|_| AppError::Validation("构建文件时间无效".into()))?;
    Ok(elapsed.as_nanos().to_string())
}

fn normalized(path: &Path) -> PathBuf {
    #[cfg(windows)]
    {
        PathBuf::from(crate::fs_safety::normalized_windows_path(path))
    }
    #[cfg(not(windows))]
    {
        path.to_path_buf()
    }
}

fn within(root: &Path, target: &Path) -> bool {
    let (root, target) = (normalized(root), normalized(target));
    target != root && target.starts_with(root)
}

fn lexical(path: &Path) -> PathBuf {
    let mut result = PathBuf::new();
    for part in normalized(path).components() {
        match part {
            std::path::Component::CurDir => {}
            std::path::Component::ParentDir => {
                result.pop();
            }
            _ => result.push(part.as_os_str()),
        }
    }
    result
}

fn reject_links(path: &Path) -> ReadResult<()> {
    for component in path.ancestors() {
        let metadata = std::fs::symlink_metadata(component)?;
        #[cfg(windows)]
        let linked = {
            use std::os::windows::fs::MetadataExt;
            metadata.file_attributes() & 0x400 != 0
        };
        #[cfg(not(windows))]
        let linked = metadata.file_type().is_symlink();
        if linked {
            return Err(ArtifactReadError::untrusted(
                "构建文件及其目录不能经过符号链接或 reparse point",
            ));
        }
    }
    Ok(())
}

fn safe_paths(root: &str, path: &str) -> ReadResult<(PathBuf, PathBuf)> {
    if root.is_empty()
        || path.is_empty()
        || !Path::new(root).is_absolute()
        || !Path::new(path).is_absolute()
    {
        return Err(ArtifactReadError::untrusted(
            "请先设置项目根目录和构建产物的绝对路径",
        ));
    }
    // Reject lexical escapes before probing the target, even when that outside file is absent.
    if !within(&lexical(Path::new(root)), &lexical(Path::new(path))) {
        return Err(ArtifactReadError::untrusted(
            "构建产物必须位于当前项目根目录内",
        ));
    }
    reject_links(Path::new(root))?;
    reject_links(Path::new(path))?;
    let (root, path) = (std::fs::canonicalize(root)?, std::fs::canonicalize(path)?);
    if !root.is_dir() || !within(&root, &path) {
        return Err(ArtifactReadError::untrusted(
            "构建产物必须位于当前项目根目录内",
        ));
    }
    Ok((root, path))
}

// Compatibility for existing cheap callers; this function does not establish a content digest.
pub(super) fn artifact_path(root: &str, path: &str) -> AppResult<(PathBuf, PathBuf)> {
    safe_paths(root, path).map_err(|error| error.error)
}

fn validate_handle_path(file: &File, root: &Path, path: &Path) -> ReadResult<()> {
    #[cfg(windows)]
    {
        use std::os::windows::io::AsRawHandle;
        let actual = crate::fs_safety::final_path_for_handle(file.as_raw_handle())
            .ok_or_else(|| ArtifactReadError::untrusted("无法核验构建文件句柄路径"))?;
        if !within(root, &actual) || normalized(&actual) != normalized(path) {
            return Err(ArtifactReadError::untrusted(
                "构建文件路径已变化或越出项目目录",
            ));
        }
    }
    #[cfg(not(windows))]
    {
        let current = File::open(path)?;
        if !within(root, &std::fs::canonicalize(path)?)
            || super::file_identity::snapshot(file)? != super::file_identity::snapshot(&current)?
        {
            return Err(changed());
        }
    }
    Ok(())
}

fn lock_directories(root: &Path, path: &Path) -> ReadResult<Vec<File>> {
    let mut locks = Vec::new();
    #[cfg(windows)]
    {
        use std::os::windows::fs::{MetadataExt, OpenOptionsExt};
        use std::os::windows::io::AsRawHandle;
        use windows_sys::Win32::Storage::FileSystem::{
            FILE_FLAG_BACKUP_SEMANTICS, FILE_FLAG_OPEN_REPARSE_POINT, FILE_READ_ATTRIBUTES,
        };
        let parent = path.parent().ok_or_else(changed)?;
        for directory in parent
            .ancestors()
            .take_while(|p| within(root, p) || normalized(p) == normalized(root))
        {
            let file = OpenOptions::new()
                .access_mode(FILE_READ_ATTRIBUTES)
                .share_mode(1)
                .custom_flags(FILE_FLAG_BACKUP_SEMANTICS | FILE_FLAG_OPEN_REPARSE_POINT)
                .open(directory)?;
            let metadata = file.metadata()?;
            if !metadata.is_dir() || metadata.file_attributes() & 0x400 != 0 {
                return Err(changed());
            }
            if crate::fs_safety::final_path_for_handle(file.as_raw_handle())
                .is_none_or(|actual| normalized(&actual) != normalized(directory))
            {
                return Err(changed());
            }
            locks.push(file);
        }
    }
    #[cfg(not(windows))]
    {
        let _ = (root, path, &mut locks);
    }
    Ok(locks)
}

fn identity_for(file: &File, root: &Path, path: &Path) -> ReadResult<(String, bool)> {
    let snapshot = super::file_identity::snapshot(file)?;
    let identity = serde_json::to_string(&(normalized(root), normalized(path), snapshot.value))
        .map_err(|error| ArtifactReadError::from(AppError::Json(error)))?;
    Ok((identity, snapshot.reusable))
}

pub(crate) fn prepare_artifact(root: &str, path: &str) -> ReadResult<PreparedArtifact> {
    let (canonical_root, canonical_path) = safe_paths(root, path)?;
    if !std::fs::metadata(&canonical_path)?.is_file() {
        return Err(ArtifactReadError::blocked("构建产物必须是普通文件"));
    }
    let directories = lock_directories(&canonical_root, &canonical_path)?;
    let mut options = OpenOptions::new();
    options.read(true);
    #[cfg(windows)]
    {
        use std::os::windows::fs::OpenOptionsExt;
        options.share_mode(1).custom_flags(0x0020_0000);
    }
    let file = options.open(&canonical_path)?;
    if !file.metadata()?.is_file() {
        return Err(ArtifactReadError::blocked("构建产物必须是普通文件"));
    }
    validate_handle_path(&file, &canonical_root, &canonical_path)?;
    let (identity, reusable) = identity_for(&file, &canonical_root, &canonical_path)?;
    if safe_paths(root, path)? != (canonical_root.clone(), canonical_path.clone()) {
        return Err(changed());
    }
    let metadata = file.metadata()?;
    if identity_for(&file, &canonical_root, &canonical_path)? != (identity.clone(), reusable) {
        return Err(changed());
    }
    validate_handle_path(&file, &canonical_root, &canonical_path)?;
    Ok(PreparedArtifact {
        file,
        _directories: directories,
        root: canonical_root,
        path: canonical_path,
        registered_root: root.into(),
        registered_path: path.into(),
        size: metadata.len(),
        modified: modified_stamp(&metadata)?,
        identity,
        reusable,
    })
}

pub(super) fn observe_artifact(root: &str, path: &str) -> AppResult<ArtifactObservation> {
    prepare_artifact(root, path)
        .and_then(|prepared| prepared.observe(&AtomicBool::new(false)))
        .map_err(|error| error.error)
}

#[cfg(test)]
#[path = "file_tests.rs"]
mod tests;
