//! 启动对账：保留可续传记录，恢复完成意图，清理无归属临时文件。

use super::*;
use std::collections::HashSet;

pub fn recover_pending(db: &Db, root: &Path) -> AppResult<usize> {
    ensure_dirs(root)?;
    // 完整对账与孤儿清理共用上传/完成/删除的锁，避免清掉刚创建但尚未插入的文件。
    db.with_conn(|conn| {
        let mut statement =
            conn.prepare("SELECT id FROM mobile_files WHERE status = ?1 ORDER BY id")?;
        let rows = statement.query_map([STATUS_PENDING], |row| row.get::<_, String>(0))?;
        let ids = rows.collect::<rusqlite::Result<Vec<_>>>()?;
        drop(statement);
        let mut removed = 0;
        let mut first_error = None;
        for id in ids {
            match recover_one(conn, root, &id) {
                Ok(count) => removed += count,
                Err(error) => {
                    first_error.get_or_insert(error);
                }
            }
        }
        if let Err(error) = clean_orphans(conn, root) {
            first_error.get_or_insert(error);
        }
        match first_error {
            Some(error) => Err(error),
            None => Ok(removed),
        }
    })
}

fn clean_orphans(conn: &Connection, root: &Path) -> AppResult<()> {
    let mut statement = conn.prepare("SELECT stored_path FROM mobile_files")?;
    let rows = statement.query_map([], |row| row.get::<_, String>(0))?;
    let referenced = rows.collect::<rusqlite::Result<HashSet<_>>>()?;
    for entry in fs::read_dir(root.join(SUBDIR_TMP))? {
        let entry = entry?;
        let path = entry.path();
        if entry.file_type()?.is_file() && !referenced.contains(&path.to_string_lossy().to_string())
        {
            fs::remove_file(path)?;
        }
    }
    Ok(())
}

fn recover_one(conn: &Connection, root: &Path, id: &str) -> AppResult<usize> {
    let row = match load_row(conn, id) {
        Ok(row) if row.status == STATUS_PENDING => row,
        Ok(_) | Err(AppError::NotFound(_)) => return Ok(0),
        Err(error) => return Err(error),
    };
    // 兼容旧版在 rename 后、ready 提交前崩溃的窗口：认领确定性的 inbox 路径。
    if !row.sha256.is_empty() || destination_path(root, &row).try_exists()? {
        return match complete_locked(conn, root, &row.device_id, id) {
            Ok(_) => Ok(0),
            Err(AppError::Validation(_) | AppError::Conflict(_)) => mark_failed(conn, id),
            Err(error) => Err(error),
        };
    }
    if row.client_transfer_id.is_none() {
        conn.execute("DELETE FROM mobile_files WHERE id = ?1", [id])?;
        return Ok(1);
    }
    let temp = temp_path(root, id);
    if Path::new(&row.stored_path) != temp {
        return mark_failed(conn, id);
    }
    let committed = (row.received_chunks.max(0) as u64 * CHUNK_BYTES).min(row.size as u64);
    if !temp.try_exists()? && committed == 0 {
        OpenOptions::new()
            .write(true)
            .create_new(true)
            .open(&temp)?
            .sync_all()?;
    }
    let meta = match fs::symlink_metadata(&temp) {
        Ok(meta) => meta,
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => return mark_failed(conn, id),
        Err(error) => return Err(error.into()),
    };
    if meta.file_type().is_symlink() || !meta.is_file() || meta.len() < committed {
        return mark_failed(conn, id);
    }
    // 分块文件已 sync 但进度未提交时，丢弃未确认尾部；下次从 DB 进度重传。
    if meta.len() > committed {
        let file = OpenOptions::new().write(true).open(&temp)?;
        file.set_len(committed)?;
        file.sync_all()?;
    }
    Ok(0)
}

fn mark_failed(conn: &Connection, id: &str) -> AppResult<usize> {
    conn.execute(
        "UPDATE mobile_files SET status = ?1, updated_at = ?2 WHERE id = ?3",
        params![STATUS_FAILED, now_iso(), id],
    )?;
    Ok(0)
}
