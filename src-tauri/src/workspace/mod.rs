//! 工作现场：把任务关联的应用/网址/文件/目录/Agent 会话存为快照，需要时按顺序恢复。
//!
//! 边界（对应需求「不采集隐私」）：
//! - 只保存窗口类名/标题/进程 exe、屏幕矩形/显示器设备名/DPI 缩放、用户显式登记的
//!   路径与网址；不读窗口内容、不截图；
//! - 不持久化 HWND/PID（重启后无意义），恢复时按窗口身份重新匹配；几何只描述
//!   屏幕矩形与显示器元数据，绝不落句柄（见 `geometry` 模块）；
//! - 恢复动作全部走既有 `navigation` 路由器（重校验目标、如实返回验证级别）；
//! - 每项独立反馈，单项失败不阻断；「已发出启动请求」绝不标成「窗口已恢复」；
//! - 缺失文件 / 已卸载程序 / 已消失的 Agent 会话 → skipped 并给出原因。

mod gate;

pub mod geometry;

use std::panic::AssertUnwindSafe;

use std::sync::atomic::{AtomicBool, Ordering};

use std::sync::{Arc, OnceLock};

use rusqlite::{params, OptionalExtension};

use serde::{Deserialize, Serialize};

use tauri::{AppHandle, Emitter, Manager};

use crate::agents::now_iso;

use crate::db::Db;

use crate::error::{AppError, AppResult};

use crate::navigation::{
    self, router, target_resolver, window_manager, NavigationResult, VerificationLevel,
    ACTION_OPEN_APP, ACTION_OPEN_DIRECTORY, ACTION_OPEN_FILE, ACTION_OPEN_URL,
    ACTION_RESUME_SESSION,
};

pub const MAX_ITEMS_PER_SNAPSHOT: usize = 30;

pub const MAX_SNAPSHOTS: usize = 100;

const RESTORE_INTERVAL_MS: u64 = 350;

// ── 查询 ────────────────────────────────────────────────────

const SNAPSHOT_SELECT: &str =
    "SELECT s.id, s.task_id, t.title, s.name, s.note, s.source, s.item_count,
    s.created_at, s.updated_at, s.last_restored_at, s.restore_count
    FROM workspace_snapshots s LEFT JOIN tasks t ON t.id = s.task_id";

// ── 创建 / 维护 ─────────────────────────────────────────────

// ── 恢复 ────────────────────────────────────────────────────

/// 恢复槽的全局实例：后台恢复串行化的唯一权威。
static RESTORE_GATE: OnceLock<gate::RestoreGate> = OnceLock::new();

#[cfg(test)]
mod tests;

mod part_01;
mod part_02;

pub use part_01::*;
pub use part_02::*;
