//! 受控文件同步：扫描 `inbox/`、校验信封、导入、冲突检测与解决。
//!
//! 为什么不能「无差别双向监听」：Task Dock 自己写投影会产生写事件，若再把文件当输入就会
//! 无限回环。这里用四层事实区分来源：
//! 1) 只有 `inbox/`、`tasks/inbox/`、`knowledge/inbox/` 允许导入；
//! 2) 每个写入文件都登记 `exported_hash`，内容相同视为自身写入（跳过）；
//! 3) 导入前先占幂等声明（`agent_import_claims`），成功后归档到 `_imported/`；
//! 4) 文件**默认没有写权限**：先按目录策略判定，未授权只登记待审核请求。
//!
//! 审计与幂等是两条独立链路：业务写入成功但归档失败时，声明已置 `ok`，下一轮不会重复写入。

use std::fs;

use std::path::{Path, PathBuf};

use rusqlite::OptionalExtension;

use serde::{Deserialize, Serialize};

use serde_json::{json, Value};

use crate::db::Db;

use crate::error::{AppError, AppResult};

use crate::mcp::permissions::Capability;

use super::permissions::{self as perms, FileImportDecision, ImportIdentity};

use super::{
    domain_import, forbidden, handoff, operations, service, store, validation, workspace, Identity,
    ImportGrant, Principal, MAX_IMPORT_BYTES, MAX_SCAN_FILES,
};

use super::domains::resource_access_error;

const COMMON_KINDS: &[&str] = &[
    "task.create",
    "task.update",
    "task.complete",
    "knowledge.create",
    "decision.create",
    "handoff.create",
    "report.create",
];

/// 幂等认领的稳定 `actor`：**不能**用 `principal.label()`。
///
/// scan 与 approve 的 label 天然不同（`file:...` vs `local`），一旦把它算进 claim_key，
/// 同一文件会被当成两次不同操作写入两遍。这里固定为常量。
const IMPORT_LEASE_ACTOR: &str = "file-import";

/// 租约时长（秒）。进程崩溃后最多 5 分钟内不可被抢占。
const IMPORT_LEASE_SECS: i64 = 300;

#[cfg(test)]
mod tests;

mod part_01;
mod part_02;
mod part_03;

pub use part_01::*;
pub use part_02::*;
pub use part_03::*;
