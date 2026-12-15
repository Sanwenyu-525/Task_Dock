use serde::{Deserialize, Serialize};

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct FailureCount {
    pub run_id: String,
    pub assertion_name: String,
    pub count: i64,
}

#[derive(Clone, Debug, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct FailureRef {
    pub workspace_project_id: String,
    pub run_id: String,
    pub assertion_name: String,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct LinkRequest {
    pub failure: FailureRef,
    pub planning_project_id: String,
    pub bug_id: String,
    pub expected_revision: i64,
    pub operation_id: String,
    pub confirmed: bool,
}

#[derive(Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Receipt {
    pub failure: FailureRef,
    pub planning_project_id: String,
    pub bug_id: String,
    pub linked_at: String,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Verification {
    pub evidence_id: String,
    pub title: String,
    pub verified_at: String,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LinkedBug {
    pub bug_id: String,
    pub planning_project_id: String,
    pub title: String,
    pub priority: String,
    pub revision: i64,
    pub status: String,
    pub resolution: String,
    pub verification: Option<Verification>,
    pub linked_at: String,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Page {
    pub failure: FailureRef,
    pub read_only: bool,
    pub bugs: Vec<LinkedBug>,
    pub truncated: bool,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Source {
    pub failure: FailureRef,
    pub linked_at: String,
    pub observed_at: String,
    pub dev_project_id: String,
    pub build_id: String,
    pub commit: String,
    pub artifact_name: String,
    pub artifact_sha256: String,
    pub report_file: String,
    pub report_sha256: String,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Sources {
    pub workspace_project_id: String,
    pub bug_id: String,
    pub planning_project_id: String,
    pub sources: Vec<Source>,
    pub unavailable: usize,
    pub truncated: bool,
}
