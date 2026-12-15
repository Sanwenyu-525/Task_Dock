use serde::{Deserialize, Serialize};
use serde_json::Value;

#[derive(Clone, Debug, Default, Deserialize, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct LifecycleRequest {
    pub workspace_project_id: String,
    pub plan_scope: Option<String>,
    pub planning_project_id: Option<String>,
    pub query: Option<String>,
    pub type_filter: Option<String>,
    pub status_filter: Option<String>,
    pub priority_filter: Option<String>,
    pub limit: Option<i64>,
    pub cursor: Option<String>,
}

#[derive(Clone, Debug, Deserialize, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct EntityRef {
    pub workspace_project_id: String,
    pub kind: String,
    pub id: String,
    pub planning_project_id: Option<String>,
}

#[derive(Clone, Debug, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct LifecycleObjectRequest {
    pub r#ref: EntityRef,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LifecyclePlan {
    pub id: String,
    pub title: String,
    pub archived: bool,
    pub active: bool,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct NativeStatus {
    pub namespace: String,
    pub value: String,
    pub label: String,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Priority {
    pub namespace: String,
    pub raw: Value,
    pub label: String,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct WorkItemAction {
    pub id: String,
    pub enabled: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub reason_code: Option<String>,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct WorkItemSource {
    pub domain: String,
    pub observed_at: String,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RequirementTraceBug {
    pub r#ref: EntityRef,
    pub title: String,
    pub status: String,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RequirementTraceFeature {
    pub r#ref: EntityRef,
    pub title: String,
    pub status: String,
    pub bugs: Vec<RequirementTraceBug>,
}

#[derive(Clone, Debug, Default, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RequirementTrace {
    pub features: Vec<RequirementTraceFeature>,
    pub truncated: bool,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct WorkItem {
    pub r#ref: EntityRef,
    pub display_kind: String,
    pub title: String,
    pub native_status: NativeStatus,
    pub priority: Option<Priority>,
    pub native_revision: Option<Value>,
    pub due_at: Option<String>,
    pub archived: bool,
    pub actions: Vec<WorkItemAction>,
    pub source: WorkItemSource,
    pub assignee: Option<String>,
    pub updated_at: String,
    pub planning_project_title: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub requirement_trace: Option<RequirementTrace>,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LifecycleCoverage {
    pub state: String,
    pub loaded: usize,
    pub total: Option<i64>,
    pub truncated: bool,
    pub observed_at: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub error_code: Option<String>,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LifecycleCount {
    pub kind: String,
    pub total: Option<i64>,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LifecycleSourceFailure {
    pub kind: String,
    pub domain: String,
    pub error_code: String,
    pub message: String,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LifecyclePage {
    pub workspace_project_id: String,
    pub plans: Vec<LifecyclePlan>,
    pub items: Vec<WorkItem>,
    pub coverage: LifecycleCoverage,
    pub counts: Vec<LifecycleCount>,
    pub next_cursor: Option<String>,
    pub read_only: bool,
    #[serde(skip_serializing_if = "Vec::is_empty")]
    pub unavailable_sources: Vec<LifecycleSourceFailure>,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LifecycleRelation {
    pub r#ref: EntityRef,
    pub title: String,
    pub relation: String,
}

#[derive(Debug, Serialize)]
#[serde(
    tag = "kind",
    rename_all = "snake_case",
    rename_all_fields = "camelCase"
)]
pub enum LifecycleOrigin {
    Import {
        source: String,
        line: i64,
        original_text: String,
    },
    Release {
        release_id: String,
        version: String,
        problem: String,
        cause: String,
        action: String,
    },
}

#[derive(Debug, Serialize)]
#[serde(tag = "kind", rename_all = "camelCase", rename_all_fields = "camelCase")]
pub enum LifecycleItemFields {
    Feature {
        acceptance_criteria: String,
        milestone_id: Option<String>,
        milestones: Vec<LifecycleMilestoneOption>,
    },
    Task {
        task: Box<crate::db::models::Task>,
        writable_source: bool,
        project_agent_count: i64,
    },
}

#[derive(Debug, Serialize)]
pub struct LifecycleMilestoneOption {
    pub id: String,
    pub title: String,
    pub kind: String,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LifecycleTriageEntry {
    pub id: String,
    pub action: String,
    pub reason: String,
    pub actor: String,
    pub created_at: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub priority: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub impact: Option<String>,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LifecycleTriageHistory {
    pub state: String,
    pub entries: Vec<LifecycleTriageEntry>,
    pub truncated: bool,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LifecycleTriageContext {
    pub impact: String,
    pub acceptance: String,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LifecycleDetail {
    #[serde(skip_serializing_if = "Option::is_none")]
    pub fields: Option<LifecycleItemFields>,
    pub item: WorkItem,
    pub description: String,
    pub relations: Vec<LifecycleRelation>,
    /// 只截断展示，不删除关系；调用方不能将当前邻接清单当作完整图谱。
    pub relations_truncated: bool,
    pub relations_unavailable: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub origin: Option<LifecycleOrigin>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub triage_history: Option<LifecycleTriageHistory>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub triage_context: Option<LifecycleTriageContext>,
}
