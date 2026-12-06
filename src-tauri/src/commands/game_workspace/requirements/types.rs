use serde::{Deserialize, Serialize};

#[derive(Clone, Copy, Debug, Deserialize, Eq, PartialEq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum GameRequirementLinkKind {
    DesignVersion,
    WorkspaceItem,
    Test,
    ReleaseReceipt,
}

impl GameRequirementLinkKind {
    pub(super) fn as_str(self) -> &'static str {
        match self {
            Self::DesignVersion => "design_version",
            Self::WorkspaceItem => "workspace_item",
            Self::Test => "test",
            Self::ReleaseReceipt => "release_receipt",
        }
    }
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct GameRequirement {
    pub id: String,
    pub project_id: String,
    pub title: String,
    pub problem: String,
    pub goal: String,
    pub acceptance_criteria: Vec<String>,
    pub revision: i64,
    pub created_at: String,
    pub updated_at: String,
}

#[derive(Clone, Debug, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct GameRequirementInput {
    pub project_id: String,
    pub title: String,
    pub problem: String,
    pub goal: String,
    pub acceptance_criteria: Vec<String>,
}

#[derive(Clone, Debug, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct GameRequirementUpdateInput {
    pub project_id: String,
    pub id: String,
    pub expected_revision: i64,
    pub title: String,
    pub problem: String,
    pub goal: String,
    pub acceptance_criteria: Vec<String>,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct GameRequirementList {
    pub requirements: Vec<GameRequirement>,
    pub total: i64,
    pub read_only: bool,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct GameRequirementDetail {
    pub requirement: GameRequirement,
    pub read_only: bool,
    pub links: Vec<GameRequirementLink>,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct GameRequirementLink {
    pub kind: GameRequirementLinkKind,
    pub target_id: String,
    pub created_at: String,
    pub target: GameRequirementTarget,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct GameRequirementTarget {
    pub kind: GameRequirementLinkKind,
    pub id: String,
    pub object_id: Option<String>,
    pub title: String,
    pub status: String,
    /// Describes reference integrity, never test success or requirement completion.
    pub valid: bool,
    pub invalid_reason: Option<String>,
    pub details: Vec<GameRequirementTargetField>,
}

#[derive(Debug, Serialize)]
pub struct GameRequirementTargetField {
    pub label: String,
    pub value: String,
}

#[derive(Debug, Serialize)]
pub struct GameRequirementTargets {
    pub targets: Vec<GameRequirementTarget>,
    pub total: i64,
}
