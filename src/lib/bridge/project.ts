//! project 域的 IPC 封装：项目中心、项目工作空间、资源与计划容器。
//!
//! 2026-12-13（P0-5）自 `src/lib/bridge.ts` 按域拆出：只搬位置，不导出名与命令，
//! 调用方仍从 `lib/bridge` 导入同一批符号。文件内统一经 `../errors` 的 invokeCommand，
//! 不直连 `@tauri-apps/api/core`。

import { invokeCommand as invoke } from "../errors";
import { listen } from "@tauri-apps/api/event";
import type { FolderRole, ProjectFolderBinding } from "../filesWorkspace/contracts";
import type { ResourceCleanupCategory, ResourceProcessDiagnostics, ResourceSnapshot, ResourceCleanupPreview, ResourceCleanupExecutionReport, ResourceStorageBreakdown, ResourceMemoryCatalog, ResourceMemoryReleaseReport, ResourceDiskScanReport, ResourceJunkCategory, ResourceJunkPreview, ResourceJunkExecutionReport, OpenDevWorkbenchStatus, OpenDevWorkbenchAck, ProjectHubProjectSummary, ProjectCreateInput, ProjectCreateResult, ProjectHubSnapshot, ProjectHubCreateInput, ProjectHubResourceCandidate, ProjectHubResourceLink, ProjectHubResourceLinkInput, ProjectHubGoal, ProjectHubCapability, ProjectHubDeliverable, ProjectGoalInput, ProjectGoalPatch, ProjectGoalDeleteOutcome, CapabilityRequirementInput, CapabilityRequirementPatch, CapabilityRequirementDeleteOutcome, DeliverableInput, DeliverablePatch, DeliverableAction, DeliverableTransitionInput, ProjectDeliverableHistoryItem, DeletedDeliverableSummary } from "../contracts/models";
/**
 * 项目列表变更广播（跨窗口同步）：统一创建服务新增项目后发出，只携带
 * 来源窗口标签及可选的新项目 ID。事件只用于失效，不代替权威列表。
 */
export const onWorkspaceProjectsChanged = (
  cb: (payload: { origin?: string; createdProjectId?: string }) => void,
) =>
  listen<{ origin?: string; createdProjectId?: string }>("workspace-projects-changed", (e) => {
    const origin = typeof e.payload?.origin === "string" ? e.payload.origin : undefined;
    const id = e.payload?.createdProjectId;
    cb({ origin, ...(typeof id === "string" && id ? { createdProjectId: id } : {}) });
  });

export const resourceSnapshot = () => invoke<ResourceSnapshot>("resource_snapshot");

/** 只读进程诊断：仅在用户显式请求时调用；后端不结束进程、不读取命令行。 */
export const resourceProcessDiagnostics = () =>
  invoke<ResourceProcessDiagnostics>("resource_process_diagnostics");

export const resourceDiskUsage = () =>
  invoke<ResourceStorageBreakdown>("resource_disk_usage");

export const resourceDiskAnalyze = (path: string, scanId?: string) =>
  invoke<ResourceDiskScanReport>("resource_disk_analyze", { path, ...(scanId ? { scanId } : {}) });

export const resourceDiskCancel = (scanId: string) =>
  invoke<void>("resource_disk_cancel", { scanId });

export const resourceMemoryCatalog = () =>
  invoke<ResourceMemoryCatalog>("resource_memory_catalog");

/** 释放应用自身可回收缓存；返回每项实际释放量（不做系统级内存优化）。 */
export const resourceMemoryRelease = () =>
  invoke<ResourceMemoryReleaseReport>("resource_memory_release");

export const resourceCleanupPreview = (categories: ResourceCleanupCategory[]) =>
  invoke<ResourceCleanupPreview>("resource_cleanup_preview", { categories });

export const resourceCleanupExecute = (args: {
  previewId: string;
  categories: ResourceCleanupCategory[];
}) => invoke<ResourceCleanupExecutionReport>("resource_cleanup_execute", args);

/** 只读扫描用户级垃圾；不删除、不写入。 */
export const resourceJunkPreview = (categories: ResourceJunkCategory[]) =>
  invoke<ResourceJunkPreview>("resource_junk_preview", { categories });

/** 执行已预览的用户级垃圾清理；previewId 一次性消费。 */
export const resourceJunkExecute = (args: {
  previewId: string;
  categories: ResourceJunkCategory[];
}) => invoke<ResourceJunkExecutionReport>("resource_junk_execute", args);

export const hubHealth = () =>
  invoke<{ sources: number; sessions: number; runs: number; worst_state: string }>("hub_health");

/**
 * 统一项目创建（Workbench 快速创建）。
 *
 * 与项目中枢/CLI/MCP/REST 共用后端 Project Creation Service：同一校验、同一事务、
 * 同一幂等摘要。目录模式必须显式传递，不能靠「路径不存在」推断。
 */
/** 把前端平铺的初始计划字段收口成 `project_create` 命令的 `initialPlan` 包。 */
export function toProjectCreateCommandInput(input: ProjectCreateInput) {
  const {
    goals = [],
    phases = [],
    features = [],
    tasks = [],
    capabilities = [],
    ...rest
  } = input;
  return {
    ...rest,
    initialPlan: { goals, phases, features, tasks, capabilities },
  };
}

export const projectCreate = (input: ProjectCreateInput) =>
  invoke<ProjectCreateResult>("project_create", {
    input: toProjectCreateCommandInput(input),
  });

/**
 * 旧 IPC 兼容入口：只把请求适配为统一工作台导航并返回 requestId。
 * `opened=true` 不代表导航已生效；需要最终结果时用返回的 requestId 等待
 * `workbench-nav-ack`（或优先使用 `workbenchNav.openWorkbench`）。
 */
export const openProjectWorkspaceWindow = (input?: {
  projectId?: string | null;
  requestId?: number;
}) =>
  invoke<{ opened: boolean; projectId: string | null; requestId: number | null }>(
    "open_project_workspace_window",
    {
      projectId: input?.projectId ?? null,
      requestId: input?.requestId ?? null,
    },
  );

/**
 * 「在开发工作台打开」：返回 `requestId`，**事件送达 ≠ 成功**。
 * 主窗口在解除胶囊停靠、切到开发工作台页后必须回执（见 ack），
 * 工作空间窗口据回执展示真实结果。
 *
 * `requestId` 由调用方**在发命令之前**生成并登记：主窗口的回执可能先到，
 * 若等命令返回才知道编号，早到的回执只能被丢弃。
 */
export const projectWorkspaceOpenDevWorkbench = (projectId: string, requestId: number) =>
  invoke<{ requestId: number; devProjectId: string }>(
    "project_workspace_open_dev_workbench",
    { projectId, requestId },
  );

/** 主窗口回执本次跨窗口导航事务的真实结果。 */
export const projectWorkspaceOpenDevWorkbenchAck = (input: {
  requestId: number;
  ok: boolean;
  pending: boolean;
  status?: OpenDevWorkbenchStatus;
  error?: string | null;
}) =>
  invoke<void>("project_workspace_open_dev_workbench_ack", {
    requestId: input.requestId,
    ok: input.ok,
    pending: input.pending,
    status: input.status ?? null,
    error: input.error ?? null,
  });

export const onProjectWorkspaceWindowClosed = (cb: (payload: unknown) => void) =>
  listen<unknown>("project-workspace-window-closed", (e) => cb(e.payload));

export const onProjectWorkspaceOpenDevWorkbench = (
  cb: (payload: { requestId: number; devProjectId: string }) => void,
) =>
  listen<{ requestId: number; devProjectId: string }>(
    "project-workspace-open-dev-workbench",
    (e) => cb(e.payload),
  );

/** 工作空间窗口侧：接收主窗口回执（迟到/重复按 requestId 去重由调用方处理）。 */
export const onProjectWorkspaceOpenDevWorkbenchResult = (
  cb: (payload: OpenDevWorkbenchAck) => void,
) =>
  listen<OpenDevWorkbenchAck>("project-workspace-open-dev-workbench-result", (e) =>
    cb(e.payload),
  );

export const projectFoldersList = (projectId: string) =>
  invoke<ProjectFolderBinding[]>("project_folders_list", { projectId });

export const projectFolderBind = (
  projectId: string,
  path: string,
  role?: FolderRole,
  folderId?: string,
) =>
  invoke<ProjectFolderBinding>("project_folder_bind", {
    projectId,
    path,
    role,
    folderId,
  });

export const projectFolderUnbind = (projectId: string, path: string) =>
  invoke<void>("project_folder_unbind", { projectId, path });

export const projectHubListProjects = () =>
  invoke<ProjectHubProjectSummary[]>("project_hub_list_projects", {});

export const projectHubGetProject = (projectId: string) =>
  invoke<ProjectHubSnapshot>("project_hub_get_project", { projectId });

export interface ProjectPlanContainer {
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

export interface PlanDeleteImpactCount {
  key: string;
  count: number;
  requiresChecked: boolean;
}

export interface PlanDeletePreview {
  projectId: string;
  planId: string;
  planRevision: number;
  rootRevision: number;
  title: string;
  archived: boolean;
  isActive: boolean;
  successorId: string | null;
  blocked: string | null;
  impact: PlanDeleteImpactCount[];
  requiresChecked: boolean;
  previewHash: string;
}

export interface PlanDeleteConfirmation {
  projectId: string;
  planId: string;
  expectedPlanRevision: number;
  expectedRootRevision: number;
  previewHash: string;
  confirm: true;
}

export interface PlanDeleteResult {
  projectId: string;
  planId: string;
  deleted: boolean;
  impact: PlanDeleteImpactCount[];
  successorId: string | null;
}

export const planningPreviewPlanDelete = (projectId: string, planId: string) =>
  invoke<PlanDeletePreview>("planning_preview_plan_delete", { projectId, planId });

export const planningDeletePlanChecked = (confirmation: PlanDeleteConfirmation) =>
  invoke<PlanDeleteResult>("planning_delete_plan_checked", { confirmation });

export const projectHubPlanList = (projectId: string) =>
  invoke<ProjectPlanContainer[]>("project_hub_plan_list", { projectId });

export const projectHubPlanCreate = (projectId: string, expectedProjectRevision: number, clientRequestId: string) =>
  invoke<ProjectPlanContainer>("project_hub_plan_create", { projectId, expectedProjectRevision, clientRequestId });

export type ProjectPlanCreateReceipt =
  | { status: "created"; plan: ProjectPlanContainer }
  | { status: "not_created" }
  | { status: "created_but_deleted" };

export const projectHubPlanFindCreated = (projectId: string, clientRequestId: string) =>
  invoke<ProjectPlanCreateReceipt>("project_hub_plan_find_created", { projectId, clientRequestId });

export const projectHubPlanRestore = (projectId: string, planId: string, expectedProjectRevision: number, activate: boolean) =>
  invoke<ProjectPlanContainer>("project_hub_plan_restore", { projectId, planId, expectedProjectRevision, activate });

export const projectHubPlanActivate = (projectId: string, planId: string, expectedProjectRevision: number) =>
  invoke<ProjectPlanContainer>("project_hub_plan_activate", { projectId, planId, expectedProjectRevision });

/** 整体替换当前计划的关联目标（v165）；返回清洗后的目标 ID。 */
export const projectHubPlanGoalsSet = (projectId: string, planId: string, expectedGoalIds: string[], goalIds: string[]) =>
  invoke<string[]>("project_hub_plan_goals_set", { projectId, planId, expectedGoalIds, goalIds });

export const projectHubCreateProject = (input: ProjectHubCreateInput) =>
  invoke<ProjectHubSnapshot>("project_hub_create_project", { input });

/** 可绑定资源候选（知识库 / Skill / MCP / Agent）；只返回当前项目作用域内的真实资源。 */
export const projectHubResourceCandidates = (projectId: string, kind?: string, query?: string) =>
  invoke<ProjectHubResourceCandidate[]>("project_hub_resource_candidates", { projectId, kind, query });

/** 项目已关联的资源清单。 */
export const projectHubResourceLinks = (projectId: string) =>
  invoke<ProjectHubResourceLink[]>("project_hub_resource_links", { projectId });

/** 绑定资源到能力（幂等）。 */
export const projectHubResourceLink = (projectId: string, input: ProjectHubResourceLinkInput) =>
  invoke<ProjectHubResourceLink>("project_hub_resource_link", { projectId, input });

/** 解除资源关联（只删关联，不删资源本体）。 */
export const projectHubResourceUnlink = (projectId: string, linkId: string) =>
  invoke<void>("project_hub_resource_unlink", { projectId, linkId });

/** 重新校验资源可用性。 */
export const projectHubResourceValidate = (projectId: string, linkId: string) =>
  invoke<ProjectHubResourceLink>("project_hub_resource_validate", { projectId, linkId });

// ── 项目管理业务闭环（v126）：目标 / 能力需求 / 交付物与验收 ─────────

/** 新增结构化目标。 */
export const projectHubGoalCreate = (projectId: string, input: ProjectGoalInput) =>
  invoke<ProjectHubGoal>("project_hub_goal_create", { projectId, input });

/** 修改结构化目标（携带行级 expectedRevision）。 */
export const projectHubGoalUpdate = (projectId: string, goalId: string, patch: ProjectGoalPatch) =>
  invoke<ProjectHubGoal>("project_hub_goal_update", { projectId, goalId, patch });

/** 删除结构化目标：返回实际级联删除的子目标数量。 */
export const projectHubGoalDelete = (
  projectId: string,
  goalId: string,
  expectedRevision: number,
) =>
  invoke<ProjectGoalDeleteOutcome>("project_hub_goal_delete", {
    projectId,
    goalId,
    expectedRevision,
  });

/** 创建项目能力需求：能力定义按 (name, category) 复用，不重复建能力。 */
export const projectHubCapabilityRequirementCreate = (
  projectId: string,
  input: CapabilityRequirementInput,
) =>
  invoke<ProjectHubCapability>("project_hub_capability_requirement_create", { projectId, input });

/** 修改项目能力需求（评估等级 / 必要程度 / 阶段 / 状态等）。 */
export const projectHubCapabilityRequirementUpdate = (
  projectId: string,
  requirementId: string,
  patch: CapabilityRequirementPatch,
) =>
  invoke<ProjectHubCapability>("project_hub_capability_requirement_update", {
    projectId,
    requirementId,
    patch,
  });

/** 删除项目能力需求：只删需求关系与本项目私有关联，不删能力定义与资源本体。 */
export const projectHubCapabilityRequirementDelete = (
  projectId: string,
  requirementId: string,
  expectedRevision: number,
) =>
  invoke<CapabilityRequirementDeleteOutcome>("project_hub_capability_requirement_delete", {
    projectId,
    requirementId,
    expectedRevision,
  });

/** 登记交付物（初始 planned）。 */
export const projectHubDeliverableCreate = (projectId: string, input: DeliverableInput) =>
  invoke<ProjectHubDeliverable>("project_hub_deliverable_create", { projectId, input });

/** 编辑交付物登记（已验收交付物内容只读）。 */
export const projectHubDeliverableUpdate = (
  projectId: string,
  deliverableId: string,
  patch: DeliverablePatch,
) =>
  invoke<ProjectHubDeliverable>("project_hub_deliverable_update", {
    projectId,
    deliverableId,
    patch,
  });

/** 交付物状态流转：非法转换由后端拒绝。 */
export const projectHubDeliverableTransition = (
  projectId: string,
  deliverableId: string,
  action: DeliverableAction,
  expectedRevision: number,
  input: DeliverableTransitionInput = {},
) =>
  invoke<ProjectHubDeliverable>("project_hub_deliverable_transition", {
    projectId,
    deliverableId,
    action,
    expectedRevision,
    input,
  });

/** 删除交付物登记：只删登记行，绝不删除操作系统中的原始文件。 */
export const projectHubDeliverableDelete = (
  projectId: string,
  deliverableId: string,
  expectedRevision: number,
) =>
  invoke<void>("project_hub_deliverable_delete", {
    projectId,
    deliverableId,
    expectedRevision,
  });

/** 单个交付物的验收记录（来自 project_events，只增不改）。 */
export const projectHubDeliverableHistory = (projectId: string, deliverableId: string) =>
  invoke<ProjectDeliverableHistoryItem[]>("project_hub_deliverable_history", {
    projectId,
    deliverableId,
  });

/**
 * 已删除的交付物登记（只读历史入口）。
 *
 * 删除只删 `project_deliverables` 行，验收事件仍保留；该命令从
 * `deliverable_deleted` 事件派生清单，供界面打开已删除登记的验收记录。
 */
export const projectHubDeletedDeliverables = (projectId: string) =>
  invoke<DeletedDeliverableSummary[]>("project_hub_deleted_deliverables", { projectId });
