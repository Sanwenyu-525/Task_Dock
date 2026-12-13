//! 规划中心的返回模型与 PATCH 输入。

use super::*;

// ── 返回模型 ─────────────────────────────────────────────────────────

#[derive(Serialize, Clone, Debug)]
pub struct ProjectStats {
    pub feature_total: i64,
    pub feature_completed: i64,
    pub feature_in_progress: i64,
    pub feature_blocked: i64,
    /// 以下计数用于总览统计卡；语义与功能状态一一对应。
    pub feature_planned: i64,
    pub feature_review: i64,
    pub feature_paused: i64,
    /// false = 项目还没有功能；此时 progress_percent 恒为 0，
    /// 前端必须显示「尚未添加功能」而不是 0% 进度。
    pub has_features: bool,
    pub progress_percent: i64,
}

#[derive(Serialize, Clone, Debug)]
pub struct PlanningProject {
    pub id: String,
    pub name: String,
    pub description: String,
    pub status: String,
    pub archived: bool,
    pub target_date: Option<String>,
    pub sort_order: i64,
    pub created_at: String,
    pub updated_at: String,
    /// 乐观并发版本（v37）：每次项目内容写成功后 +1；更新路径可传
    /// expected_revision，不匹配返回 Conflict。缺省保持旧行为（向后兼容）。
    pub revision: i64,
    /// 所属项目根（`workspace_projects.id`，v78 补链后的新计划必有）。
    /// ADR-0010：`id` 是计划 ID，前端用它区分 planId 与 projectId，孤儿旧计划为 null。
    pub workspace_project_id: Option<String>,
    /// 所属项目根的 revision（`workspace_projects.revision`，v93）。
    /// 与 `revision`（计划自身）是两个独立聚合的版本令牌：
    /// 桌面编辑器保存名称/描述/目标日期时必须原样回传，供根更新做并发判定。
    /// 孤儿旧计划（无根）为 None。
    pub project_revision: Option<i64>,
    pub stats: ProjectStats,
}

#[derive(Serialize, Clone, Debug)]
pub struct PlanningStep {
    pub id: String,
    pub feature_id: String,
    pub title: String,
    pub done: bool,
    pub sort_order: i64,
    pub created_at: String,
    pub updated_at: String,
    pub completed_at: Option<String>,
}

#[derive(Serialize, Clone, Debug)]
pub struct PlanningFeature {
    pub id: String,
    pub project_id: String,
    pub title: String,
    pub description: String,
    /// 验收标准（可空文本）；与 steps 分离，不用步骤冒充。
    pub acceptance_criteria: String,
    pub status: String,
    pub priority: String,
    pub milestone_id: Option<String>,
    pub milestone_name: Option<String>,
    pub target_date: Option<String>,
    pub sort_order: i64,
    pub created_at: String,
    pub updated_at: String,
    pub completed_at: Option<String>,
    /// 乐观并发版本（v37）：功能/步骤内容写成功后 +1；MCP 写工具强制校验。
    pub revision: i64,
    pub steps: Vec<PlanningStep>,
    /// 总步骤数；0 = 未拆分步骤（不产出百分比，前端如实显示）
    pub step_total: i64,
    pub step_done: i64,
}

#[derive(Serialize, Clone, Debug)]
pub struct PlanningMilestone {
    pub id: String,
    pub project_id: String,
    pub name: String,
    pub description: String,
    pub target_date: Option<String>,
    /// `phase`（项目计划阶段）或 `milestone`（阶段下的里程碑）；与研发生命周期阶段无关。
    pub kind: String,
    /// 里程碑所属计划阶段 ID（仅 kind=milestone 有意义）。
    pub phase_id: Option<String>,
    /// 阶段开始日期（仅 kind=phase 有意义）。
    pub start_date: Option<String>,
    pub sort_order: i64,
    pub created_at: String,
    pub updated_at: String,
    pub feature_total: i64,
    pub feature_completed: i64,
    pub revision: i64,
}

#[derive(Serialize, Clone, Debug)]
pub struct PlanningActivity {
    pub id: String,
    pub project_id: String,
    pub feature_id: Option<String>,
    /// 功能可能已被删除（历史级联清除前不可达此情况；保留 Option 仅为 JOIN 安全）
    pub feature_title: Option<String>,
    pub kind: String,
    pub old_status: Option<String>,
    pub new_status: Option<String>,
    pub message: String,
    pub created_at: String,
}

#[derive(Serialize)]
pub struct ActivityPage {
    pub items: Vec<PlanningActivity>,
    /// 按 limit+1 探测；true = 还有更早记录，可继续「加载更多」
    pub has_more: bool,
}

#[derive(Serialize, Clone, Debug)]
pub struct PlanningAgentFeatureLink {
    pub id: String,
    pub feature_id: String,
    pub feature_title: String,
    /// 计划 ID（`planning_projects.id`）：feature 的规划归属。
    pub project_id: String,
    /// 所属项目根（`workspace_projects.id`，ADR-0010）：导航/授权用它，不混用 project_id。
    pub workspace_project_id: Option<String>,
    pub project_name: String,
    pub agent_source: String,
    pub agent_name: Option<String>,
    pub session_id: String,
    pub status: String,
    pub agent_status: Option<String>,
    pub agent_session_id: Option<String>,
    pub last_seen_at: Option<String>,
    pub last_execution_at: Option<String>,
}

// ── 输入模型 ─────────────────────────────────────────────────────────

#[derive(Deserialize)]
pub struct ProjectInput {
    pub name: String,
    #[serde(default)]
    pub description: String,
    #[serde(default)]
    pub status: Option<String>,
    #[serde(default)]
    pub target_date: Option<String>,
}

/// 计划聚合 PATCH：**只允许计划自身字段**（执行状态 / 排序）。
///
/// 名称、描述、目标日期是项目根的镜像列，唯一事实来源是 `workspace_projects`，
/// 只能由 `project_hub::service::update_project_fields_tx` 同步；计划服务不提供
/// 这些字段的写入口，避免一个 PATCH 同时改两个聚合。
///
/// `expected_plan_revision` 是计划 revision（`planning_projects.revision`），
/// 与项目根 revision 完全独立；通用写入口必须携带。
#[derive(Deserialize)]
pub struct PlanPatch {
    /// 计划执行状态（planning | in_progress | paused | completed）。
    #[serde(default, alias = "status")]
    pub execution_status: Option<String>,
    #[serde(default)]
    pub sort_order: Option<i64>,
    #[serde(default, alias = "expected_revision", alias = "expectedPlanRevision")]
    pub expected_plan_revision: Option<i64>,
}

impl PlanPatch {
    /// 是否提供了任何可写字段（版本令牌不算字段）。
    pub fn is_empty(&self) -> bool {
        self.execution_status.is_none() && self.sort_order.is_none()
    }
}

#[derive(Deserialize)]
pub struct FeatureInput {
    pub title: String,
    #[serde(default)]
    pub description: String,
    #[serde(default)]
    pub acceptance_criteria: String,
    #[serde(default)]
    pub status: Option<String>,
    #[serde(default)]
    pub priority: Option<String>,
    #[serde(default)]
    pub milestone_id: Option<String>,
    #[serde(default)]
    pub target_date: Option<String>,
}

#[derive(Deserialize)]
pub struct FeaturePatch {
    #[serde(default)]
    pub title: Option<String>,
    #[serde(default)]
    pub description: Option<String>,
    #[serde(default)]
    pub acceptance_criteria: Option<String>,
    #[serde(default)]
    pub status: Option<String>,
    #[serde(default)]
    pub priority: Option<String>,
    /// 三态：缺省 = 保持原关联；null = 取消关联；值 = 换关联
    #[serde(default, deserialize_with = "deserialize_optional_field")]
    pub milestone_id: Option<Option<String>>,
    #[serde(default, deserialize_with = "deserialize_optional_field")]
    pub target_date: Option<Option<String>>,
    #[serde(default)]
    pub sort_order: Option<i64>,
    /// 乐观并发（v37）：传入时校验当前 revision，不匹配返回 Conflict；不传保持旧行为
    #[serde(default)]
    pub expected_revision: Option<i64>,
}

#[derive(Deserialize)]
pub struct MilestoneInput {
    pub name: String,
    #[serde(default)]
    pub description: String,
    #[serde(default)]
    pub target_date: Option<String>,
    /// `phase` / `milestone`；缺省 `milestone`，保持既有调用语义不变。
    #[serde(default)]
    pub kind: Option<String>,
    /// 里程碑所属阶段 ID；`phase` 类型必须为空。
    #[serde(default)]
    pub phase_id: Option<String>,
    /// 阶段开始日期（仅 `phase` 类型）。
    #[serde(default)]
    pub start_date: Option<String>,
}

#[derive(Deserialize)]
pub struct MilestonePatch {
    /// Row revision shared by phase/milestone. Omitted for legacy callers only.
    #[serde(default, alias = "expectedRevision")]
    pub expected_revision: Option<i64>,
    #[serde(default)]
    pub name: Option<String>,
    #[serde(default)]
    pub description: Option<String>,
    #[serde(default, deserialize_with = "deserialize_optional_field")]
    pub target_date: Option<Option<String>>,
    #[serde(default)]
    pub sort_order: Option<i64>,
    /// 三态：缺省 = 保持；null = 解除阶段归属；值 = 换阶段。
    #[serde(default, deserialize_with = "deserialize_optional_field")]
    pub phase_id: Option<Option<String>>,
    /// 三态：缺省 = 保持；null = 清空；值 = 设置开始日期（仅阶段）。
    #[serde(default, deserialize_with = "deserialize_optional_field")]
    pub start_date: Option<Option<String>>,
}

#[derive(Deserialize)]
pub struct StepPatch {
    #[serde(default)]
    pub title: Option<String>,
    #[serde(default)]
    pub done: Option<bool>,
    /// 乐观并发（v37）：校验所属功能的 revision；不传保持旧行为
    #[serde(default)]
    pub expected_revision: Option<i64>,
}

// ── 功能 ↔ 全局任务关系（v124） ─────────────────────────────────────

#[derive(Serialize, Clone, Debug)]
pub struct FeatureTaskLink {
    pub id: String,
    pub workspace_project_id: String,
    pub feature_id: String,
    pub task_id: String,
    /// implements / tests / supports
    pub relation: String,
    pub created_by: String,
    pub created_at: String,
    pub task_title: String,
    pub task_status: String,
    pub task_priority: i64,
    pub task_due_at: Option<String>,
}

#[derive(Serialize, Clone, Debug)]
pub struct TaskFeatureLink {
    pub id: String,
    pub workspace_project_id: String,
    pub feature_id: String,
    pub task_id: String,
    /// implements / tests / supports
    pub relation: String,
    pub created_by: String,
    pub created_at: String,
    pub feature_title: String,
    pub feature_status: String,
    pub feature_priority: String,
    pub feature_target_date: Option<String>,
    pub project_id: String,
    pub project_name: String,
}
