use std::fs::File;
use std::io::{Read, Seek, Write};
use std::path::{Path, PathBuf};

use sha2::{Digest, Sha256};
use zip::{CompressionMethod, ZipArchive};

use super::platform;
use super::validation::{self, EntryIndex};
use super::{
    at_stage, check_cancelled, invalid, io_at, zip_error, AppResult, FsArchivePreview,
    FsArchiveResult, MAX_ENTRIES, MAX_TOTAL_BYTES, PREVIEW_ENTRIES,
};

struct Entry {
    path: PathBuf,
    directory: bool,
    bytes: u64,
}

fn inspect<R: Read + Seek>(
    archive: &mut ZipArchive<R>,
    cancelled: &dyn Fn() -> bool,
) -> AppResult<(Vec<Entry>, FsArchivePreview)> {
    if archive.len() > MAX_ENTRIES || archive.has_duplicate_names() {
        return Err(invalid("ZIP 条目超过 20,000 项上限"));
    }
    let mut index = EntryIndex::default();
    let mut entries = Vec::with_capacity(archive.len());
    let mut preview = Vec::new();
    for number in 0..archive.len() {
        check_cancelled(cancelled)?;
        let file = archive
            .by_index_with_options(
                number,
                zip::read::ZipReadOptions::new().enforce_header_consistency(true),
            )
            .map_err(zip_error)?;
        let mode = file.unix_mode().unwrap_or(0) & 0o170000;
        let directory = file.is_dir();
        if file.encrypted()
            || file.external_attributes() & 0x400 != 0
            || !matches!(
                file.compression(),
                CompressionMethod::Stored | CompressionMethod::Deflated
            )
            || !matches!(mode, 0 | 0o100000 | 0o040000)
            || (mode == 0o040000 && !directory)
            || (mode == 0o100000 && directory)
            || (directory && file.size() != 0)
        {
            return Err(invalid("ZIP 含加密、链接、特殊文件或不支持的压缩方式"));
        }
        if file.size() > file.compressed_size().saturating_mul(2048).max(1024 * 1024) {
            return Err(invalid("ZIP 声明压缩比超过安全上限"));
        }
        let name = file.name().map_err(zip_error)?;
        if directory && !name.ends_with('/') {
            return Err(invalid("ZIP 目录名称必须以 / 结束"));
        }
        let path = index.add(&name, directory, file.size())?;
        if preview.len() < PREVIEW_ENTRIES {
            preview.push(name.into_owned());
        }
        entries.push(Entry {
            path,
            directory,
            bytes: file.size(),
        });
    }
    check_cancelled(cancelled)?;
    if archive.has_overlapping_entries().map_err(zip_error)? {
        return Err(invalid("ZIP 条目数据或 local header 相互重叠"));
    }
    Ok((
        entries,
        FsArchivePreview {
            entries: preview,
            entry_count: index.count,
            total_bytes: index.bytes,
            source_version: String::new(),
        },
    ))
}

fn copy_entry(
    reader: &mut impl Read,
    writer: &mut impl Write,
    expected: u64,
    cancelled: &dyn Fn() -> bool,
) -> AppResult<[u8; 32]> {
    let mut copied = 0u64;
    let mut digest = Sha256::new();
    let mut buffer = [0u8; 64 * 1024];
    loop {
        check_cancelled(cancelled)?;
        let count = reader
            .read(&mut buffer)
            .map_err(|error| io_at("extract.decode-entry-content", error))?;
        if count == 0 {
            break;
        }
        copied = copied
            .checked_add(count as u64)
            .filter(|value| *value <= expected)
            .ok_or_else(|| invalid("ZIP 实际展开大小超过声明值"))?;
        writer
            .write_all(&buffer[..count])
            .map_err(|error| io_at("extract.write-output-content", error))?;
        digest.update(&buffer[..count]);
    }
    if copied != expected {
        return Err(invalid("ZIP 条目长度与声明不符"));
    }
    Ok(digest.finalize().into())
}

fn open_zip(path: &Path, protected: &[PathBuf]) -> AppResult<(PathBuf, platform::Source)> {
    let path = validation::absolute(path, protected)?;
    if !path
        .extension()
        .and_then(|extension| extension.to_str())
        .is_some_and(|extension| extension.eq_ignore_ascii_case("zip"))
    {
        return Err(invalid("仅支持 ZIP 格式归档"));
    }
    let mut source = platform::open_source(&path)?;
    if source
        .file
        .metadata()
        .map_err(|error| io_at("source.inspect-zip-size", error))?
        .len()
        > MAX_TOTAL_BYTES
    {
        return Err(invalid("ZIP 文件超过 8 GiB 上限"));
    }
    super::preflight::check(&mut source.file)
        .map_err(|error| at_stage("source.inspect-zip-footer", error))?;
    Ok((path, source))
}

/// 完整检查目录和各 local header；列表只展示前 100 项，实际展开时再核对内容 CRC。
pub fn preview_zip(
    path: &Path,
    protected: &[PathBuf],
    cancelled: &dyn Fn() -> bool,
) -> AppResult<FsArchivePreview> {
    check_cancelled(cancelled)?;
    let (_, mut source) = open_zip(path, protected)?;
    let source_version = version(&source.file)?;
    let mut archive = ZipArchive::with_config(
        zip::read::Config {
            archive_offset: zip::read::ArchiveOffset::Known(0),
        },
        &mut source.file,
    )
    .map_err(zip_error)?;
    let (_, mut preview) = inspect(&mut archive, cancelled)?;
    drop(archive);
    if version(&source.file)? != source_version {
        return Err(invalid("ZIP 在预览期间发生变化，请重新预览"));
    }
    preview.source_version = source_version;
    Ok(preview)
}

/// 解压到新建的 ZIP 同名目录；目标父目录缺省为 ZIP 同级，绝不合并已有目录。
pub fn extract_zip(
    path: &Path,
    target_parent: Option<&Path>,
    protected: &[PathBuf],
    expected_version: &str,
    cancelled: &dyn Fn() -> bool,
) -> AppResult<FsArchiveResult> {
    check_cancelled(cancelled)?;
    let (path, mut source) = open_zip(path, protected)?;
    if version(&source.file)? != expected_version {
        return Err(invalid("ZIP 在确认后发生变化，请重新预览并确认"));
    }
    let default_parent = path.parent().ok_or_else(|| invalid("ZIP 没有父目录"))?;
    let parent = validation::absolute(target_parent.unwrap_or(default_parent), protected)?;
    let _parent_guards = platform::lock_directories(&parent)
        .map_err(|error| at_stage("extract.lock-output-parent", error))?;
    let name = path
        .file_stem()
        .and_then(|v| v.to_str())
        .ok_or_else(|| invalid("ZIP 没有有效名称"))?;
    validation::component(name)?;
    let mut archive = ZipArchive::with_config(
        zip::read::Config {
            archive_offset: zip::read::ArchiveOffset::Known(0),
        },
        &mut source.file,
    )
    .map_err(zip_error)?;
    let (entries, preview) = inspect(&mut archive, cancelled)?;
    let target = write_extracted(&mut archive, &entries, &parent, name, cancelled)?;
    Ok(FsArchiveResult {
        path: target.to_string_lossy().into_owned(),
        entry_count: preview.entry_count,
        total_bytes: preview.total_bytes,
    })
}

#[cfg(windows)]
fn write_extracted<R: Read + Seek>(
    archive: &mut ZipArchive<R>,
    entries: &[Entry],
    parent: &Path,
    name: &str,
    cancelled: &dyn Fn() -> bool,
) -> AppResult<PathBuf> {
    let mut output = super::extraction_output::ExtractionOutput::create(parent, name)?;
    let result = (|| {
        for (number, entry) in entries.iter().enumerate() {
            check_cancelled(cancelled)?;
            let mut file = archive.by_index(number).map_err(zip_error)?;
            if entry.directory {
                output.directory(&entry.path)?;
                copy_entry(&mut file, &mut std::io::sink(), 0, cancelled)?;
            } else {
                output.write_file(&entry.path, |writer| {
                    copy_entry(&mut file, writer, entry.bytes, cancelled)
                })?;
            }
        }
        check_cancelled(cancelled)?;
        Ok(())
    })();
    output.finish(result)
}

#[cfg(not(windows))]
fn write_extracted<R: Read + Seek>(
    _archive: &mut ZipArchive<R>,
    _entries: &[Entry],
    _parent: &Path,
    _name: &str,
    _cancelled: &dyn Fn() -> bool,
) -> AppResult<PathBuf> {
    Err(invalid("当前平台不支持解压目录的安全创建与回滚"))
}

fn version(file: &File) -> AppResult<String> {
    let identity = super::super::identity::identity_of_handle(file)
        .map_err(|error| io_at("source.read-version-identity", error))?;
    Ok(format!(
        "v1:{}:{}:{}:{}:{}",
        identity.volume_serial,
        identity.file_index,
        identity.size,
        identity.modified_100ns,
        identity.stable
    ))
}
