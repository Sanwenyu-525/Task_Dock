//! 项目中枢读模型与创建请求。

use super::*;

// ── 读模型 ──────────────────────────────────────────────────────────

#[derive(Serialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct ProjectSummary {
    pub id: String,
    pub name: String,
    pub kind: String,
    pub status: String,
    pub description: String,
    pub goal: String,
    pub target_date: Option<String>,
    pub active_plan_id: Option<String>,
    pub created_at: String,
    pub updated_at: String,
    /// 项目根乐观并发版本（v93）：只随项目根字段写入递增，与计划 revision 独立。
    pub revision: i64,
    pub phase_count: i64,
    pub task_count: i64,
    pub completed_task_count: i64,
    pub capability_count: i64,
    pub capability_gap_count: i64,
    pub deliverable_count: i64,
}

#[derive(Serialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct ProjectGoal {
    pub id: String,
    pub parent_id: Option<String>,
    pub title: String,
    pub note: String,
    pub kind: String,
    pub metric: String,
    pub target_value: Option<f64>,
    pub unit: String,
    pub status: String,
    pub source: String,
    pub sort_order: i64,
    /// 行级乐观并发版本（v126）：只随本行写入递增，与项目根 / 计划 revision 独立。
    pub revision: i64,
    /// 优先级（v164）：P0 / P1 / P2，与规划功能同一口径。
    pub priority: String,
    /// 目标日期（v164）：YYYY-MM-DD 或 null；null 表示尚未设定，不用假日期占位。
    pub target_date: Option<String>,
    /// 当前值（v164）：与 `target_value` / `unit` 组成可衡量进度；null 表示尚未记录。
    pub current_value: Option<f64>,
    /// 关联的研发生命周期阶段 key（v164）：空串 = 不关联。
    /// 阶段状态的唯一事实来源仍是游戏生命周期活动，不在这里复制状态。
    pub lifecycle_stage_key: String,
    pub created_at: String,
    pub updated_at: String,
    /// 目标关联的玩家需求 / 制作事项（弱引用，来源删除后 title 为 null）。
    pub links: Vec<ProjectGoalLink>,
}

/// 目标关联对象（v164）：只保存来源身份，标题在读取时按项目作用域解析。
#[derive(Serialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct ProjectGoalLink {
    /// `requirement` | `item`
    pub target_kind: String,
    pub target_id: String,
    /// 解析到的来源标题；`None` = 来源已删除或已脱离当前项目。
    pub title: Option<String>,
    pub created_at: String,
}

#[derive(Serialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct ProjectPhase {
    pub id: String,
    /// 乐观并发版本来自 planning_milestones，而不是活跃计划或项目根。
    pub revision: i64,
    pub name: String,
    pub description: String,
    pub target_date: Option<String>,
    pub start_date: Option<String>,
    pub sort_order: i64,
    pub task_count: i64,
    pub completed_task_count: i64,
    /// 阶段内功能数（`planning_features.milestone_id = 阶段 ID`）。
    pub feature_count: i64,
    pub completed_feature_count: i64,
}

#[derive(Serialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct ProjectMilestone {
    pub id: String,
    /// 乐观并发版本来自本里程碑行。
    pub revision: i64,
    pub name: String,
    pub description: String,
    pub target_date: Option<String>,
    pub phase_id: Option<String>,
    pub sort_order: i64,
    pub feature_count: i64,
    pub completed_feature_count: i64,
}

#[derive(Serialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct ProjectFeature {
    pub id: String,
    pub title: String,
    pub description: String,
    pub status: String,
    pub priority: String,
    /// 所属阶段（`planning_features.milestone_id` 指向阶段行）。
    pub milestone_id: Option<String>,
    pub acceptance_criteria: String,
    pub target_date: Option<String>,
    pub sort_order: i64,
}

#[derive(Serialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct ProjectCapabilityRequirement {
    pub id: String,
    pub capability_id: String,
    pub name: String,
    pub category: String,
    pub description: String,
    pub mastery: String,
    pub necessity: String,
    pub target_level: String,
    pub assessment_level: Option<String>,
    pub status: String,
    pub impact: String,
    pub alternative: String,
    pub phase_id: Option<String>,
    pub resource_count: i64,
    pub available_resource_count: i64,
    /// 已做过可用性校验（`last_checked_at IS NOT NULL`）的关联数。
    /// `resource_count=0` = 确认没有资源；`resource_count>0 && verified=0` = 关联了但从未校验。
    pub verified_resource_count: i64,
    /// 需求行级乐观并发版本（v126）：与能力定义、项目根、计划版本都无关。
    pub revision: i64,
    /// 仅创建结果有意义：本次是否复用了既有的共享能力定义。
    ///
    /// 快照读取的行恒为 `false`；复用时不修改既有定义的说明与掌握度。
    #[serde(default)]
    pub capability_reused: bool,
}

#[derive(Serialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct ProjectTaskItem {
    pub id: String,
    pub title: String,
    pub status: String,
    pub priority: i64,
    pub due_at: Option<String>,
    pub completed_at: Option<String>,
    pub phase_id: Option<String>,
    pub milestone_id: Option<String>,
}

#[derive(Serialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct ProjectDeliverable {
    pub id: String,
    pub title: String,
    pub kind: String,
    pub status: String,
    pub phase_id: Option<String>,
    pub target_path: String,
    pub external_url: String,
    pub evidence: String,
    pub produced_at: Option<String>,
    pub accepted_at: Option<String>,
    /// 最近一次提交验收的时间（v126）；重新提交会覆盖它，历史在 `project_events`。
    pub submitted_at: Option<String>,
    /// 验收意见（通过 / 驳回均可填）。
    pub review_note: String,
    /// 驳回原因；驳回时必填，重新提交后保留为上次驳回记录。
    pub reject_reason: String,
    pub rejected_at: Option<String>,
    /// 行级乐观并发版本（v126）。
    pub revision: i64,
}

#[derive(Serialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct ProjectEventItem {
    pub id: String,
    pub kind: String,
    pub actor: String,
    pub summary: String,
    pub created_at: String,
}

#[derive(Serialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct ProjectHubSnapshot {
    pub project: ProjectSummary,
    pub plan_id: Option<String>,
    /// 当前计划关联的结构化目标 ID（v165）；只读关系，不复制目标字段。
    pub active_plan_goal_ids: Vec<String>,
    pub goals: Vec<ProjectGoal>,
    pub phases: Vec<ProjectPhase>,
    pub milestones: Vec<ProjectMilestone>,
    /// 功能（`planning_features`）：阶段进度的计算单元。
    pub features: Vec<ProjectFeature>,
    pub capabilities: Vec<ProjectCapabilityRequirement>,
    pub tasks: Vec<ProjectTaskItem>,
    pub deliverables: Vec<ProjectDeliverable>,
    pub events: Vec<ProjectEventItem>,
    pub risks: Vec<String>,
}

// ── 创建输入 ────────────────────────────────────────────────────────

#[derive(Deserialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct CreateGoalInput {
    pub title: String,
    #[serde(default)]
    pub note: String,
}

#[derive(Deserialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct CreateMilestoneInput {
    pub name: String,
    #[serde(default)]
    pub description: String,
    pub target_date: Option<String>,
}

#[derive(Deserialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct CreatePhaseInput {
    pub name: String,
    #[serde(default)]
    pub description: String,
    pub target_date: Option<String>,
    pub start_date: Option<String>,
    #[serde(default)]
    pub milestones: Vec<CreateMilestoneInput>,
}

#[derive(Deserialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct CreateFeatureInput {
    pub title: String,
    /// 验收标准（`planning_features.acceptance_criteria`）；空串表示尚未填写。
    #[serde(default)]
    pub acceptance: String,
    /// `P0` / `P1` / `P2`；缺省 `P1`（表默认值）。
    pub priority: Option<String>,
    /// 所属阶段在 `phases` 中的下标；`None` = 暂未分阶段。
    pub phase_index: Option<usize>,
}

#[derive(Deserialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct CreateTaskInput {
    pub title: String,
    #[serde(default)]
    pub description: String,
    pub phase_index: Option<usize>,
    pub due_at: Option<String>,
    pub priority: Option<i64>,
}

#[derive(Deserialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct CreateCapabilityInput {
    pub name: String,
    #[serde(default = "default_capability_category")]
    pub category: String,
    #[serde(default = "default_necessity")]
    pub necessity: String,
    #[serde(default = "default_target_level")]
    pub target_level: String,
    #[serde(default)]
    pub impact: String,
    #[serde(default)]
    pub alternative: String,
    /// 阶段归属：`phases` 中的下标；`None` = 全项目能力需求。
    /// 不接受 -1 之类的哨兵值：未分配阶段必须是 `null`。
    pub phase_index: Option<usize>,
}

#[derive(Deserialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct CreateProjectInput {
    pub name: String,
    pub kind: String,
    #[serde(default)]
    pub description: String,
    #[serde(default)]
    pub goal: String,
    pub target_date: Option<String>,
    pub root_path: Option<String>,
    pub template_id: Option<String>,
    pub client_request_id: Option<String>,
    #[serde(default)]
    pub goals: Vec<CreateGoalInput>,
    #[serde(default)]
    pub phases: Vec<CreatePhaseInput>,
    /// 功能草案：随项目同事务落库到 `planning_features`，通过 `phase_index` 关联阶段。
    #[serde(default)]
    pub features: Vec<CreateFeatureInput>,
    #[serde(default)]
    pub tasks: Vec<CreateTaskInput>,
    #[serde(default)]
    pub capabilities: Vec<CreateCapabilityInput>,
}

pub fn default_capability_category() -> String {
    "human".into()
}
pub fn default_necessity() -> String {
    "required".into()
}
pub fn default_target_level() -> String {
    "basic".into()
}

pub const CAPABILITY_CATEGORIES: &[&str] = &["human", "tool", "ai", "agent", "external"];
pub const NECESSITIES: &[&str] = &["required", "recommended", "optional"];
pub const LEVELS: &[&str] = &[
    "expert",
    "proficient",
    "basic",
    "learning",
    "none",
    "unknown",
];

// ── 统一写入契约 ────────────────────────────────────────────────────

/// 项目根写入输入：`planning_create_project`、`workspace_project_save` 与项目中枢共用。
/// 计划容器在同一次调用中创建，保证「项目根 + 初始计划」不出现半套数据。
#[derive(Clone, Debug)]
pub struct CreateProjectRootInput {
    pub name: String,
    pub kind: String,
    pub description: String,
    pub goal: String,
    pub target_date: Option<String>,
    pub root_path: Option<String>,
    /// 工作空间专属：弱引用 `dev_projects.id`（只登记，不级联删除）
    pub dev_project_id: Option<String>,
    /// 工作空间备注；None = 沿用描述（项目中枢/规划入口的历史行为）
    pub note: Option<String>,
    pub template_id: Option<String>,
    pub plan_name: Option<String>,
    pub plan_description: Option<String>,
    /// 计划执行状态（planning/in_progress/paused/completed），与项目 active/archived 无关
    pub plan_status: Option<String>,
    pub plan_sort_order: Option<i64>,
}

/// 项目根字段补丁（**只属于项目根聚合**）。
///
/// 计划容器字段（执行状态 `planning_projects.status`、`sort_order`）不在这里，
/// 必须走 `commands::planning::PlanPatch` / `update_plan_tx`；否则一个 PATCH 会
/// 同时写两个聚合，旧版本请求可以覆盖别人刚提交的数据。
///
/// `target_date` 为三态：`None` = 保持；`Some(None)` = 清空；`Some(Some(v))` = 设置。
/// `expected_project_revision` 是项目根 revision（`workspace_projects.revision`），
/// 不是计划 revision；通用更新入口必须携带它。
#[derive(Clone, Debug, Default, serde::Deserialize)]
pub struct ProjectRootPatch {
    pub name: Option<String>,
    pub kind: Option<String>,
    pub description: Option<String>,
    pub goal: Option<String>,
    /// 生命周期状态（`workspace_projects.status`，只允许 active | archived）。
    pub lifecycle_status: Option<String>,
    pub target_date: Option<Option<String>>,
    /// 乐观并发（v93）：与当前项目根 revision 比对，不匹配返回 Conflict。
    pub expected_project_revision: Option<i64>,
}

impl ProjectRootPatch {
    /// 是否提供了任何可写字段（版本令牌不算字段）。
    pub fn is_empty(&self) -> bool {
        self.name.is_none()
            && self.kind.is_none()
            && self.description.is_none()
            && self.goal.is_none()
            && self.lifecycle_status.is_none()
            && self.target_date.is_none()
    }
}

/// 计划容器写入输入（同一项目可有多个计划，只有一个 active）。
#[derive(Clone, Debug)]
pub struct CreatePlanInput {
    pub project_id: String,
    pub name: Option<String>,
    pub description: Option<String>,
    pub target_date: Option<String>,
    pub status: Option<String>,
    pub template_id: Option<String>,
    pub make_active: bool,
}

#[derive(Serialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct ProjectDeleteOutcome {
    pub deleted_plans: i64,
    pub unlinked_tasks: i64,
    pub released_knowledge: i64,
    pub released_skills: i64,
}

#[derive(Serialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct ProjectIntegrityReport {
    pub project_id: String,
    pub plan_count: i64,
    pub active_plan_count: i64,
    pub linked_task_count: i64,
    pub linked_knowledge_count: i64,
    pub linked_skill_count: i64,
    pub capability_requirement_count: i64,
    pub deliverable_count: i64,
    /// 阻塞项：必须修复后才能保证项目/计划一致性
    pub blocking: Vec<String>,
    /// 警告项：不阻塞写入，但需要用户确认或后续修复
    pub warnings: Vec<String>,
    pub ok: bool,
}
