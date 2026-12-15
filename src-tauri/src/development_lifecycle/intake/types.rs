use serde::{Deserialize, Serialize};

#[derive(Debug, Clone, Deserialize, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct LifecycleIssueConfirmation {
    pub preview_token: String,
    pub confirmed: bool,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LifecycleDuplicateCandidate {
    pub id: String,
    pub revision: i64,
    pub title: String,
    pub kind: String,
    pub status: String,
    pub priority: String,
    pub score: f64,
    pub reason: String,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LifecycleDuplicateScope {
    pub same_planning_project: bool,
    pub kind: String,
    pub include_archived: bool,
    pub total: i64,
    pub scanned: i64,
    pub scan_limit: usize,
    pub candidate_limit: usize,
    pub truncated: bool,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LifecycleIssuePreview {
    pub workspace_project_id: String,
    pub planning_project_id: String,
    pub input_digest: String,
    pub candidate_digest: String,
    pub preview_token: String,
    pub previewed_at: String,
    pub expires_at: String,
    pub candidates: Vec<LifecycleDuplicateCandidate>,
    pub scope: LifecycleDuplicateScope,
}
