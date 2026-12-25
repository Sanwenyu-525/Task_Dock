//! Shelf 依赖契约：业务 UI 只依赖本文件的接口，不直接 import 全局生产 Store 与文件桥。
//!
//! 生产实现集中在 `shelfDependencies.production.tsx`；预览实现集中在组件库预览适配器目录。
//! 预览组件只接收 provider，不接收任何生产 bridge 引用。
//!
//! 本文件只允许 `import type`，确保预览侧引用被类型擦除，不把生产模块带入运行时。

import type { ComponentType, ReactNode } from "react";
import type { StoreApi } from "zustand";
import type { PreviewRequest } from "../files/QuickPreviewDialog";
import type { DirState } from "../../lib/filesWorkspace/dirCache";
import type { searchPaneDirectory } from "../../lib/filesWorkspace/paneSearch";
import type { RevealResult } from "../../services/filesWorkspace/reveal";
import type { ShelfSendToStatus as ContractShelfSendToStatus } from "../../lib/contracts/models/shelf";

import type {
  ShelfDragOutResult,
  ShelfDropReport,
  ShelfDropTarget,
  ShelfItem,
  ShelfPage,
  ShelfRecycleExpectation,
  ShelfRecyclePreview,
  ShelfRecycleReport,
  ShelfRecentDir,
} from "../../lib/contracts/models";
import type { ShelfState } from "../../store/useShelfStore";
import type { GlobalSearchLocateIntent } from "../../store/useGlobalSearchStore";

/** 图片读取：只返回可用于 <img> 的 URL；失败返回 null。 */
export interface ShelfImageProvider {
  readImage(itemId: string, fullResolution: boolean): Promise<string | null>;
}

/** 最近目录（文件操作面板）：生产读写真实记录，预览只改内存。 */
export interface ShelfRecentDirectoryProvider {
  list(): Promise<ShelfRecentDir[]>;
  pin(path: string, pinned: boolean): Promise<void>;
  remove(path: string): Promise<void>;
  clearUnpinned(): Promise<void>;
}

/** 打开/定位/复制文件：生产走 bridge，预览只记录事件。 */
export interface ShelfFileOperations {
  /** 是否允许进入 Windows OLE 原生拖出；预览必须为 false。 */
  readonly nativeDragOut: boolean;
  /** 系统文件/文件夹选择器；取消返回 null。 */
  pickPaths(directories: boolean): Promise<string[] | null>;
  /** 单文件/单文件夹选择（重新定位）；取消返回 null。 */
  pickPath(directories: boolean): Promise<string | null>;
  /** 选择单个目标目录；取消返回 null。 */
  pickDirectory(title: string): Promise<string | null>;
  openItem(id: string): Promise<void>;
  revealItem(id: string): Promise<void>;
  /** 复制条目路径到系统剪贴板。 */
  copyPaths(ids: string[]): Promise<void>;
  /** 复制真实文件到系统剪贴板（CF_HDROP）。 */
  copyFiles(ids: string[]): Promise<void>;
  /** 读取条目完整内容后写入文本剪贴板。 */
  copyTextContents(ids: string[]): Promise<void>;
  /** 读取完整条目（列表载荷不含 content）。 */
  getItem(id: string): Promise<ShelfItem>;
  /**
   * 网页图片落点。`directory` 为空表示作为受管原图加入暂存架根；
   * `groupId` 只在这种根入库分支生效（"none" = 显式未分组），
   * 物理目录落点不传 groupId，目录语义不受分区影响。
   */
  downloadImageToDirectory(
    directory: string,
    url: string,
    groupId?: string,
  ): Promise<ShelfDropReport>;
  downloadFileToDirectory(directory: string, url: string): Promise<ShelfDropReport>;
  dropPathsToDirectory(directory: string, paths: string[]): Promise<ShelfDropReport>;
  commitPayloadToDirectory(operationId: string, directory: string): Promise<ShelfDropReport>;
  recyclePreview(paths: string[]): Promise<ShelfRecyclePreview>;
  recycleExecute(
    paths: string[],
    expected: ShelfRecycleExpectation[],
  ): Promise<ShelfRecycleReport>;
  /** 原生 OLE 拖出；仅在生产且 nativeDragOut=true 时调用。 */
  dragOut(ids: string[]): Promise<ShelfDragOutResult>;
  recentDirectories: ShelfRecentDirectoryProvider;
}

export type ShelfDeliverResult =
  | { kind: "delivered"; report: ShelfDropReport; targetName: string }
  | { kind: "blocked"; reason: string }
  | { kind: "error"; message: string };

/** 批量文件操作面板里的投递目标视图（生产为完整管理器）。 */
export interface ShelfDropTargetManagerProps {
  onClose: () => void;
  onDirtyChange: (dirty: boolean) => void;
  dragActive: boolean;
  overTargetId: string | null;
  dropBlocked: boolean;
}

export interface ShelfDropTargetProvider {
  /** 是否允许打开生产目标管理；预览只提供演示目标。 */
  readonly editable: boolean;
  list(): Promise<ShelfDropTarget[]>;
  /** 订阅目标列表（生产为 store，订阅；预览为演示列表，不订阅生产）。 */
  subscribe(listener: (targets: ShelfDropTarget[]) => void): () => void;
  openDirectory(id: string): Promise<void>;
  deliver(targetId: string, paths: string[]): Promise<ShelfDeliverResult>;
  deliverOperation(
    targetId: string,
    operationId: string,
    count: number,
  ): Promise<ShelfDeliverResult>;
  /** 网页图片 → 目标目录；预览只记录事件。 */
  saveImageTo(targetId: string, url: string): Promise<ShelfDropReport | null>;
  /** 网页文件链接 → 目标目录；预览只记录事件。 */
  saveFileTo(targetId: string, url: string): Promise<ShelfDropReport | null>;
  /** 胶囊「管理目标」一次性意图；预览为空订阅。 */
  subscribeManageRequest(listener: () => void): () => void;
  /** 生产目标管理视图；预览返回 null（不读取生产 store）。 */
  renderManager?(props: ShelfDropTargetManagerProps): ReactNode;
}

/** 剪贴板历史选择器：生产读取 clipboardView，预览只用演示条目。 */
export interface ShelfClipboardEntryView {
  id: string;
  kind: string;
  preview: string;
}

export interface ShelfClipboardProvider {
  list(): Promise<ShelfClipboardEntryView[]>;
  copyText(text: string): Promise<void>;
}

export interface ShelfRelationOption {
  id: string;
  name: string;
}

export interface ShelfRelationProvider {
  listProjects(): Promise<ShelfRelationOption[]>;
  listTasks(): Promise<ShelfRelationOption[]>;
}

export interface ShelfRuntimeSettings {
  shelf_auto_cleanup_enabled: boolean;
  shelf_retention_days: number;
}

/** UI 只消费「是否已启用」；完整形状（exe/command/stale）在 `lib/contracts/models/shelf.ts`。 */
export type ShelfSendToStatus = Pick<ContractShelfSendToStatus, "enabled">;

export interface ShelfSystemProvider {
  /** 收集规则是否可编辑；预览为 false，菜单项禁用。 */
  readonly collectRules: boolean;
  loadSettings(): Promise<ShelfRuntimeSettings>;
  updateSettings(patch: Partial<ShelfRuntimeSettings>): Promise<void>;
  sendToStatus(): Promise<ShelfSendToStatus>;
  sendToEnable(): Promise<ShelfSendToStatus>;
  sendToDisable(): Promise<void>;
  /** 文本/链接转存收集箱。 */
  sendToInbox(item: ShelfItem): Promise<void>;
  /** 收集规则对话框：生产渲染真实设置，预览不挂载。 */
  renderCollectRules(props: { open: boolean; onClose: () => void }): ReactNode;
}

export interface ShelfEventProvider {
  /** 后台收集事件；预览返回空订阅。 */
  subscribeCollected(listener: (event: unknown) => void): () => void;
}

export interface ShelfLocateProvider {
  /** 订阅全局搜索定位意图；预览为空订阅且不消费。 */
  subscribe(listener: (intent: GlobalSearchLocateIntent | null) => void): () => void;
  consume(): void;
}

export interface ShelfShortcutProvider {
  /** 注册暂存架 Ctrl+V；预览为空实现，不注册 window 监听。 */
  registerPaste(handler: () => void): () => void;
}

export interface ShelfDetailRenderProps {
  item: ShelfItem;
  onClose: () => void;
  onFileOp: (op: "move" | "copy") => void;
  onRelocate: () => void;
}

export interface ShelfDetailProvider {
  render(props: ShelfDetailRenderProps): ReactNode;
}

/** 固定文件夹浏览仅复用目录读取、分页及预览能力，不接管正式文件工作区状态。 */
export interface ShelfDirectoryBrowserProvider {
  /** 缓存状态可能原地更新；React 状态在订阅回调里应保存浅拷贝。 */
  read(path: string): DirState;
  subscribe(path: string, listener: (state: DirState) => void): () => void;
  load(path: string): void;
  /** 仅可见时续约监听，并走共享目录缓存的签名回读与探测去重。 */
  poll?(path: string): void;
  refresh(path: string): Promise<boolean>;
  loadMore(path: string): void;
  search: typeof searchPaneDirectory;
  renderPreview(request: PreviewRequest | null, onClose: () => void): ReactNode;
  openInFilesWorkspace(path: string): RevealResult;
}

export interface ShelfDependencies {
  store: StoreApi<ShelfState>;
  /** 可选：旧测试和无原生文件能力的组件预览不需要实现。 */
  directoryBrowser?: ShelfDirectoryBrowserProvider;
  /** 独立读取分组文件页；预览只查询其私有内存。 */
  listGroupFiles(query: { group_id: string; offset: number; limit: number }): Promise<ShelfPage>;
  images: ShelfImageProvider;
  files: ShelfFileOperations;
  dropTargets: ShelfDropTargetProvider;
  clipboard: ShelfClipboardProvider;
  relations: ShelfRelationProvider;
  system: ShelfSystemProvider;
  events: ShelfEventProvider;
  locate: ShelfLocateProvider;
  shortcuts: ShelfShortcutProvider;
  detail: ShelfDetailProvider;
}

/** 预览事件上报（Adapter 的可见事件日志）。 */
export type ShelfPreviewEvent = (message: string) => void;

/** 供业务组件单独接收的子依赖（测试可只构造需要的切片）。 */
export type ShelfDependencyComponent = ComponentType<Record<string, never>>;
