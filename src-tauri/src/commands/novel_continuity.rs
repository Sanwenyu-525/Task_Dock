//! 小说工作空间 v1.1 Phase 5：故事连续性与逻辑检查（v112）。
//!
//! ## 边界
//! - 确定性/启发式规则只产生带证据的 Finding，不修改正文、时间线、人物、世界观或
//!   Review Issue；作者确认/驳回只改变 Finding 自身状态。作者显式转换经独立桥接服务。
//! - 运行记录保存范围、规则、耗时与计数；Finding 按 fingerprint 去重。
//! - AI 只通过显式导入适配器产生 `ai_suggestion` Finding，不在本模块调用模型或
//!   自动修改正式事实。
//! - 章节/场景范围只处理能定位到该范围的规则；全书范围处理全部确定性/启发式规则。
//!
//! ## 兼容
//! v112 只追加四表与索引，不修改 v58/v59/v95/v102/v103/v106/v107 已发布迁移。

use chrono::NaiveDate;
use rusqlite::{params, Connection, OptionalExtension};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::collections::{HashMap, HashSet};
use std::sync::Arc;
use tauri::State;

use crate::agents::now_iso;
use crate::agent_access::{domains::novel, store::NoGuard, Principal, Source};
use crate::db::Db;
use crate::error::{AppError, AppResult};

mod data;
mod interval_time;
mod rules;
mod schema;
mod service;
mod store;
mod types;

pub(crate) use data::*;
pub(crate) use rules::*;
pub use schema::MIGRATION_112;
pub(crate) use service::{ai_candidate_to_candidate, validate_status_transition};
pub(crate) use store::*;
pub use types::*;

mod finding_reads;
pub use finding_reads::{
    continuity_versioned_snapshot_impl, continuity_versioned_snapshot_in_conn,
    read_versioned_finding, VersionedContinuityFinding, VersionedContinuitySnapshot,
};
mod observations;
pub mod observations_ipc;
pub use observations::{
    list_continuity_observations_in_conn, read_continuity_observation_in_conn,
    require_current_continuity_observation_in_conn, ContinuityObservationBaseline,
    ContinuityObservationChapterBaseline, ContinuityObservationFinding, ContinuityObservationRule,
    NovelContinuityObservation, NovelContinuityObservationPage, NovelContinuityObservationSummary,
    CONTINUITY_OBSERVATIONS_SCHEMA,
};
mod references;
pub use references::{
    capture_continuity_references, finish_continuity_reference_changes,
    finish_continuity_scene_parent_change, ContinuityReferenceTarget,
};
mod versions;
pub use versions::continuity_revision_in_conn;
use versions::*;
mod run_writes;
pub use run_writes::{continuity_run_checked_impl, continuity_run_impl, continuity_run_in_conn};
mod ai_writes;
pub use ai_writes::{ai_import_checked_impl, ai_import_impl, ai_import_in_conn};
mod finding_writes;
pub use finding_writes::{
    finding_delete_checked_impl, finding_delete_impl, finding_delete_in_conn,
    finding_update_checked_impl, finding_update_impl, finding_update_in_conn,
};

#[tauri::command]
pub fn novel_continuity_snapshot(
    db: State<'_, Arc<Db>>,
    project_id: String,
    delete_finding_id: Option<String>,
) -> AppResult<serde_json::Value> {
    let Some(id) = delete_finding_id else {
        return Ok(serde_json::json!(continuity_versioned_snapshot_impl(&db, &project_id)?));
    };
    novel::preview_continuity_finding_deletion(&db, &Principal::local(Source::Ui), &project_id, &id)
}

#[tauri::command]
pub fn novel_continuity_run(
    db: State<'_, Arc<Db>>,
    project_id: String,
    scope_kind: String,
    scope_id: Option<String>,
    rule_ids: Vec<String>,
    expected_revision: Option<i64>,
) -> AppResult<NovelContinuityRunResult> {
    continuity_run_checked_impl(
        &db,
        &project_id,
        &scope_kind,
        scope_id.as_deref(),
        rule_ids,
        expected_revision,
    )
}

#[tauri::command]
pub fn novel_continuity_finding_update(
    db: State<'_, Arc<Db>>,
    project_id: String,
    finding_id: String,
    status: String,
    reason: String,
    expected_revision: Option<i64>,
) -> AppResult<NovelContinuityOk> {
    finding_update_checked_impl(
        &db,
        &project_id,
        &finding_id,
        &status,
        &reason,
        expected_revision,
    )?;
    Ok(NovelContinuityOk { ok: true })
}

#[tauri::command]
pub fn novel_continuity_finding_delete(
    db: State<'_, Arc<Db>>,
    project_id: String,
    finding_id: String,
    expected_revision: Option<i64>,
    preview_hash: Option<String>,
) -> AppResult<NovelContinuityOk> {
    if let Some(preview_hash) = preview_hash {
        let expected_revision = expected_revision
            .ok_or_else(|| AppError::Validation("连续性问题删除预览需要版本".into()))?;
        novel::delete_continuity_finding(
            &db,
            &Principal::local(Source::Ui),
            &project_id,
            novel::DeleteInput { id: finding_id, expected_revision, preview_hash, confirm: true },
            &uuid::Uuid::new_v4().to_string(),
            &NoGuard,
        )?;
    } else {
        finding_delete_checked_impl(&db, &project_id, &finding_id, expected_revision)?;
    }
    Ok(NovelContinuityOk { ok: true })
}

#[tauri::command]
pub fn novel_continuity_ai_import(
    db: State<'_, Arc<Db>>,
    project_id: String,
    candidates: Vec<NovelContinuityAiCandidate>,
    expected_revision: Option<i64>,
) -> AppResult<NovelContinuityRunResult> {
    ai_import_checked_impl(&db, &project_id, candidates, expected_revision)
}

mod snapshots;
pub use snapshots::{continuity_snapshot_impl, continuity_snapshot_in_conn};

mod review_bridge;
pub use review_bridge::*;
pub mod review_bridge_ipc;

#[cfg(test)]
mod tests;
