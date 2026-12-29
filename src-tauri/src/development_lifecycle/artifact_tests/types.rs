use serde::{Deserialize, Serialize};

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Target {
    pub workspace_project_id: String,
    pub dev_project_id: String,
    pub build_id: String,
    pub ledger_digest: String,
    pub artifact_name: String,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Selection {
    pub target: Target,
    pub source_name: String,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Confirm {
    pub selection: Selection,
    pub operation_id: String,
    pub preview_token: String,
    pub acknowledge_operator_binding: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Artifact {
    pub name: String,
    pub bytes: u64,
    pub sha256: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Current {
    pub commit: String,
    pub artifact: Artifact,
}

#[derive(Debug, Serialize, Deserialize)]
pub struct Assertion {
    pub name: String,
    pub status: String,
}

#[derive(Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Report {
    pub source_name: String,
    pub report_file: String,
    pub command: String,
    pub exit_code: i32,
    pub channel: String,
    pub observed_at: String,
    pub manifest_sha256: String,
    pub report_sha256: String,
    pub passed: u32,
    pub failed: u32,
    pub skipped: u32,
    pub total: u32,
    pub verdict: String,
    pub assertions: Vec<Assertion>,
}

#[derive(Debug, Serialize, Deserialize)]
pub struct Snapshot {
    pub target: Target,
    pub current: Current,
    pub report: Report,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Preview {
    pub snapshot: Snapshot,
    pub preview_token: String,
    pub expires_at: String,
}

#[derive(Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Run {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub retest_of: Option<String>,
    pub operation_id: String,
    pub received_at: String,
    pub snapshot: Snapshot,
    pub target_binding: String,
    pub provenance: String,
}

impl Run {
    pub(super) fn valid_source(&self) -> bool {
        matches!(
            (self.target_binding.as_str(), self.provenance.as_str()),
            ("operator_declared", "operator_imported_report") | ("runner_argument", "local_vitest")
        )
    }
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Page {
    pub latest_local_id: Option<String>,
    pub target: Target,
    pub read_only: bool,
    pub current: Option<Current>,
    pub unavailable_reason: Option<String>,
    pub sources: Vec<String>,
    pub sources_truncated: bool,
    pub sources_error: Option<String>,
    pub history: Vec<Run>,
    pub history_truncated: bool,
    pub failure_bug_counts: Vec<super::failure_bugs::FailureCount>,
}
