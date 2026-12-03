//! Agent 工作时间统计（按需聚合，不建第二套监控、不写回原始运行状态）。
//!
//! ## 语义
//! - **总运行跨度**：轮次首个已受理事件到终态/最后事件的墙钟跨度（跨窗口裁剪）。
//! - **执行时长**：只有可靠 `running` 事件区间（observed 证据、置信度达标、
//!   相邻事件间隔 ≤ 4h）才计入；其余一律「未知」。
//! - **等待时长**：`waiting` 状态区间（权限请求/输入/通知等待统一映射为 waiting）。
//! - **失败率** = 可靠 failed 轮次数 / (可靠 completed + 可靠 failed)。运行中、
//!   已断开、无可靠终态事件的轮次都不进分母，单独显示「未确认」。
//! - **来源隔离**：默认 `origin = real`；mock/benchmark/selftest/manual 必须显式切换。
//!
//! ## 数据来源与归属
//! 现有 Hook 适配器多数不提供 `run_id`，轮次事件在 `agent_events.run_external_id`
//! 为 NULL。对这类轮次按「会话内时间窗」（started_at 到下一轮 started_at）归属事件，
//! 并在结果里标注 `window_attributed`，绝不当作精确归属。
//!
//! ## 性能
//! 一次查询只做：1 次来源列表、1 次轮次列表（带时间范围 + 上限）、按来源 1~N 次
//! 事件查询（带 run_id/会话 IN 过滤、时间范围、事件上限、受理序号排序）。
//! 不在每个事件到达时重算；所有结果缓存由调用方按需刷新。

pub mod timeline;

use std::collections::{BTreeMap, BTreeSet, HashMap};

use chrono::{DateTime, Datelike, TimeZone, Utc};

use rusqlite::{params, params_from_iter, Connection};

use serde::{Deserialize, Serialize};

use crate::error::{AppError, AppResult};

use timeline::{analyze_run, RawEvent, RunInput, SliceKind, Terminal};

/// 允许查询的最大时间跨度（天）。
const MAX_RANGE_DAYS: i64 = 366;

const DEFAULT_MAX_RUNS: u32 = 5_000;

const HARD_MAX_RUNS: u32 = 20_000;

/// 单次查询最多载入的事件行数（超出即标记截断，绝不静默丢数据）。
const MAX_EVENTS: usize = 150_000;

/// 事件回看的额外余量：保证跨窗口轮次在窗口起点前的最后状态可见。
const EVENT_LOOKBACK_MS: i64 = 6 * 3600 * 1000;

const DEFAULT_SESSION_LIMIT: u32 = 20;

const MAX_SESSION_LIMIT: u32 = 100;

/// occurred_at 缺失、用 received_at 兜底的事件标记（时间不可靠，不计入时长）。
const RECEIVED_FALLBACK: &str = "received_fallback";

#[cfg(test)]
mod tests;

mod part_01;
mod part_02;

pub use part_01::*;
pub use part_02::*;
