//! workbench 域的 IPC 封装：工作台窗口、导航与开发工作区。
//!
//! 2026-12-13（P0-5）自 `src/lib/bridge.ts` 按域拆出：只搬位置，不导出名与命令，
//! 调用方仍从 `lib/bridge` 导入同一批符号。文件内统一经 `../errors` 的 invokeCommand，
//! 不直连 `@tauri-apps/api/core`。

import { invokeCommand as invoke } from "../errors";
import { listen } from "@tauri-apps/api/event";
import type { UnlistenFn } from "@tauri-apps/api/event";
import type { SnapshotSummary, SnapshotDetail, CaptureInput, CaptureWindow, RestoreStatus, PruneReport, WorkspaceRestoreProgress, DevProject, DevGitInfo, DevHandoffPack, DevAcceptanceRecord, DevAgentRunCandidate, SecretFinding, WorkspaceKind, WorkspaceProjectStatus, WorkspaceItemStatus, WorkspaceProject, WorkspaceInstance, WorkspaceItem, WorkspaceTaskLink, WorkspaceProjectProgress, WorkspaceResourceKind, WorkspaceResourceLink, WorkspaceResourcePage, WorkbenchNavTarget, WorkbenchNavRequest, WorkbenchNavStatus, WorkbenchNavAck } from "../contracts/models";
export const workspaceList = (taskId?: string | null) =>
  invoke<SnapshotSummary[]>("workspace_list", { taskId });

export const workspaceGet = (id: string) => invoke<SnapshotDetail>("workspace_get", { id });

export const workspaceCreate = (input: CaptureInput) =>
  invoke<SnapshotDetail>("workspace_create", { input });

export const workspaceCaptureTask = (taskId: string, name?: string, note?: string) =>
  invoke<SnapshotDetail>("workspace_capture_task", { taskId, name, note });

export const workspaceRename = (id: string, name: string, note?: string) =>
  invoke<void>("workspace_rename", { id, name, note });

export const workspaceDelete = (id: string) => invoke<void>("workspace_delete", { id });

export const workspacePrune = (keep?: number) =>
  invoke<PruneReport>("workspace_prune", { keep });

export const workspaceDetachTask = (id: string) => invoke<void>("workspace_detach_task", { id });

export const workspaceCaptureWindows = () =>
  invoke<CaptureWindow[]>("workspace_capture_windows");

export const workspaceRestore = (id: string) => invoke<boolean>("workspace_restore", { id });

export const workspaceRestoreCancel = () => invoke<void>("workspace_restore_cancel");

export const workspaceRestoreStatus = () =>
  invoke<RestoreStatus>("workspace_restore_status");

export const onWorkspaceRestoreProgress = (
  cb: (payload: WorkspaceRestoreProgress) => void,
): Promise<UnlistenFn> =>
  listen<WorkspaceRestoreProgress>("workspace-restore-progress", (e) => cb(e.payload));

export const onWorkspaceChanged = (
  cb: (payload: { kind: string }) => void,
): Promise<UnlistenFn> =>
  listen<{ kind: string }>("workspace-changed", (e) => cb(e.payload));

export const devProjectList = () => invoke<{ projects: DevProject[] }>("dev_project_list");

export const devProjectSave = (input: {
  id: string | null;
  name: string;
  rootPath: string;
  note?: string;
}) => invoke<{ project: DevProject }>("dev_project_save", { id: input.id, name: input.name, rootPath: input.rootPath, note: input.note ?? "" });

export const devProjectDelete = (id: string) => invoke<{ ok: true }>("dev_project_delete", { id });

export const devProjectProbe = (rootPath: string) =>
  invoke<DevGitInfo>("dev_project_probe", { rootPath });

export const devHandoffSave = (input: {
  taskId: string | null;
  title: string;
  contentMd: string;
  sourceSummary?: string;
  /** 可选：把该版本绑定到一个真实存在的 Agent 会话（v50）。 */
  agentSourceId?: string | null;
  agentSessionExternalId?: string | null;
}) =>
  invoke<{ pack: DevHandoffPack }>("dev_handoff_save", {
    taskId: input.taskId,
    title: input.title,
    contentMd: input.contentMd,
    sourceSummary: input.sourceSummary ?? "",
    agentSourceId: input.agentSourceId ?? null,
    agentSessionExternalId: input.agentSessionExternalId ?? null,
  });

export const devHandoffList = (opts?: { taskId?: string | null; limit?: number }) =>
  invoke<{ packs: DevHandoffPack[] }>("dev_handoff_list", {
    taskId: opts?.taskId ?? null,
    limit: opts?.limit ?? null,
  });

export const devHandoffGet = (id: string) => invoke<{ pack: DevHandoffPack }>("dev_handoff_get", { id });

export const devHandoffDelete = (id: string) => invoke<{ ok: true }>("dev_handoff_delete", { id });

export const devHandoffSecretScan = (texts: string[]) =>
  invoke<{ findings: SecretFinding[]; truncated: boolean }>("dev_handoff_secret_scan", { texts });

export const devAcceptanceRecordCreate = (input: {
  subjectKind: "task" | "planning_feature";
  subjectId: string;
  verdict: "pass" | "fail" | "blocked" | "not_verified";
  summary: string;
  evidence?: string[];
  /** 可选：标注本结论针对哪个 Agent 轮次（三者必须同时给出且真实存在）。 */
  agentSourceId?: string | null;
  agentSessionExternalId?: string | null;
  agentRunExternalId?: string | null;
}) =>
  invoke<{ record: DevAcceptanceRecord }>("dev_acceptance_record_create", {
    subjectKind: input.subjectKind,
    subjectId: input.subjectId,
    verdict: input.verdict,
    summary: input.summary,
    evidence: input.evidence ?? [],
    agentSourceId: input.agentSourceId ?? null,
    agentSessionExternalId: input.agentSessionExternalId ?? null,
    agentRunExternalId: input.agentRunExternalId ?? null,
  });

/**
 * 当前任务关联会话里「已完成」的 Agent 轮次（只读派生）。
 * 不自动生成验收记录；已登记的轮次带 accepted*，供前端标注「已验收」。
 */
export const devAcceptanceAgentRuns = (taskId: string, limit = 10) =>
  invoke<{ runs: DevAgentRunCandidate[]; truncated: boolean }>("dev_acceptance_agent_runs", {
    taskId,
    limit,
  });

export const devAcceptanceRecordList = (opts?: {
  subjectKind?: "task" | "planning_feature" | null;
  subjectId?: string | null;
  limit?: number;
}) =>
  invoke<{ records: DevAcceptanceRecord[] }>("dev_acceptance_record_list", {
    subjectKind: opts?.subjectKind ?? null,
    subjectId: opts?.subjectId ?? null,
    limit: opts?.limit ?? null,
  });

export const workspaceProjectList = (status?: WorkspaceProjectStatus | null) =>
  invoke<{ projects: WorkspaceProject[] }>("workspace_project_list", { status: status ?? null });

export const workspaceProjectGet = (id: string) =>
  invoke<{ project: WorkspaceProject }>("workspace_project_get", { id });

export const workspaceProjectProgress = (projectId: string) =>
  invoke<WorkspaceProjectProgress>("workspace_project_progress", { projectId });

export const workspaceResourceSave = (input: {
  projectId: string; kind: WorkspaceResourceKind; target: string; label: string; note: string;
}) => invoke<WorkspaceResourceLink>("workspace_resource_save", input);

export const workspaceResourceList = (projectId: string, kind: WorkspaceResourceKind | null = null, offset = 0, limit = 50) =>
  invoke<WorkspaceResourcePage>("workspace_resource_list", { projectId, kind, offset, limit });

export const workspaceResourceRemove = (projectId: string, id: string) =>
  invoke<{ ok: boolean }>("workspace_resource_remove", { projectId, id });

export const workspaceProjectSave = (input: {
  id?: string | null;
  name: string;
  kind: WorkspaceKind;
  rootPath?: string | null;
  devProjectId?: string | null;
  note?: string | null;
  expectedProjectRevision?: number;
}) =>
  invoke<{ project: WorkspaceProject }>("workspace_project_save", {
    id: input.id ?? null,
    name: input.name,
    kind: input.kind,
    rootPath: input.rootPath ?? null,
    devProjectId: input.devProjectId ?? null,
    note: input.note ?? null,
    ...(input.expectedProjectRevision === undefined ? {} : { expectedProjectRevision: input.expectedProjectRevision }),
  });

export const workspaceProjectSetStatus = (id: string, status: WorkspaceProjectStatus) =>
  invoke<{ project: WorkspaceProject }>("workspace_project_set_status", { id, status });

export const workspaceProjectDelete = (id: string) =>
  invoke<{ ok: true }>("workspace_project_delete", { id });

export const workspaceSetActiveProject = (projectId: string | null) =>
  invoke<{ projectId: string }>("workspace_set_active_project", { projectId: projectId ?? null });

export const workspaceInstanceGet = (projectId: string) =>
  invoke<{ instance: WorkspaceInstance }>("workspace_instance_get", { projectId });

export const workspaceInstanceSave = (input: {
  projectId: string;
  activeModule: string;
  layoutJson?: string | null;
}) =>
  invoke<{ instance: WorkspaceInstance }>("workspace_instance_save", {
    projectId: input.projectId,
    activeModule: input.activeModule,
    layoutJson: input.layoutJson ?? null,
  });

export const workspaceItemList = (projectId: string) =>
  invoke<{ items: WorkspaceItem[] }>("workspace_item_list", { projectId });

export const workspaceItemSave = (input: {
  id?: string | null;
  projectId: string;
  parentId?: string | null;
  title: string;
  stage?: string | null;
  status?: WorkspaceItemStatus | null;
  sortOrder?: number | null;
  metadataJson?: string | null;
  expectedRevision?: number | null;
}) =>
  invoke<{ item: WorkspaceItem }>("workspace_item_save", {
    id: input.id ?? null,
    projectId: input.projectId,
    parentId: input.parentId ?? null,
    title: input.title,
    stage: input.stage ?? null,
    status: input.status ?? null,
    sortOrder: input.sortOrder ?? null,
    metadataJson: input.metadataJson ?? null,
    expectedRevision: input.expectedRevision ?? null,
  });

export const workspaceItemDelete = (id: string) =>
  invoke<{ ok: true }>("workspace_item_delete", { id });

export const workspaceTaskLinkList = (projectId: string) =>
  invoke<{ links: WorkspaceTaskLink[] }>("workspace_task_link_list", { projectId });

export const workspaceTaskLinkAdd = (projectId: string, taskId: string) =>
  invoke<{ ok: true }>("workspace_task_link_add", { projectId, taskId });

export const workspaceTaskUnlink = (projectId: string, taskId: string) =>
  invoke<{ ok: true }>("workspace_task_unlink", { projectId, taskId });

/** 打开/聚焦工作台并请求导航；返回 requestId，调用方必须等待回执。 */
export const workbenchOpenWindow = (input: {
  target: WorkbenchNavTarget;
  projectId?: string | null;
  /** 调用方在发命令之前生成的请求编号（回执可能先于命令响应到达）。 */
  requestId: number;
}) =>
  invoke<{ requestId: number; created: boolean }>("workbench_open_window", {
    target: input.target,
    projectId: input.projectId ?? null,
    requestId: input.requestId,
  });

/** 工作台拉取下一条待处理导航（挂载/收到事件/重新聚焦时调用；空队列返回 null）。 */
export const workbenchTakeNav = () =>
  invoke<WorkbenchNavRequest | null>("workbench_take_nav");

/** 工作台回传本次导航的真实结果（pending 之后还要回最终结果）。 */
export const workbenchNavAck = (input: {
  requestId: number;
  status: WorkbenchNavStatus;
  error?: string | null;
}) =>
  invoke<void>("workbench_nav_ack", {
    requestId: input.requestId,
    status: input.status,
    error: input.error ?? null,
  });

export const onWorkbenchNavigate = (cb: (request: WorkbenchNavRequest) => void) =>
  listen<WorkbenchNavRequest>("workbench-navigate", (e) => cb(e.payload));

/**
 * 工作台首帧就绪：启动路径的窗口是**隐藏创建**的，收到这个确认后才显示，
 * 避免用户先看到一个空白窗口。手动打开时后端是 no-op，可安全重复调用。
 */
export const workbenchUiReady = () => invoke<void>("workbench_ui_ready");

/**
 * 启动/重复启动路径打开大型工作台失败：主窗口据此展示可恢复的错误提示
 * （托盘 / 快捷入口「打开完整工作台」会重新尝试创建）。
 */
export const onWorkbenchStartupFailed = (cb: (failure: { message: string }) => void) =>
  listen<{ message: string }>("workbench-startup-failed", (e) => cb(e.payload));

export const onWorkbenchNavAck = (cb: (ack: WorkbenchNavAck) => void) =>
  listen<WorkbenchNavAck>("workbench-nav-ack", (e) => cb(e.payload));

/** 工作目录校验原始结果（`workspace_path_check`）：只含事实，不含 canonicalize 后的路径。 */
export interface WorkspacePathCheckResult {
  status: "empty" | "invalid" | "offline" | "not-directory" | "inaccessible" | "ok";
  /** `unc` = 网络目录 / `\\?\` 扩展路径（产品不支持，创建服务会拒绝）。 */
  reason?: "not-absolute" | "unc" | "illegal-char" | null;
  path?: string | null;
}

/** 校验工作目录：语法 + 是否存在 / 是否目录 / 是否可访问。 */
export const workspacePathCheck = (raw: string) =>
  invoke<WorkspacePathCheckResult>("workspace_path_check", { raw });

// ── 能力中心 v118：Skill 发现 / 文件读取 / 上下文 / 配方 ─────────────
