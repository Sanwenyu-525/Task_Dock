//! Agent 操作生命周期（v86）：统一「谁正在改什么」。
//!
//! 定位：
//! - 本模块只记录**过程状态**（running → committed/failed/conflict/interrupted），
//!   不替代 `agent_activity_logs`（那仍是追加式审计历史，只增不改）。
//! - 业务写入仍由既有 `service::*` 完成；本模块不复制任何业务 SQL。
//! - 完成状态必须由真实提交结果驱动：业务事务回滚时**绝不**写 committed；
//!   无法确定的（进程退出、租约过期）一律收敛为 `interrupted`，由前端如实展示。
//!
//! 四个入口的接入点：
//! ```text
//! CLI  ── 独立进程：写命令开始/结束各一次；Windows 提示桌面立即做 SQLite 游标同步
//! MCP  ── bridge 进程内：操作完成与业务写入、审计同一事务提交
//! REST ── 请求认证后开始；幂等重放不创建新操作；超时/断开按真实提交结果收敛
//! File ── 受控导入：数据库提交与文件归档分开记录，归档失败不改写为业务失败
//! ```
//!
//! 事件（`agent-operation-changed`）只传元数据，**不作为事实来源**：
//! 前端以数据库为真源，事件用于低延迟更新，丢失后由游标同步补齐。

use std::collections::HashMap;

use std::sync::atomic::{AtomicBool, Ordering};

use std::sync::{Arc, Mutex, OnceLock, RwLock};

use std::time::Duration;

use rusqlite::{Connection, OptionalExtension};

use serde::{Deserialize, Serialize};

use crate::db::Db;

use crate::error::{AppError, AppResult};

use super::{error_code, Page, Principal};

/// 操作事件名（camelCase 载荷，与前端 `bridge.ts` 契约一致）。
pub const OPERATION_EVENT: &str = "agent-operation-changed";

/// 租约时长（秒）。执行方需在到期前心跳续租，否则视为中断。
pub const LEASE_SECS: i64 = 90;

/// 共享心跳调度周期：一个租约期内至少续租 6 次；同一 tick 顺带扫描过期租约。
pub const HEARTBEAT_SECS: u64 = 15;

/// 心跳连续失败多少次后放弃本进程的续租（避免锁长时间不可用时无限占位）。
const MAX_HEARTBEAT_ERRORS: u32 = 20;

/// 单次活动查询上限。
pub const MAX_ACTIVE_LIMIT: u32 = 50;

/// 启动恢复返回的活动操作上限（不随历史条数截断；超过时仍需保证不遗漏常规规模）。
pub const MAX_BOOTSTRAP_ACTIVE: u32 = 1000;

/// 单次历史查询上限。
pub const MAX_LIST_LIMIT: u32 = 200;

/// 单次游标同步上限。
pub const MAX_SYNC_LIMIT: u32 = 100;

/// 终态记录保留天数（活动审计仍按既有策略保留）。
pub const RETENTION_DAYS: i64 = 30;

/// 单次清理最多处理的行数。
pub const MAX_SWEEP: usize = 200;

// ── 状态与阶段 ───────────────────────────────────────────────────

// ── 数据模型 ─────────────────────────────────────────────────────

// ── 事件发射（进程内）────────────────────────────────────────────
//
// CLI 是独立进程，提交后用无载荷系统事件唤醒桌面，前端仍从数据库游标同步。
// 进程内的 MCP / REST / 文件导入经此回调即时推送，事件丢失不影响事实。

static EMITTER: OnceLock<RwLock<Option<OperationEmitter>>> = OnceLock::new();

// ── 租约运行期（共享调度器）──────────────────────────────────────
//
// 长操作必须在租约到期前续租，否则会被 `interrupt_stale` 判为中断。
// 设计要点：
// - **进程级唯一**：整个进程只有一个后台线程（首次 `start_runtime` 时创建），
//   短操作只登记/注销一个 ID，不会各自开线程；
// - 只续租**本进程启动的操作**：其它进程（例如并行 CLI）的行由它们自己续租，
//   避免一个进程替另一个进程「续命」把真实失联掩盖掉；
// - 心跳只写 `lease_expires_at`，不改 `updated_at` / `state_revision`，
//   因此不会推动游标、也不会和状态版本比较互相干扰；
// - 终态不可被心跳复活：`heartbeat` 的 WHERE 限定 `status='running'`，
//   影响行数为 0 即注销该 ID。

static TRACKED: OnceLock<Mutex<HashMap<String, LeaseEntry>>> = OnceLock::new();

static RUNTIME_STARTED: AtomicBool = AtomicBool::new(false);

// ── 生命周期写入 ─────────────────────────────────────────────────

// ── 事务内完成守卫 ───────────────────────────────────────────────
//
// 用于「业务写入 + 操作收尾必须原子」的入口（REST、文件导入、CLI 资源写入）：
// 把 `complete_tx` 挂到既有 `WriteGuard` 事务链上，业务回滚时操作状态一并回滚，
// 业务提交时操作状态同时生效，从结构上消除「业务已提交、操作记录未完成」的窗口。

// ── 查询 ─────────────────────────────────────────────────────────

const SELECT_COLUMNS: &str = "SELECT id, agent_id, actor_kind, interface, action, resource_kind,
        resource_id, project_id, status, phase, state_revision, revision, request_id,
        error_code, detail, started_at, updated_at, finished_at, lease_expires_at
   FROM agent_operations";

// ── 脱敏 ─────────────────────────────────────────────────────────

const SECRET_MARKERS: &[&str] = &[
    "token=",
    "token:",
    "password=",
    "passwd=",
    "secret=",
    "api_key=",
    "apikey=",
    "authorization:",
];

#[cfg(test)]
mod tests;

mod guard;
mod composite_guard;
pub use composite_guard::CompositeGuard;
mod part_01;
mod part_02;
mod dirty_signal;

pub use guard::OperationGuard;
pub use part_01::*;
pub use part_02::*;
pub use dirty_signal::{init_event_emitter, shutdown_event_emitter};
