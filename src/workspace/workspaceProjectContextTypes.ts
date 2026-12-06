//! 工作空间项目上下文契约；实现与事项/任务读取共用同一类型。
import type { WorkspaceItem, WorkspaceItemStatus, WorkspaceTaskLink, WorkspaceInstance } from "../lib/bridge";
import type { ErrorCode } from "../lib/errors";
import type { WorkspaceLayoutConfig, WorkspaceModuleId } from "./workspaceProfiles";
import type { WorkspaceItemDeletePreview } from "./workspaceItemDeletion";

export type WorkspaceLoadStatus = "idle" | "loading" | "ready" | "error";
/** 导航只依赖项目实例/布局；事项、任务关联失败不算导航配置失败。 */
export type WorkspaceNavLoadStatus = "loading" | "ready" | "error";
/** 读取失败来源：用于把错误文案归到真实的数据通道，而不是笼统归给导航。 */
export type WorkspaceLoadErrorSource = "instance" | "items" | "links" | "multiple";
/** 异步写操作结果：ok=已落地并同步 UI；stale=目标项目已切走（结果丢弃）；failed=真实失败。 */
export type WorkspaceActionResult = "ok" | "stale" | "failed";

/**
 * 错误归属：读取失败要占顶部横幅（整页没有数据，必须重试），写入失败只影响单次
 * 操作（详情走页面提示/Toast），两者混用会让「保存失败」被写成「读取失败」。
 */
export type WorkspaceErrorScope = "load" | "write";

export interface ProjectContextState {
  projectId: string | null;
  status: WorkspaceLoadStatus;
  error: string | null;
  /** 最近一次写入错误的稳定业务码；读取错误不设置。 */
  errorCode: ErrorCode | null;
  errorScope: WorkspaceErrorScope | null;
  /** 导航状态只看项目实例读取，不被事项/任务关联失败污染。 */
  navStatus: WorkspaceNavLoadStatus;
  navError: string | null;
  errorSource: WorkspaceLoadErrorSource | null;
  /** 三条读取通道各自的状态；概览/事项页按来源判断，不能拿总状态代替。 */
  instanceStatus: WorkspaceLoadStatus;
  itemsStatus: WorkspaceLoadStatus;
  linksStatus: WorkspaceLoadStatus;
  instanceError: string | null;
  itemsError: string | null;
  linksError: string | null;
  items: WorkspaceItem[];
  links: WorkspaceTaskLink[];
  instance: WorkspaceInstance | null;
}

export interface WorkspaceProjectContext {
  projectId: string | null;
  status: WorkspaceLoadStatus;
  /** 读取失败（整页无数据，需要重试）。写入失败不会出现在这里。 */
  error: string | null;
  /** 错误来源：项目实例/事项/任务关联；用于选择准确文案与恢复入口。 */
  errorSource: WorkspaceLoadErrorSource | null;
  /** 导航数据状态：只由项目实例读取结果决定。 */
  navStatus: WorkspaceNavLoadStatus;
  /** 导航错误（仅项目实例读取失败）；事项/任务关联失败时为 null。 */
  navError: string | null;
  /** 分来源状态：成功通道的数据会保留，不能被另一个通道的失败抹掉。 */
  instanceStatus: WorkspaceLoadStatus;
  itemsStatus: WorkspaceLoadStatus;
  linksStatus: WorkspaceLoadStatus;
  instanceError: string | null;
  itemsError: string | null;
  linksError: string | null;
  /** 最近一次写入失败的原因；操作级提示使用，不占顶部读取横幅。 */
  actionError: string | null;
  /** 最近一次写入失败的稳定业务码（如 TASK_LINK_BLOCKED_BY_FEATURE）；UI 按码选择恢复入口。 */
  actionErrorCode: ErrorCode | null;
  items: WorkspaceItem[];
  links: WorkspaceTaskLink[];
  instance: WorkspaceInstance | null;
  layout: WorkspaceLayoutConfig;
  /** `true` = 磁盘上的 layout_json 损坏/旧版本，已安全回退默认布局。 */
  layoutRepaired: boolean;
  reload: () => Promise<void>;
  /** 切换模块：只更新 activeModule，保留 moduleOrder/hiddenModules（旧实现传 "{}"）。 */
  saveModule: (module: WorkspaceModuleId) => Promise<WorkspaceActionResult>;
  /** 保存布局排序/显隐：与模块切换共用同一串行写链，只作用于捕获时的项目。 */
  saveLayout: (layout: WorkspaceLayoutConfig) => Promise<WorkspaceActionResult>;
  addItem: (input: { title: string; stage: string; parentId?: string | null }) => Promise<WorkspaceActionResult>;
  /** 完整工作项保存：新建不传 id/expectedRevision；更新必须带 item.id 与 expectedRevision。 */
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
  /** 在既有工作项上做增量编辑；metadataJson 未传时保留原值（含未知键）。 */
  updateItem: (
    item: WorkspaceItem,
    patch: Partial<Pick<WorkspaceItem, "title" | "stage" | "status" | "parentId" | "sortOrder">>,
  ) => Promise<WorkspaceActionResult>;
  cycleItemStatus: (item: WorkspaceItem) => Promise<WorkspaceActionResult>;
  removeItem: (item: WorkspaceItem, preview?: WorkspaceItemDeletePreview) => Promise<WorkspaceActionResult>;
  addTaskLink: (taskId: string) => Promise<WorkspaceActionResult>;
  removeTaskLink: (taskId: string) => Promise<WorkspaceActionResult>;
  /** 已落地到「上一个项目」的写操作提示（切走后不写入新项目，但如实告知）。 */
  lastStaleNotice: string | null;
  clearStaleNotice: () => void;
}
