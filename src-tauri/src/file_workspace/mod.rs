//! 文件工作区核心层：通用目录浏览与文件操作（多目录文件工作区，2026-11-14）。
//!
//! 语义约定：
//! - 只接受**绝对路径**；所有操作 fail-closed：名称经 `sanitize_name` 清洗，
//!   目标目录先校验存在且为目录，冲突策略显式给定，绝不静默覆盖；
//! - 删除默认走回收站（SHFileOperationW FOF_ALLOWUNDO）；永久删除单独命令语义
//!   （`permanent=true`），并有深度上限与重解析点（符号链接/junction）不跟随保护；
//! - 回收站删除整批只调 **一次** `SHFileOperationW`，但它只有整批返回码与整批
//!   中止标志、没有逐项回调：逐项证明需要 `IFileOperation` + 进度 sink（本轮不
//!   重写）。因此「读不到源状态」「整批报错但源已消失」一律标记
//!   `FS_OP_UNVERIFIED`（未确认），绝不伪造成功。详见「删除」节的评估结论。
//! - 目录复制/移动递归受深度上限与重解析点保护，不做无界递归；
//! - 受保护目录（应用数据目录）拒绝作为删除/移动/复制的目标或源；
//! - 报告逐条给出结果（ok/failed/skipped + 原因），部分成功如实返回，不伪造全成功。
//!
//! 本模块不依赖 Tauri/前端类型；缓存准入用 Tokio，Win32 探测用有界工作线程。

pub mod archive;
pub mod duplicates;
pub mod editor;
pub mod identity;
pub mod known_folders;
pub mod preview;
pub mod stage;
pub mod thumbnail;
pub mod volume;
pub mod volume_catalog;
pub mod watch;
pub(crate) mod windows_new_menu;

mod sample;

use std::fs;
use std::os::windows::fs::MetadataExt;
use std::path::{Path, PathBuf};

use base64::Engine as _;
use serde::{Deserialize, Serialize};

use crate::error::{AppError, AppResult};

/// 单次列目录分页大小：超出返回 has_more 标记（前端按 `nextOffset` 续拉，
/// 万级目录不再只能看到前 8000 项）。单页最多返回的可见条目数。
pub const MAX_LIST_ENTRIES: usize = 8000;
/// 单页最多**扫描**的磁盘条目数（含被隐藏过滤/元数据失败的项）。
///
/// 没有这个上限时，`show_hidden=false` 遇到「大量隐藏项 + 少量可见项」的目录会
/// 在一次 IPC 里遍历整个目录（10 万级条目时长时间占住调用线程）。
/// 达到上限即返回 `has_more`，由前端按 `nextOffset` 继续分页。
pub const MAX_SCAN_PER_PAGE: usize = 16_000;
/// 分页 offset 上限：超过它说明调用方在无意义地遍历超大目录，直接钳制。
pub const MAX_LIST_OFFSET: usize = 5_000_000;
/// 单批操作（复制/移动/删除）路径数上限：与 shelf::MAX_LOCAL_PATHS 对齐。
pub const MAX_OP_PATHS: usize = 500;
/// 名称长度上限（单路径分量）。
pub const MAX_NAME_CHARS: usize = 200;
/// 递归深度上限：防环（重解析点已不跟随，这里是第二道保险）。
const MAX_RECURSE_DEPTH: usize = 64;
/// 递归条目总数上限：防误删超大目录失控。
const MAX_RECURSE_ITEMS: usize = 200_000;

/// Windows 隐藏/系统/重解析点属性位（std MetadataExt::attributes()）。
const FILE_ATTRIBUTE_HIDDEN: u32 = 0x2;
const FILE_ATTRIBUTE_REPARSE_POINT: u32 = 0x400;
const FILE_ATTRIBUTE_READONLY: u32 = 0x1;
const FILE_ATTRIBUTE_SYSTEM: u32 = 0x4;
const FILE_ATTRIBUTE_DIRECTORY: u32 = 0x10;
const FILE_ATTRIBUTE_ARCHIVE: u32 = 0x20;
const FILE_ATTRIBUTE_TEMPORARY: u32 = 0x100;
const FILE_ATTRIBUTE_SPARSE_FILE: u32 = 0x200;
const FILE_ATTRIBUTE_COMPRESSED: u32 = 0x800;
const FILE_ATTRIBUTE_OFFLINE: u32 = 0x1000;
const FILE_ATTRIBUTE_ENCRYPTED: u32 = 0x4000;

/// 把 Windows 属性位转成稳定的小写代码；前端负责本地化展示。
/// `normal` 只在没有任何其他位时出现，避免「普通文件 + 只读」同时显示 normal。
mod listing;
mod move_ops;
mod ops_create;
mod ops_preview;
mod ops_stat;
mod paths;
pub(crate) mod clipboard_export;
mod recycle;
mod transfer;

pub(crate) use listing::*;
pub(crate) use move_ops::*;
pub use ops_create::*;
pub use ops_preview::*;
pub use ops_stat::*;
pub(crate) use paths::*;
pub use recycle::*;
pub(crate) use transfer::*;
