use crate::commands::game_content::GameAcceptanceGateSnapshot;
use serde::{Deserialize, Serialize};

#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct GameReleaseScopeItemInput {
    pub object_id: String,
    pub required: bool,
    pub decision_id: Option<String>,
}

#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct GameReleaseScopeSaveInput {
    pub project_id: String,
    pub scope_id: Option<String>,
    pub expected_revision: Option<i64>,
    pub expected_iteration: i64,
    pub release_version: String,
    pub build_id: String,
    pub items: Vec<GameReleaseScopeItemInput>,
}

#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct GameReleaseScopeItem {
    pub object_id: String,
    pub object_name: String,
    pub required: bool,
    pub object_revision: i64,
    pub design_version_id: Option<String>,
    pub design_content_hash: Option<String>,
    pub decision_id: Option<String>,
    pub run_ids: Vec<String>,
    pub dependency_object_ids: Vec<String>,
}

#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct GameReleaseScope {
    pub id: String,
    pub project_id: String,
    pub iteration: i64,
    pub revision: i64,
    pub release_version: String,
    pub build_id: String,
    pub build_fingerprint: String,
    pub items: Vec<GameReleaseScopeItem>,
    pub created_at: String,
    pub created_by: String,
}

#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct GameReleaseScopeGateItem {
    pub object_id: String,
    pub required: bool,
    pub valid: bool,
    pub reasons: Vec<String>,
    pub gate: Option<GameAcceptanceGateSnapshot>,
}

#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct GameReleaseScopeGateSnapshot {
    pub scope_id: String,
    pub scope_revision: i64,
    pub iteration: i64,
    pub build_id: String,
    pub ready: bool,
    pub reasons: Vec<String>,
    pub items: Vec<GameReleaseScopeGateItem>,
    pub scope: GameReleaseScope,
    pub fingerprint: String,
}
