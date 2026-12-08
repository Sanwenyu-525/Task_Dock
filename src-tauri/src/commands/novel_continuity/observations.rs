//! 真实检查产生的不可变观察；当前 Finding 保留作者判断，历史按次回查。
use super::*;

mod baseline;
mod read;
mod types;
mod write;

pub(super) use read::latest_observation_summaries;
pub use read::{
    list_continuity_observations_in_conn, read_continuity_observation_in_conn,
    require_current_continuity_observation_in_conn,
};
pub use types::*;
pub(super) use write::record_check_observations;

/// 主迁移清单负责分配版本；不修改已经发布的 v112。
pub const CONTINUITY_OBSERVATIONS_SCHEMA: &str = include_str!("observations/migration.sql");

#[cfg(test)]
mod tests;
