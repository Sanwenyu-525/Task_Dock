//! 恢复原子性状态机（P0-02）。
//!
//! 目标：一次恢复要么完整生效，要么数据库与磁盘文件都回到恢复前状态。
//! 关键设计：
//! - **恢复点**：正式改动前写一份完整分块备份（含当前剪贴板资产与事件归档），
//!   路径记录在恢复日志中，回滚直接复用它；
//! - **提交标记**：数据库替换与 `restore_commit_id` 标记在同一个 SQLite 事务里
//!   写入。进程在任意时刻死亡，启动时都能用标记判断数据库是否已提交；
//! - **文件先留底**：资产/归档逐个提交前，把会被覆盖的原文件复制到会话 vault；
//!   回滚时按计划逆序还原，提交过程中新建的文件则删除；
//! - **日志状态机**：
//!   `preparing → validated → ready_to_commit → committing → completed`；
//!   失败回滚：`rollback_required → rolling_back → rolled_back`；
//!   回滚本身失败：`failed_unrecovered`（保留 pre-backup、vault 与日志作为证据，
//!   启动时继续尝试回滚）；
//! - **幂等续跑**：文件提交可重复执行——已移动的暂存文件按目标 SHA-256 校验，
//!   未移动的继续提交，因此“数据库已提交、归档提交失败/进程死亡”都能收敛；
//! - **旧备份兼容**：不含扩展模块的旧 bundle/JSON 恢复时保留库内剪贴板、
//!   工作现场与行动中心数据（由 `data::import_value_with` 负责）。

pub(crate) use std::collections::HashSet;
pub(crate) use std::io::Write;
pub(crate) use std::path::{Path, PathBuf};

pub(crate) use serde::{Deserialize, Serialize};

pub(crate) use crate::agents::now_iso;
pub(crate) use crate::commands::backup::{
    self, BackupKind, BackupSources, ReadBackup, StagedArchive, StagedAsset,
};
pub(crate) use crate::commands::data::{self, ImportOptions};
pub(crate) use crate::db::Db;
pub(crate) use crate::error::{AppError, AppResult};

mod commit;
mod entry;
mod journal;
mod paths;
mod plan;
mod rollback;
pub(crate) const JOURNAL_VERSION: i64 = 1;

mod types;

pub(crate) use commit::*;
pub use entry::{recover_pending, restore_bundle, restore_legacy_json};
pub(crate) use entry::{recover_pending_inner, rollback_outcome, rollback_recovery};
pub(crate) use journal::*;
pub(crate) use paths::*;
pub(crate) use plan::*;
pub(crate) use rollback::*;
pub use types::*;

#[cfg(test)]
mod tests;
