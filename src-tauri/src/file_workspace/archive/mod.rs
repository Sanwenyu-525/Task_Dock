//! 有界 ZIP 归档：压缩文件无覆盖发布；解压独占最终目录并按身份台账回滚。

mod compress;
mod extract;
#[cfg(windows)]
mod extraction_output;
#[cfg(windows)]
mod extraction_rollback;
mod platform;
mod preflight;
mod staging;
#[cfg(windows)]
mod staging_windows;
mod validation;

use serde::Serialize;

use crate::error::{AppError, AppResult};

pub use compress::compress_paths;
pub use extract::{extract_zip, preview_zip};
use staging::Staging;

const MAX_ENTRIES: usize = 20_000;
const MAX_DEPTH: usize = 64;
const MAX_FILE_BYTES: u64 = 2 * 1024 * 1024 * 1024;
const MAX_TOTAL_BYTES: u64 = 8 * 1024 * 1024 * 1024;
const PREVIEW_ENTRIES: usize = 100;

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct FsArchiveResult {
    pub path: String,
    pub entry_count: usize,
    pub total_bytes: u64,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct FsArchivePreview {
    pub entries: Vec<String>,
    pub entry_count: usize,
    pub total_bytes: u64,
    pub source_version: String,
}

fn check_cancelled(cancelled: &dyn Fn() -> bool) -> AppResult<()> {
    if cancelled() {
        Err(AppError::Conflict("归档操作已取消".into()))
    } else {
        Ok(())
    }
}

fn invalid(message: impl Into<String>) -> AppError {
    AppError::Validation(message.into())
}

fn io_at(stage: &'static str, error: std::io::Error) -> AppError {
    AppError::Io(std::io::Error::new(
        error.kind(),
        format!("归档[{stage}]：{error}"),
    ))
}

fn at_stage(stage: &'static str, error: AppError) -> AppError {
    match error {
        AppError::Io(error) => io_at(stage, error),
        other => other,
    }
}

fn zip_error(error: zip::result::ZipError) -> AppError {
    match error {
        zip::result::ZipError::Io(error) => io_at("zip.codec", error),
        _ => invalid(format!("ZIP 文件无效或不受支持：{error}")),
    }
}

#[cfg(all(test, windows))]
mod extraction_tests;
#[cfg(all(test, windows))]
mod staging_tests;
#[cfg(test)]
mod tests;
