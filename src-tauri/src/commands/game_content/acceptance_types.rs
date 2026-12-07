//! 验收门禁、决定、阻断、豁免与发布引用契约。

use serde::{Deserialize, Serialize};
#[derive(Serialize, Deserialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct GameAcceptanceGateCase {
    pub case_id: String,
    pub title: String,
    pub mandatory: bool,
    pub case_revision: i64,
    pub design_version_id: Option<String>,
    pub design_version_no: Option<i64>,
    pub status: String,
    pub reason: String,
    pub run_id: Option<String>,
    pub run_result: Option<String>,
    pub run_case_revision: Option<i64>,
    pub run_design_version_id: Option<String>,
    pub run_executed_at: Option<String>,
    pub evidence_asset_id: Option<String>,
    pub evidence_asset_name: Option<String>,
    pub evidence_status: String,
    pub waiver_id: Option<String>,
    pub waiver_expires_at: Option<String>,
}

#[derive(Serialize, Deserialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct GameAcceptanceGateBlocker {
    pub id: String,
    pub severity: String,
    pub title: String,
    pub status: String,
    pub reason: String,
    pub item_id: Option<String>,
    pub item_title: Option<String>,
    pub item_exists: bool,
    pub waiver_id: Option<String>,
    pub waiver_expires_at: Option<String>,
}

#[derive(Serialize, Deserialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct GameAcceptanceGateWaiver {
    pub id: String,
    pub target_type: String,
    pub target_id: String,
    pub reason: String,
    pub approved_by: String,
    pub expires_at: String,
}

#[derive(Serialize, Deserialize, Clone, Debug, Default)]
#[serde(rename_all = "camelCase")]
pub struct GameAcceptanceGateSummary {
    pub total_cases: i64,
    pub mandatory_total: i64,
    pub optional_total: i64,
    pub pass: i64,
    pub fail: i64,
    pub blocked: i64,
    pub not_tested: i64,
    pub stale: i64,
    pub waived: i64,
    pub p0_open: i64,
    pub p1_open: i64,
    pub p1_waived: i64,
}

#[derive(Serialize, Deserialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct GameAcceptanceGateSnapshot {
    pub schema_version: i64,
    #[serde(default)]
    pub object_revision: Option<i64>,
    #[serde(default)]
    pub design_content_hash: Option<String>,
    #[serde(default)]
    pub build_fingerprint: Option<String>,
    pub object_id: String,
    pub design_version_id: String,
    pub build_id: String,
    pub computed_at: String,
    pub status: String,
    pub approvable: bool,
    pub reasons: Vec<String>,
    pub cases: Vec<GameAcceptanceGateCase>,
    pub blockers: Vec<GameAcceptanceGateBlocker>,
    pub waivers: Vec<GameAcceptanceGateWaiver>,
    pub summary: GameAcceptanceGateSummary,
}

#[derive(Serialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct GameAcceptanceDecision {
    pub id: String,
    pub project_id: String,
    pub object_id: String,
    pub design_version_id: String,
    pub design_version_no: Option<i64>,
    pub design_version_status: Option<String>,
    pub build_id: String,
    pub build_exists: bool,
    pub build_target: Option<String>,
    pub build_status: Option<String>,
    pub conclusion: String,
    pub gate_status: String,
    pub scope: String,
    pub rationale: String,
    pub decided_by: String,
    pub decided_at: String,
    pub gate_summary: GameAcceptanceGateSummary,
    pub reasons: Vec<String>,
    pub snapshot_valid: bool,
    pub current_valid: bool,
    pub invalid_reasons: Vec<String>,
    pub release_count: i64,
    pub created_at: String,
}

#[derive(Serialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct GameAcceptanceBlocker {
    pub id: String,
    pub project_id: String,
    pub object_id: String,
    pub severity: String,
    pub title: String,
    pub detail: String,
    pub item_id: Option<String>,
    pub item_title: Option<String>,
    pub item_status: Option<String>,
    pub item_exists: bool,
    pub status: String,
    pub resolution: String,
    pub resolved_at: Option<String>,
    pub revision: i64,
    pub created_at: String,
    pub updated_at: String,
}

#[derive(Serialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct GameAcceptanceWaiverRecord {
    pub id: String,
    pub project_id: String,
    pub object_id: String,
    pub target_type: String,
    pub target_id: String,
    pub target_title: Option<String>,
    pub target_exists: bool,
    pub reason: String,
    pub approved_by: String,
    pub expires_at: String,
    pub active: bool,
    pub revoked_at: Option<String>,
    pub created_at: String,
}

#[derive(Serialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct GameReleaseRef {
    pub id: String,
    pub project_id: String,
    pub object_id: String,
    pub decision_id: String,
    pub release_name: String,
    pub channel: String,
    pub url: String,
    pub note: String,
    pub created_at: String,
}

#[derive(Serialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct GameAcceptanceOverview {
    pub selected_design_version_id: Option<String>,
    pub selected_build_id: Option<String>,
    pub gate: Option<GameAcceptanceGateSnapshot>,
    pub decisions: Vec<GameAcceptanceDecision>,
    pub blockers: Vec<GameAcceptanceBlocker>,
    pub waivers: Vec<GameAcceptanceWaiverRecord>,
    pub release_refs: Vec<GameReleaseRef>,
}

#[derive(Deserialize, Clone, Debug, Default)]
#[serde(rename_all = "camelCase", default)]
pub struct GameAcceptanceDecisionInput {
    pub project_id: String,
    pub object_id: String,
    pub design_version_id: String,
    pub build_id: String,
    pub conclusion: String,
    pub scope: String,
    pub rationale: String,
    pub decided_by: String,
    pub decided_at: String,
}

#[derive(Deserialize, Clone, Debug, Default)]
#[serde(rename_all = "camelCase", default)]
pub struct GameAcceptanceBlockerInput {
    pub project_id: String,
    pub object_id: String,
    pub blocker_id: Option<String>,
    pub expected_revision: Option<i64>,
    pub severity: String,
    pub title: String,
    pub detail: String,
    pub item_id: Option<String>,
    pub status: String,
    pub resolution: String,
}

#[derive(Deserialize, Clone, Debug, Default)]
#[serde(rename_all = "camelCase", default)]
pub struct GameAcceptanceWaiverInput {
    pub project_id: String,
    pub object_id: String,
    pub target_type: String,
    pub target_id: String,
    pub reason: String,
    pub approved_by: String,
    pub expires_at: String,
}

#[derive(Deserialize, Clone, Debug, Default)]
#[serde(rename_all = "camelCase", default)]
pub struct GameReleaseRefInput {
    pub project_id: String,
    pub object_id: String,
    pub decision_id: String,
    pub release_name: String,
    pub channel: String,
    pub url: String,
    pub note: String,
}
