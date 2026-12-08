//! 作者在小说工作空间显式把连续性发现转入审校，跨页读同一份来源记录。
use std::sync::Arc;

use tauri::State;

use crate::agent_access::{Principal, Source};
use crate::db::Db;
use crate::error::{AppError, AppResult};

use super::{
    review_bridge_convert_impl, review_bridge_finding_source_impl, review_bridge_preview_impl,
    review_bridge_source_impl, ContinuityReviewConversion, ContinuityReviewConvertInput,
    ContinuityReviewPreview, ContinuityReviewSource,
};

#[tauri::command]
pub fn novel_continuity_review_preview(
    db: State<'_, Arc<Db>>,
    project_id: String,
    finding_id: String,
    review_round_id: String,
) -> AppResult<ContinuityReviewPreview> {
    review_bridge_preview_impl(&db, &project_id, &finding_id, &review_round_id)
}

#[tauri::command]
pub fn novel_continuity_review_convert(
    db: State<'_, Arc<Db>>,
    project_id: String,
    input: ContinuityReviewConvertInput,
) -> AppResult<ContinuityReviewConversion> {
    review_bridge_convert_impl(&db, &project_id, input, &Principal::local(Source::Ui))
}

#[tauri::command]
pub fn novel_continuity_review_source(
    db: State<'_, Arc<Db>>,
    project_id: String,
    issue_id: Option<String>,
    finding_id: Option<String>,
) -> AppResult<Option<ContinuityReviewSource>> {
    match (issue_id, finding_id) {
        (Some(issue), None) => review_bridge_source_impl(&db, &project_id, &issue),
        (None, Some(finding)) => review_bridge_finding_source_impl(&db, &project_id, &finding),
        _ => Err(AppError::Validation("请选择一个审校问题或连续性发现".into())),
    }
}
