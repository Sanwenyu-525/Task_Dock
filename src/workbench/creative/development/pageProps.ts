//! 开发工作空间（D1）页面入参契约（2026-11-28）。
//!
//! 七页由 `ProjectWorkspacePanel` 统一装配：它已经持有项目、事项、任务关联、
//! 开发项目探测与 Agent 快照，页面组件只消费这些**已过门禁的真实事实**，
//! 不自行反查项目、不发第二套读取。

import type {
  DevGitInfo,
  DevProject,
  WorkspaceItem,
  WorkspaceItemStatus,
  WorkspaceProject,
  WorkspaceTaskLink,
} from "../../../lib/bridge";
import type { WorkspaceActionResult, WorkspaceLoadStatus } from "../../../workspace/useWorkspaceProjectContext";
import type { CreativeNoticeKind } from "../types";
import type { WorkspaceItemDeletePreview } from "../../../workspace/workspaceItemDeletion";
import type { ProjectManagementView } from "../../ProjectManagementPanel";

export interface DevAgentSnapshot {
  running: number;
  waiting: number;
  failed: number;
  truncated: boolean;
  at: string;
}

export interface DevPageProps {
  project: WorkspaceProject;
  projectId: string;
  archived: boolean;
  items: WorkspaceItem[];
  links: WorkspaceTaskLink[];
  /** 全部读取通道的汇总状态（兼容既有页面与测试）。 */
  loadStatus: WorkspaceLoadStatus;
  loadError: string | null;
  /** 概览/事项按实际依赖的数据通道判断加载与失败，不能被无关通道拖住。 */
  itemsStatus?: WorkspaceLoadStatus;
  itemsError?: string | null;
  linksStatus?: WorkspaceLoadStatus;
  linksError?: string | null;
  reload: () => Promise<void>;
  /** 关联的开发项目（dev_projects 只读摘要）；未关联为 null。 */
  devProject: DevProject | null;
  devProbe: DevGitInfo | null;
  devStatus: "idle" | "loading" | "ready" | "missing" | "error";
  devError: string | null;
  refreshDev: () => void | Promise<void>;
  agents: DevAgentSnapshot | null;
  agentLoading: boolean;
  agentError: string | null;
  reloadAgents: () => void;
  switchModule: (id: string) => void;
  /**
   * 进入「研发管理」的指定子视图（概览等外围页面回到研发链路的唯一入口）。
   * 只做模块切换与视图定位；页面不自行改写研发管理状态。未注入时不渲染此类入口。
   */
  onOpenManagementView?: (view: ProjectManagementView) => void;
  onNotice: (kind: CreativeNoticeKind, text: string) => void;
  onOpenDevWorkbench?: (devProjectId: string) => void;
  onLinkDevProject?: () => void;
  onCreateItem?: () => void;
  createItemRequest?: number;
  onCreateItemConsumed?: (request: number) => void;
  onNavigateWorkbench: () => void;
  openFolder: (path: string) => Promise<void>;
  addItem: (input: { title: string; stage: string; parentId?: string | null }) => Promise<WorkspaceActionResult>;
  saveItem: (input: {
    id?: string | null;
    parentId?: string | null;
    title: string;
    stage?: string | null;
    status?: WorkspaceItemStatus | null;
    sortOrder?: number | null;
    metadataJson?: string | null;
    expectedRevision?: number | null;
  }) => Promise<WorkspaceActionResult>;
  updateItem: (
    item: WorkspaceItem,
    patch: Partial<Pick<WorkspaceItem, "title" | "stage" | "status" | "parentId" | "sortOrder">>,
  ) => Promise<WorkspaceActionResult>;
  actionError: string | null;
  cycleItemStatus: (item: WorkspaceItem) => Promise<WorkspaceActionResult>;
  removeItem: (item: WorkspaceItem, preview: WorkspaceItemDeletePreview) => Promise<WorkspaceActionResult>;
}

/** 事项状态流转顺序（与 workspace_items.status 的 cycle 语义一致）。 */
export const ITEM_STATUS_CYCLE: WorkspaceItemStatus[] = ["todo", "doing", "blocked", "done", "archived"];
