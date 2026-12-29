use serde::{Deserialize, Serialize};

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct ReviewWorkflowEvidenceRef {
    pub chapter_id: String,
    pub chapter_title: String,
    pub chapter_revision: i64,
    pub revision_id: String,
    pub revision_no: i64,
    pub content_sha256: String,
}

#[derive(Serialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct ReviewWorkflowCurrentEvidence {
    pub chapter_id: String,
    pub chapter_title: String,
    pub chapter_revision: i64,
    pub content_sha256: String,
    pub revision_id: Option<String>,
    pub revision_no: Option<i64>,
    pub will_create_snapshot: bool,
}

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct ReviewWorkflowContext {
    pub version: u32,
    pub cycle_no: i64,
    pub assignee_label: Option<String>,
    pub actor_kind: String,
    pub actor_label: String,
    pub before: Option<ReviewWorkflowEvidenceRef>,
    pub after: Option<ReviewWorkflowEvidenceRef>,
    pub outcome: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub continuity_observation: Option<ReviewWorkflowContinuityObservationRef>,
    pub issue_revision_after: i64,
    pub request_actor: String,
    pub request_id: String,
    pub request_fingerprint: String,
}

/// 作者明确引用的当次规则结果；不表示当前规则结论，也不替代人工复核。
#[derive(Serialize, Deserialize, Clone, Debug, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct ReviewWorkflowContinuityObservationRef {
    pub observation_id: String,
    pub finding_id: String,
    pub run_id: String,
    pub baseline_id: String,
    pub sequence: i64,
    pub outcome: String,
    pub coverage: String,
    pub rule_id: String,
    pub rule_version: i64,
    pub rule_title: String,
    pub created_at: String,
    pub created_by: String,
}

#[derive(Serialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct ReviewWorkflowEntry {
    pub id: String,
    pub project_id: String,
    pub issue_id: String,
    pub kind: String,
    pub from_status: String,
    pub to_status: String,
    pub reason: String,
    pub changed_at: String,
    pub context: ReviewWorkflowContext,
    pub before_available: bool,
    pub after_available: bool,
    pub after_matches_current: bool,
}

#[derive(Serialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct ReviewWorkflowSnapshot {
    pub project_id: String,
    pub issue_id: String,
    pub issue_revision: i64,
    pub issue_status: String,
    pub current_cycle_no: i64,
    pub active_cycle_no: Option<i64>,
    pub verification_state: String,
    /// Local v1 review-state publication only; never proof of phone delivery.
    pub snapshot_publication: &'static str,
    pub assignee_label: Option<String>,
    pub current_evidence: Option<ReviewWorkflowCurrentEvidence>,
    pub entries: Vec<ReviewWorkflowEntry>,
}

#[derive(Serialize, Deserialize, Clone, Debug)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct ReviewWorkflowStartInput {
    pub issue_id: String,
    pub expected_issue_revision: i64,
    pub chapter_id: String,
    pub expected_chapter_revision: i64,
    pub expected_content_sha256: String,
    #[serde(default)]
    pub assignee_label: Option<String>,
    pub reason: String,
    pub request_id: String,
    pub confirm: bool,
}

#[derive(Serialize, Deserialize, Clone, Debug)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct ReviewWorkflowReviewInput {
    pub issue_id: String,
    pub cycle_no: i64,
    pub expected_issue_revision: i64,
    pub chapter_id: String,
    pub expected_chapter_revision: i64,
    pub expected_content_sha256: String,
    pub outcome: String,
    pub conclusion: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub observation_id: Option<String>,
    pub request_id: String,
    pub confirm: bool,
}

#[derive(Serialize, Deserialize, Clone, Debug)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct ReviewWorkflowReopenInput {
    pub issue_id: String,
    pub expected_issue_revision: i64,
    #[serde(default)]
    pub assignee_label: Option<String>,
    pub reason: String,
    pub request_id: String,
    pub confirm: bool,
}

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct ReviewWorkflowActionResult {
    pub issue_id: String,
    pub issue_revision: i64,
    pub history_id: String,
    pub cycle_no: i64,
    pub kind: String,
    pub from_status: String,
    pub to_status: String,
    pub context: ReviewWorkflowContext,
}
