use serde::{Deserialize, Serialize};

#[derive(Clone, Copy, Debug, Deserialize, Eq, Ord, PartialEq, PartialOrd, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum GameLifecycleStage {
    Concept,
    PreProduction,
    Prototype,
    VerticalSlice,
    Production,
    Alpha,
    Beta,
    Release,
    LiveOps,
    Retired,
}

impl GameLifecycleStage {
    pub(super) const ALL: &[(Self, &str, &str)] = &[
        (Self::Concept, "concept", "创意与立项"),
        (Self::PreProduction, "pre_production", "预制作与 GDD"),
        (Self::Prototype, "prototype", "原型验证"),
        (Self::VerticalSlice, "vertical_slice", "垂直切片"),
        (Self::Production, "production", "生产与内容扩展"),
        (Self::Alpha, "alpha", "Alpha"),
        (Self::Beta, "beta", "Beta / 内容锁定"),
        (Self::Release, "release", "RC / 正式发行"),
        (Self::LiveOps, "live_ops", "上线运营"),
        (Self::Retired, "retired", "停止运营"),
    ];

    pub(super) fn as_str(self) -> &'static str {
        Self::ALL[self as usize].1
    }

    pub(super) fn next(self) -> Option<Self> {
        Self::ALL.get(self as usize + 1).map(|(stage, _, _)| *stage)
    }
}

#[derive(Clone, Copy, Debug, Deserialize, Eq, PartialEq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum GameLifecycleEvidenceKind {
    Brief,
    Design,
    Build,
    Test,
    ReleasePlan,
    ReleaseReceipt,
    Operations,
    Feedback,
}

impl GameLifecycleEvidenceKind {
    pub(super) const fn as_str(self) -> &'static str {
        match self {
            Self::Brief => "brief",
            Self::Design => "design",
            Self::Build => "build",
            Self::Test => "test",
            Self::ReleasePlan => "release_plan",
            Self::ReleaseReceipt => "release_receipt",
            Self::Operations => "operations",
            Self::Feedback => "feedback",
        }
    }
}

#[derive(Clone, Copy, Debug, Deserialize, Eq, PartialEq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum GameLifecycleReviewDecision {
    Approve,
    Revise,
}

#[derive(Debug, Deserialize, Serialize)]
#[serde(
    tag = "type",
    rename_all = "snake_case",
    rename_all_fields = "camelCase",
    deny_unknown_fields
)]
pub enum GameLifecycleAction {
    RecordEvidence {
        kind: GameLifecycleEvidenceKind,
        title: String,
        details: String,
        source: String,
        reference_id: Option<String>,
        occurred_at: Option<String>,
        version: Option<String>,
        channel: Option<String>,
        rollback_plan: Option<String>,
        artifact_ref: Option<String>,
        artifact_sha256: Option<String>,
    },
    ReviewStage {
        decision: GameLifecycleReviewDecision,
        reason: String,
    },
    StartIteration {
        target_stage: GameLifecycleStage,
        reason: String,
        feedback_id: Option<String>,
        item_id: Option<String>,
    },
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct GameLifecycleState {
    pub project_id: String,
    pub stage: GameLifecycleStage,
    pub iteration: i64,
    pub revision: i64,
    pub read_only: bool,
    pub stages: Vec<GameLifecycleStageLabel>,
    pub gate: GameLifecycleGate,
    pub evidence: Vec<GameLifecycleEvidence>,
    pub activity: Vec<GameLifecycleActivity>,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct GameLifecycleHistoryPage {
    pub activity: Vec<GameLifecycleActivity>,
    pub evidence: Vec<GameLifecycleEvidence>,
    pub next_before_revision: Option<i64>,
}

#[derive(Clone, Debug, Serialize)]
pub struct GameLifecycleStageLabel {
    pub id: GameLifecycleStage,
    pub label: &'static str,
}

#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct GameLifecycleGate {
    pub next_stage: Option<GameLifecycleStage>,
    pub ready: bool,
    pub review_label: String,
    pub requirements: Vec<GameLifecycleRequirement>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub release_scope: Option<super::super::release_scope::GameReleaseScopeGateSnapshot>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub evidence_snapshots: Vec<GameLifecycleEvidenceSnapshot>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub test_fact_snapshots: Vec<GameLifecycleTestFactSnapshot>,
}

#[derive(Clone, Debug, Deserialize, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct GameLifecycleEvidenceSnapshot {
    pub evidence: GameLifecycleEvidence,
    pub reference_revision: Option<String>,
    pub build: Option<serde_json::Value>,
}

#[derive(Clone, Debug, Deserialize, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct GameLifecycleTestFactSnapshot {
    pub fact: serde_json::Value,
    pub run: Option<serde_json::Value>,
    pub execution: Option<serde_json::Value>,
}

#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct GameLifecycleRequirement {
    pub kind: String,
    pub label: String,
    pub met: bool,
    pub reason: String,
    pub evidence_ids: Vec<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub blockers: Option<Vec<GameLifecycleQualityBlocker>>,
}

#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct GameLifecycleQualityBlocker {
    pub id: String,
    pub object_id: String,
    pub object_title: String,
    pub title: String,
    pub severity: String,
}

#[derive(Clone, Debug, Deserialize, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct GameLifecycleEvidence {
    pub id: String,
    pub stage: GameLifecycleStage,
    pub iteration: i64,
    pub kind: GameLifecycleEvidenceKind,
    pub title: String,
    pub details: String,
    pub source: String,
    pub reference_id: Option<String>,
    pub occurred_at: String,
    pub recorded_at: String,
    pub recorded_by: String,
    pub version: Option<String>,
    pub channel: Option<String>,
    pub rollback_plan: Option<String>,
    pub artifact_ref: Option<String>,
    pub artifact_sha256: Option<String>,
    #[serde(skip)]
    pub(super) reference_revision: Option<String>,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct GameLifecycleActivity {
    pub revision: i64,
    #[serde(rename = "type")]
    pub kind: String,
    pub from_stage: GameLifecycleStage,
    pub to_stage: GameLifecycleStage,
    pub iteration: i64,
    pub reason: String,
    pub actor: String,
    pub created_at: String,
    pub evidence_id: Option<String>,
    pub feedback_id: Option<String>,
    pub item_id: Option<String>,
    pub gate: Option<GameLifecycleGate>,
}
