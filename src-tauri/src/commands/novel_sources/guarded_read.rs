//! 外部搜索只按已扫描身份读取；路径授权和打开对象的核验先于任何内容读取。
use std::fs::{File, Metadata};
use std::io::Read;
use std::path::{Component, Path};

use rusqlite::{params, Connection, OptionalExtension};

use crate::commands::project_workspace::content_sha256;
use crate::error::{AppError, AppResult};

use super::files::FileContent;
use super::types::MAX_SOURCE_FILE_BYTES;

mod open;
#[cfg(test)]
mod tests;

pub(crate) struct GuardedFile {
    file: File,
    directories: Vec<(std::path::PathBuf, File)>,
    pub identity: String,
    pub size: u64,
    pub modified_ms: Option<i64>,
}

pub(crate) struct ScannedContent {
    pub content: FileContent,
    pub relative_path: String,
    pub root_id: String,
    pub root_name: String,
}

fn invalid() -> AppError {
    AppError::Forbidden("source_path_unsafe: 来源文件路径、链接或打开对象已变化，请重新扫描".into())
}

fn stale() -> AppError {
    AppError::Conflict("source_file_stale: 来源文件已变化，请重新扫描后搜索".into())
}

fn parts(relative: &str) -> AppResult<Vec<&str>> {
    if relative.is_empty() || relative.len() > 32_768 || relative.contains('\\') {
        return Err(invalid());
    }
    let parts: Vec<_> = relative.split('/').collect();
    if parts.iter().any(|part| {
        part.is_empty()
            || matches!(*part, "." | "..")
            || part.ends_with(['.', ' '])
            || part
                .chars()
                .any(|c| c.is_control() || ":<>\"|?*".contains(c))
    }) {
        return Err(invalid());
    }
    Ok(parts)
}

pub(crate) fn open_source(root: &Path, relative: &str) -> AppResult<GuardedFile> {
    if !root.is_absolute()
        || root.parent().is_none()
        || root
            .components()
            .any(|c| matches!(c, Component::ParentDir | Component::CurDir))
    {
        return Err(invalid());
    }
    let parts = parts(relative)?;
    open::open(root, &parts)
}

fn modified_ms(metadata: &Metadata) -> Option<i64> {
    metadata
        .modified()
        .ok()?
        .duration_since(std::time::UNIX_EPOCH)
        .ok()
        .map(|value| value.as_millis() as i64)
}

pub(crate) fn read_opened(
    mut opened: GuardedFile,
    expected_hash: Option<&str>,
) -> AppResult<FileContent> {
    if opened.size > MAX_SOURCE_FILE_BYTES {
        return Err(AppError::Unavailable(
            "source_too_large: 外部原件超过单文件 5 MiB 上限".into(),
        ));
    }
    open::verify(&opened)?;
    let mut bytes = Vec::new();
    opened
        .file
        .by_ref()
        .take(MAX_SOURCE_FILE_BYTES + 1)
        .read_to_end(&mut bytes)?;
    if bytes.len() as u64 > MAX_SOURCE_FILE_BYTES {
        return Err(AppError::Unavailable(
            "source_too_large: 外部原件超过单文件 5 MiB 上限".into(),
        ));
    }
    open::verify(&opened)?;
    let after = opened.file.metadata()?;
    if after.len() != opened.size || modified_ms(&after) != opened.modified_ms {
        return Err(stale());
    }
    let decoded = super::decode::decode_source(&bytes)?;
    let hash = content_sha256(&decoded.text);
    if expected_hash.is_some_and(|expected| expected != hash) {
        return Err(stale());
    }
    Ok(FileContent {
        text: decoded.text,
        hash,
        encoding: decoded.encoding.into(),
        has_bom: decoded.has_bom,
        byte_len: bytes.len(),
    })
}

pub(crate) fn read_scanned_in_conn(
    conn: &Connection,
    project: &str,
    id: &str,
) -> AppResult<ScannedContent> {
    super::gate::ensure_project_readable(conn, project)?;
    let row = conn
        .query_row(
            "SELECT f.relative_path,r.folder_path,r.id,f.content_hash,f.file_identity,
                f.size_bytes,f.modified_ms,f.absolute_path,r.recursive,r.max_depth,
                r.include_hidden,r.include_extensions_json,r.exclude_patterns_json
         FROM novel_source_files f JOIN novel_source_root_settings r
           ON r.id=f.root_id AND r.project_id=f.project_id
         WHERE f.id=?1 AND f.project_id=?2 AND r.enabled=1
           AND f.parse_status IN ('pending','parsed','duplicate')
           AND f.last_scan_id IS NOT NULL AND f.content_hash IS NOT NULL",
            params![id, project],
            |r| {
                Ok((
                    r.get::<_, String>(0)?,
                    r.get::<_, String>(1)?,
                    r.get::<_, String>(2)?,
                    r.get::<_, String>(3)?,
                    r.get::<_, Option<String>>(4)?,
                    r.get::<_, u64>(5)?,
                    r.get::<_, Option<i64>>(6)?,
                    r.get::<_, String>(7)?,
                    r.get::<_, bool>(8)?,
                    r.get::<_, usize>(9)?,
                    r.get::<_, bool>(10)?,
                    r.get::<_, String>(11)?,
                    r.get::<_, String>(12)?,
                ))
            },
        )
        .optional()?
        .ok_or_else(|| {
            AppError::NotFound("来源原件不存在、未扫描或授权已停用，请重新搜索".into())
        })?;
    let (
        relative,
        root,
        root_id,
        hash,
        identity,
        size,
        modified,
        absolute,
        recursive,
        max_depth,
        hidden,
        extensions,
        excludes,
    ) = row;
    let parts = parts(&relative)?;
    let name = parts.last().ok_or_else(invalid)?;
    let ext = Path::new(name)
        .extension()
        .and_then(|v| v.to_str())
        .unwrap_or("");
    let extensions: Vec<String> = serde_json::from_str(&extensions)?;
    let excludes: Vec<String> = serde_json::from_str(&excludes)?;
    if !matches!(ext.to_ascii_lowercase().as_str(), "txt" | "md" | "markdown")
        || !extensions
            .iter()
            .any(|allowed| allowed.eq_ignore_ascii_case(ext))
        || (!recursive && parts.len() > 1)
        || parts.len() > max_depth + 1
        || (!hidden && parts.iter().any(|part| part.starts_with('.')))
        || super::scan::is_excluded(&excludes, name, &relative)
    {
        return Err(invalid());
    }
    let root = Path::new(&root);
    if !open::same_path(&root.join(&relative), Path::new(&absolute)) {
        return Err(invalid());
    }
    let opened = open_source(root, &relative)?;
    if identity.as_deref() != Some(opened.identity.as_str())
        || size != opened.size
        || modified != opened.modified_ms
    {
        return Err(stale());
    }
    let content = read_opened(opened, Some(&hash))?;
    Ok(ScannedContent {
        content,
        relative_path: relative,
        root_id,
        root_name: root
            .file_name()
            .ok_or_else(invalid)?
            .to_string_lossy()
            .into_owned(),
    })
}
