use serde::{Deserialize, Serialize};
use serde_json::Value;

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct ContinuityReviewChapterBaseline {
    pub chapter_id: String,
    pub content_sha256: String,
    pub revision_id: Option<String>,
    pub will_create_snapshot: bool,
}

#[derive(Serialize, Deserialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct ContinuityReviewSnapshot {
    pub version: u32,
    /// 原发现的完整公开模型，包括证据和状态历史；不会随重检或问题编辑改变。
    pub finding: Value,
    pub chapter_baseline: Option<ContinuityReviewChapterBaseline>,
}

#[derive(Serialize, Deserialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct ContinuityReviewSource {
    pub id: String,
    pub project_id: String,
    pub finding_id: String,
    pub issue_id: String,
    pub review_round_id: String,
    pub finding_revision: i64,
    pub created_by: String,
    pub created_at: String,
    pub finding_available: bool,
    pub issue_available: bool,
    pub review_round_available: bool,
    pub snapshot: ContinuityReviewSnapshot,
}

#[derive(Serialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct ContinuityReviewFindingSummary {
    pub id: String,
    pub revision: i64,
    pub title: String,
    pub status: String,
    pub source: String,
}

#[derive(Serialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct ContinuityReviewRoundSummary {
    pub id: String,
    pub revision: i64,
    pub name: String,
    pub status: String,
    pub scope_kind: String,
}

#[derive(Serialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct ContinuityReviewPreview {
    pub project_id: String,
    pub finding: ContinuityReviewFindingSummary,
    pub review_round: ContinuityReviewRoundSummary,
    pub chapter_baseline: Option<ContinuityReviewChapterBaseline>,
    pub can_convert: bool,
    pub blocked_reason: String,
    pub preview_hash: String,
    pub existing: Option<ContinuityReviewSource>,
}

#[derive(Serialize, Deserialize, Clone, Debug)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct ContinuityReviewConvertInput {
    pub finding_id: String,
    pub review_round_id: String,
    pub expected_finding_revision: i64,
    pub expected_round_revision: i64,
    pub preview_hash: String,
    pub confirm: bool,
}

#[derive(Serialize, Deserialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct ContinuityReviewConversion {
    pub issue_id: String,
    pub created: bool,
    pub link_id: String,
}
