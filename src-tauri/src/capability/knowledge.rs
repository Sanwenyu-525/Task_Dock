//! 知识库：文档导入、分块索引、检索、关联与删除语义。
//!
//! 原文边界：
//! - 引用模式（reference）只记录绝对路径与索引正文，删除文档不删除原文件；
//! - 导入模式（imported）复制到 `<data>/knowledge/<kb>/<uuid>.<ext>`，删除文档只删副本；
//! - 任何路径都不删除用户原文件。
//!
//! 检索 v1 使用分块 LIKE（与 `global_search` 同一转义口径），兼容中文；
//! FTS5 / Embedding 属于 P2，不在此处假设可用。

pub(crate) use rusqlite::{params, Connection, OptionalExtension};
pub(crate) use serde::{Deserialize, Serialize};
pub(crate) use std::path::{Path, PathBuf};

pub(crate) use crate::db::Db;
pub(crate) use crate::error::{AppError, AppResult};

pub(crate) use super::{
    check_text, content_hash, knowledge_root, managed_file_name, normalize_kb_binding, now_iso,
    truncate_chars, MAX_DOCUMENTS_PER_KB, MAX_DOCUMENT_BYTES, MAX_SEARCH_LIMIT,
};

/// 分块大小（字符）与重叠（字符）。
const CHUNK_CHARS: usize = 1200;
const CHUNK_OVERLAP: usize = 200;
/// 文件夹导入上限。
const MAX_FOLDER_FILES: usize = 2000;
const MAX_FOLDER_DEPTH: usize = 8;
const MAX_FOLDER_BYTES: usize = 32 * 1024 * 1024;
/// 导入明细最多返回条数（计数仍完整）。
const MAX_REPORT_ITEMS: usize = 200;

/// 桌面托管文件跟随实际打开的数据库，包括便携与隔离实例。
pub(crate) fn profile_data_dir(db: &Db) -> AppResult<PathBuf> {
    let file = db
        .path()
        .ok_or_else(|| AppError::Validation("知识库缺少本机数据库路径".into()))?;
    let mut dir = std::path::absolute(file)?;
    dir.pop();
    Ok(dir)
}

mod bases;
mod cleanup;
mod docs;
mod import;
mod links;
mod managed_file;
mod refresh;
mod schema;
mod search;
mod source;
mod types;
mod validation;
pub mod wiki;

pub use bases::*;
pub(crate) use cleanup::retry_managed_deletes;
pub use docs::*;
pub use import::*;
pub use links::*;
pub use refresh::*;
pub use schema::*;
pub use search::*;
pub use source::*;
pub use types::*;
pub use validation::*;

#[cfg(test)]
mod tests;
