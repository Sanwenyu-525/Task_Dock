//! 安全审计多源统一查询适配层（冻结契约见 `tmp/acceptance/logging-phase2/interfaces.md` §3.1）。
//!
//! # 边界原则
//!
//! 四套原始存储**保留各自物理边界**：每条统一事件都带 [`SOURCE_*`] 来源标识，
//! 序列化为 `<source>:<原始 id>`，绝不把不同表的行伪装成同一张物理表。
//!
//! | 来源常量 | 原始存储 | 可读入口 |
//! |---|---|---|
//! [`SOURCE_SECURITY_AUDIT_LOG`] | 主库 `security_audit_log`（迁移 v82） | 主 `Db` 连接 |
//! [`SOURCE_MCP_AUDIT_LOG`] | 主库 `mcp_audit_log`（迁移 v37） | 主 `Db` 连接 |
//! [`SOURCE_VAULT`] | 保险箱库 `audit` 表（加密存储内） | [`VaultState`]，仅解锁可读 |
//! [`SOURCE_PERSONAL_HUB`] | Hub 独立进程 `hub.db` 的 `ph_audit_log` | 当前主进程**无只读入口**，`notWired` |
//!
//! # 可注入性
//!
//! 保险库 / Personal Hub 的读取不硬编码全局单例：对外暴露 [`VaultAuditReader`] /
//! [`HubAuditReader`] trait，命令层从 Tauri State 构造生产实现，单测注入内存桩。
//!
//! # 隐私红线
//!
//! - `traceId` 只采纳通过 [`validate_external_id`]（16 位小写 hex）的值；非法值丢弃，
//!   且 traceId **绝不参与**认证/授权/设备信任判断。
//! - Personal Hub 的 `fingerprint` 不进入统一视图（最小化/省略）。
//! - 不可读来源在 `sources[]` 显式标注 `locked` / `notWired` / `error`，**绝不**返回空列表冒充无事件。

use std::cmp::Ordering;

use std::sync::Arc;

use chrono::{DateTime, Utc};

use serde::{Deserialize, Serialize};

use crate::db::Db;

use crate::diagnostics::trace::validate_external_id;

use crate::error::{AppError, AppResult};

use crate::mobile_sync::audit_events::EVENT_DEVICE_REVOKED;

use crate::secure_vault::session::RuntimeState;

use crate::secure_vault::VaultState;

// ── 来源标识（与前端 `SecurityAuditSource` 一一对应，只增不改） ──────────────

pub const SOURCE_SECURITY_AUDIT_LOG: &str = "securityAuditLog";

pub const SOURCE_MCP_AUDIT_LOG: &str = "mcpAuditLog";

pub const SOURCE_VAULT: &str = "vault";

pub const SOURCE_PERSONAL_HUB: &str = "personalHub";

/// 统一分类（与前端 `SecurityAuditCategory` 对齐）。
const CATEGORY_PAIRING: &str = "pairing";

const CATEGORY_AUTH: &str = "auth";

const CATEGORY_MCP: &str = "mcp";

const CATEGORY_CLIPBOARD: &str = "clipboard";

const CATEGORY_DEVICE_REVOKE: &str = "deviceRevoke";

const CATEGORY_VAULT: &str = "vault";

/// 分类：Personal Hub（当前主进程未接入，保留给后续管道/状态接线）。
#[allow(dead_code)]
const CATEGORY_PERSONAL_HUB: &str = "personalHub";

const CATEGORY_OTHER: &str = "other";

/// 结果枚举子集（`ok` / `denied` / `failed`）；原始来源给不出结果时落 `unknown`。
const RESULT_OK: &str = "ok";

const RESULT_DENIED: &str = "denied";

const RESULT_FAILED: &str = "failed";

const DEFAULT_LIMIT: u32 = 50;

const MAX_PAGE_LIMIT: u32 = 100;

/// 单源单次取数上限（含 1 条探测）：`min(offset+limit, 200) + 1`。
/// 超过该深度的页不可回答，由 `hasMore=false` + `truncated=true` 如实收口。
const FETCH_CAP: u32 = MAX_PAGE_LIMIT * 2 + 1;

// ── 对外契约结构（序列化后与前端 `SecurityAuditPage` 逐字段一致） ────────────

// ── 可注入的外部源入口 ──────────────────────────────────────────────────────

// ── 生产接线：Tauri State 包装 ────────────────────────────────────────────────

// ── 统一查询入口 ────────────────────────────────────────────────────────────

// ── 源 1：security_audit_log ─────────────────────────────────────────────────

// ── 源 2：mcp_audit_log ─────────────────────────────────────────────────────

// ── 源 3：保险箱 audit ──────────────────────────────────────────────────────

// ── 源 4：Personal Hub ph_audit_log ─────────────────────────────────────────

// ── 过滤与排序公共逻辑 ──────────────────────────────────────────────────────

#[cfg(test)]
mod tests;

mod part_01;

pub use part_01::*;
