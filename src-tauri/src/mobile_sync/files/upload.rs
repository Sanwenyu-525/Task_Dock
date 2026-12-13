//! 上传创建幂等与完成日志。pending 的非空 sha256 表示已持久化完成意图。

use super::*;
use rusqlite::Connection;
use std::fs::OpenOptions;

#[path = "chunks.rs"]
mod chunks;
#[path = "recovery.rs"]
mod recovery;
pub use chunks::write_chunk;
pub use recovery::recover_pending;

fn load_row(conn: &Connection, id: &str) -> AppResult<MobileFile> {
    conn.query_row(
        &format!("SELECT {SELECT_COLUMNS} FROM mobile_files WHERE id = ?1"),
        [id],
        MobileFile::from_row,
    )
    .optional()?
    .ok_or_else(|| AppError::NotFound("传输记录不存在".into()))
}

/// 旧入口保持每次创建一条记录的语义。
pub fn create_upload(
    db: &Db,
    root: &Path,
    device_id: &str,
    raw_name: &str,
    size: u64,
) -> AppResult<MobileFile> {
    create_inner(db, root, device_id, raw_name, size, None)
}

pub fn create_upload_idempotent(
    db: &Db,
    root: &Path,
    device_id: &str,
    raw_name: &str,
    size: u64,
    client_transfer_id: &str,
) -> AppResult<MobileFile> {
    if client_transfer_id.is_empty()
        || client_transfer_id.len() > 128
        || !client_transfer_id
            .bytes()
            .all(|byte| byte.is_ascii_alphanumeric() || matches!(byte, b'_' | b'-'))
    {
        return Err(AppError::Validation("clientTransferId 格式无效".into()));
    }
    create_inner(
        db,
        root,
        device_id,
        raw_name,
        size,
        Some(client_transfer_id),
    )
}

fn create_inner(
    db: &Db,
    root: &Path,
    device_id: &str,
    raw_name: &str,
    size: u64,
    client_transfer_id: Option<&str>,
) -> AppResult<MobileFile> {
    ensure_dirs(root)?;
    validate_size(size)?;
    let mut created_temp = None;
    // Immediate 事务同时覆盖幂等查询与配额，其他连接也不能穿过检查创建重复记录。
    let result = db.with_transaction(|conn| {
        if let Some(key) = client_transfer_id {
            if let Some(file) = replay_create(conn, device_id, key, raw_name, size)? {
                return Ok(file);
            }
        }
        let pending: i64 = conn.query_row(
            "SELECT COUNT(*) FROM mobile_files
              WHERE device_id = ?1 AND direction = ?2 AND status = ?3",
            params![device_id, DIRECTION_TO_DESKTOP, STATUS_PENDING],
            |row| row.get(0),
        )?;
        if pending >= MAX_PENDING_UPLOADS {
            return Err(AppError::Conflict("同时进行的上传过多，请稍后重试".into()));
        }
        let id = Uuid::new_v4().simple().to_string();
        let temp = temp_path(root, &id);
        OpenOptions::new()
            .write(true)
            .create_new(true)
            .open(&temp)?
            .sync_all()?;
        created_temp = Some(temp.clone());
        let now = now_iso();
        conn.execute(
            "INSERT INTO mobile_files
               (id, device_id, direction, name, size, sha256, status, stored_path,
                chunk_size, chunks, received_chunks, created_at, updated_at,
                client_transfer_id, upload_request_name)
             VALUES (?1, ?2, ?3, ?4, ?5, '', ?6, ?7, ?8, ?9, 0, ?10, ?10, ?11, ?12)",
            params![
                id,
                device_id,
                DIRECTION_TO_DESKTOP,
                sanitize_file_name(raw_name),
                size as i64,
                STATUS_PENDING,
                temp.to_string_lossy().to_string(),
                CHUNK_BYTES as i64,
                chunk_count(size) as i64,
                now,
                client_transfer_id,
                client_transfer_id.map(|_| raw_name)
            ],
        )?;
        load_row(conn, &id)
    });
    if result.is_err() {
        if let Some(path) = created_temp {
            let _ = fs::remove_file(path);
        }
    }
    result
}

fn replay_create(
    conn: &Connection,
    device_id: &str,
    key: &str,
    raw_name: &str,
    size: u64,
) -> AppResult<Option<MobileFile>> {
    let existing: Option<(String, String)> = conn
        .query_row(
            "SELECT id, upload_request_name FROM mobile_files
          WHERE device_id = ?1 AND client_transfer_id = ?2",
            params![device_id, key],
            |row| Ok((row.get(0)?, row.get(1)?)),
        )
        .optional()?;
    let Some((id, original_name)) = existing else {
        return Ok(None);
    };
    let mut file = load_row(conn, &id)?;
    if original_name != raw_name || file.size != size as i64 {
        return Err(AppError::Conflict(
            "clientTransferId 已用于不同的文件参数".into(),
        ));
    }
    if file.status == STATUS_PENDING
        && file.received_chunks > 0
        && file.received_chunks < file.chunks
    {
        let committed = (file.received_chunks as u64 * CHUNK_BYTES).min(size);
        let mut input = File::open(&file.stored_path)?.take(committed);
        let mut hasher = Sha256::new();
        let mut buffer = [0u8; 64 * 1024];
        let mut total = 0;
        loop {
            let read = input.read(&mut buffer)?;
            if read == 0 {
                break;
            }
            total += read as u64;
            hasher.update(&buffer[..read]);
        }
        if total != committed {
            return Err(AppError::Conflict("上传文件的已提交前缀不可用".into()));
        }
        file.received_sha256 = Some(format!("{:x}", hasher.finalize()));
    }
    Ok(Some(file))
}

fn temp_path(root: &Path, id: &str) -> PathBuf {
    root.join(SUBDIR_TMP).join(format!("{id}.part"))
}

fn destination_path(root: &Path, row: &MobileFile) -> PathBuf {
    inbox_dir(root).join(stored_disk_name(&row.id, &row.name))
}

fn validate_complete_file(root: &Path, path: &Path, size: u64) -> AppResult<()> {
    let meta = fs::symlink_metadata(path).map_err(|error| {
        if error.kind() == std::io::ErrorKind::NotFound {
            AppError::Validation("上传文件不可用".into())
        } else {
            error.into()
        }
    })?;
    if meta.file_type().is_symlink() || !meta.is_file() || meta.len() != size {
        return Err(AppError::Validation(
            "上传文件类型或大小与声明不一致".into(),
        ));
    }
    ensure_regular_file_inside(root, path)?;
    Ok(())
}

/// 文件与数据库不能共用事务；先提交摘要作为完成意图，再改名，最后置 ready。
/// 三个阶段的任意失败均可由同一 complete 请求或启动恢复重入。
pub fn complete_upload(db: &Db, root: &Path, device_id: &str, id: &str) -> AppResult<MobileFile> {
    ensure_dirs(root)?;
    db.with_conn(|conn| complete_locked(conn, root, device_id, id))
}

fn complete_locked(
    conn: &Connection,
    root: &Path,
    device_id: &str,
    id: &str,
) -> AppResult<MobileFile> {
    let row = load_row(conn, id)?;
    if row.direction != DIRECTION_TO_DESKTOP || row.device_id != device_id {
        return Err(AppError::NotFound("传输记录不存在".into()));
    }
    if row.status == STATUS_READY {
        return Ok(row);
    }
    if row.status != STATUS_PENDING {
        return Err(AppError::Conflict("该传输已结束".into()));
    }
    if row.received_chunks != row.chunks {
        return Err(AppError::Conflict("分块尚未传完".into()));
    }
    let temp = temp_path(root, id);
    let destination = destination_path(root, &row);
    if Path::new(&row.stored_path) != temp && Path::new(&row.stored_path) != destination {
        return Err(AppError::Validation("上传文件路径无效".into()));
    }
    let renamed = destination.try_exists()?;
    if renamed && temp.try_exists()? && row.sha256.is_empty() {
        return Err(AppError::Conflict("上传完成路径存在歧义".into()));
    }
    let source = if renamed { &destination } else { &temp };
    validate_complete_file(root, source, row.size as u64)?;
    let sha256 = sha256_file(source)?;
    if !row.sha256.is_empty() && row.sha256 != sha256 {
        return Err(AppError::Validation("上传文件与完成日志摘要不一致".into()));
    }
    if renamed && temp.try_exists()? {
        validate_complete_file(root, &temp, row.size as u64)?;
        if sha256_file(&temp)? != sha256 {
            return Err(AppError::Validation(
                "上传临时副本与完成日志摘要不一致".into(),
            ));
        }
    }
    OpenOptions::new()
        .read(true)
        .write(true)
        .open(source)?
        .sync_all()?;
    let now = now_iso();
    conn.execute(
        "UPDATE mobile_files SET sha256 = ?1, updated_at = ?2 WHERE id = ?3",
        params![sha256, now, id],
    )?;
    if !renamed {
        fs::rename(&temp, &destination)?;
    }
    conn.execute(
        "UPDATE mobile_files SET status = ?1, stored_path = ?2,
                updated_at = ?3, completed_at = ?3 WHERE id = ?4",
        params![
            STATUS_READY,
            destination.to_string_lossy().to_string(),
            now,
            id
        ],
    )?;
    // 正常路径只有一个副本；保留重复临时文件直至 ready 已提交后才可安全回收。
    if renamed && temp.try_exists()? {
        fs::remove_file(&temp)?;
    }
    load_row(conn, id)
}

#[cfg(test)]
#[path = "upload_tests.rs"]
mod tests;
