//! 孤儿文件清理与分片清理。

use super::*;

#[derive(Debug, Default, Clone, Copy)]
pub struct OrphanCleanupReport {
    pub removed_files: i64,
    pub skipped_files: i64,
    pub skipped_temporary_files: i64,
    pub failed_files: i64,
}

#[cfg(windows)]
pub fn is_reparse_point(metadata: &std::fs::Metadata) -> bool {
    use std::os::windows::fs::MetadataExt;
    // FILE_ATTRIBUTE_REPARSE_POINT also covers junctions, unlike is_symlink alone.
    metadata.file_attributes() & 0x0400 != 0
}

#[cfg(not(windows))]
pub fn is_reparse_point(metadata: &std::fs::Metadata) -> bool {
    metadata.file_type().is_symlink()
}

/// 读取文件系统对象身份，执行清理时用于区分同路径替换后的新文件。
pub fn file_identity(path: &Path) -> Option<u128> {
    let file = std::fs::File::open(path).ok()?;
    #[cfg(windows)]
    {
        use std::os::windows::io::AsRawHandle;
        use windows_sys::Win32::Storage::FileSystem::{
            GetFileInformationByHandle, BY_HANDLE_FILE_INFORMATION,
        };
        let mut info = std::mem::MaybeUninit::<BY_HANDLE_FILE_INFORMATION>::zeroed();
        let ok = unsafe { GetFileInformationByHandle(file.as_raw_handle(), info.as_mut_ptr()) };
        if ok == 0 {
            return None;
        }
        let info = unsafe { info.assume_init() };
        Some(
            ((info.dwVolumeSerialNumber as u128) << 64)
                | ((info.nFileIndexHigh as u128) << 32)
                | info.nFileIndexLow as u128,
        )
    }
    #[cfg(unix)]
    {
        use std::os::unix::fs::MetadataExt;
        let meta = file.metadata().ok()?;
        Some(((meta.dev() as u128) << 64) | meta.ino() as u128)
    }
    #[cfg(not(any(windows, unix)))]
    {
        let _ = file;
        None
    }
}

/// 回收站快照中仍被引用的托管路径（相对 shelf 根）。
///
/// 软删除只把行移入 `shelf_trash`，托管文件在 7 天保留期内仍属于用户数据；
/// 孤儿清理若只看 `shelf_items` 会把这些文件当无主文件永久删除，撤销后只剩
/// 缺文件的记录。快照损坏时返回错误，让调用方中止整轮孤儿清理（宁可少删）。
pub fn trash_referenced_paths(conn: &Connection) -> AppResult<HashSet<String>> {
    let mut set = HashSet::new();
    let mut stmt = conn.prepare("SELECT payload FROM shelf_trash")?;
    let rows = stmt.query_map([], |row| row.get::<_, String>(0))?;
    for row in rows {
        let payload = row?;
        let value: serde_json::Value = serde_json::from_str(&payload).map_err(|error| {
            AppError::Validation(format!("暂存回收站快照损坏，已中止孤儿清理: {error}"))
        })?;
        let Some(item) = value.get("item") else {
            continue;
        };
        if let Some(path) = item.get("managed_path").and_then(|v| v.as_str()) {
            if !path.trim().is_empty() {
                set.insert(path.to_string());
            }
        }
        if item.get("kind").and_then(|v| v.as_str()) == Some(KIND_IMAGE) {
            if let Some(id) = item.get("id").and_then(|v| v.as_str()) {
                set.insert(format!("thumbs/{id}.png"));
            }
        }
    }
    Ok(set)
}

/// 孤儿文件兜底：数据库删除失败或复制中断留下的无主文件，下次清理时移除。
/// 引用集合 = 全部 managed_path + 全部缩略图（thumbs/{id}.png）+ 回收站快照引用。
/// 任一引用查询失败时整轮中止，不使用部分引用集合判断孤儿。
pub fn purge_orphan_files(db: &Db, root: &Path) -> AppResult<OrphanCleanupReport> {
    // Both reference queries must succeed before any file is examined. Returning the local set
    // only after the closure completes prevents a partial set from authorizing deletion.
    let referenced = match db.with_read(|conn| {
        let mut set = std::collections::HashSet::new();
        for path in trash_referenced_paths(conn)? {
            set.insert(path);
        }
        let mut stmt =
            conn.prepare("SELECT managed_path FROM shelf_items WHERE managed_path IS NOT NULL")?;
        let rows = stmt.query_map([], |r| r.get::<_, String>(0))?;
        for row in rows {
            set.insert(row?);
        }

        let mut stmt = conn.prepare("SELECT id FROM shelf_items WHERE kind = 'image'")?;
        let rows = stmt.query_map([], |r| r.get::<_, String>(0))?;
        for row in rows {
            set.insert(format!("thumbs/{}.png", row?));
        }
        Ok(set)
    }) {
        Ok(referenced) => referenced,
        Err(error) => {
            tracing::error!("暂存架孤儿清理因数据库引用查询失败而中止: {error}");
            return Err(error);
        }
    };

    let mut report = OrphanCleanupReport::default();
    let Some(canonical_root) = canonical_shelf_root(root)? else {
        return Ok(report);
    };

    for sub in ["files", "images", "thumbs"] {
        let dir = root.join(sub);
        let directory_metadata = match std::fs::symlink_metadata(&dir) {
            Ok(metadata) => metadata,
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => continue,
            Err(error) => {
                report.failed_files += 1;
                tracing::warn!("暂存架孤儿目录校验失败（{sub}）: {}", error.kind());
                continue;
            }
        };
        if !directory_metadata.is_dir() || is_reparse_point(&directory_metadata) {
            report.skipped_files += 1;
            tracing::warn!("暂存架孤儿目录不是安全目录（{sub}），已跳过");
            continue;
        }
        let canonical_dir = match std::fs::canonicalize(&dir) {
            Ok(path) if path.parent() == Some(canonical_root.as_path()) => path,
            Ok(_) => {
                report.skipped_files += 1;
                tracing::warn!("暂存架孤儿目录越出根目录（{sub}），已跳过");
                continue;
            }
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => continue,
            Err(error) => {
                report.failed_files += 1;
                tracing::warn!("暂存架孤儿目录路径解析失败（{sub}）: {}", error.kind());
                continue;
            }
        };
        let entries = match std::fs::read_dir(&canonical_dir) {
            Ok(entries) => entries,
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => continue,
            Err(error) => {
                report.failed_files += 1;
                tracing::warn!("暂存架孤儿目录读取失败（{sub}）: {}", error.kind());
                continue;
            }
        };
        for entry in entries {
            let entry = match entry {
                Ok(entry) => entry,
                Err(error) if error.kind() == std::io::ErrorKind::NotFound => continue,
                Err(error) => {
                    report.failed_files += 1;
                    tracing::warn!("暂存架孤儿目录项读取失败（{sub}）: {}", error.kind());
                    continue;
                }
            };
            let path = entry.path();
            let metadata = match std::fs::symlink_metadata(&path) {
                Ok(metadata) => metadata,
                Err(error) if error.kind() == std::io::ErrorKind::NotFound => continue,
                Err(error) => {
                    report.failed_files += 1;
                    tracing::warn!("暂存架孤儿文件元数据读取失败（{sub}）: {}", error.kind());
                    continue;
                }
            };
            if !metadata.is_file() || is_reparse_point(&metadata) {
                report.skipped_files += 1;
                continue;
            }
            let canonical_path = match std::fs::canonicalize(&path) {
                Ok(path) if path.parent() == Some(canonical_dir.as_path()) => path,
                Ok(_) => {
                    report.skipped_files += 1;
                    continue;
                }
                Err(error) if error.kind() == std::io::ErrorKind::NotFound => continue,
                Err(error) => {
                    report.failed_files += 1;
                    tracing::warn!("暂存架孤儿文件路径解析失败（{sub}）: {}", error.kind());
                    continue;
                }
            };
            // Retain only a canonical child path before the transactional reference recheck.
            if !canonical_path.starts_with(&canonical_root) {
                report.skipped_files += 1;
                continue;
            }
            let name = entry.file_name().to_string_lossy().to_string();
            if name.ends_with(".part") || name.ends_with(".tmp") {
                report.skipped_files += 1;
                report.skipped_temporary_files += 1;
                continue;
            }
            let rel = format!("{sub}/{name}");
            if !referenced.contains(&rel) {
                let Some(modified_ns) = metadata
                    .modified()
                    .ok()
                    .and_then(|time| time.duration_since(std::time::UNIX_EPOCH).ok())
                    .map(|time| time.as_nanos())
                else {
                    report.skipped_files += 1;
                    continue;
                };
                let Some(identity) = file_identity(&canonical_path) else {
                    report.skipped_files += 1;
                    continue;
                };
                let outcome = match remove_orphan_if_unreferenced(
                    db,
                    root,
                    &canonical_root,
                    &canonical_dir,
                    sub,
                    &name,
                    metadata.len(),
                    modified_ns,
                    identity,
                ) {
                    Ok(outcome) => outcome,
                    Err(error) => {
                        tracing::error!("暂存架孤儿清理因复查引用失败而中止: {error}");
                        return Err(error);
                    }
                };
                match outcome {
                    OrphanRemoveOutcome::Removed => report.removed_files += 1,
                    OrphanRemoveOutcome::Skipped => report.skipped_files += 1,
                    OrphanRemoveOutcome::Failed(kind) => {
                        report.failed_files += 1;
                        tracing::warn!("暂存架孤儿文件删除失败: {kind}");
                    }
                }
            } else {
                report.skipped_files += 1;
            }
        }
    }
    Ok(report)
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum OrphanRemoveOutcome {
    Removed,
    Skipped,
    Failed(std::io::ErrorKind),
}

/// 在 SQLite writer transaction 持有期间重新核验引用并删除；事务锁期间不能有并发
/// 写入为同一路径新增引用。删除前重新验证目录与文件身份（大小/mtime/常规文件）。
pub fn remove_orphan_if_unreferenced(
    db: &Db,
    root: &Path,
    canonical_root: &Path,
    canonical_dir: &Path,
    sub: &str,
    name: &str,
    expected_size: u64,
    expected_modified_ns: u128,
    expected_identity: u128,
) -> AppResult<OrphanRemoveOutcome> {
    let relative = format!("{sub}/{name}");
    db.with_conn(|conn| {
        conn.execute_batch("BEGIN IMMEDIATE")?;
        let result = (|| -> AppResult<OrphanRemoveOutcome> {
            // 回收站保留期内的文件仍被快照引用：必须先于置空/删除判断。
            let trash_paths = trash_referenced_paths(conn)?;
            if trash_paths.contains(&relative) {
                return Ok(OrphanRemoveOutcome::Skipped);
            }
            let referenced: bool = if sub == "thumbs" {
                let id = name.strip_suffix(".png").unwrap_or_default();
                conn.query_row(
                    "SELECT EXISTS(SELECT 1 FROM shelf_items WHERE id = ?1 AND kind = 'image')",
                    [id],
                    |row| row.get(0),
                )?
            } else {
                conn.query_row(
                    "SELECT EXISTS(SELECT 1 FROM shelf_items WHERE managed_path = ?1)",
                    [&relative],
                    |row| row.get(0),
                )?
            };
            if referenced {
                return Ok(OrphanRemoveOutcome::Skipped);
            }

            let dir = root.join(sub);
            let dir_meta = match std::fs::symlink_metadata(&dir) {
                Ok(meta) if meta.is_dir() && !is_reparse_point(&meta) => meta,
                _ => return Ok(OrphanRemoveOutcome::Skipped),
            };
            let _ = dir_meta;
            if std::fs::canonicalize(&dir).ok().as_deref() != Some(canonical_dir) {
                return Ok(OrphanRemoveOutcome::Skipped);
            }
            let path = canonical_dir.join(name);
            match std::fs::symlink_metadata(&path) {
                Ok(meta) if meta.is_file() && !is_reparse_point(&meta) => {}
                Err(error) if error.kind() == std::io::ErrorKind::NotFound => {
                    return Ok(OrphanRemoveOutcome::Skipped)
                }
                Ok(_) => return Ok(OrphanRemoveOutcome::Skipped),
                Err(error) => return Ok(OrphanRemoveOutcome::Failed(error.kind())),
            };
            let canonical_path = match std::fs::canonicalize(&path) {
                Ok(path)
                    if path.parent() == Some(canonical_dir) && path.starts_with(canonical_root) =>
                {
                    path
                }
                _ => return Ok(OrphanRemoveOutcome::Skipped),
            };
            match crate::fs_safety::remove_file_if_unchanged(
                &canonical_path,
                expected_size,
                expected_modified_ns,
                expected_identity,
            ) {
                Ok(true) => Ok(OrphanRemoveOutcome::Removed),
                Ok(false) => Ok(OrphanRemoveOutcome::Skipped),
                Err(error) if error.kind() == std::io::ErrorKind::NotFound => {
                    Ok(OrphanRemoveOutcome::Skipped)
                }
                Err(error) => Ok(OrphanRemoveOutcome::Failed(error.kind())),
            }
        })();
        match result {
            Ok(outcome) => {
                conn.execute_batch("COMMIT")?;
                Ok(outcome)
            }
            Err(error) => {
                let _ = conn.execute_batch("ROLLBACK");
                Err(error)
            }
        }
    })
}

/// 仅在暂存架运行时状态创建前清理上次退出遗留的 `.part`/`.tmp` 文件。
pub fn purge_part_files(root: &Path) -> AppResult<()> {
    let Some(canonical_root) = canonical_shelf_root(root)? else {
        return Ok(());
    };
    for sub in ["files", "images", "thumbs"] {
        let dir = root.join(sub);
        let metadata = match std::fs::symlink_metadata(&dir) {
            Ok(metadata) => metadata,
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => continue,
            Err(error) => {
                tracing::warn!("启动时暂存架目录检查失败（{sub}）: {}", error.kind());
                continue;
            }
        };
        if !metadata.is_dir() || is_reparse_point(&metadata) {
            tracing::warn!("启动时暂存架目录不是安全目录（{sub}），跳过残留清理");
            continue;
        }
        let canonical_dir = match std::fs::canonicalize(&dir) {
            Ok(path) if path.parent() == Some(canonical_root.as_path()) => path,
            Ok(_) => {
                tracing::warn!("启动时暂存架目录越出根目录（{sub}），跳过残留清理");
                continue;
            }
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => continue,
            Err(error) => {
                tracing::warn!("启动时暂存架目录解析失败（{sub}）: {}", error.kind());
                continue;
            }
        };
        let entries = match std::fs::read_dir(&canonical_dir) {
            Ok(entries) => entries,
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => continue,
            Err(error) => {
                tracing::warn!("启动时暂存架目录读取失败（{sub}）: {}", error.kind());
                continue;
            }
        };
        for entry in entries {
            let entry = match entry {
                Ok(entry) => entry,
                Err(error) if error.kind() == std::io::ErrorKind::NotFound => continue,
                Err(error) => {
                    tracing::warn!("启动时暂存架目录项读取失败（{sub}）: {}", error.kind());
                    continue;
                }
            };
            let path = entry.path();
            let metadata = match std::fs::symlink_metadata(&path) {
                Ok(metadata) => metadata,
                Err(error) if error.kind() == std::io::ErrorKind::NotFound => continue,
                Err(error) => {
                    tracing::warn!("启动时暂存架残留元数据读取失败（{sub}）: {}", error.kind());
                    continue;
                }
            };
            if !metadata.is_file() || is_reparse_point(&metadata) {
                continue;
            }
            let name = entry.file_name();
            let name = name.to_string_lossy();
            if name.ends_with(".part") || name.ends_with(".tmp") {
                let canonical_path = match std::fs::canonicalize(&path) {
                    Ok(path) if path.parent() == Some(canonical_dir.as_path()) => path,
                    Ok(_) => continue,
                    Err(error) if error.kind() == std::io::ErrorKind::NotFound => continue,
                    Err(error) => {
                        tracing::warn!("启动时暂存架残留路径解析失败（{sub}）: {}", error.kind());
                        continue;
                    }
                };
                if !canonical_path.starts_with(&canonical_root) {
                    continue;
                }
                let Some(modified_ns) = metadata
                    .modified()
                    .ok()
                    .and_then(|time| time.duration_since(std::time::UNIX_EPOCH).ok())
                    .map(|time| time.as_nanos())
                else {
                    continue;
                };
                let Some(identity) = file_identity(&canonical_path) else {
                    continue;
                };
                match crate::fs_safety::remove_file_if_unchanged(
                    &canonical_path,
                    metadata.len(),
                    modified_ns,
                    identity,
                ) {
                    Ok(true) => {}
                    Ok(false) => {}
                    Err(error) if error.kind() == std::io::ErrorKind::NotFound => {}
                    Err(error) => {
                        tracing::warn!("启动时暂存架残留删除失败（{sub}）: {}", error.kind())
                    }
                }
            }
        }
    }
    Ok(())
}
