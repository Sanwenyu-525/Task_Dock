//! 通用软件发现：开始菜单快捷方式、卸载注册表、UWP 应用与常用软件路径。
//!
//! 原则：
//! - 只扫明确位置，绝不全盘搜索；
//! - 浏览器渲染进程等子进程绝不当作独立软件（进程仅参与「运行状态」判定，
//!   窗口层只枚举顶层可交互窗口）；
//! - 扫描结果只作「发现建议」，落库为导航目标时才成为可信配置；
//! - 扫描带进程内缓存（TTL 5 分钟），UI 打开选择器不重复全量扫描。

use std::collections::HashMap;

use std::path::{Path, PathBuf};

use std::sync::atomic::{AtomicBool, Ordering};

use std::sync::{Arc, Mutex, OnceLock};

use std::time::{Duration, Instant};

use serde::Serialize;

use super::validate_exe_path;

/// 真机扫描的来源总数（缓存命中不推送批次）；用于前端展示「已扫描来源 x/y」而非虚假百分比。
pub const SCAN_SOURCES_TOTAL: usize = 5;

/// 单个渐进批次最多携带的条目数：避免来源内大量应用一次性涌入导致整块渲染。
const SCAN_BATCH_CHUNK: usize = 60;

// ── 扫描取消 ────────────────────────────────────────────────

/// 待取消意图上限：scan_id 每次唯一，真正的未消费意图只在「关闭得比扫描还快」时出现，
/// 正常路径会立刻被注册消费；上限只用于兜住异常调用方，防止无界增长。
const MAX_PENDING_CANCELS: usize = 64;

const SCAN_CACHE_TTL: Duration = Duration::from_secs(300);

const MAX_LNK_FILES: usize = 600;

const MAX_LNK_DEPTH: usize = 4;

// ── 分类知识 ────────────────────────────────────────────────

// ── 各来源扫描 ──────────────────────────────────────────────

// ── 渐进采集器 ──────────────────────────────────────────────

// ── 运行状态判定 ────────────────────────────────────────────

#[cfg(test)]
mod tests;

mod part_01;
mod part_02;

pub use part_01::*;
pub use part_02::*;
