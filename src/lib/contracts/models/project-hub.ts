//! 从 `models.ts` 拆出的项目中枢契约。
//!
//! 本文件只含类型，不放运行时代码；由 `models.ts` barrel 汇总，外部继续从 `contracts/models` 导入。

export interface ProjectHubProjectSummary {
  id: string;
  name: string;
  kind: string;
  status: string;
  description: string;
  goal: string;
  targetDate: string | null;
  activePlanId: string | null;
  createdAt: string;
  updatedAt: string;
  /** 项目根乐观并发版本（v93）：与计划 revision 独立 */
  revision: number;
  phaseCount: number;
  taskCount: number;
  completedTaskCount: number;
  capabilityCount: number;
  capabilityGapCount: number;
  deliverableCount: number;
}

export interface ProjectHubGoal {
  id: string;
  parentId: string | null;
  title: string;
  note: string;
  kind: string;
  metric: string;
  targetValue: number | null;
  unit: string;
  status: string;
  source: string;
  sortOrder: number;
}

export interface ProjectHubPhase {
  id: string;
  name: string;
  description: string;
  targetDate: string | null;
  startDate: string | null;
  sortOrder: number;
  taskCount: number;
  completedTaskCount: number;
  /** 阶段内功能数（功能通过 planning_features.milestone_id 关联阶段）。 */
  featureCount: number;
  completedFeatureCount: number;
}

export interface ProjectHubMilestone {
  id: string;
  name: string;
  description: string;
  targetDate: string | null;
  phaseId: string | null;
  sortOrder: number;
  featureCount: number;
  completedFeatureCount: number;
}

export interface ProjectHubCapability {
  id: string;
  capabilityId: string;
  name: string;
  category: string;
  description: string;
  mastery: string;
  necessity: string;
  targetLevel: string;
  assessmentLevel: string | null;
  status: string;
  impact: string;
  alternative: string;
  phaseId: string | null;
  resourceCount: number;
  availableResourceCount: number;
  /** 已做过可用性校验的关联数；0 且 resourceCount>0 表示「关联了但从未校验」。 */
  verifiedResourceCount: number;
}

export interface ProjectHubTask {
  id: string;
  title: string;
  status: string;
  priority: number;
  dueAt: string | null;
  completedAt: string | null;
  phaseId: string | null;
  milestoneId: string | null;
}

export interface ProjectHubDeliverable {
  id: string;
  title: string;
  kind: string;
  status: string;
  phaseId: string | null;
  targetPath: string;
  externalUrl: string;
  evidence: string;
  producedAt: string | null;
  acceptedAt: string | null;
}

export interface ProjectHubEvent {
  id: string;
  kind: string;
  actor: string;
  summary: string;
  createdAt: string;
}

export interface ProjectHubFeature {
  id: string;
  title: string;
  description: string;
  status: string;
  priority: string;
  /** 所属阶段（planning_features.milestone_id 指向阶段行）。 */
  milestoneId: string | null;
  acceptanceCriteria: string;
  targetDate: string | null;
  sortOrder: number;
}

export interface ProjectHubSnapshot {
  project: ProjectHubProjectSummary;
  planId: string | null;
  goals: ProjectHubGoal[];
  phases: ProjectHubPhase[];
  milestones: ProjectHubMilestone[];
  features: ProjectHubFeature[];
  capabilities: ProjectHubCapability[];
  tasks: ProjectHubTask[];
  deliverables: ProjectHubDeliverable[];
  events: ProjectHubEvent[];
  risks: string[];
}

export interface ProjectHubCreateGoalInput {
  title: string;
  note?: string;
}

export interface ProjectHubCreateMilestoneInput {
  name: string;
  description?: string;
  targetDate?: string | null;
}

export interface ProjectHubCreatePhaseInput {
  name: string;
  description?: string;
  targetDate?: string | null;
  startDate?: string | null;
  milestones?: ProjectHubCreateMilestoneInput[];
}

export interface ProjectHubCreateTaskInput {
  title: string;
  description?: string;
  phaseIndex?: number | null;
  dueAt?: string | null;
  priority?: number | null;
}

/** 功能草案：随项目同事务落库到 planning_features。 */
export interface ProjectHubCreateFeatureInput {
  title: string;
  /** 验收标准；空串表示尚未填写。 */
  acceptance?: string;
  /** P0 / P1 / P2。 */
  priority?: string;
  /** 所属阶段在 phases 数组中的下标；null = 暂未分阶段。 */
  phaseIndex?: number | null;
}

export interface ProjectHubCreateCapabilityInput {
  name: string;
  category?: string;
  necessity?: string;
  targetLevel?: string;
  impact?: string;
  alternative?: string;
  /** 所属阶段在 phases 数组中的下标；null = 全项目能力需求（禁止用 -1 之类的哨兵值）。 */
  phaseIndex?: number | null;
}

export interface ProjectHubCreateInput {
  name: string;
  kind: string;
  description?: string;
  goal?: string;
  targetDate?: string | null;
  rootPath?: string | null;
  templateId?: string | null;
  clientRequestId?: string | null;
  goals?: ProjectHubCreateGoalInput[];
  phases?: ProjectHubCreatePhaseInput[];
  features?: ProjectHubCreateFeatureInput[];
  tasks?: ProjectHubCreateTaskInput[];
  capabilities?: ProjectHubCreateCapabilityInput[];
}

/**
 * 统一项目创建（Workbench 快速创建 / ProjectHub 高级创建 / CLI / MCP / REST 共用）。
 *
 * `directoryMode` 三态互斥：`metadata_only` 只建元数据；`attach_existing` 关联已有目录
 * （允许离线，不允许是文件）；`create_new` 由后端创建目录，父目录必须存在、目标必须不存在。
 */
export type ProjectDirectoryMode = "metadata_only" | "attach_existing" | "create_new";

export type ProjectAgentAccessPolicy =
  | "none"
  | "creator_project"
  | "creator_project_and_plan";

export interface ProjectCreateInput extends ProjectHubCreateInput {
  directoryMode?: ProjectDirectoryMode;
  devProjectId?: string | null;
  note?: string | null;
  planName?: string | null;
  agentAccessPolicy?: ProjectAgentAccessPolicy;
}

/** 计划摘要：`id` 是计划 ID，`projectId` 才是项目根。 */
export interface ProjectPlanSummary {
  id: string;
  projectId: string;
  name: string;
  description: string;
  status: string;
  targetDate: string | null;
  isActive: boolean;
  archived: boolean;
  revision: number;
  createdAt: string;
  updatedAt: string;
}

export interface ProjectWorkspaceView {
  projectId: string;
  rootPath: string;
  rootExists: boolean;
  devProjectId: string | null;
  provisioningStatus: string;
}

export interface ProjectCreateResult {
  /** false = 幂等重放，返回既有结果。 */
  created: boolean;
  project: ProjectHubProjectSummary;
  activePlan: ProjectPlanSummary;
  workspace: ProjectWorkspaceView;
  /** metadata_only | attached | attached_offline | created */
  provisioningStatus: string;
}

/** 可绑定资源候选：能力是「能不能做」，资源是「有没有可调用的东西」。 */
export interface ProjectHubResourceCandidate {
  kind: string;
  id: string;
  label: string;
  /** global / project */
  scope: string;
  availability: string;
  detail: string;
}

export interface ProjectHubResourceLink {
  id: string;
  /** 关联归属项目（scope=global 时是创建者项目）。 */
  projectId: string;
  /** project / global：私有绑定或显式共享。 */
  scope: string;
  capabilityId: string;
  capabilityName: string;
  resourceKind: string;
  resourceId: string;
  label: string;
  availability: string;
  /** 探测依据（数据库/本地文件/记录状态），不当成「在线可用」的结论。 */
  detail: string;
  lastCheckedAt: string | null;
  createdAt: string;
}

export interface ProjectHubResourceLinkInput {
  capabilityId: string;
  resourceKind: string;
  resourceId: string;
}
