//! 修订和人工复核复用问题历史；正文只引用既有不可变快照。
use super::*;
use crate::agent_access::{Identity, Principal};

mod actions;
mod evidence;
mod observation;
mod reads;
mod service;
mod store;
mod types;

pub const REVIEW_WORKFLOW_MIGRATION_SQL: &str = include_str!("review_workflow/migration.sql");
pub use evidence::{review_workflow_evidence_impl, review_workflow_evidence_in_conn};
pub use reads::{review_workflow_snapshot_impl, review_workflow_snapshot_in_conn};
pub use service::*;
pub use types::*;

#[cfg(test)]
mod tests;
