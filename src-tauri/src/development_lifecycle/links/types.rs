use super::super::EntityRef;
use serde::{Deserialize, Serialize};
use serde_json::Value;

#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct LinkRequest {
    pub workspace_project_id: String,
    pub issue_id: String,
    pub target_kind: String,
    pub target_id: String,
    pub relation: String,
    pub expected_issue_revision: i64,
    pub expected_target_revision: Value,
    pub operation_id: String,
}
#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct UnlinkRequest {
    pub workspace_project_id: String,
    pub link_id: String,
    pub expected_issue_revision: i64,
    pub operation_id: String,
}
#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LifecycleLink {
    pub id: String,
    pub workspace_project_id: String,
    pub issue: EntityRef,
    pub target: EntityRef,
    pub relation: String,
    pub created_by: String,
    pub created_at: String,
}
#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LinkResult {
    pub link: LifecycleLink,
    pub replayed: bool,
    pub changed: bool,
}
#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct LinksRequest {
    pub r#ref: EntityRef,
    pub limit: Option<usize>,
}
#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LinksPage {
    pub links: Vec<LifecycleLink>,
    pub truncated: bool,
}
#[derive(Debug, Deserialize, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct CreateFeatureRequest {
    pub workspace_project_id: String,
    pub issue_id: String,
    pub planning_project_id: String,
    pub expected_issue_revision: i64,
    pub operation_id: String,
    pub title: String,
    pub description: Option<String>,
    pub acceptance_criteria: Option<String>,
    pub priority: String,
}
#[derive(Debug, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CreateFeatureResult {
    pub feature_id: String,
    pub link: LifecycleLink,
    pub replayed: bool,
}

/// A historical result of the exact original request, not a new write receipt
/// and not a guarantee that the feature or relationship still exists.
#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct HistoricalCreateFeatureReceipt {
    pub feature_id: String,
    pub link_id: String,
}

#[derive(Debug, Serialize)]
#[serde(tag = "state", rename_all = "camelCase", rename_all_fields = "camelCase")]
pub enum CreateFeatureReceipt {
    NotObserved,
    Committed {
        historical_receipt: HistoricalCreateFeatureReceipt,
    },
}
