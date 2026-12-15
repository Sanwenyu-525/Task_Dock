use super::super::{EntityRef, LifecycleCoverage, WorkItem};
use serde::{Deserialize, Serialize};
#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct GraphRequest {
    pub workspace_project_id: String,
    pub center: EntityRef,
    pub plan_scope: Option<String>,
    pub planning_project_id: Option<String>,
    pub query: Option<String>,
    pub type_filter: Option<String>,
    pub status_filter: Option<String>,
    pub priority_filter: Option<String>,
    pub depth: Option<usize>,
    pub max_nodes: Option<usize>,
    pub max_edges: Option<usize>,
    pub include_derived: Option<bool>,
    pub include_artifacts: Option<bool>,
}
#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct EdgeSource {
    pub domain: String,
    pub relation_id: String,
}
#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TraceEdge {
    pub id: String,
    pub from: EntityRef,
    pub to: EntityRef,
    pub relation: String,
    pub origin: String,
    pub source_ref: Option<EdgeSource>,
    pub via: Vec<EntityRef>,
    pub writable: bool,
}
#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct GraphArtifact {
    pub kind: String,
    pub id: String,
    pub title: String,
    pub observed_at: String,
    pub source_domain: String,
    pub source_context: String,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct GraphPage {
    #[serde(skip_serializing_if = "Vec::is_empty")]
    pub artifacts: Vec<GraphArtifact>,
    pub workspace_project_id: String,
    pub center: EntityRef,
    pub nodes: Vec<WorkItem>,
    pub edges: Vec<TraceEdge>,
    pub coverage: LifecycleCoverage,
}
