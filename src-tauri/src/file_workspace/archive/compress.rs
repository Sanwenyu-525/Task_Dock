use std::fs::{self, File};
use std::io::{Read, Write};
use std::path::{Path, PathBuf};

use zip::write::SimpleFileOptions;
use zip::{CompressionMethod, ZipWriter};

use super::super::identity::{identity_of_handle, FileIdentity};
use super::platform;
use super::validation::{self, EntryIndex};
use super::{
    at_stage, check_cancelled, invalid, io_at, zip_error, AppResult, FsArchiveResult, Staging,
    MAX_DEPTH, MAX_ENTRIES, MAX_TOTAL_BYTES,
};

struct SourceEntry {
    path: PathBuf,
    name: String,
    identity: Option<FileIdentity>,
}

fn collect(
    path: &Path,
    name: String,
    depth: usize,
    protected: &[PathBuf],
    cancelled: &dyn Fn() -> bool,
    entries: &mut Vec<SourceEntry>,
    index: &mut EntryIndex,
) -> AppResult<()> {
    check_cancelled(cancelled)?;
    if depth > MAX_DEPTH {
        return Err(invalid("压缩目录层级超过 64 层"));
    }
    validation::absolute(path, protected)?;
    let metadata = platform::metadata(path)?;
    if metadata.is_file() {
        let source = platform::open_source(path)?;
        let identity = identity_of_handle(&source.file)
            .map_err(|error| io_at("compress.inspect-source-identity", error))?;
        index.add(&name, false, identity.size)?;
        entries.push(SourceEntry {
            path: path.to_path_buf(),
            name,
            identity: Some(identity),
        });
    } else {
        let _guard = platform::lock_directory(path)?;
        let name = format!("{name}/");
        index.add(&name, true, 0)?;
        entries.push(SourceEntry {
            path: path.to_path_buf(),
            name: name.clone(),
            identity: None,
        });
        let mut children = Vec::new();
        for child in
            fs::read_dir(path).map_err(|error| io_at("compress.list-source-directory", error))?
        {
            check_cancelled(cancelled)?;
            if children.len() + index.count >= MAX_ENTRIES {
                return Err(invalid("压缩条目超过 20,000 项上限"));
            }
            children.push(child.map_err(|error| io_at("compress.read-directory-entry", error))?);
        }
        children.sort_by_key(|child| child.file_name());
        for child in children {
            let child_name = child
                .file_name()
                .into_string()
                .map_err(|_| invalid("文件名不是有效 Unicode"))?;
            collect(
                &child.path(),
                format!("{name}{child_name}"),
                depth + 1,
                protected,
                cancelled,
                entries,
                index,
            )?;
        }
    }
    Ok(())
}

fn copy_source(
    source: &mut File,
    writer: &mut impl Write,
    expected: &FileIdentity,
    cancelled: &dyn Fn() -> bool,
) -> AppResult<()> {
    if identity_of_handle(source)
        .map_err(|error| io_at("compress.verify-source-identity", error))?
        != *expected
    {
        return Err(invalid("压缩源在准备后发生变化，请重新操作"));
    }
    let mut copied = 0u64;
    let mut buffer = [0u8; 64 * 1024];
    loop {
        check_cancelled(cancelled)?;
        let count = source
            .read(&mut buffer)
            .map_err(|error| io_at("compress.read-source-content", error))?;
        if count == 0 {
            break;
        }
        copied = copied
            .checked_add(count as u64)
            .filter(|value| *value <= expected.size)
            .ok_or_else(|| invalid("压缩源文件大小在读取时发生变化"))?;
        writer
            .write_all(&buffer[..count])
            .map_err(|error| io_at("compress.write-zip-entry", error))?;
    }
    if copied != expected.size
        || identity_of_handle(source)
            .map_err(|error| io_at("compress.recheck-source-identity", error))?
            != *expected
    {
        return Err(invalid("压缩源在读取期间发生变化，请重新操作"));
    }
    Ok(())
}

/// 同父目录的所选条目压缩到同级；目录保留顶层名称和空目录。
pub fn compress_paths(
    paths: &[PathBuf],
    protected: &[PathBuf],
    cancelled: &dyn Fn() -> bool,
) -> AppResult<FsArchiveResult> {
    check_cancelled(cancelled)?;
    if paths.is_empty() || paths.len() > 500 {
        return Err(invalid("压缩需要选择 1 至 500 个文件或文件夹"));
    }
    let paths = paths
        .iter()
        .map(|path| validation::absolute(path, protected))
        .collect::<AppResult<Vec<_>>>()?;
    let parent = paths[0]
        .parent()
        .ok_or_else(|| invalid("不能压缩磁盘根目录"))?;
    validation::absolute(parent, protected)?;
    let _parent_guards = platform::lock_directories(parent)
        .map_err(|error| at_stage("compress.lock-output-parent", error))?;
    let mut entries = Vec::new();
    let mut index = EntryIndex::default();
    for path in &paths {
        if path.parent() != Some(parent) {
            return Err(invalid("只能将同一目录下的所选条目压缩到同级"));
        }
        let name = path
            .file_name()
            .and_then(|name| name.to_str())
            .ok_or_else(|| invalid("源文件没有有效名称"))?;
        collect(
            path,
            name.to_string(),
            1,
            protected,
            cancelled,
            &mut entries,
            &mut index,
        )?;
    }
    let name = if paths.len() == 1 {
        let path = &paths[0];
        let base = if platform::metadata(path)?.is_dir() {
            path.file_name()
        } else {
            path.file_stem()
        };
        format!(
            "{}.zip",
            base.and_then(|v| v.to_str())
                .ok_or_else(|| invalid("源文件名称无效"))?
        )
    } else {
        "压缩文件.zip".to_string()
    };
    validation::component(&name)?;
    let (mut staging, output) = Staging::file(parent)?;
    let result = (|| {
        let mut writer = ZipWriter::new(output);
        let options = SimpleFileOptions::default().compression_method(CompressionMethod::Deflated);
        for entry in entries {
            check_cancelled(cancelled)?;
            if let Some(expected) = entry.identity {
                let mut source = platform::open_source(&entry.path)?;
                writer.start_file(&entry.name, options).map_err(zip_error)?;
                copy_source(&mut source.file, &mut writer, &expected, cancelled)?;
            } else {
                writer
                    .add_directory(&entry.name, options)
                    .map_err(zip_error)?;
            }
        }
        let mut output = writer.finish().map_err(zip_error)?;
        if output
            .metadata()
            .map_err(|error| io_at("compress.inspect-created-zip", error))?
            .len()
            > MAX_TOTAL_BYTES
        {
            return Err(invalid("压缩结果超过 8 GiB 上限"));
        }
        super::preflight::check(&mut output)
            .map_err(|error| at_stage("compress.check-created-footer", error))?;
        output
            .sync_all()
            .map_err(|error| io_at("compress.flush-created-zip", error))?;
        drop(output);
        check_cancelled(cancelled)?;
        let target = staging.publish(parent, &name)?;
        Ok(FsArchiveResult {
            path: target.to_string_lossy().into_owned(),
            entry_count: index.count,
            total_bytes: index.bytes,
        })
    })();
    staging.finish(result)
}
