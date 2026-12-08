//! 作者显式将连续性发现交给审校；只冻结来源，不合并两套状态机。
use super::*;

mod gate;
mod service;
mod store;
mod types;

pub const CONTINUITY_REVIEW_MIGRATION_SQL: &str = include_str!("review_bridge/migration.sql");
pub use service::*;
pub use types::*;

#[cfg(test)]
mod tests;
