//! 发送执行：预览、提交真实文件写入/复制/移动、批次终态回写、失败重试、撤销。
//!
//! 职责边界：
//! - 本模块**不实现**文件系统语义，一律复用 `file_workspace`（校验/冲突/复制/移动）与
//!   `fsops`（排队/并发/取消/逐条报告/回收站）；
//! - 目标目录必须显式传入并校验，「当前上下文」只用于推荐，绝不代替显式目标；
//! - 部分成功如实回写：条目状态按逐条结果更新，不用整体布尔值掩盖失败；
//! - 文件名解析只有一处（[`resolve_name`]），预览与执行共用同一函数，
//!   冲突策略（skip / rename / overwrite）在规划阶段就决定，不会「先改名再跳过」。

use std::path::{Path, PathBuf};
use std::sync::Arc;

use rusqlite::Connection;
use serde_json::json;
use tauri::{AppHandle, Emitter, Manager};

use crate::clipboard;
use crate::db::Db;
use crate::error::{AppError, AppResult};
use crate::file_workspace as fw;
use crate::fsops::{self, WriteEntry};

use super::batches::{self, BatchUpdate, NewBatch};
use super::store;
use super::{
    BatchEntry, BatchUndoResult, PreviewConflict, PreviewCounts, PreviewUnsupported,
    TargetValidation, TransferBatch, TransferItem, TransferOptions, TransferPreview,
    TransferTarget, DEFAULT_SENT_RETENTION_DAYS, MAX_ADD_BATCH,
};

pub const BATCH_EVENT: &str = "transfer:batch-changed";
const MAX_PREVIEW_CONFLICTS: usize = 50;
/// 撤销时等待文件任务终态的上限；超过就如实报告「仍在进行」，不谎报成功。
const UNDO_WAIT: std::time::Duration = std::time::Duration::from_secs(20);

mod batch;
mod finalize;
mod helpers;
mod monitor;
mod plan;
mod start;
mod target;
mod undo;

pub use batch::*;
pub use finalize::*;
pub use helpers::*;
pub use monitor::*;
pub use plan::*;
pub use start::*;
pub use target::*;
pub use undo::*;

#[cfg(test)]
mod tests;
