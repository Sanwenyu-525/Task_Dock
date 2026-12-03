//! 诊断日志读取：分页查询、错误摘要、脱敏报告导出。
//!
//! 读操作全部在调用线程完成（不经过写线程），约束：
//! - **不把全部历史读进内存**：调用方传 `limit`（≤500）与 `offset`；
//! - **不做无限扫描**：行数上限 + 时间预算（超限置 `truncated` 并如实返回）；
//! - **容忍半截行**：解析失败只计 `skipped`，不影响其它行；
//! - 导出走临时文件 + rename，失败不会破坏已有报告。

use std::io::{BufRead, BufReader, Write};

use std::path::{Path, PathBuf};

use std::sync::atomic::Ordering;

use std::time::{Duration, Instant};

use chrono::{DateTime, FixedOffset};

use serde::{Deserialize, Serialize};

use super::{
    now_iso, Counters, DiagLevel, DiagStatus, DiagnosticEvent, Diagnostics, ACTIVE_FILE,
    ARCHIVE_PREFIX,
};

use crate::db::Db;

use crate::error::{AppError, AppResult};

use crate::security_audit::{self, AuditFilter};

/// 单次扫描的最大行数（防止一次请求扫爆大目录）。
const MAX_SCAN_LINES: u64 = 200_000;

/// 单次扫描的时间预算。
const SCAN_BUDGET: Duration = Duration::from_millis(400);

/// 单次查询返回上限。
const MAX_PAGE: usize = 500;

/// 偏移上限（防止极端深分页）。
const MAX_OFFSET: usize = 100_000;

/// 摘要最多返回的分组数。
const MAX_GROUPS: usize = 50;

/// 导出最多包含的事件条数。
const MAX_EXPORT_RECORDS: usize = 5_000;

/// 审计段请求并入的事件条数上限；`security_audit::list_page` 既有分页钳制为
/// 100 条/页（`MAX_PAGE_LIMIT`），实际生效上限以该只读查询为准，防止审计段撑爆报告。
const MAX_AUDIT_RECORDS: u32 = 100;

/// 预览估算：报告固定外壳（schema/app/range/summary/log_system/privacy 等）字节数。
const REPORT_ENVELOPE_BYTES: u64 = 4_096;

/// 预览不扫描审计表：审计段只计入固定外壳；单条审计事件字节未计入（保守下限）。
const AUDIT_SECTION_ENVELOPE_BYTES: u64 = 512;

#[cfg(test)]
mod tests;

mod part_01;
mod part_02;

pub use part_01::*;
pub use part_02::*;
