use serde::{Deserialize, Serialize};

#[derive(Clone, Debug, Deserialize, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct GitReviewTarget {
    pub workspace_project_id: String,
    pub task_id: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub handoff_id: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub report_id: Option<String>,
}

#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct GitReviewQuery {
    pub target: GitReviewTarget,
    pub dev_project_id: Option<String>,
}

#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct GitReviewSelection {
    pub target: GitReviewTarget,
    pub dev_project_id: String,
    pub integration_task_id: String,
}

#[derive(Clone, Debug, Deserialize, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct Repository {
    pub dev_project_id: String,
    pub name: String,
    pub root_path: String,
}

#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TaskGitCandidate {
    pub integration_task_id: String,
    pub module: String,
    pub owner: String,
    pub from_commit: String,
    pub to_commit: String,
    pub ledger_digest: String,
}

#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct FileChange {
    pub status: String,
    pub path: String,
}

#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct GitReviewSnapshot {
    pub target: GitReviewTarget,
    pub task_title: String,
    pub task_revision: String,
    pub report_summary: Option<String>,
    pub repository: Repository,
    pub candidate: TaskGitCandidate,
    pub files: Vec<FileChange>,
    pub files_truncated: bool,
}

#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct GitReviewReceipt {
    pub operation_id: String,
    pub confirmed_at: String,
    pub snapshot: GitReviewSnapshot,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct GitReviewPage {
    pub target: GitReviewTarget,
    pub read_only: bool,
    pub repositories: Vec<Repository>,
    pub selected_dev_project_id: Option<String>,
    pub candidates: Vec<TaskGitCandidate>,
    pub candidates_truncated: bool,
    pub candidates_skipped: usize,
    pub candidates_unavailable: Option<String>,
    pub history: Vec<GitReviewReceipt>,
    pub history_truncated: bool,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct GitReviewPreview {
    pub snapshot: GitReviewSnapshot,
    pub preview_token: String,
    pub expires_at: String,
}

#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct ConfirmGitReview {
    pub selection: GitReviewSelection,
    pub preview_token: String,
    pub operation_id: String,
    pub confirmed: bool,
}
