use std::io::Read;
use std::path::Path;

use sha2::{Digest, Sha256};

use super::extraction_output::{identity, same_object, Created, ExtractionOutput};
use super::{invalid, io_at, platform, staging_windows as native, AppError, AppResult};

impl ExtractionOutput {
    fn remove_record(&mut self, record: &Created) -> AppResult<()> {
        let guards =
            self.ancestors(record.path.parent().unwrap_or_else(|| Path::new("")), false)?;
        let parent = guards.last().unwrap_or(&self.root);
        let name = record
            .path
            .file_name()
            .and_then(|name| name.to_str())
            .ok_or_else(|| invalid("回滚名称无效"))?;
        let mut file = match native::open_existing(parent, name, record.digest.is_none(), true) {
            Ok(file) => file,
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => return Ok(()),
            Err(error) => return Err(io_at("extract.rollback-open-created-object", error)),
        };
        let metadata = file
            .metadata()
            .map_err(|error| io_at("extract.rollback-inspect-created-object", error))?;
        let actual = identity(&file)?;
        if platform::reparse(&metadata)
            || !same_object(&actual, &record.identity)
            || metadata.is_dir() != record.digest.is_none()
        {
            return Err(invalid("回滚对象已被替换，保留当前内容"));
        }
        if let Some(expected) = record.digest {
            if actual != record.identity {
                return Err(invalid("回滚文件被外部修改，保留当前内容"));
            }
            let mut digest = Sha256::new();
            let mut buffer = [0u8; 64 * 1024];
            let mut bytes = 0u64;
            loop {
                let count = file
                    .read(&mut buffer)
                    .map_err(|error| io_at("extract.rollback-check-content", error))?;
                if count == 0 {
                    break;
                }
                bytes += count as u64;
                if bytes > record.identity.size {
                    return Err(invalid("回滚文件大小变化，保留当前内容"));
                }
                digest.update(&buffer[..count]);
            }
            let actual_digest: [u8; 32] = digest.finalize().into();
            if bytes != record.identity.size
                || actual_digest != expected
                || identity(&file)? != record.identity
            {
                return Err(invalid("回滚文件内容变化，保留当前内容"));
            }
        }
        // 文件仍以禁止写入/DELETE共享的句柄锁定；目录删除由系统原子检查为空。
        native::delete(&file)
            .map_err(|error| io_at("extract.rollback-delete-created-object", error))
    }

    fn rollback(&mut self) -> AppResult<()> {
        let mut failures = 0usize;
        let mut first = None;
        while let Some(record) = self.records.pop() {
            if let Err(error) = self.remove_record(&record) {
                failures += 1;
                if first.is_none() {
                    first = Some(error);
                }
            }
        }
        let root_result = if same_object(&identity(&self.root)?, &self.root_identity) {
            native::delete(&self.root)
                .map_err(|error| io_at("extract.rollback-delete-root-directory", error))
        } else {
            Err(invalid("解压根目录身份变化，保留当前内容"))
        };
        if let Err(error) = root_result {
            failures += 1;
            if first.is_none() {
                first = Some(error);
            }
        }
        match first {
            Some(error) => Err(AppError::Io(std::io::Error::new(std::io::ErrorKind::Other, format!("归档[extract.rollback-incomplete]：{failures} 个对象未能安全清理，已保留当前内容；{error}")))),
            None => Ok(()),
        }
    }

    pub(super) fn finish(mut self, result: AppResult<()>) -> AppResult<std::path::PathBuf> {
        if result.is_ok() {
            self.armed = false;
            return Ok(self.path.clone());
        }
        let cleanup = self.rollback();
        self.armed = false;
        match cleanup {
            Ok(()) => result.map(|_| self.path.clone()),
            Err(error) => Err(error),
        }
    }
}

impl Drop for ExtractionOutput {
    fn drop(&mut self) {
        if self.armed {
            let _ = self.rollback();
        }
    }
}
