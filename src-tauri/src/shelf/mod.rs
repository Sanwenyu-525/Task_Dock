//! 文件暂存架：用户**主动**收纳的临时资料区（文件 / 图片 / 截图 / 文档 / 文件夹 / 链接 / 文本片段）。
//!
//! 与智能剪贴板的职责边界（强约束）：
//! - 剪贴板被动记录复制历史；暂存架由用户显式添加、整理与清理；
//! - **不共享** `clipboard_assets`：该表删除按路径反查、无跨模块引用计数，直接共享
//!   必须改动剪贴板清理策略（AGENTS.md 禁止）。暂存架托管副本写入独立目录
//!   `data_dir/shelf/`，「从剪贴板添加」复制字节生成独立副本 —— 两边删除、清空、
//!   备份互不影响；
//! - 引用模式只存原始路径，**删除暂存记录绝不删除用户原文件**；托管副本只删
//!   Task Dock 自己拥有的文件（uuid 命名 + 归一化校验 + canonical 边界复核）。
//!
//! 安全边界：
//! - 托管文件名由后端生成（`{uuid}.{ext}`），前端传入的任何字符串都不进入路径成分；
//!   `safe_managed_rel` 只接受 `files|images|thumbs` 前缀且无 `..`/分隔符注入；
//! - 删除前用 canonical 路径复核托管文件仍在 shelf 根目录内（防符号链接/重解析点绕过）；
//! - 托管复制写 `.part` 临时文件后原子改名，中断不产生半份"完整"文件；启动时清理残留 `.part`；
//! - 复制前检查磁盘剩余空间与配额；流式分块复制，不整读进内存。

pub(crate) use std::collections::HashSet;
pub(crate) use std::io::{BufReader, BufWriter, Read, Write};
pub(crate) use std::path::{Component, Path, PathBuf};
pub(crate) use std::sync::{Arc, Condvar, Mutex};

pub(crate) use chrono::{Duration, SecondsFormat, Utc};
pub(crate) use rusqlite::{params, params_from_iter, Connection, OptionalExtension};
pub(crate) use serde::Serialize;

pub(crate) use crate::db::{Db, Settings};
pub(crate) use crate::error::{AppError, AppResult};

// ── 常量 ────────────────────────────────────────────────────

pub const KIND_FILE: &str = "file";
pub const KIND_FOLDER: &str = "folder";
pub const KIND_IMAGE: &str = "image";
pub const KIND_LINK: &str = "link";
pub const KIND_TEXT: &str = "text";

pub const MODE_REFERENCE: &str = "reference";
pub const MODE_MANAGED: &str = "managed";
pub const MODE_LINK: &str = "link";

/// 文本片段 / 文本文件预览上限（对齐剪贴板 MAX_TEXT_BYTES）。
pub const MAX_TEXT_BYTES: usize = 512 * 1024;
/// 链接 URL 上限（对齐 navigation::validate_url）。
pub const MAX_URL_BYTES: usize = 2048;
/// 单个托管文件上限：引用模式无上限；托管副本超过该值应改用引用模式。
pub const MAX_MANAGED_FILE_BYTES: u64 = 2 * 1024 * 1024 * 1024;
/// 复制分块：流式处理，不把大文件读进内存。
const COPY_CHUNK: usize = 256 * 1024;
/// 复制前要求的磁盘剩余余量：文件本身 + 128MB 安全边界。
const DISK_FREE_MARGIN: u64 = 128 * 1024 * 1024;
/// 并发托管复制上限：防止批量拖入打满磁盘带宽与线程池。
const COPY_CONCURRENCY: usize = 4;
/// 文本类扩展名白名单（预览用；小写、无点）。
const TEXT_EXTS: &[&str] = &[
    "txt", "md", "markdown", "json", "log", "csv", "ini", "cfg", "conf", "yaml", "yml", "toml",
    "xml", "html", "htm", "js", "mjs", "ts", "tsx", "jsx", "py", "rs", "go", "c", "h", "cpp",
    "hpp", "cs", "java", "css", "bat", "cmd", "ps1", "sh", "sql",
];
/// 图片类扩展名白名单（小写、无点）。
const IMAGE_EXTS: &[&str] = &["png", "jpg", "jpeg", "gif", "webp", "bmp"];

mod cleanup;
pub mod group_delivery;
mod items;
mod lists;
mod orphan;
mod paths;
mod readers;
mod state;
mod types;
mod utils;

pub use cleanup::*;
pub use group_delivery::*;
pub use items::*;
pub use lists::*;
pub use orphan::*;
pub use paths::*;
pub use readers::*;
pub use state::*;
pub use types::*;
pub use utils::*;

pub mod batch;
pub mod dedup;
pub mod drag_out;
pub mod drop_targets;
pub mod fsops;
pub mod ingest;
pub mod recycle;
pub mod rules;
pub mod sendto;
pub mod tags;
pub mod trash;
pub mod url_download;
pub mod url_file;
pub mod url_image;

#[cfg(test)]
mod tests;
