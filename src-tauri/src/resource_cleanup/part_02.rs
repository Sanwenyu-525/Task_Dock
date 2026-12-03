use super::*;

pub(crate) fn scan_shelf_temporary_directory(
    root: &Path,
    sub: &str,
    max_entries: usize,
    time_budget: Duration,
) -> AppResult<Scan> {
    let Some(directory) = safe_shelf_subdir(root, sub)? else {
        return Ok(Scan::default());
    };
    let mut result = Scan::default();
    let started = Instant::now();
    let mut entries = fs::read_dir(&directory)?;
    let mut visited = 0usize;
    loop {
        if started.elapsed() >= time_budget {
            result.incomplete = true;
            break;
        }
        if visited >= max_entries {
            match entries.next() {
                Some(Ok(_)) => result.incomplete = true,
                Some(Err(_)) => {
                    result.skipped += 1;
                    result.incomplete = true;
                }
                None => {}
            }
            break;
        }
        let Some(entry) = entries.next() else {
            break;
        };
        visited += 1;
        let entry = match entry {
            Ok(entry) => entry,
            Err(_) => {
                result.skipped += 1;
                continue;
            }
        };
        let name = entry.file_name().to_string_lossy().to_string();
        if !is_owned_shelf_part_name(sub, &name) {
            continue;
        }
        let path = entry.path();
        let metadata = match fs::symlink_metadata(&path) {
            Ok(metadata) if metadata.is_file() && !shelf::is_reparse_point(&metadata) => metadata,
            Ok(_) | Err(_) => {
                result.skipped += 1;
                continue;
            }
        };
        let canonical_path = match fs::canonicalize(&path) {
            Ok(path) if path.parent() == Some(directory.as_path()) => path,
            _ => {
                result.skipped += 1;
                continue;
            }
        };
        let Some(modified_ns) = modified_ns(&metadata) else {
            result.skipped += 1;
            continue;
        };
        let Some(file_identity) = shelf::file_identity(&canonical_path) else {
            result.skipped += 1;
            continue;
        };
        result.known_bytes = result.known_bytes.saturating_add(metadata.len());
        result.known_files = result.known_files.saturating_add(1);
        let old_enough = metadata
            .modified()
            .ok()
            .and_then(|modified| SystemTime::now().duration_since(modified).ok())
            .is_some_and(|age| age >= SHELF_TEMP_MIN_AGE);
        if !old_enough {
            result.protected += 1;
            continue;
        }
        result.candidates.push(Candidate {
            owner: Owner::ShelfTemporary,
            name: format!("{sub}/{name}"),
            size: metadata.len(),
            modified_ns,
            file_identity,
        });
    }
    Ok(result)
}

pub(crate) fn is_owned_shelf_part_name(sub: &str, name: &str) -> bool {
    if !matches!(sub, "files" | "images" | "thumbs") {
        return false;
    }
    let Some(base) = name.strip_suffix(".part") else {
        return false;
    };
    let mut components = base.split('.');
    let Some(id) = components.next() else {
        return false;
    };
    if Uuid::parse_str(id).map_or(true, |parsed| {
        parsed.to_string() != id || parsed.get_version_num() != 4
    }) {
        return false;
    }
    let extension = match (components.next(), components.next()) {
        (None, None) => None,
        (Some(extension), None) => Some(extension),
        _ => return false,
    };
    match sub {
        "thumbs" => extension == Some("png"),
        "files" | "images" => match extension {
            None => true,
            Some(extension) => {
                !extension.is_empty()
                    && extension.len() <= 16
                    && extension
                        .bytes()
                        .all(|byte| byte.is_ascii_lowercase() || byte.is_ascii_digit())
            }
        },
        _ => false,
    }
}

pub(crate) fn delete_shelf_temporary(
    root: &Path,
    candidate: &Candidate,
) -> AppResult<DeleteOutcome> {
    if candidate.owner != Owner::ShelfTemporary {
        return Ok(DeleteOutcome::Skipped);
    }
    let Some(path) = verified_shelf_temporary(root, candidate)? else {
        return Ok(DeleteOutcome::Skipped);
    };
    match crate::fs_safety::remove_file_if_unchanged(
        &path,
        candidate.size,
        candidate.modified_ns,
        candidate.file_identity,
    ) {
        Ok(true) => Ok(DeleteOutcome::Deleted(candidate.size)),
        Ok(false) => Ok(DeleteOutcome::Skipped),
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => Ok(DeleteOutcome::Skipped),
        Err(error) => Err(AppError::from(error)),
    }
}

pub(crate) fn verified_shelf_temporary(
    root: &Path,
    candidate: &Candidate,
) -> AppResult<Option<PathBuf>> {
    let Some((sub, name)) = candidate.name.split_once('/') else {
        return Ok(None);
    };
    if !is_owned_shelf_part_name(sub, name) {
        return Ok(None);
    }
    let Some(directory) = safe_shelf_subdir(root, sub)? else {
        return Ok(None);
    };
    let path = directory.join(name);
    let metadata = match fs::symlink_metadata(&path) {
        Ok(metadata) if metadata.is_file() && !shelf::is_reparse_point(&metadata) => metadata,
        Ok(_) => return Ok(None),
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => return Ok(None),
        Err(error) => return Err(error.into()),
    };
    let Some(modified_ns) = modified_ns(&metadata) else {
        return Ok(None);
    };
    let old_enough = metadata
        .modified()?
        .elapsed()
        .is_ok_and(|age| age >= SHELF_TEMP_MIN_AGE);
    if metadata.len() != candidate.size || modified_ns != candidate.modified_ns || !old_enough {
        return Ok(None);
    }
    let canonical = fs::canonicalize(&path)?;
    if canonical.parent() != Some(directory.as_path())
        || shelf::file_identity(&canonical) != Some(candidate.file_identity)
    {
        return Ok(None);
    }
    Ok(Some(canonical))
}

pub(crate) fn scan_thumbnails(
    clipboard: &ClipboardRuntime,
    shelf_state: &ShelfState,
) -> Result<Scan, ScanError> {
    let _capture = clipboard.capture_gate.lock().map_err(|_| ScanError {
        code: "CLEANUP_BUSY".into(),
        message: "剪贴板采集同步锁不可用".into(),
    })?;
    if clipboard.paste.is_active() {
        return Err(ScanError {
            code: "CLEANUP_BUSY".into(),
            message: "粘贴任务进行中，请稍后重新扫描".into(),
        });
    }
    let mut scan =
        scan_clipboard_thumbnails(&clipboard.db, &clipboard.root).map_err(|_| ScanError {
            code: "DATABASE_READ_FAILED".into(),
            message: "剪贴板缩略图引用关系无法读取".into(),
        })?;
    let shelf_scan =
        scan_shelf_thumbnails(&shelf_state.db, &shelf_state.root).map_err(|_| ScanError {
            code: "DATABASE_READ_FAILED".into(),
            message: "暂存架缩略图引用关系无法读取".into(),
        })?;
    scan.candidates.extend(shelf_scan.candidates);
    scan.protected += shelf_scan.protected;
    scan.skipped += shelf_scan.skipped;
    scan.known_bytes = scan.known_bytes.saturating_add(shelf_scan.known_bytes);
    scan.known_files = scan.known_files.saturating_add(shelf_scan.known_files);
    scan.incomplete |= shelf_scan.incomplete;
    Ok(scan)
}

pub(crate) fn scan_clipboard_thumbnails(db: &Db, root: &Path) -> AppResult<Scan> {
    let referenced = db.with_read(|conn| {
        let mut stmt = conn.prepare("SELECT path FROM clipboard_assets")?;
        let rows = stmt.query_map([], |r| r.get::<_, String>(0))?;
        let mut refs = HashSet::new();
        for row in rows {
            refs.insert(row?);
        }
        Ok(refs)
    })?;
    scan_thumbnail_directory(root, Owner::Clipboard, |name| {
        let rel = format!("thumbs/{name}");
        referenced.contains(&rel)
    })
}

pub(crate) fn scan_shelf_thumbnails(db: &Db, root: &Path) -> AppResult<Scan> {
    let referenced = db.with_read(|conn| {
        let mut stmt = conn.prepare("SELECT id FROM shelf_items WHERE kind = 'image'")?;
        let rows = stmt.query_map([], |r| r.get::<_, String>(0))?;
        let mut refs = HashSet::new();
        for row in rows {
            refs.insert(row?);
        }
        Ok(refs)
    })?;
    scan_thumbnail_directory(root, Owner::Shelf, |name| {
        name.strip_suffix(".png")
            .is_some_and(|id| referenced.contains(id))
    })
}

pub(crate) fn scan_thumbnail_directory(
    root: &Path,
    owner: Owner,
    is_referenced: impl Fn(&str) -> bool,
) -> AppResult<Scan> {
    scan_thumbnail_directory_with_limits(
        root,
        owner,
        is_referenced,
        MAX_SCAN_ENTRIES,
        SCAN_TIME_BUDGET,
    )
}

pub(crate) fn scan_thumbnail_directory_with_limits(
    root: &Path,
    owner: Owner,
    is_referenced: impl Fn(&str) -> bool,
    max_entries: usize,
    time_budget: Duration,
) -> AppResult<Scan> {
    let Some(directory) = safe_thumbnail_dir(root)? else {
        return Ok(Scan::default());
    };
    let mut result = Scan::default();
    let started = Instant::now();
    let mut entries = fs::read_dir(&directory)?;
    let mut visited = 0usize;
    loop {
        if started.elapsed() >= time_budget {
            result.incomplete = true;
            break;
        }
        if visited >= max_entries {
            match entries.next() {
                Some(Ok(_)) => result.incomplete = true,
                Some(Err(_)) => {
                    result.skipped += 1;
                    result.incomplete = true;
                }
                None => {}
            }
            break;
        }
        let Some(entry) = entries.next() else {
            break;
        };
        visited += 1;
        let entry = match entry {
            Ok(entry) => entry,
            Err(_) => {
                result.skipped += 1;
                continue;
            }
        };
        let name = entry.file_name().to_string_lossy().to_string();
        if !name.ends_with(".png")
            || name.strip_suffix(".png").map_or(true, |raw_id| {
                Uuid::parse_str(raw_id).map_or(true, |id| id.to_string() != raw_id)
            })
        {
            result.skipped += 1;
            continue;
        }
        let path = entry.path();
        let meta = match fs::symlink_metadata(&path) {
            Ok(meta) if meta.is_file() && !shelf::is_reparse_point(&meta) => meta,
            Ok(_) => {
                result.skipped += 1;
                continue;
            }
            Err(_) => {
                result.skipped += 1;
                continue;
            }
        };
        if fs::canonicalize(&path)
            .ok()
            .and_then(|p| p.parent().map(Path::to_path_buf))
            != Some(directory.clone())
        {
            result.skipped += 1;
            continue;
        }
        let Some(modified_ns) = modified_ns(&meta) else {
            result.skipped += 1;
            continue;
        };
        let Some(file_identity) = shelf::file_identity(&path) else {
            result.skipped += 1;
            continue;
        };
        result.known_bytes = result.known_bytes.saturating_add(meta.len());
        result.known_files = result.known_files.saturating_add(1);
        if is_referenced(&name) {
            result.protected += 1;
            continue;
        }
        result.candidates.push(Candidate {
            owner: owner.clone(),
            name,
            size: meta.len(),
            modified_ns,
            file_identity,
        });
    }
    Ok(result)
}

pub(crate) fn safe_thumbnail_dir(root: &Path) -> AppResult<Option<PathBuf>> {
    safe_shelf_subdir(root, "thumbs")
}

pub(crate) fn safe_shelf_subdir(root: &Path, sub: &str) -> AppResult<Option<PathBuf>> {
    if !matches!(sub, "files" | "images" | "thumbs") {
        return Err(AppError::Validation("PATH_UNSAFE".into()));
    }
    for ancestor in root.ancestors() {
        match fs::symlink_metadata(ancestor) {
            Ok(meta) if shelf::is_reparse_point(&meta) => {
                return Err(AppError::Validation("PATH_UNSAFE".into()))
            }
            Ok(_) => {}
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => {}
            Err(error) => return Err(error.into()),
        }
    }
    let root_meta = match fs::symlink_metadata(root) {
        Ok(meta) => meta,
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => return Ok(None),
        Err(error) => return Err(error.into()),
    };
    if !root_meta.is_dir() || shelf::is_reparse_point(&root_meta) {
        return Err(AppError::Validation("PATH_UNSAFE".into()));
    }
    let canonical_root = fs::canonicalize(root)?;
    let dir = root.join(sub);
    let metadata = match fs::symlink_metadata(&dir) {
        Ok(meta) => meta,
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => return Ok(None),
        Err(error) => return Err(error.into()),
    };
    if !metadata.is_dir() || shelf::is_reparse_point(&metadata) {
        return Err(AppError::Validation("PATH_UNSAFE".into()));
    }
    let canonical_dir = fs::canonicalize(&dir)?;
    if canonical_dir.parent() != Some(canonical_root.as_path()) {
        return Err(AppError::Validation("PATH_UNSAFE".into()));
    }
    Ok(Some(canonical_dir))
}

pub(crate) enum DeleteOutcome {
    Deleted(u64),
    Skipped,
}

pub(crate) fn delete_clipboard_thumbnail(
    db: &Db,
    root: &Path,
    candidate: &Candidate,
) -> AppResult<DeleteOutcome> {
    if candidate.owner != Owner::Clipboard {
        return Ok(DeleteOutcome::Skipped);
    }
    delete_thumbnail_transaction(db, root, candidate, |tx, name| {
        let rel = format!("thumbs/{name}");
        tx.query_row(
            "SELECT EXISTS(SELECT 1 FROM clipboard_assets WHERE path = ?1)",
            [rel],
            |r| r.get::<_, bool>(0),
        )
        .map_err(AppError::from)
    })
}

pub(crate) fn delete_shelf_thumbnail(
    db: &Db,
    root: &Path,
    candidate: &Candidate,
) -> AppResult<DeleteOutcome> {
    if candidate.owner != Owner::Shelf {
        return Ok(DeleteOutcome::Skipped);
    }
    let id = candidate
        .name
        .strip_suffix(".png")
        .ok_or_else(|| AppError::Validation("PATH_UNSAFE".into()))?
        .to_string();
    delete_thumbnail_transaction(db, root, candidate, |tx, _| {
        tx.query_row(
            "SELECT EXISTS(SELECT 1 FROM shelf_items WHERE id = ?1 AND kind = 'image')",
            [id],
            |r| r.get::<_, bool>(0),
        )
        .map_err(AppError::from)
    })
}

pub(crate) fn delete_thumbnail_transaction(
    db: &Db,
    root: &Path,
    candidate: &Candidate,
    is_referenced: impl FnOnce(&Connection, &str) -> AppResult<bool>,
) -> AppResult<DeleteOutcome> {
    // DB writer reservation closes the reference-insertion race. Windows deletion is applied to
    // the same verified handle; unsupported platforms conservatively skip the file.
    db.with_conn(|conn| {
        conn.execute_batch("BEGIN IMMEDIATE")?;
        let result = (|| {
            if is_referenced(conn, &candidate.name)? {
                return Ok(DeleteOutcome::Skipped);
            }
            let Some(path) = verified_file(
                root,
                &candidate.name,
                candidate.size,
                candidate.modified_ns,
                candidate.file_identity,
            )?
            else {
                return Ok(DeleteOutcome::Skipped);
            };
            match crate::fs_safety::remove_file_if_unchanged(
                &path,
                candidate.size,
                candidate.modified_ns,
                candidate.file_identity,
            ) {
                Ok(true) => Ok(DeleteOutcome::Deleted(candidate.size)),
                Ok(false) => Ok(DeleteOutcome::Skipped),
                Err(error) if error.kind() == std::io::ErrorKind::NotFound => {
                    Ok(DeleteOutcome::Skipped)
                }
                Err(error) => Err(AppError::from(error)),
            }
        })();
        match result {
            Ok(value) => {
                conn.execute_batch("COMMIT")?;
                Ok(value)
            }
            Err(error) => {
                let _ = conn.execute_batch("ROLLBACK");
                Err(error)
            }
        }
    })
}

pub(crate) fn verified_file(
    root: &Path,
    name: &str,
    size: u64,
    modified: u128,
    identity: u128,
) -> AppResult<Option<PathBuf>> {
    let Some(directory) = safe_thumbnail_dir(root)? else {
        return Ok(None);
    };
    let path = directory.join(name);
    let metadata = match fs::symlink_metadata(&path) {
        Ok(meta) if meta.is_file() && !shelf::is_reparse_point(&meta) => meta,
        Ok(_) => return Ok(None),
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => return Ok(None),
        Err(error) => return Err(error.into()),
    };
    if metadata.len() != size
        || modified_ns(&metadata) != Some(modified)
        || shelf::file_identity(&path) != Some(identity)
    {
        return Ok(None);
    }
    let canonical = fs::canonicalize(&path)?;
    if canonical.parent() != Some(directory.as_path()) {
        return Ok(None);
    }
    Ok(Some(canonical))
}

pub(crate) fn tts_candidate(file: ResourceCacheFile) -> Candidate {
    Candidate {
        owner: Owner::Tts,
        name: file.name,
        size: file.size,
        modified_ns: file.modified_ns,
        file_identity: file.file_identity,
    }
}

pub(crate) fn modified_ns(metadata: &fs::Metadata) -> Option<u128> {
    metadata
        .modified()
        .ok()
        .and_then(|time| time.duration_since(UNIX_EPOCH).ok())
        .map(|d| d.as_nanos())
}

pub(crate) fn cleanup_error_code(error: &AppError) -> &'static str {
    match error {
        AppError::Db(_) => "DATABASE_READ_FAILED",
        AppError::Conflict(_) | AppError::Overloaded(_) => "CLEANUP_BUSY",
        AppError::Validation(_) => "PATH_UNSAFE",
        AppError::Io(error) if error.kind() == std::io::ErrorKind::PermissionDenied => {
            #[cfg(windows)]
            if matches!(error.raw_os_error(), Some(32 | 33)) {
                return "FILE_IN_USE";
            }
            "PERMISSION_DENIED"
        }
        AppError::Io(_) => "INTERNAL_ERROR",
        _ => "INTERNAL_ERROR",
    }
}

pub(crate) fn add_counts(bytes: &mut u64, files: &mut u64, sizes: impl Iterator<Item = u64>) {
    for size in sizes {
        *bytes = bytes.saturating_add(size);
        *files = files.saturating_add(1);
    }
}

pub(crate) fn classify(deleted: u64, skipped: u64, failed: u64, candidates: u64) -> &'static str {
    if skipped > 0 {
        if deleted > 0 || failed > 0 {
            "partial"
        } else {
            "skipped"
        }
    } else if failed > 0 {
        if deleted > 0 {
            "partial"
        } else {
            "failed"
        }
    } else if candidates == 0 || deleted == candidates {
        "success"
    } else {
        "partial"
    }
}

pub(crate) fn overall_status(results: &[CategoryResult]) -> &'static str {
    if results.iter().all(|result| result.status == "success") {
        "success"
    } else if results.iter().all(|result| result.status == "failed") {
        "failed"
    } else {
        "partial"
    }
}

#[allow(clippy::too_many_arguments)]
pub(crate) fn result(
    category: Category,
    status: &str,
    candidates: u64,
    estimated_bytes: u64,
    freed_bytes: u64,
    deleted_files: u64,
    skipped_files: u64,
    failed_files: u64,
    error_code: Option<String>,
    error_message: Option<String>,
) -> CategoryResult {
    CategoryResult {
        category,
        status: status.into(),
        candidates,
        estimated_bytes,
        freed_bytes,
        deleted_files,
        skipped_files,
        failed_files,
        error_code,
        error_message,
    }
}

/// 只读枚举所有卷（本地/可移动/网络/光驱/内存盘），数据目录所在卷排首位。
/// 单卷探测在 `volumes` 内限时并在途去重；非 Windows 返回空列表。
pub(crate) fn disk_snapshot(path: &Path) -> Vec<DiskSnapshot> {
    volumes::collect(path)
}

/// 只读空间分析：统计指定目录的直接子目录占用与最大文件。
/// 只读元数据，不打开文件内容、不写入、不删除；上限与 `truncated` 语义见 `analysis`。
pub fn analyze_disk(path: &str) -> AppResult<DiskScanReport> {
    analysis::scan(Path::new(path))
}
