//! 从 `models.ts` 拆出的规划中心与 MCP契约。
//!
//! 本文件只含类型，不放运行时代码；由 `models.ts` barrel 汇总，外部继续从 `contracts/models` 导入。

import type { ProjectHubProjectSummary } from "./project-hub";

export type PlanningProjectStatus = "planning" | "in_progress" | "paused" | "completed";

export type PlanningFeatureStatus =
  | "planned"
  | "in_progress"
  | "review"
  | "completed"
  | "blocked"
  | "paused";

export type PlanningPriority = "P0" | "P1" | "P2";

export type PlanningActivityKind = "note" | "status_change" | "step_done";

export interface PlanningProjectStats {
  feature_total: number;
  feature_completed: number;
  feature_in_progress: number;
  feature_blocked: number;
  feature_planned: number;
  feature_review: number;
  feature_paused: number;
  /** false = 项目还没有功能；此时 progress_percent 恒为 0，UI 必须显示「尚未添加功能」 */
  has_features: boolean;
  progress_percent: number;
}

export interface PlanningProject {
  id: string;
  name: string;
  description: string;
  status: PlanningProjectStatus;
  archived: boolean;
  target_date: string | null;
  sort_order: number;
  created_at: string;
  updated_at: string;
  /** 乐观并发版本（v37）：计划聚合自己的令牌，随计划字段写入 +1 */
  revision?: number;
  /** 所属项目根（workspace_projects.id，ADR-0010）；id 本身是计划 ID。孤儿旧计划为 null。 */
  workspace_project_id?: string | null;
  /**
   * 所属项目根的 revision（workspace_projects.revision，v93）。
   * 与 `revision` 是两个独立聚合的版本令牌：保存名称/描述/目标日期时必须原样回传。
   * 孤儿旧计划（尚未补链）为 null。
   */
  project_revision?: number | null;
  stats: PlanningProjectStats;
}

/**
 * ADR-0010 Plan 语义别名：旧 IPC（planning_list_projects 等）返回的记录本质是
 * 「计划」，新代码统一用 PlanningPlan / Plan 命名；字段结构不变，外部契约不动。
 */
export type PlanningPlan = PlanningProject;

export type PlanningPlanInput = PlanningProjectInput;

export type PlanningPlanPatch = PlanningProjectPatch;

export type PlanningPlanStats = PlanningProjectStats;

export interface PlanningProjectInput {
  name: string;
  description?: string;
  status?: PlanningProjectStatus;
  target_date?: string | null;
}

/**
 * 计划聚合补丁：**只允许计划自身字段**。
 *
 * 名称/描述/目标日期属于项目根（ADR-0011），必须走 `ProjectRootPatch`；
 * `expected_revision` 是计划 revision，与项目根 revision 独立。
 */
export interface PlanningProjectPatch {
  /** 计划执行状态（planning | in_progress | paused | completed） */
  status?: PlanningProjectStatus;
  sort_order?: number;
  /** 计划乐观并发令牌：必填（后端缺失返回 Validation） */
  expected_revision?: number;
}

/**
 * 项目根补丁（`workspace_projects`）：名称/类型/描述/目标/目标日期/生命周期。
 *
 * `target_date` 三态：undefined = 保持；null = 清除；字符串 = 设置。
 * `expected_project_revision` 是项目根 revision（不是计划 revision），必填。
 */
export interface ProjectRootPatch {
  name?: string;
  kind?: string;
  description?: string;
  goal?: string;
  /** 项目生命周期（active | archived） */
  lifecycle_status?: string;
  target_date?: string | null;
  expected_project_revision?: number;
}

/**
 * 项目根 + 计划在同一事务内更新的结果。
 * `project.revision` 是根 revision，`plan.revision` 是计划 revision。
 */
export interface ProjectAndPlanOutcome {
  project: ProjectHubProjectSummary;
  plan: PlanningPlan;
}

export interface PlanningStep {
  id: string;
  feature_id: string;
  title: string;
  done: boolean;
  sort_order: number;
  created_at: string;
  updated_at: string;
  completed_at: string | null;
}

export interface PlanningFeature {
  id: string;
  project_id: string;
  title: string;
  description: string;
  /** 空串 = 尚未填写；与 steps 分离，不用步骤冒充 */
  acceptance_criteria: string;
  status: PlanningFeatureStatus;
  priority: PlanningPriority;
  milestone_id: string | null;
  milestone_name: string | null;
  target_date: string | null;
  sort_order: number;
  created_at: string;
  updated_at: string;
  completed_at: string | null;
  /** 乐观并发版本（v37）：MCP 写工具强制校验 */
  revision?: number;
  steps: PlanningStep[];
  /** 0 = 未拆分步骤（不产出百分比，UI 如实显示） */
  step_total: number;
  step_done: number;
}

/** 用户规划功能与 Agent 会话的真实关联；Agent 当前状态仅在 session 可匹配时提供。 */
export interface PlanningAgentFeatureLink {
  id: string;
  feature_id: string;
  feature_title: string;
  /** 计划 ID（planning_projects.id）：feature 的规划归属（ADR-0010）。 */
  project_id: string;
  /** 所属项目根（workspace_projects.id）；导航/授权用它。孤儿旧计划为 null。 */
  workspace_project_id?: string | null;
  project_name: string;
  agent_source: string;
  agent_name: string | null;
  session_id: string;
  status: "linked" | "unlinked";
  agent_status: string | null;
  agent_session_id: string | null;
  last_seen_at: string | null;
  last_execution_at: string | null;
}

export interface PlanningFeatureInput {
  title: string;
  description?: string;
  acceptance_criteria?: string;
  status?: PlanningFeatureStatus;
  priority?: PlanningPriority;
  milestone_id?: string | null;
  target_date?: string | null;
}

export interface PlanningFeaturePatch {
  title?: string;
  description?: string;
  acceptance_criteria?: string;
  status?: PlanningFeatureStatus;
  priority?: PlanningPriority;
  milestone_id?: string | null;
  target_date?: string | null;
  sort_order?: number;
  /** 乐观并发（v37）：传入时后端校验，不匹配返回冲突 */
  expected_revision?: number;
}

export interface PlanningMilestone {
  revision?: number;
  id: string;
  project_id: string;
  name: string;
  description: string;
  target_date: string | null;
  /**
   * `phase` = 项目计划阶段（执行安排）；`milestone` = 阶段下的里程碑。
   * 与研发生命周期阶段（concept…release）是两套对象，不得混用。
   */
  kind?: "phase" | "milestone" | string;
  /** 里程碑所属计划阶段；null = 尚未归属阶段。 */
  phase_id?: string | null;
  /** 阶段开始日期（仅 phase 有意义）。 */
  start_date?: string | null;
  sort_order: number;
  created_at: string;
  updated_at: string;
  feature_total: number;
  feature_completed: number;
}

export interface PlanningMilestoneInput {
  name: string;
  description?: string;
  target_date?: string | null;
  /** 省略 = milestone（保持旧调用语义）。 */
  kind?: "phase" | "milestone";
  phase_id?: string | null;
  start_date?: string | null;
}

export interface PlanningMilestonePatch {
  /** 计划阶段/里程碑行版本，不是项目根或活跃计划版本。 */
  expected_revision?: number;
  name?: string;
  description?: string;
  target_date?: string | null;
  sort_order?: number;
  /** 三态：省略 = 保持；null = 解除归属；值 = 归属到该阶段。 */
  phase_id?: string | null;
  /** 三态：省略 = 保持；null = 清空；值 = 设置（仅阶段）。 */
  start_date?: string | null;
}

export interface PlanningActivity {
  id: string;
  project_id: string;
  feature_id: string | null;
  feature_title: string | null;
  kind: PlanningActivityKind;
  old_status: string | null;
  new_status: string | null;
  message: string;
  created_at: string;
}

export interface PlanningActivityPage {
  items: PlanningActivity[];
  has_more: boolean;
}

export interface PlanningStepPatch {
  title?: string;
  done?: boolean;
  /** 乐观并发（v37）：校验所属功能的 revision */
  expected_revision?: number;
}

export type McpAgentScope = "disabled" | "readonly" | "project_rw";

export type McpConfigClient = "claude-code" | "codex" | "cursor" | "trae" | "generic";

export interface McpAgentInfo {
  /** mcp_agents 行 id（UUID），set_scope/grant/revoke 用它 */
  id: string;
  agent_id: string;
  display_name: string;
  scope: McpAgentScope;
  created_at: string;
  updated_at: string;
  revoked_at: string | null;
  last_seen_at: string | null;
  granted_project_ids: string[];
}

export interface McpLastCall {
  action: string;
  agentId: string;
  createdAt: string;
  success: boolean;
  authorized: boolean;
}

export interface McpStatus {
  /** 设置开关（mcp_server_enabled） */
  enabled: boolean;
  /** bridge 是否在监听（实际运行状态，不等于开关） */
  running: boolean;
  port: number | null;
  agent_count: number;
  /** 未撤销的 Agent 数 */
  active_agent_count: number;
  started_at: string | null;
  /** 最近一次工具调用；无调用为 null */
  last_call: McpLastCall | null;
}

export type McpCapability =
  | "tasks.read"
  | "tasks.write"
  | "notes.read"
  | "notes.write"
  | "workflows.read"
  | "workspace.read"
  | "knowledge.read"
  | "skills.read"
  // v76 项目协作 + v90/v92 项目创建与项目写（与 Rust mcp::permissions::CAPABILITIES 对齐）。
  | "projects.read"
  | "plans.read"
  | "decisions.read"
  | "decisions.write"
  | "context.read"
  | "handoffs.read"
  | "handoffs.write"
  | "projects.create"
  | "projects.write";

export interface McpCapabilityGrant {
  capability: McpCapability;
  /** 空串表示全局能力 */
  resourceId: string;
  createdAt: string;
}

export interface McpWorkspaceRoot {
  id: string;
  rootPath: string;
  createdAt: string;
}

export type McpDiagnosticStatus = "ok" | "failed" | "not_run" | "unverified";

export interface McpDiagnosticStep {
  id: string;
  label: string;
  status: McpDiagnosticStatus;
  detail: string;
  hint?: string;
}

export interface McpDiagnosticsReport {
  generatedAt: string;
  overall: "ok" | "degraded" | "failed" | "not_run";
  steps: McpDiagnosticStep[];
  toolCount: number;
  originalToolCount: number;
}

/** mcp_agent_create 返回：token 明文仅此一次。 */
export interface McpAgentCreated extends McpAgentInfo {
  token: string;
}

export interface McpAuditSummary {
  agentId: string;
  displayName: string | null;
  action: string;
  entityType: string;
  entityId: string;
  createdAt: string;
  success: boolean;
  authorized: boolean;
  errorCategory: "authorization_denied" | "operation_failed" | null;
}

export interface McpAuditPage {
  items: McpAuditSummary[];
  total: number;
  offset: number;
  limit: number;
}
