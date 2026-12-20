//! 新增实体的持久化：版本计数器、决策、交接、工作报告、活动、同步事件/冲突、
//! 上下文访问、REST 幂等缓存。
//!
//! 所有 SQL 都参数化；JSON 数组字段以文本存储，读出时容错为空数组（旧行/手改行不崩）。

use rusqlite::{Connection, OptionalExtension};
use serde::{Deserialize, Serialize};
use serde_json::Value;

use crate::db::Db;
use crate::error::{AppError, AppResult};

use super::{ActorKind, Page, Principal, Source};


mod base;
mod activity_scope;
mod decisions;
mod handoffs;
mod reports;
mod sync;
mod context_cache;
mod import_lease;
mod idempotency;

pub use base::{clamp_limit, clamp_offset, json_array, parse_string_array, parse_value_array, check_text, check_items, read_revision, bump_revision, effective_revision, ActivityEntry, log_activity, write_activity, ActivityRecord, ActivityQuery, list_activity};
use base::{truncate};
pub use activity_scope::{ActivityScope, list_activity_scoped};
pub use decisions::{Decision, DecisionInput, create_decision, create_decision_guarded, list_decisions, get_decision, list_decisions_in_projects};
pub use handoffs::{Handoff, HandoffInput, list_handoffs, list_handoffs_in_projects, get_handoff, set_handoff_status};
pub(crate) use handoffs::{HANDOFF_COLS, handoff_from_row, handoff_select};
use handoffs::{handoff_project_filter};
pub use reports::{WorkReport, ReportInput, list_reports, get_report, list_reports_in_projects};
pub(crate) use reports::{REPORT_COLS, report_from_row};
pub use sync::{SyncEvent, record_sync_event, SyncEventRecord, list_sync_events, SyncConflict, list_conflicts, upsert_conflict, get_conflict};
pub use context_cache::{ContextAccess, record_context_access, cache_lookup, cache_store};
pub use import_lease::{ImportLease, LeaseClaim, claim_import_lease, holds_import_lease, finish_import_lease, release_import_lease, reclaim_expired_import_leases, ImportLeaseGuard, with_import_lease_transaction};
pub use idempotency::{CacheClaim, cache_claim, cache_complete, cache_fail, prune, source_label, actor_label};

mod write_guard;
pub use write_guard::{NoGuard, WriteGuard};


/// REST 幂等守卫：把「业务事务」与「已提交标记 + operation 指针」绑定在同一事务。
///
/// 事务内顺序固定为：`check` → 业务写入 → `record_operation` → `complete`。
/// 任何一步失败都整体回滚，因此不存在「业务已创建但没有提交标记」的窗口。
#[derive(Debug)]
pub struct RequestCacheGuard {
    pub agent_row_id: String,
    pub interface: String,
    pub key: String,
    pub fingerprint: String,
    pub attempt: u32,
    operation: std::sync::Mutex<Option<(String, String)>>,
}

mod request_cache_guard;


#[cfg(test)]
mod tests;
