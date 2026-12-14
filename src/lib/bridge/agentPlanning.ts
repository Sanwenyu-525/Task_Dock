//! agentPlanning 域的 IPC 封装：Agent 规划与 MCP 连接。
//!
//! 2026-12-13（P0-5）自 `src/lib/bridge.ts` 按域拆出：只搬位置，不导出名与命令，
//! 调用方仍从 `lib/bridge` 导入同一批符号。文件内统一经 `../errors` 的 invokeCommand，
//! 不直连 `@tauri-apps/api/core`。

import { invokeCommand as invoke } from "../errors";
import { listen } from "@tauri-apps/api/event";
import type { UnlistenFn } from "@tauri-apps/api/event";
import type { PlanningProject, PlanningProjectInput, PlanningProjectPatch, ProjectRootPatch, ProjectAndPlanOutcome, PlanningPlan, PlanningFeature, PlanningAgentFeatureLink, PlanningFeatureInput, PlanningFeaturePatch, PlanningMilestone, PlanningMilestoneInput, PlanningMilestonePatch, PlanningActivity, PlanningActivityPage, PlanningStepPatch, McpAgentScope, McpConfigClient, McpAgentInfo, McpStatus, McpCapability, McpCapabilityGrant, McpWorkspaceRoot, McpDiagnosticsReport, McpAgentCreated, McpAuditPage, PlanningChangedEvent } from "../contracts/models";
export const planningListProjects = (includeArchived?: boolean) =>
  invoke<PlanningProject[]>("planning_list_projects", { includeArchived });

export const planningCreateProject = (input: PlanningProjectInput) =>
  invoke<PlanningProject>("planning_create_project", { input });

/** 计划聚合写：只改执行状态/排序，必须带计划 revision。 */
export const planningUpdatePlan = (id: string, patch: PlanningProjectPatch) =>
  invoke<PlanningPlan>("planning_update_plan", { id, patch });

/** 项目根聚合写：名称/描述/目标日期/生命周期，必须带项目根 revision。 */
export const planningUpdateProjectRoot = (id: string, patch: ProjectRootPatch) =>
  invoke<ProjectAndPlanOutcome>("planning_update_project_root", { id, patch });

/** 两个聚合同一事务写：任一 revision 冲突整体回滚。 */
export const planningUpdateProjectAndPlan = (
  id: string,
  project: ProjectRootPatch,
  plan: PlanningProjectPatch,
) =>
  invoke<ProjectAndPlanOutcome>("planning_update_project_and_plan", {
    id,
    project,
    plan,
  });

export const planningArchiveProject = (id: string, archived: boolean) =>
  invoke<PlanningProject>("planning_archive_project", { id, archived });

export const planningDeleteProject = (id: string) =>
  invoke<void>("planning_delete_project", { id });

export const planningReorderProjects = (ids: string[]) =>
  invoke<void>("planning_reorder_projects", { ids });

export const planningListFeatures = (projectId: string) =>
  invoke<PlanningFeature[]>("planning_list_features", { projectId });

export const planningListFeatureAgentLinks = (featureId: string) =>
  invoke<PlanningAgentFeatureLink[]>("planning_list_feature_agent_links", { featureId });

export const planningListAgentFeatureLinks = (agentSource: string, sessionId: string) =>
  invoke<PlanningAgentFeatureLink[]>("planning_list_agent_feature_links", { agentSource, sessionId });

export const planningUnlinkAgentSession = (
  featureId: string,
  agentSource: string,
  sessionId: string,
) => invoke<void>("planning_unlink_agent_session", { featureId, agentSource, sessionId });

export const planningCreateFeature = (projectId: string, input: PlanningFeatureInput) =>
  invoke<PlanningFeature>("planning_create_feature", { projectId, input });

export const planningUpdateFeature = (id: string, patch: PlanningFeaturePatch) =>
  invoke<PlanningFeature>("planning_update_feature", { id, patch });

export const planningDeleteFeature = (id: string) =>
  invoke<void>("planning_delete_feature", { id });

export const planningReorderFeatures = (projectId: string, ids: string[]) =>
  invoke<void>("planning_reorder_features", { projectId, ids });

export const planningAddStep = (featureId: string, title: string) =>
  invoke<PlanningFeature>("planning_add_step", { featureId, title });

export const planningUpdateStep = (id: string, patch: PlanningStepPatch) =>
  invoke<PlanningFeature>("planning_update_step", { id, patch });

export const planningDeleteStep = (id: string) =>
  invoke<PlanningFeature>("planning_delete_step", { id });

export const planningReorderSteps = (featureId: string, ids: string[]) =>
  invoke<PlanningFeature>("planning_reorder_steps", { featureId, ids });

export const planningListMilestones = (projectId: string) =>
  invoke<PlanningMilestone[]>("planning_list_milestones", { projectId });

export const planningCreateMilestone = (projectId: string, input: PlanningMilestoneInput) =>
  invoke<PlanningMilestone>("planning_create_milestone", { projectId, input });

export const planningUpdateMilestone = (id: string, patch: PlanningMilestonePatch, expectedRevision?: number) =>
  invoke<PlanningMilestone>("planning_update_milestone", {
    id,
    patch: expectedRevision === undefined ? patch : { ...patch, expected_revision: expectedRevision },
  });

export const planningDeleteMilestone = (id: string, expectedRevision?: number) =>
  invoke<void>("planning_delete_milestone", expectedRevision === undefined ? { id } : { id, expectedRevision });

export const planningActivityPage = (
  projectId: string,
  opts?: { featureId?: string | null; limit?: number; offset?: number },
) =>
  invoke<PlanningActivityPage>("planning_activity_page", {
    projectId,
    featureId: opts?.featureId ?? null,
    limit: opts?.limit ?? null,
    offset: opts?.offset ?? null,
  });

export const planningAddNote = (
  projectId: string,
  featureId: string | null,
  message: string,
) => invoke<PlanningActivity>("planning_add_note", { projectId, featureId, message });

export const agentMcpStatus = () => invoke<McpStatus>("mcp_status", {});

export const agentMcpList = () => invoke<McpAgentInfo[]>("mcp_agent_list", {});

export const agentMcpCreate = (agentId: string, displayName: string) =>
  invoke<McpAgentCreated>("mcp_agent_create", { agentId, displayName });

export const agentMcpRotateToken = (id: string) =>
  invoke<McpAgentCreated>("mcp_agent_rotate_token", { id });

export const agentMcpSetScope = (id: string, scope: McpAgentScope) =>
  invoke<McpAgentInfo>("mcp_agent_set_scope", { id, scope });

export const agentMcpGrantProject = (id: string, projectId: string) =>
  invoke<McpAgentInfo>("mcp_agent_grant_project", { id, projectId });

export const agentMcpRevokeProject = (id: string, projectId: string) =>
  invoke<McpAgentInfo>("mcp_agent_revoke_project", { id, projectId });

export const agentMcpRevoke = (id: string) => invoke<McpAgentInfo>("mcp_agent_revoke", { id });

export const agentMcpAuditList = (offset: number, limit: number) =>
  invoke<McpAuditPage>("mcp_audit_list", { offset, limit });

export const agentMcpConfigSnippet = (client: McpConfigClient, agentToken: string) =>
  invoke<string>("mcp_config_snippet", { input: { client, agentToken } });

export const agentMcpConfigHint = (client: McpConfigClient) =>
  invoke<string>("mcp_config_hint", { client });

export const agentMcpCapabilities = (id: string) =>
  invoke<McpCapabilityGrant[]>("mcp_agent_capabilities", { id });

export const agentMcpGrantCapability = (
  id: string,
  capability: McpCapability,
  resourceId = "",
) =>
  invoke<McpCapabilityGrant[]>("mcp_agent_grant_capability", {
    id,
    capability,
    resourceId,
  });

export const agentMcpRevokeCapability = (
  id: string,
  capability: McpCapability,
  resourceId = "",
) =>
  invoke<McpCapabilityGrant[]>("mcp_agent_revoke_capability", {
    id,
    capability,
    resourceId,
  });

export const agentMcpWorkspaceRoots = (id: string) =>
  invoke<McpWorkspaceRoot[]>("mcp_workspace_roots", { id });

export const agentMcpGrantWorkspaceRoot = (id: string, path: string) =>
  invoke<McpWorkspaceRoot[]>("mcp_workspace_grant_root", { id, path });

export const agentMcpRevokeWorkspaceRoot = (id: string, rootId: string) =>
  invoke<McpWorkspaceRoot[]>("mcp_workspace_revoke_root", { id, rootId });

export const agentMcpDiagnostics = (agentId?: string) =>
  invoke<McpDiagnosticsReport>("mcp_diagnostics", { agentId });

export const onPlanningChanged = (
  cb: (payload: PlanningChangedEvent) => void,
): Promise<UnlistenFn> =>
  listen<PlanningChangedEvent>("planning-changed", (e) => cb(e.payload));

// ── Agent 操作生命周期（v86）────────────────────────────────────
// 事件只承载元数据，前端按 operationId 合并；丢失后由游标同步补齐。
// 独立 CLI 唤醒桌面后由 `agentOperationsSync` 读取真实状态；该接口也负责定时补漏。
