//! 上传分块落盘：文件持久化先于进度提交。

use super::super::*;
use std::fs::OpenOptions;

/// 写入一个分块。只接受「下一块」或「上一块重写」：
/// - `index == received_chunks`：正常推进；
/// - `index + 1 == received_chunks`：手机端请求超时后的幂等重试。
pub fn write_chunk(
    db: &Db,
    device_id: &str,
    id: &str,
    index: u64,
    bytes: &[u8],
) -> AppResult<MobileFile> {
    db.with_conn(|conn| {
        let row = conn
            .query_row(
                &format!("SELECT {SELECT_COLUMNS} FROM mobile_files WHERE id = ?1"),
                params![id],
                |row| MobileFile::from_row(row),
            )
            .optional()?
            .ok_or_else(|| AppError::NotFound("传输记录不存在".into()))?;

        if row.direction != DIRECTION_TO_DESKTOP || row.device_id != device_id {
            return Err(AppError::NotFound("传输记录不存在".into()));
        }
        if row.status != STATUS_PENDING || !row.sha256.is_empty() {
            return Err(AppError::Conflict("该传输已结束".into()));
        }

        let chunks = row.chunks.max(0) as u64;
        if index >= chunks {
            return Err(AppError::Validation("分块序号越界".into()));
        }
        let expected = expected_chunk_len(row.size.max(0) as u64, index);
        if bytes.len() as u64 != expected {
            return Err(AppError::Validation("分块长度与声明大小不一致".into()));
        }

        let received = row.received_chunks.max(0) as u64;
        let advance = if index == received {
            true
        } else if index + 1 == received {
            false
        } else {
            return Err(AppError::Conflict(format!(
                "分块顺序错误：期望 {received}，收到 {index}"
            )));
        };

        let path = PathBuf::from(&row.stored_path);
        let mut file = OpenOptions::new().read(true).write(true).open(&path)?;
        file.seek(SeekFrom::Start(index.saturating_mul(CHUNK_BYTES)))?;
        if !advance && row.client_transfer_id.is_some() {
            let mut previous = vec![0u8; bytes.len()];
            file.read_exact(&mut previous)?;
            if previous != bytes {
                return Err(AppError::Conflict("重试分块内容与已提交数据不一致".into()));
            }
        } else {
            file.write_all(bytes)?;
            file.sync_all()?;
        }

        let next_received = if advance { received + 1 } else { received };
        let now = now_iso();
        conn.execute(
            "UPDATE mobile_files SET received_chunks = ?1, updated_at = ?2 WHERE id = ?3",
            params![next_received as i64, now, id],
        )?;
        Ok(MobileFile {
            received_chunks: next_received as i64,
            updated_at: now,
            ..row
        })
    })
}
