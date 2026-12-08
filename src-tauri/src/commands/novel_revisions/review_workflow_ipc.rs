//! 小说审校工作流的桌面入口。操作者由当前桌面会话提供。
use std::sync::Arc;

use tauri::State;

use crate::agent_access::{Principal, Source};
use crate::db::Db;
use crate::error::AppResult;

use super::{
    review_workflow_evidence_impl, review_workflow_reopen_impl, review_workflow_review_impl,
    review_workflow_snapshot_impl, review_workflow_start_impl, ReviewWorkflowActionResult,
    ReviewWorkflowCurrentEvidence, ReviewWorkflowReopenInput, ReviewWorkflowReviewInput,
    ReviewWorkflowSnapshot, ReviewWorkflowStartInput,
};

#[tauri::command]
pub fn novel_review_workflow_snapshot(
    db: State<'_, Arc<Db>>,
    project_id: String,
    issue_id: String,
) -> AppResult<ReviewWorkflowSnapshot> {
    review_workflow_snapshot_impl(&db, &project_id, &issue_id)
}

#[tauri::command]
pub fn novel_review_workflow_evidence(
    db: State<'_, Arc<Db>>,
    project_id: String,
    issue_id: String,
) -> AppResult<Option<ReviewWorkflowCurrentEvidence>> {
    review_workflow_evidence_impl(&db, &project_id, &issue_id)
}

#[tauri::command]
pub fn novel_review_workflow_start(
    db: State<'_, Arc<Db>>,
    project_id: String,
    input: ReviewWorkflowStartInput,
) -> AppResult<ReviewWorkflowActionResult> {
    review_workflow_start_impl(&db, &project_id, input, &Principal::local(Source::Ui))
}

#[tauri::command]
pub fn novel_review_workflow_review(
    db: State<'_, Arc<Db>>,
    project_id: String,
    input: ReviewWorkflowReviewInput,
) -> AppResult<ReviewWorkflowActionResult> {
    review_workflow_review_impl(&db, &project_id, input, &Principal::local(Source::Ui))
}

#[tauri::command]
pub fn novel_review_workflow_reopen(
    db: State<'_, Arc<Db>>,
    project_id: String,
    input: ReviewWorkflowReopenInput,
) -> AppResult<ReviewWorkflowActionResult> {
    review_workflow_reopen_impl(&db, &project_id, input, &Principal::local(Source::Ui))
}
