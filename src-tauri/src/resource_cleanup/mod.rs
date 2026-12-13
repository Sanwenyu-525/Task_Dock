//! 由用户显式触发的应用缓存扫描、预览与清理。
//!
//! 固定类别白名单：暂存架陈旧原子写入残留、TTS 服务缓存、剪贴板/暂存架无引用缩略图。
//! 执行只接受服务端预览 ID，并再次验证文件身份。
//! Windows 通过拒绝并发写/删共享的文件句柄复核后对同一对象设置删除标记；其他平台跳过。
//!
//! 同模块还提供只读资源概览与进程诊断（`probes` / `diagnostics`）：按需采样、
//! 不注册后台轮询、不结束任何进程、不读取命令行。

mod analysis;
mod analysis_local_path;
mod analysis_protection;
mod analysis_tasks;

mod diagnostics;

mod memory;

mod probes;

mod storage;

mod user_junk;

pub(crate) mod volumes;

pub use analysis::{DiskScanFile, DiskScanFolder, DiskScanReport};
pub use analysis_tasks::{analyze_disk_task, cancel_disk_analysis};

pub use diagnostics::{CpuSampler, ProcessDiagnostics, SelfProcessSnapshot};

pub use memory::{MemoryCatalog, MemoryReleaseReport, MemoryReleaseSource, MemorySource};

pub use storage::{StorageBreakdown, StorageEntry};

pub use user_junk::{
    JunkCategory, JunkCategoryPreview, JunkCategoryResult, JunkExecutionReport, JunkPreview,
    UserJunkState,
};

use std::collections::{HashMap, HashSet};

use std::fs;

use std::path::{Path, PathBuf};

use std::sync::{Arc, Mutex};

use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

use rusqlite::Connection;

use serde::{Deserialize, Serialize};

use uuid::Uuid;

use crate::audio::{cache::ResourceCacheFile, AudioService};

use crate::clipboard::ClipboardRuntime;

use crate::db::Db;

use crate::error::{AppError, AppResult};

use crate::shelf::{self, ShelfState};

const PREVIEW_TTL: Duration = Duration::from_secs(5 * 60);

const MAX_PREVIEWS: usize = 32;

const MAX_SCAN_ENTRIES: usize = 10_000;

const SCAN_TIME_BUDGET: Duration = Duration::from_secs(5);

const SHELF_TEMP_MIN_AGE: Duration = Duration::from_secs(24 * 60 * 60);

#[cfg(test)]
mod tests;

mod part_01;
mod part_02;

pub use part_01::*;
pub use part_02::*;
