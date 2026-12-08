//! 对象测试用例、运行记录与快照契约。

use serde::{Deserialize, Serialize};
// ── W5a：对象测试用例与运行 ───────────────────────────────────────────────

/// 运行记录内的用例快照。历史运行只读该快照，不跟随用例后续编辑。
#[derive(Serialize, Deserialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct GameContentTestCaseSnapshot {
    pub schema_version: i64,
    #[serde(default)]
    pub automation_kind: String,
    pub object_id: String,
    pub case_revision: i64,
    pub design_version_id: Option<String>,
    pub title: String,
    pub precondition: String,
    pub steps: String,
    pub expected: String,
    pub platform: String,
    pub mandatory: bool,
    pub note: String,
}

#[derive(Serialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct GameContentTestCase {
    pub automation_kind: String,
    pub id: String,
    pub project_id: String,
    pub object_id: String,
    pub design_version_id: Option<String>,
    pub design_version_no: Option<i64>,
    pub design_version_status: Option<String>,
    pub title: String,
    pub precondition: String,
    pub steps: String,
    pub expected: String,
    pub platform: String,
    pub mandatory: bool,
    pub status: String,
    pub revision: i64,
    pub note: String,
    pub created_at: String,
    pub updated_at: String,
}

#[derive(Serialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct GameContentTestCaseList {
    pub cases: Vec<GameContentTestCase>,
    pub total: i64,
}

#[derive(Deserialize, Clone, Debug, Default)]
#[serde(rename_all = "camelCase", default)]
pub struct GameContentTestCaseInput {
    pub project_id: String,
    pub object_id: String,
    pub case_id: Option<String>,
    pub expected_revision: Option<i64>,
    pub design_version_id: Option<String>,
    pub title: String,
    pub precondition: String,
    pub steps: String,
    pub expected: String,
    pub platform: String,
    pub mandatory: Option<bool>,
    pub note: String,
}

#[derive(Serialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct GameContentTestRun {
    #[serde(skip_serializing_if = "Option::is_none")]
    pub artifact_check: Option<super::test_execution::GameArtifactCheck>,
    pub trust: String,
    pub execution_request_id: Option<String>,
    pub executor_id: Option<String>,
    pub external_source: Option<String>,
    pub external_record_id: Option<String>,
    pub id: String,
    pub project_id: String,
    pub object_id: String,
    pub case_id: String,
    pub case_title: String,
    pub case_revision: i64,
    pub case_mandatory: bool,
    pub design_version_id: Option<String>,
    pub design_version_no: Option<i64>,
    pub design_version_status: Option<String>,
    pub build_id: String,
    pub build_exists: bool,
    pub build_target: Option<String>,
    pub build_status: Option<String>,
    pub result: String,
    pub actual_result: String,
    pub evidence_asset_id: Option<String>,
    pub evidence_asset_name: Option<String>,
    pub evidence_asset_path: Option<String>,
    pub evidence_asset_status: Option<String>,
    pub evidence_timecode: String,
    pub source: String,
    pub executed_by: String,
    pub executed_at: String,
    pub environment: String,
    pub item_id: Option<String>,
    pub item_title: Option<String>,
    pub item_status: Option<String>,
    pub item_exists: bool,
    pub note: String,
    pub created_at: String,
}

#[derive(Serialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct GameContentTestRunList {
    pub runs: Vec<GameContentTestRun>,
    pub total: i64,
}

#[derive(Deserialize, Clone, Debug, Default)]
#[serde(rename_all = "camelCase", default)]
pub struct GameContentTestRunInput {
    pub project_id: String,
    pub object_id: String,
    pub case_id: String,
    pub expected_case_revision: Option<i64>,
    pub build_id: String,
    pub result: String,
    pub actual_result: String,
    pub evidence_asset_id: Option<String>,
    pub evidence_timecode: String,
    pub source: Option<String>,
    pub executed_by: String,
    pub executed_at: String,
    pub environment: String,
    pub item_id: Option<String>,
    pub note: String,
}

/// Imported records retain their external identity; ordinary creation cannot claim CI execution.
#[derive(Deserialize, Clone, Debug)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct GameTestRunImportInput {
    pub run: GameContentTestRunInput,
    pub external_source: String,
    pub external_record_id: String,
}

/// Only the desktop human command exposes this authorization; Agent case save has no such field.
#[derive(Deserialize, Clone, Debug)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct GameTestCaseAutomationInput {
    pub project_id: String,
    pub object_id: String,
    pub case_id: String,
    pub expected_revision: i64,
    pub automation_kind: String,
}
