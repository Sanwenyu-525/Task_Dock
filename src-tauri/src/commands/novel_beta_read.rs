//! 作者本地登记试读批次与反馈；转换始终使用交付时的章节快照。
use std::sync::Arc;

use tauri::State;

use crate::db::Db;
use crate::error::AppResult;

mod convert;
mod gate;
mod original;
mod sources;
mod store;
mod types;
mod writes;

pub const MIGRATION_SQL: &str = include_str!("novel_beta_read/schema.sql");
pub use convert::feedback_convert_impl;
pub use original::original_get_impl;
pub use sources::issue_source_impl;
pub use store::snapshot_impl;
pub use types::*;
pub use writes::{feedback_create_impl, round_create_impl};

#[tauri::command]
pub fn novel_beta_read_snapshot(
    db: State<'_, Arc<Db>>,
    project_id: String,
) -> AppResult<BetaReadSnapshot> {
    snapshot_impl(&db, &project_id)
}

#[tauri::command]
pub fn novel_beta_read_round_create(
    db: State<'_, Arc<Db>>,
    project_id: String,
    export_id: String,
    reader: String,
) -> AppResult<BetaReadRound> {
    round_create_impl(&db, &project_id, &export_id, &reader)
}

#[tauri::command]
pub fn novel_beta_read_feedback_create(
    db: State<'_, Arc<Db>>,
    project_id: String,
    round_id: String,
    chapter_id: Option<String>,
    title: String,
    body: String,
) -> AppResult<BetaReadFeedback> {
    feedback_create_impl(
        &db,
        &project_id,
        &round_id,
        chapter_id.as_deref(),
        &title,
        &body,
    )
}

#[tauri::command]
pub fn novel_beta_read_feedback_convert(
    db: State<'_, Arc<Db>>,
    project_id: String,
    feedback_id: String,
    review_round_id: String,
) -> AppResult<BetaReadConversion> {
    feedback_convert_impl(&db, &project_id, &feedback_id, &review_round_id)
}

#[tauri::command]
pub fn novel_beta_read_issue_source(
    db: State<'_, Arc<Db>>,
    project_id: String,
    issue_id: String,
) -> AppResult<Option<BetaReadIssueSource>> {
    issue_source_impl(&db, &project_id, &issue_id)
}

#[tauri::command]
pub async fn novel_beta_read_original_get(
    db: State<'_, Arc<Db>>,
    project_id: String,
    round_id: String,
    chapter_id: String,
) -> AppResult<BetaReadOriginal> {
    let db = Arc::clone(db.inner());
    tauri::async_runtime::spawn_blocking(move || {
        original_get_impl(&db, &project_id, &round_id, &chapter_id)
    })
    .await
    .map_err(|_| crate::error::AppError::Validation("读取交付原稿的任务未能完成，请重试".into()))?
}

#[cfg(test)]
mod tests;
