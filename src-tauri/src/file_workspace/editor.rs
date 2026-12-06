//! 文件编辑的完整字节与乐观并发边界；预览截断字节永远不能进入此保存通道。

#[path = "editor/format.rs"]
mod format;
#[path = "editor/platform.rs"]
mod platform;
#[cfg(all(test, windows))]
#[path = "editor/platform_tests.rs"]
mod platform_tests;
#[cfg(test)]
#[path = "editor/tests.rs"]
mod tests;

use std::fs::{self, File, OpenOptions};
use std::io::{Read, Write};
use std::path::{Path, PathBuf};
use std::sync::Mutex;

use base64::{engine::general_purpose::STANDARD, Engine as _};
use serde::Serialize;
use sha2::{Digest, Sha256};

use super::identity::{self, FileIdentity};
use crate::error::{AppError, AppResult};

static SAVES: Mutex<()> = Mutex::new(());

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum EditorFileKind {
    Text,
    Docx,
}

impl EditorFileKind {
    fn limit(self) -> usize {
        match self {
            Self::Text => 8 * 1024 * 1024,
            Self::Docx => 32 * 1024 * 1024,
        }
    }
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct EditorFileRead {
    pub path: String,
    pub kind: EditorFileKind,
    pub size: u64,
    pub base64: String,
    pub revision: String,
    pub readonly: bool,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct EditorFileSaved {
    pub path: String,
    pub size: u64,
    pub revision: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub backup_path: Option<String>,
}

fn conflict() -> AppError {
    AppError::Conflict("文件已被外部修改，请重新打开后再保存".into())
}

fn checked_path(raw: &str, protected: &[PathBuf]) -> AppResult<(PathBuf, EditorFileKind)> {
    let path = super::validate_abs_path(raw)?;
    super::ensure_not_protected(&path, protected)?;
    let kind = format::kind_for_path(&path)?;
    let meta = fs::symlink_metadata(&path)?;
    if !meta.is_file() || platform::is_reparse(&meta) {
        return Err(AppError::Validation(
            "仅支持编辑普通文件，不支持目录或链接".into(),
        ));
    }
    // 固定已解析的父目录形态，避免使用原始 junction 路径写入另一目录。
    let canonical = fs::canonicalize(&path)?;
    super::ensure_not_protected(&canonical, protected)?;
    Ok((canonical, kind))
}

fn read_snapshot(file: &mut File, kind: EditorFileKind) -> AppResult<(Vec<u8>, FileIdentity)> {
    let before = identity::identity_of_handle(file)?;
    let meta = file.metadata()?;
    if !meta.is_file() || platform::is_reparse(&meta) {
        return Err(AppError::Validation("仅支持编辑普通文件".into()));
    }
    if before.size > kind.limit() as u64 {
        return Err(AppError::Validation(format!(
            "文件超过编辑上限（{} MiB），请使用外部编辑器",
            kind.limit() / 1024 / 1024
        )));
    }
    let mut bytes = Vec::with_capacity(before.size as usize);
    Read::by_ref(file)
        .take(kind.limit() as u64 + 1)
        .read_to_end(&mut bytes)?;
    let after = identity::identity_of_handle(file)?;
    if before != after || bytes.len() as u64 != before.size {
        return Err(conflict());
    }
    format::validate_bytes(kind, &bytes)?;
    Ok((bytes, after))
}

fn revision(bytes: &[u8], identity: &FileIdentity) -> String {
    let mut digest = Sha256::new();
    digest.update(identity.volume_serial.to_le_bytes());
    digest.update(identity.file_index.to_le_bytes());
    digest.update(identity.size.to_le_bytes());
    digest.update(identity.modified_100ns.to_le_bytes());
    digest.update(bytes);
    format!("{:x}", digest.finalize())
}

pub fn read_file(raw: &str, protected: &[PathBuf]) -> AppResult<EditorFileRead> {
    let (path, kind) = checked_path(raw, protected)?;
    let mut file = platform::open_source(&path, false)?;
    let (bytes, identity) = read_snapshot(&mut file, kind)?;
    let attribute_readonly = file.metadata()?.permissions().readonly();
    drop(file);
    let readonly = attribute_readonly || OpenOptions::new().write(true).open(&path).is_err();
    Ok(EditorFileRead {
        path: raw.to_string(),
        kind,
        size: bytes.len() as u64,
        base64: STANDARD.encode(&bytes),
        revision: revision(&bytes, &identity),
        readonly,
    })
}

pub fn save_file(
    raw: &str,
    encoded: &str,
    expected_revision: &str,
    protected: &[PathBuf],
) -> AppResult<EditorFileSaved> {
    save_with_replace(
        raw,
        encoded,
        expected_revision,
        protected,
        platform::replace,
    )
}

fn save_with_replace(
    raw: &str,
    encoded: &str,
    expected_revision: &str,
    protected: &[PathBuf],
    replace: impl FnOnce(&Path, &Path) -> AppResult<Option<PathBuf>>,
) -> AppResult<EditorFileSaved> {
    let _guard = SAVES
        .lock()
        .map_err(|_| AppError::Unavailable("文件保存状态不可用".into()))?;
    let (path, kind) = checked_path(raw, protected)?;
    if expected_revision.len() != 64
        || !expected_revision
            .bytes()
            .all(|byte| byte.is_ascii_hexdigit())
    {
        return Err(AppError::Validation(
            "缺少有效的原文件版本，请重新打开文件".into(),
        ));
    }
    // 先限制编码长度，再解码，防止无界分配。
    if encoded.len() > kind.limit().div_ceil(3) * 4 {
        return Err(AppError::Validation("保存内容超过文件编辑上限".into()));
    }
    let bytes = STANDARD
        .decode(encoded)
        .map_err(|_| AppError::Validation("保存内容不是有效的完整文件字节".into()))?;
    if bytes.len() > kind.limit() {
        return Err(AppError::Validation("保存内容超过文件编辑上限".into()));
    }
    format::validate_bytes(kind, &bytes)?;
    if fs::metadata(&path)?.permissions().readonly() {
        return Err(AppError::Forbidden("文件为只读，无法保存".into()));
    }
    // 申请真实写权限，但不写入旧文件；Windows 句柄阻止其他程序原地改写。
    let mut source = platform::open_source(&path, true)?;
    let (original, original_identity) = read_snapshot(&mut source, kind)?;
    if revision(&original, &original_identity) != expected_revision {
        return Err(conflict());
    }
    drop(original);
    let temp = PreparedFile::new(&path, &bytes, &source)?;
    let new_identity = identity::snapshot_path(&temp.0)?;
    super::ensure_not_protected(&path, protected)?;
    if !identity::verify_path(&path, &original_identity).is_match()
        || platform::is_reparse(&fs::symlink_metadata(&path)?)
    {
        return Err(conflict());
    }
    // ReplaceFile 保留 ADS / ACL / 加密 / 压缩；失败由平台层保留或恢复旧文件。
    let backup_path = replace(&temp.0, &path)?;
    // 提交后复核失败也不能假报“未保存”；nullable 版本让界面要求重新读取。
    let saved_revision = saved_revision(&path, kind, &bytes, &new_identity);
    Ok(EditorFileSaved {
        path: raw.to_string(),
        size: bytes.len() as u64,
        revision: saved_revision,
        backup_path: backup_path.map(|path| path.to_string_lossy().into_owned()),
    })
}

fn saved_revision(
    path: &Path,
    kind: EditorFileKind,
    expected: &[u8],
    prepared: &FileIdentity,
) -> Option<String> {
    let mut file = platform::open_source(path, false).ok()?;
    let (bytes, actual) = read_snapshot(&mut file, kind).ok()?;
    (actual.volume_serial == prepared.volume_serial
        && actual.file_index == prepared.file_index
        && bytes == expected)
        .then(|| revision(&bytes, &actual))
}

struct PreparedFile(PathBuf);

impl PreparedFile {
    fn new(target: &Path, bytes: &[u8], source: &File) -> AppResult<Self> {
        let parent = target
            .parent()
            .ok_or_else(|| AppError::Validation("文件缺少父目录".into()))?;
        let path = parent.join(format!(".taskdock-edit-{}.tmp", uuid::Uuid::new_v4()));
        // 只有 CREATE_NEW 成功后才能持有清理权，不能删除同名既有文件。
        let mut file = platform::create_temp(&path, source)?;
        let staged = Self(path);
        let result = file.write_all(bytes).and_then(|_| file.sync_all());
        // 临时句柄独占，必须先关闭再让失败清理器删除它。
        drop(file);
        result?;
        Ok(staged)
    }
}

impl Drop for PreparedFile {
    fn drop(&mut self) {
        let _ = fs::remove_file(&self.0);
    }
}
