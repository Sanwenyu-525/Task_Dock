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
  /** 行级乐观并发版本（v126）：与项目根 / 计划 revision 独立。 */
  revision: number;
  /** 优先级（v164）：P0 / P1 / P2，与规划功能同一口径。 */
  priority: string;
  /** 目标日期（v164）；null = 尚未设定，不用假日期占位。 */
  targetDate: string | null;
  /** 当前值（v164）；null = 尚未记录。 */
  currentValue: number | null;
  /**
   * 关联的研发生命周期阶段 key（v164）：空串 = 不关联。
   * 生命周期状态唯一事实来源仍是游戏生命周期活动，不在此复制。
   */
  lifecycleStageKey: string;
  createdAt: string;
  updatedAt: string;
  /** 关联玩家需求 / 制作事项（弱引用；来源删除后 title 为 null）。 */
  links: ProjectGoalLink[];
}

export interface ProjectGoalLink {
  /** requirement（玩家需求）| item（制作事项） */
  targetKind: "requirement" | "item" | string;
  targetId: string;
  /** 解析到的来源标题；null = 来源已删除或已脱离当前项目。 */
  title: string | null;
  createdAt: string;
}

export interface ProjectHubPhase {
  id: string;
  revision: number;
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
  revision: number;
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
  /** 需求行级乐观并发版本（v126）：与能力定义、项目根、计划版本都无关。 */
  revision: number;
  /**
   * 仅在「创建能力需求」的返回里有意义：本次是否复用了既有的共享能力定义。
   * 快照读取的行不带该字段（缺省视为 false）。
   */
  capabilityReused?: boolean;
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
  /** 最近一次提交验收的时间（v126）；重新提交会覆盖它，历史在验收记录里。 */
  submittedAt: string | null;
  /** 验收意见（通过 / 驳回均可填）。 */
  reviewNote: string;
  /** 驳回原因；驳回时必填，重新提交后保留为上次驳回记录。 */
  rejectReason: string;
  rejectedAt: string | null;
  /** 行级乐观并发版本（v126）。 */
  revision: number;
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
  /** 当前计划关联的结构化目标 ID（v165）；旧快照可能缺省。 */
  activePlanGoalIds?: string[];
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

// ── 项目管理业务闭环（v126）─────────────────────────────────────────

/** 目标类型：与表 CHECK 约束一致。 */
export type ProjectGoalKind = "goal" | "subgoal";
/** 目标状态：与表 CHECK 约束一致。 */
export type ProjectGoalStatus = "active" | "achieved" | "dropped";
/** 能力需求状态：与表 CHECK 约束一致。 */
export type CapabilityRequirementStatus = "open" | "resolved" | "waived";
/** 交付物类型：与表 CHECK 约束一致，不得扩展。 */
export type DeliverableKind = "file" | "document" | "build" | "asset" | "link" | "other";
/** 交付物状态：与表 CHECK 约束一致。 */
export type DeliverableStatus = "planned" | "produced" | "accepted" | "rejected";

export const PROJECT_GOAL_KINDS: readonly ProjectGoalKind[] = ["goal", "subgoal"];
export const PROJECT_GOAL_STATUSES: readonly ProjectGoalStatus[] = [
  "active",
  "achieved",
  "dropped",
];
/** 目标优先级（v164），与规划功能同一口径。 */
export const PROJECT_GOAL_PRIORITIES = ["P0", "P1", "P2"] as const;
/** 结构化的研发生命周期阶段（与后端 `game_lifecycle_activity.stage` 枚举一致）。 */
export const GAME_LIFECYCLE_STAGES = [
  "concept",
  "pre_production",
  "prototype",
  "vertical_slice",
  "alpha",
  "beta",
  "rc",
  "release",
] as const;
export const GAME_LIFECYCLE_STAGE_LABELS: Record<string, string> = {
  concept: "创意立项",
  pre_production: "预制作",
  prototype: "原型验证",
  vertical_slice: "垂直切片",
  alpha: "Alpha",
  beta: "Beta",
  rc: "RC",
  release: "正式发行",
};
export const CAPABILITY_REQUIREMENT_STATUSES: readonly CapabilityRequirementStatus[] = [
  "open",
  "resolved",
  "waived",
];
export const DELIVERABLE_KINDS: readonly DeliverableKind[] = [
  "file",
  "document",
  "build",
  "asset",
  "link",
  "other",
];
export const DELIVERABLE_STATUSES: readonly DeliverableStatus[] = [
  "planned",
  "produced",
  "accepted",
  "rejected",
];
export const CAPABILITY_CATEGORIES = ["human", "tool", "ai", "agent", "external"] as const;
export const CAPABILITY_NECESSITIES = ["required", "recommended", "optional"] as const;
export const CAPABILITY_LEVELS = [
  "expert",
  "proficient",
  "basic",
  "learning",
  "none",
  "unknown",
] as const;

export interface ProjectGoalInput {
  title: string;
  note?: string;
  kind?: ProjectGoalKind;
  metric?: string;
  targetValue?: number | null;
  unit?: string;
  status?: ProjectGoalStatus;
  /** 父目标 ID；null / 省略 = 顶层目标。 */
  parentId?: string | null;
  sortOrder?: number | null;
  /** 优先级（v164）；省略 = P1。 */
  priority?: string;
  targetDate?: string | null;
  currentValue?: number | null;
  /** 研发生命周期阶段 key；省略 / 空串 = 不关联。 */
  lifecycleStageKey?: string;
  /** 关联玩家需求（弱引用，创建时整体写入）。 */
  requirementIds?: string[];
  /** 关联制作事项（弱引用，创建时整体写入）。 */
  itemIds?: string[];
}

/**
 * 目标补丁。字段省略 = 保持原值；`targetValue` / `parentId` / `targetDate` /
 * `currentValue` 显式传 `null` = 清空。`expectedRevision` 是行级版本令牌，不算字段。
 * `requirementIds` / `itemIds` 省略 = 保持；数组 = 整体替换（空数组 = 全部解除）。
 */
export interface ProjectGoalPatch {
  expectedRevision: number;
  title?: string;
  note?: string;
  kind?: ProjectGoalKind;
  metric?: string;
  targetValue?: number | null;
  unit?: string;
  status?: ProjectGoalStatus;
  parentId?: string | null;
  sortOrder?: number;
  priority?: string;
  targetDate?: string | null;
  currentValue?: number | null;
  /** 空串 = 取消阶段关联。 */
  lifecycleStageKey?: string;
  requirementIds?: string[];
  itemIds?: string[];
}

/** 删除目标的结果：如实返回级联删除的子目标数量。 */
export interface ProjectGoalDeleteOutcome {
  removed: number;
  cascadedChildren: number;
}

export interface CapabilityRequirementInput {
  name: string;
  category?: string;
  description?: string;
  necessity?: string;
  targetLevel?: string;
  /** null = 尚未评估（与 `unknown` 语义不同）。 */
  assessmentLevel?: string | null;
  status?: CapabilityRequirementStatus;
  impact?: string;
  alternative?: string;
  /** 所属阶段；null = 全项目需求。 */
  phaseId?: string | null;
  sortOrder?: number | null;
}

/**
 * 能力需求补丁。**不含 `capabilityId`**：换能力 = 删除旧需求 + 新建需求，
 * 避免资源关联跟着错位。
 */
export interface CapabilityRequirementPatch {
  expectedRevision: number;
  necessity?: string;
  targetLevel?: string;
  assessmentLevel?: string | null;
  status?: CapabilityRequirementStatus;
  impact?: string;
  alternative?: string;
  phaseId?: string | null;
  sortOrder?: number;
}

/** 删除能力需求的结果：能力定义与共享资源必须保留。 */
export interface CapabilityRequirementDeleteOutcome {
  removed: number;
  /** 被清理的**本项目私有**关联数；共享关联不在其中。 */
  removedProjectLinks: number;
  /** 能力定义是否仍存在（恒为 true：能力库是共享资产）。 */
  capabilityDefinitionKept: boolean;
}

export interface DeliverableInput {
  title: string;
  kind?: DeliverableKind;
  phaseId?: string | null;
  /** 本地文件路径：只建引用，删除交付物登记绝不删除原始文件。 */
  targetPath?: string;
  externalUrl?: string;
  evidence?: string;
  sortOrder?: number | null;
}

export interface DeliverablePatch {
  expectedRevision: number;
  title?: string;
  kind?: DeliverableKind;
  phaseId?: string | null;
  targetPath?: string;
  externalUrl?: string;
  evidence?: string;
  sortOrder?: number;
}

/** 交付物状态流转动作。 */
export type DeliverableAction = "submit" | "accept" | "reject";

export interface DeliverableTransitionInput {
  /** 验收意见（通过 / 驳回均可填）。 */
  reviewNote?: string;
  /** 驳回原因；`reject` 时必填。 */
  rejectReason?: string;
  /** 提交时可一并更新证据。 */
  evidence?: string;
}

/** 单条验收历史（来自 `project_events`，只增不改）。 */
export interface ProjectDeliverableHistoryItem {
  id: string;
  kind: string;
  actor: string;
  summary: string;
  createdAt: string;
  /** `payload_json` 的结构化字段；解析失败时为 null，不伪造。 */
  payload: Record<string, unknown> | null;
}

/**
 * 已删除的交付物登记（只读历史入口）。
 *
 * 来自 `deliverable_deleted` 事件，不依赖 `project_deliverables` 行仍存在；
 * 不提供恢复，也不代表原始文件已删除。
 */
export interface DeletedDeliverableSummary {
  deliverableId: string;
  title: string;
  status: string;
  targetPath: string;
  deletedAt: string;
}

/** 交付物状态流转的合法转换表（前端只用于决定按钮，后端是唯一校验者）。 */
export function deliverableTransitions(status: string): DeliverableAction[] {
  if (status === "planned") return ["submit"];
  if (status === "produced") return ["accept", "reject"];
  if (status === "rejected") return ["submit"];
  return [];
}
