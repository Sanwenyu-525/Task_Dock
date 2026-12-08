use serde::{Deserialize, Serialize};

#[derive(Deserialize, Clone, Debug)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct GameTestExecutionInput {
    pub project_id: String,
    pub object_id: String,
    pub case_id: String,
    pub expected_case_revision: i64,
    pub build_id: String,
    pub request_id: String,
    pub expected_sha256: String,
}

#[derive(Serialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct GameTestExecutionReceipt {
    pub executor_id: String,
    pub environment: String,
    pub started_at: String,
    pub completed_at: String,
    pub result: String,
    pub reason: String,
    pub actual_sha256: Option<String>,
    pub artifact_path: String,
    pub artifact_size: Option<i64>,
    pub run_id: String,
}

#[derive(Serialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct GameTestExecution {
    pub id: String,
    pub project_id: String,
    pub object_id: String,
    pub case_id: String,
    pub case_revision: i64,
    pub design_version_id: String,
    pub build_id: String,
    pub build_fingerprint: String,
    pub request_id: String,
    pub actor: String,
    pub expected_sha256: String,
    pub status: String,
    pub requested_at: String,
    pub receipt: Option<GameTestExecutionReceipt>,
}
