//! 文件暂存架工作区：顶部添加入口（文件/文件夹/链接/文本/从剪贴板）、
//! 搜索与类型/分组筛选、条目列表、多选操作栏、空间占用与清理设置。
//!
//! 拖入：监听 Tauri Webview 级 onDragDropEvent（真实 OS 文件拖入，非 HTML5 模拟），
//! 仅在暂存架页签激活时处理；拖入默认走引用模式（不复制、不占磁盘），
//! 「添加方式」菜单可切换为托管复制。
//! 拖入路由：目标管理视图（targetsOpen）下按松手坐标命中目标卡片 → 真实文件
//! 投递（useDropTargetsStore.drop）；未命中卡片仍按上述方式暂存。两个动作互斥，
//! 一次原生拖放只被其中一个消费（lib/fileDrop 仲裁保证单消费者，会话内再兜一层）。
//! 拖出：卡片按住拖动走 Windows OLE 原生文件拖出（复制/移动由目标应用决定），
//! 复制路径/复制文件（CF_HDROP）继续作为键盘可达与失败回退。

import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { useStore } from "zustand";
import type {
  KeyboardEvent as ReactKeyboardEvent,
  MouseEvent as ReactMouseEvent,
  ReactNode,
  RefObject,
} from "react";
import {
  ChevronDown, ChevronRight, Clipboard, Copy, CopyCheck, FilePlus2, FileText, FilterX, FolderInput, FolderPlus,
  AlertTriangle, HardDrive, Image as ImageIcon, Info, Link2, Loader2, Pin, Plus, Star, Tag, Trash2, Type, Upload, X,
} from "lucide-react";
import type {
  ShelfCollectedEvent,
  ShelfDragOutResult,
  ShelfDropReport,
  ShelfDropTarget,
  ShelfFailedEntry,
  ShelfGroup,
  ShelfItem,
  ShelfKind,
  ShelfPasteReport,
  ShelfRecyclePreview,
} from "../../lib/contracts/models";
import { clipboardTime, formatBytes } from "../../lib/clipboardUi";
import { errorMessage } from "../../lib/errors";
import { isCapsuleMode } from "../../lib/edgeSnap";
import { dropTargetAt, discardOperation, registerFileDropConsumer, type DropPayloadMeta, type DropPoint } from "../../lib/fileDrop";
import {
  canDropToDirectory,
  fileUrlOf,
  imageUrlOf,
  payloadCount,
  type DragPayloadView,
  type DragProbe,
} from "../../lib/dragPayload";
import { useFullViewVisible } from "../../hooks/useMainUiVisible";
import { useShelfInternalDrag } from "../../hooks/useShelfInternalDrag";
import { useShelfMarquee } from "../../hooks/useShelfMarquee";
import { useLocale } from "../../hooks/useLocale";
import type { ShelfMutationResult, ShelfState } from "../../store/useShelfStore";
import type { GlobalSearchLocateIntent } from "../../store/useGlobalSearchStore";
import { useEdgeSnapStore } from "../../store/useEdgeSnapStore";
import { useUiStore } from "../../store/useUiStore";
import { ConfirmDialog, DropdownMenu, type DropdownMenuItem } from "../ui";
import ShelfItemCard from "./ShelfItemCard";
import ShelfPinnedFolderBrowser from "./ShelfPinnedFolderBrowser";
import ShelfToolbar from "./ShelfToolbar";
import ShelfImageLightbox from "./ShelfImageLightbox";
import ShelfRecycleDialog from "./ShelfRecycleDialog";
import ShelfContextMenu, { type ShelfContextAction } from "./ShelfContextMenu";
import { shelfAddActions } from "./shelfAddActions";

import ShelfBatchLinkDialog from "./ShelfBatchLinkDialog";
import ShelfTagDialog from "./ShelfTagDialog";
import ShelfDuplicateDialog from "./ShelfDuplicateDialog";
import ShelfFileOpPanel, { type ShelfFileOpRequest } from "./ShelfFileOpPanel";
import ShelfGroupManager from "./ShelfGroupManager";
import ShelfGroupDeliveryDialog from "./ShelfGroupDeliveryDialog";
import { shelfGroupColorClass, shelfGroupIcon } from "./shelfGroupVisuals";
import { shelfDeleteFeedback } from "./shelfDeleteFeedback";
import { shelfCleanupFeedback } from "./shelfCleanupFeedback";
import type { ShelfDependencies } from "./shelfDependencyTypes";
import {
  useWorkbenchDetailHost,
  WorkbenchDetailFacts,
  WorkbenchPageDetail,
} from "../../workbench/pageDetail";

/** 剪贴板选择器里的类型标签（不引用 bridge 运行时常量）。 */
const KIND_LABELS: Record<ShelfKind, string> = {
  file: "文件",
  image: "图片",
  folder: "文件夹",
  link: "链接",
  text: "文本",
};

/** 来源展示：右栏事实表复用条目卡的同一套中文语义。 */
function shelfSourceLabel(kind: string): string {
  switch (kind) {
    case "drag":
      return "拖入";
    case "picker":
      return "选择器";
    case "clipboard":
      return "剪贴板";
    case "url":
      return "链接";
    default:
      return "手动";
  }
}

/** 有真实文件/文件夹语义的条目（link/text 不参与移动与复制）。 */
function isPhysicalItem(item: ShelfItem): boolean {
  return item.kind === "file" || item.kind === "image" || item.kind === "folder";
}

/** 移动仅限 reference 且文件存在；managed 必须走导出副本。 */
export function canMoveItem(item: ShelfItem): boolean {
  return isPhysicalItem(item) && item.storage_mode === "reference" && item.exists_state !== "missing";
}

/** 复制/导出要求当前文件可读（托管副本存在或引用原文件存在）。 */
export function canCopyItem(item: ShelfItem): boolean {
  return isPhysicalItem(item) && item.exists_state !== "missing";
}

/** 批量复制入口的文案：托管副本只能「导出副本」，混合选择时两者都发生。 */
export function copyActionLabel(items: ShelfItem[]): string {
  const managed = items.filter((i) => i.storage_mode === "managed").length;
  if (managed === 0) return "复制到…";
  if (managed === items.length) return "导出副本到…";
  return "复制 / 导出到…";
}

/** 失败码（后端为大写 `AppError::code`，预检码为小写）→ 用户可读原因；未知 code 原样展示。 */
const ADD_FAILURE_CODE_LABELS: Record<string, string> = {
  empty_path: "路径为空",
  relative_path: "只接受绝对路径",
  not_found: "文件不存在",
  unsupported: "不支持的文件类型",
  permission_denied: "没有访问权限",
  permission_required: "需要额外权限",
  duplicate: "已在暂存架中",
  conflict: "存在冲突",
  quota_exceeded: "托管空间不足",
  copy_failed: "复制失败",
  io_error: "读写失败",
  database_error: "数据库错误",
  database_busy: "数据库忙，请稍后重试",
  data_integrity_error: "数据完整性错误",
  timeout: "操作超时",
  service_unavailable: "服务不可用",
  service_overloaded: "服务繁忙",
  clipboard_no_valid_items: "没有可保存的有效路径",
};

function addFailureReason(f: ShelfFailedEntry): string {
  const code = f.code?.trim();
  if (code) {
    const key = code.toLowerCase();
    // VALIDATION_ERROR 覆盖“文件夹不能托管/配额不足/路径非法”等多种原因，
    // 统一显示“参数无效”会丢掉可操作信息，因此保留后端具体 reason。
    if (key === "validation_error") return f.reason?.trim() || "参数无效";
    return ADD_FAILURE_CODE_LABELS[key] ?? code;
  }
  return f.reason?.trim() || "未知原因";
}

/** toast 只展示文件名，不把完整路径带进提示（保持既有隐私口径）。 */
function dropPathName(path: string): string {
  const parts = path
    .split(/[\\/]/)
    .map((part) => part.trim())
    .filter(Boolean);
  return parts.at(-1) ?? "（空路径）";
}

interface PendingDelete {
  ids: string[];
  includeProtected: boolean;
  hasFlags: boolean;
  hasScene: boolean;
}

/** dry-run 预览：确认框只展示这三项，执行结果以后端报告为准。 */
interface CleanupPreview {
  candidates: number;
  skipped_protected: number;
  freed_bytes: number;
}

/** 受保护原因必须说清，不能用「受保护内容」糊过去：场景引用的后果与收藏/置顶不同。 */
function protectedReason(hasFlags: boolean, hasScene: boolean): string {
  if (hasFlags && hasScene) return "包含收藏/置顶项，且被场景引用";
  if (hasScene) return "被场景引用";
  return "包含收藏/置顶项";
}

type ShelfViewMode = "list" | "grid";
type ShelfGridSize = "s" | "m" | "l";

const SHELF_VIEW_KEY = "taskdock.shelf.view";
const SHELF_GRID_SIZE_KEY = "taskdock.shelf.gridSize";
const SHELF_FILE_SORT_KEY = "taskdock.shelf.fileSort";
/** 分区折叠状态：分区 id → 是否折叠；只影响本机展示与按需加载。 */
const SHELF_GROUP_COLLAPSED_KEY = "taskdock.shelf.groupCollapsed.v1";



function readCollapsedPref(): Record<string, boolean> {
  try {
    const raw = localStorage.getItem(SHELF_GROUP_COLLAPSED_KEY);
    if (!raw) return {};
    const parsed: unknown = JSON.parse(raw);
    if (!parsed || typeof parsed !== "object") return {};
    const out: Record<string, boolean> = {};
    for (const [k, v] of Object.entries(parsed as Record<string, unknown>)) {
      if (v === true) out[k] = true;
    }
    return out;
  } catch {
    return {};
  }
}

function writeCollapsedPref(value: Record<string, boolean>) {
  try {
    localStorage.setItem(SHELF_GROUP_COLLAPSED_KEY, JSON.stringify(value));
  } catch {
    // 存储不可用不影响本次会话内的折叠切换。
  }
}
/** 与后端 shelf::trash::MAX_TRASH_ITEMS 一致：确认框展示的数量必须是真正会处理的。 */
const MAX_TRASH_BATCH = 500;

/** 「文件」分区排序：recent=按插入时间倒序（截图默认），default=后端置顶优先顺序。 */
type ShelfFileSort = "recent" | "default";

function readFileSortPref(): ShelfFileSort {
  try {
    return localStorage.getItem(SHELF_FILE_SORT_KEY) === "default" ? "default" : "recent";
  } catch {
    return "recent";
  }
}

/** 视图偏好只影响本机呈现：读失败（隐私模式/测试环境）时回退列表。 */
function readViewPref(): ShelfViewMode {
  try {
    return localStorage.getItem(SHELF_VIEW_KEY) === "grid" ? "grid" : "list";
  } catch {
    return "list";
  }
}

function readGridSizePref(): ShelfGridSize {
  try {
    const value = localStorage.getItem(SHELF_GRID_SIZE_KEY);
    return value === "s" || value === "l" ? value : "m";
  } catch {
    return "m";
  }
}

function writePref(key: string, value: string) {
  try {
    localStorage.setItem(key, value);
  } catch {
    // 存储不可用不影响本次会话内的视图切换。
  }
}

/** 分区头：固定文件夹 / 文件两区共用；计数由当前筛选结果得出，与侧栏同源。 */
function ShelfSectionHead({
  icon,
  title,
  description,
  count,
  action,
}: {
  icon: ReactNode;
  title: string;
  description: string;
  count: number;
  action?: ReactNode;
}) {
  return (
    <div className="shelf-section-head">
      <span className="shelf-section-icon" aria-hidden="true">{icon}</span>
      <h2 className="shelf-section-title">{title}</h2>
      <p className="shelf-section-desc">{description}</p>
      <span className="shelf-section-count">共 {count} 个</span>
      {action}
    </div>
  );
}

/** 分区 id 可能是 UUID，但 `aria-controls` 需要稳定的 HTML id 片段。 */
function groupContentId(id: string): string {
  return `shelf-group-content-${id.replace(/[^A-Za-z0-9_-]/g, "_")}`;
}

/** 灯箱序列：当前筛选/排序下的可读图片（失效条目不参与，避免必然失败的空转）。 */
function imageItemsOf(items: ShelfItem[]): ShelfItem[] {
  return items.filter((item) => item.kind === "image" && item.exists_state !== "missing");
}

/** 文件夹卡「N 项」：统计当前已加载条目中位于该文件夹下的条目，未加载分页不计。 */
function folderChildCountOf(items: ShelfItem[], folder: ShelfItem): number {
  if (!folder.original_path) return 0;
  const base = folder.original_path.replace(/\\/g, "/").replace(/\/+$/, "");
  if (!base) return 0;
  return items.reduce((count, item) => {
    if (item.id === folder.id || !item.original_path) return count;
    const path = item.original_path.replace(/\\/g, "/");
    return path.startsWith(`${base}/`) ? count + 1 : count;
  }, 0);
}

export interface ShelfWorkspaceProps {
  active: boolean;
  /** 生产/预览统一依赖装配；预览不会拿到任何生产 bridge 引用。 */
  dependencies: ShelfDependencies;
}

/** 分区看板里「未分组」虚拟区域的 DOM 标识；Store 侧对应 `group_id = "none"`。 */
const UNGROUPED_BOARD_ID = "__none__";
const DEFAULT_SHELF_GROUP_ID = "shelf-default";
/** 拖入路由快照只保留最近几次，避免迟到载荷永久占内存。 */
const MAX_DROP_ROUTE_SNAPSHOTS = 8;

/**
 * 一次外部拖入的唯一目标。`onAccepted/onPayload` 只消费进入会话时拍下的快照，
 * 不再用迟到坐标命中「新 DOM」；分区失效时明确 reject，绝不静默回退默认分区。
 */
type ShelfExternalDropTarget =
  | { kind: "trash" }
  | { kind: "folder"; folderId: string }
  | { kind: "target"; targetId: string }
  | {
      kind: "group";
      /** 传给 Store/后端的逻辑分区；`"none"` 是显式未分组。 */
      groupId: string;
      /** 分区容器 `data-shelf-group-id` 的值，用于高亮。 */
      boardId: string;
      label: string;
      via: "hit" | "filter" | "default";
    }
  | { kind: "reject"; reason: string };

/** Purely visual: the resolved drop route is owned by the external drag handlers. */
function ShelfDropCue({ target, copy }: { target: string; copy: boolean }) {
  const cueRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const cue = cueRef.current;
    const zone = cue?.parentElement;
    const viewport = zone?.closest<HTMLElement>(".shelf-list");
    if (!cue || !zone || !viewport) return;
    const header = zone.querySelector<HTMLElement>(
      ":scope > .shelf-group-section-head, :scope > .shelf-section-head, :scope > .shelf-section--folders",
    );
    const label = cue.firstElementChild;
    const align = () => {
      const zoneRect = zone.getBoundingClientRect();
      const viewportRect = viewport.getBoundingClientRect();
      if (!viewportRect.height) return;
      const headerRect = header?.getBoundingClientRect();
      const origin = zoneRect.top + zone.clientTop - (zone === viewport ? zone.scrollTop : 0);
      const top = Math.max(zoneRect.top, viewportRect.top);
      const bottom = Math.min(zoneRect.bottom, viewportRect.bottom);
      const contentTop = Math.max(top, headerRect?.bottom ?? top);
      const half = (label?.getBoundingClientRect().height ?? 0) / 2 + 4;
      // Keep the badge clear of the section toolbar, including collapsed sections.
      const below = viewportRect.bottom - (headerRect?.bottom ?? top);
      const above = (headerRect?.top ?? top) - viewportRect.top;
      const center = bottom - contentTop >= 2 * half ? (contentTop + bottom) / 2
        : below >= 2 * half ? Math.max(top, headerRect?.bottom ?? top) + half
        : above >= 2 * half ? (headerRect?.top ?? top) - half : null;
      cue.style.setProperty("--shelf-cue-top", Math.max(0, (zone === viewport ? contentTop : top) - origin) + "px");
      cue.style.setProperty("--shelf-cue-height", Math.max(0, bottom - (zone === viewport ? contentTop : top)) + "px");
      cue.style.setProperty("--shelf-cue-label-y", (center ?? top) - origin + "px");
      cue.style.setProperty("--shelf-cue-label-visibility", center === null || bottom <= top ||
        (zone === viewport && bottom <= contentTop) ? "hidden" : "visible");
    };
    align();
    viewport.addEventListener("scroll", align, { passive: true });
    const observer = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(align);
    observer?.observe(zone);
    if (zone !== viewport) observer?.observe(viewport);
    if (header) observer?.observe(header);
    if (label) observer?.observe(label);
    return () => {
      observer?.disconnect();
      viewport.removeEventListener("scroll", align);
    };
  }, [target, copy]);
  return (
    <div ref={cueRef} className="shelf-drop-cue">
      <div className="shelf-drop-hint" role="status" aria-live="polite">
        <Upload size={16} strokeWidth={1.75} aria-hidden="true" />
        <span>{`松开后放入「${target}」`}</span>
        <em>{copy ? "复制副本" : "引用原文件"}</em>
      </div>
    </div>
  );
}

interface ShelfSavedDropReceipt {
  id: number;
  ids: string[];
  groupId: string;
}

/** 每批独立跟踪挂载、滚动和高亮生命周期。 */
const dropReceiptRowOwners = new WeakMap<HTMLElement, number>();

function ShelfDropReceiptFeedback({
  receipt,
  listRef,
  visible,
  expandGroup,
  expire,
}: {
  receipt: ShelfSavedDropReceipt;
  listRef: RefObject<HTMLDivElement | null>;
  visible: boolean;
  expandGroup: (groupId: string) => void;
  expire: (id: number) => void;
}) {
  useEffect(() => {
    const list = listRef.current;
    if (!visible || !list) {
      expire(receipt.id);
      return;
    }

    expandGroup(receipt.groupId || UNGROUPED_BOARD_ID);
    const pendingIds = new Set(receipt.ids);
    const highlighted = new Map<HTMLElement, number>();
    let didScroll = false;
    let waiting = true;
    const maybeExpire = () => {
      if (!waiting && highlighted.size === 0) expire(receipt.id);
    };
    const clearHighlight = (row: HTMLElement) => {
      const owners = dropReceiptRowOwners.get(row) ?? 0;
      if (owners > 1) {
        dropReceiptRowOwners.set(row, owners - 1);
      } else {
        dropReceiptRowOwners.delete(row);
        delete row.dataset.shelfDropSaved;
      }
    };
    const reveal = () => {
      if (!waiting) return;
      for (const row of list.querySelectorAll<HTMLElement>("[data-shelf-id]")) {
        const id = row.dataset.shelfId ?? "";
        if (highlighted.has(row) || !pendingIds.delete(id)) continue;
        if (!didScroll) {
          row.scrollIntoView?.({ block: "nearest", inline: "nearest" });
          didScroll = true;
        }
        dropReceiptRowOwners.set(row, (dropReceiptRowOwners.get(row) ?? 0) + 1);
        row.dataset.shelfDropSaved = "true";
        // 行挂载后才开始自身的高亮计时；等待加载不占用可见时长。
        highlighted.set(row, window.setTimeout(() => {
          highlighted.delete(row);
          clearHighlight(row);
          maybeExpire();
        }, 2400));
      }
      if (pendingIds.size === 0) stopWaiting();
    };
    const observer = new MutationObserver(reveal);
    const stopWaiting = () => {
      waiting = false;
      observer.disconnect();
      window.clearTimeout(waitTimer);
      maybeExpire();
    };
    // 筛选后始终不出现的条目不能无限维持观察器。
    const waitTimer = window.setTimeout(stopWaiting, 5000);
    observer.observe(list, { childList: true, subtree: true });
    reveal();
    return () => {
      waiting = false;
      observer.disconnect();
      window.clearTimeout(waitTimer);
      for (const [row, timer] of highlighted) {
        window.clearTimeout(timer);
        clearHighlight(row);
      }
    };
  }, [expandGroup, expire, listRef, receipt, visible]);
  return null;
}

export default function ShelfWorkspace({ active, dependencies }: ShelfWorkspaceProps) {
  const shelfStore = dependencies.store;
  const [browsingFolder, setBrowsingFolder] = useState<ShelfItem | null>(null);
  const [folderRelocating, setFolderRelocating] = useState(false);
  const folderBrowserEpochRef = useRef(0);
  const folderRelocatingRef = useRef(false);
  const folderWorkspaceMountedRef = useRef(false);
  const folderReturnRef = useRef<{ id: string; scrollTop: number } | null>(null);
  /** 所有字段读取走当前 Store（预览注入或生产全局），不在预览里替换全局 Store。 */
  const useShelfField = <T,>(selector: (state: ReturnType<typeof shelfStore.getState>) => T): T =>
    useStore(shelfStore, selector);
  const showToast = useUiStore((s) => s.showToast);
  const { t } = useLocale();
  const setTab = useUiStore((s) => s.setTab);
  // 胶囊模式下本页被整体隐藏（dock-app inert）：拖入事件必须让给胶囊面板
  const capsuleMode = useEdgeSnapStore((s) => isCapsuleMode(s.phase));
  // 完整面板在极简/紧凑模式下只是 CSS 隐藏、组件仍挂载（DeferredView 保活）：
  // 此时注册拖入消费者会让隐藏的暂存架抢走可见界面的文件拖入。
  const fullViewVisible = useFullViewVisible();
  const items = useShelfField((s) => s.items);
  const total = useShelfField((s) => s.total);
  const groups = useShelfField((s) => s.groups);
  const stats = useShelfField((s) => s.stats);
  const ungrouped = useShelfField((s) => s.ungrouped);
  const filter = useShelfField((s) => s.filter);
  const loading = useShelfField((s) => s.loading);
  const error = useShelfField((s) => s.error);
  const mutationSyncError = useShelfField((s) => s.mutationSyncError);
  const deletionBusy = useShelfField((s) => s.deletionBusy);
  const cleanupBusy = useShelfField((s) => s.cleanupBusy);
  const selectedIds = useShelfField((s) => s.selectedIds);
  const detailId = useShelfField((s) => s.detailId);
  const load = useShelfField((s) => s.load);
  const loadMore = useShelfField((s) => s.loadMore);
  const setFilter = useShelfField((s) => s.setFilter);
  const refreshMeta = useShelfField((s) => s.refreshMeta);
  const addPaths = useShelfField((s) => s.addPaths);
  const addLink = useShelfField((s) => s.addLink);
  const addText = useShelfField((s) => s.addText);
  const addFromClipboard = useShelfField((s) => s.addFromClipboard);
  const pasteCurrent = useShelfField((s) => s.pasteCurrent);
  const pasteScreenshotAction = useShelfField((s) => s.pasteScreenshot);
  const updateItem = useShelfField((s) => s.updateItem);
  const trashItems = useShelfField((s) => s.trashItems);
  const restoreTrash = useShelfField((s) => s.restoreTrash);
  const retryShelfSync = useShelfField((s) => s.retryShelfSync);
  const runCleanup = useShelfField((s) => s.runCleanup);
  const moveToGroup = useShelfField((s) => s.moveToGroup);
  const createGroup = useShelfField((s) => s.createGroup);
  const renameGroup = useShelfField((s) => s.renameGroup);
  const removeGroup = useShelfField((s) => s.removeGroup);
  const updateGroupAppearance = useShelfField((s) => s.updateGroupAppearance);
  const reorderGroups = useShelfField((s) => s.reorderGroups);
  const toggleSelect = useShelfField((s) => s.toggleSelect);
  const setSelection = useShelfField((s) => s.setSelection);
  const clearSelection = useShelfField((s) => s.clearSelection);
  const setDetail = useShelfField((s) => s.setDetail);
  const verifyExists = useShelfField((s) => s.verifyExists);
  const relocateItem = useShelfField((s) => s.relocateItem);

  const notifyShelfMutation = (
    result: ShelfMutationResult,
    action: "delete" | "clear",
  ) => {
    const feedback = shelfDeleteFeedback(result, action);
    showToast(feedback.message, {
      kind: feedback.kind,
      ...(!result.synced
        ? { action: { label: "重试同步", run: () => void retryShelfSync() } }
        : {}),
    });
  };

  const [dragOver, setDragOver] = useState(false);
  /** 当前拖入内容悬停在哪张文件夹卡片上（只用于高亮与落点提示）。 */
  const [dropFolderId, setDropFolderId] = useState<string | null>(null);
  /** 外部拖入命中的分区（`__none__` 表示未分组）；只影响该分区标题/边框高亮。 */
  const [externalGroupOverId, setExternalGroupOverId] = useState<string | null>(null);
  /**
   * 落点提示文本：仅在「松手会进入某个分区（命中或默认策略）」时非空。
   * 垃圾桶/文件夹卡片/投递目标各自有专属高亮，不再叠加整页提示。
   */
  const [dropHintTarget, setDropHintTarget] = useState<string | null>(null);
  /** 拖入/剪贴板添加的默认策略：引用优先（不偷偷复制占用磁盘），用户可显式切换。 */
  const [copyOnAdd, setCopyOnAdd] = useState(false);
  /** 主动粘贴当前剪贴板的在途闸：按钮与 Ctrl+V 共用，避免重复入队。 */
  const [pasteBusy, setPasteBusy] = useState(false);
  const pasteBusyRef = useRef(false);
  /** 资源管理器右键发送状态（HKCU 动词，仅展示与开关，不参与文件操作）。 */
  const [sendToEnabled, setSendToEnabled] = useState(false);
  const sendToBusyRef = useRef(false);
  const [linkDraft, setLinkDraft] = useState("");
  const [textDraft, setTextDraft] = useState(false);
  const [textValue, setTextValue] = useState("");
  const [linkOpen, setLinkOpen] = useState(false);
  const [clipOpen, setClipOpen] = useState(false);
  const [cleanupOpen, setCleanupOpen] = useState(false);
  /** 投递目标管理（工具面板「文件投递」共用同一份配置） */
  const [targetsOpen, setTargetsOpen] = useState(false);
  useLayoutEffect(() => {
    folderWorkspaceMountedRef.current = true;
    return () => {
      folderWorkspaceMountedRef.current = false;
      folderBrowserEpochRef.current += 1;
    };
  }, [active, capsuleMode, fullViewVisible, shelfStore, targetsOpen]);
  const [groupManagerOpen, setGroupManagerOpen] = useState(false);
  /** 分区看板独立分页：每个展开分区各取一页，避免用全局首屏 100 条冒充分区内容。 */
  interface GroupPageState {
    items: ShelfItem[];
    total: number;
    loading: boolean;
    error: string | null;
    hasMore: boolean;
  }
  const [groupPages, setGroupPages] = useState<Record<string, GroupPageState>>({});
  const groupPageSeqRef = useRef(0);
  /** 分区折叠状态（持久化到 localStorage）；折叠分区不加载内容，只保留标题与计数。 */
  const [collapsedGroups, setCollapsedGroups] = useState<Record<string, boolean>>(readCollapsedPref);
  /** 未分组区域独立分页：与各分区互不共享首屏数据。 */
  const [nonePage, setNonePage] = useState<GroupPageState>({
    items: [],
    total: 0,
    loading: false,
    error: null,
    hasMore: false,
  });
  /** 页面状态快照：折叠时保留缓存，展开按已加载条数刷新，不把分页深度打回第一页。 */
  const groupPagesRef = useRef(groupPages);
  useEffect(() => {
    groupPagesRef.current = groupPages;
  }, [groupPages]);
  const nonePageRef = useRef(nonePage);
  useEffect(() => {
    nonePageRef.current = nonePage;
  }, [nonePage]);
  /** 分区投递对话框当前作用的分区。 */
  const [deliveryGroup, setDeliveryGroup] = useState<ShelfGroup | null>(null);

  const toggleGroupCollapsed = (id: string) => {
    setCollapsedGroups((prev) => {
      const next = { ...prev, [id]: !prev[id] };
      writeCollapsedPref(next);
      return next;
    });
  };
  /** 目标管理里是否有未保存表单：外部定位请求必须先确认才能离开。 */
  const [targetsDirty, setTargetsDirty] = useState(false);
  /** 等待未保存确认的定位意图（已从全局 store 消费，取消后不会延迟执行）。 */
  const [locatePending, setLocatePending] = useState<GlobalSearchLocateIntent | null>(null);
  const [locateConfirm, setLocateConfirm] = useState(false);
  /** 目标不在当前一页时，用单条读取兜底显示详情。 */
  const [detailFallback, setDetailFallback] = useState<ShelfItem | null>(null);
  const locateRunSeq = useRef(0);
  const [clipboardEntries, setClipboardEntries] = useState<
    { id: string; kind: string; preview: string }[]
  >([]);
  const [confirmClear, setConfirmClear] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [batchLinkTargetIds, setBatchLinkTargetIds] = useState<string[] | null>(null);
  const [tagTargetIds, setTagTargetIds] = useState<string[] | null>(null);
  const [dedupOpen, setDedupOpen] = useState(false);
  const [rulesOpen, setRulesOpen] = useState(false);
  const [pendingDelete, setPendingDelete] = useState<PendingDelete | null>(null);
  const [cleanupPreview, setCleanupPreview] = useState<CleanupPreview | null>(null);
  const [confirmCleanup, setConfirmCleanup] = useState(false);
  /** dry-run 在途（与真实执行分开：预览按钮用它禁用，不误报「正在清理」）。 */
  const [cleanupPreviewBusy, setCleanupPreviewBusy] = useState(false);
  /** 同步闸：state 更新前的连点也不能重复发 dry-run。 */
  const cleanupPreviewInFlight = useRef(false);
  /** 预览代际：关闭面板/卸载后，迟到的 dry-run 结果不得弹确认框。 */
  const cleanupSeq = useRef(0);
  /** 反向转存（暂存架→收集箱）在途守卫：菜单项 disabled，防连点重复创建 */
  const [toInboxBusy, setToInboxBusy] = useState(false);
  /** 内嵌文件操作面板（移动/复制共享同一套面板，不做大模态） */
  const [fileOpRequest, setFileOpRequest] = useState<ShelfFileOpRequest | null>(null);
  const searchTimer = useRef<number | null>(null);
  /** 视图切换时保留暂存列表滚动位置（目标管理视图不渲染列表）。 */
  const listRef = useRef<HTMLDivElement>(null);
  const [dropReceipts, setDropReceipts] = useState<ShelfSavedDropReceipt[]>([]);
  const dropReceiptSeq = useRef(0);
  const showDropReceipt = useCallback((ids: string[] | undefined, groupId: string) => {
    if (!ids?.length) return;
    const receipt = { id: ++dropReceiptSeq.current, ids, groupId };
    setDropReceipts((current) => [...current, receipt]);
  }, []);
  const expireDropReceipt = useCallback((id: number) => {
    setDropReceipts((current) => current.filter((receipt) => receipt.id !== id));
  }, []);
  const expandDropGroup = useCallback((groupId: string) => {
    setCollapsedGroups((prev) => prev[groupId] ? { ...prev, [groupId]: false } : prev);
  }, []);
  const savedScroll = useRef(0);

  // ── 选择 / 视图 / 垃圾桶（本轮效率升级）──
  const [view, setView] = useState<ShelfViewMode>(readViewPref);
  const [gridSize, setGridSize] = useState<ShelfGridSize>(readGridSizePref);
  const [fileSort, setFileSort] = useState<ShelfFileSort>(readFileSortPref);
  /** 框选中的临时选择：不写入 store，松手后才提交，避免 pointermove 写持久状态。 */
  const [marqueePreview, setMarqueePreview] = useState<string[] | null>(null);
  const [focusId, setFocusId] = useState<string | null>(null);
  /** Shift 连选的锚点（普通点击/Ctrl 点击都会更新）。 */
  const anchorRef = useRef<string | null>(null);
  /** 灯箱：当前图片 id + 是否正在为「下一张」分页加载。 */
  const [lightboxId, setLightboxId] = useState<string | null>(null);
  const [lightboxLoading, setLightboxLoading] = useState(false);
  /** 外部文件拖到垃圾桶后的确认（preview 为 null 表示尚未检查完）。 */
  const [pendingRecycle, setPendingRecycle] = useState<{
    paths: string[];
    preview: ShelfRecyclePreview | null;
  } | null>(null);
  const [recycleBusy, setRecycleBusy] = useState(false);
  const [recyclePreviewBusy, setRecyclePreviewBusy] = useState(false);
  /** 外部拖拽经过垃圾桶：只在命中时高亮，不影响工具栏布局。 */
  const [externalTrashOver, setExternalTrashOver] = useState(false);
  const trashHitRef = useRef<HTMLDivElement | null>(null);
  /** 右键菜单：位置 + 本次作用的条目 ID（右键未选中条目时先改为单选）。
   *  `mode = "add"` 表示列表空白处的「更多添加方式」菜单，不作用于任何条目。 */
  const [contextMenu, setContextMenu] = useState<{
    x: number;
    y: number;
    ids: string[];
    mode: "items" | "add";
  } | null>(null);
  const selectedIdsRef = useRef(selectedIds);
  selectedIdsRef.current = selectedIds;
  const itemsRef = useRef(items);
  itemsRef.current = items;
  const dropTargetsRef = useRef<ShelfDropTarget[]>([]);

  useEffect(() => {
    writePref(SHELF_VIEW_KEY, view);
  }, [view]);
  useEffect(() => {
    writePref(SHELF_GRID_SIZE_KEY, gridSize);
  }, [gridSize]);

  useEffect(() => {
    writePref(SHELF_FILE_SORT_KEY, fileSort);
  }, [fileSort]);

  // 筛选/视图变化后，框选预览与焦点可能指向已不可见的条目：只清理失效引用。
  useEffect(() => {
    setMarqueePreview(null);
    setContextMenu(null);
    setFocusId((current) =>
      current && items.some((item) => item.id === current) ? current : null,
    );
  }, [filter.search, filter.kind, filter.group_id, filter.favorite_only, view, items]);

  /** 关闭清理面板：作废在途 dry-run，迟到的预览不得再弹确认框。 */
  const closeCleanupPanel = useCallback(() => {
    cleanupSeq.current += 1;
    setCleanupOpen(false);
    setCleanupPreview(null);
    setConfirmCleanup(false);
  }, []);

  // 兜底：其他路径关闭面板或组件卸载时，同样作废在途预览。
  useEffect(() => {
    if (!cleanupOpen) cleanupSeq.current += 1;
  }, [cleanupOpen]);
  useEffect(
    () => () => {
      cleanupSeq.current += 1;
    },
    [],
  );

  useEffect(() => {
    if (targetsOpen) {
      savedScroll.current = listRef.current?.scrollTop ?? savedScroll.current;
      // 进入目标管理立刻退出拖入态：此视图不接收文件。
      setDragOver(false);
    } else {
      const top = savedScroll.current;
      const raf = requestAnimationFrame(() => {
        if (listRef.current) listRef.current.scrollTop = top;
      });
      return () => cancelAnimationFrame(raf);
    }
  }, [targetsOpen]);

  // 初次进入：加载列表 + 分组/统计；随后批量核对引用存在性（当前一页）
  useEffect(() => {
    if (!active) return;
    void (async () => {
      await Promise.all([load(), refreshMeta()]);
      const ids = shelfStore
        .getState()
        .items.filter((i) => i.kind !== "link" && i.kind !== "text")
        .map((i) => i.id)
        .slice(0, 200);
      void verifyExists(ids);
    })();
  }, [active, load, refreshMeta, verifyExists, shelfStore]);

  // 全局搜索 / 胶囊最近暂存定位：必须先回到文件暂存架视图，再打开详情。
  // 目标管理有未保存表单时不能静默丢弃：弹确认，取消后意图已消费，不会延迟误执行。
  // 定位意图通过依赖装配订阅；预览的 locate 为空实现，不会消费生产 pendingLocate。
  const [pendingLocate, setPendingLocate] = useState<GlobalSearchLocateIntent | null>(null);
  useEffect(() => dependencies.locate.subscribe(setPendingLocate), [dependencies]);

  const runLocate = useCallback(
    async (intent: GlobalSearchLocateIntent) => {
      const seq = ++locateRunSeq.current;
      // 复位全部筛选（不只搜索词）：目标条目可能被类型/分组/收藏筛选挡住。
      // 同时等列表按新筛选加载完成：load 会用服务端结果收敛 detailId，
      // 若提前 setDetail，旧筛选结果会把刚设置的详情清掉。
      const f = shelfStore.getState().filter;
      const needReset = f.search || f.kind !== "all" || f.group_id !== "all" || f.favorite_only;
      if (needReset) {
        await setFilter({ search: "", kind: "all", group_id: "all", favorite_only: false });
      } else {
        // 无条件拉一次权威列表：可能在途的旧 load 会清掉不在当前页的 detailId。
        await load();
      }
      if (seq !== locateRunSeq.current) return; // 只执行最新一次合法定位
      setDetail(intent.id);
    },
    [load, setFilter, setDetail],
  );

  useEffect(() => {
    if (!pendingLocate || pendingLocate.category !== "shelf") return;
    const intent = pendingLocate;
    dependencies.locate.consume();
    if (targetsOpen && targetsDirty) {
      // 先不切视图：等用户确认；意图放在本地，取消即丢弃。
      setLocatePending(intent);
      setLocateConfirm(true);
      return;
    }
    if (targetsOpen) {
      setTargetsOpen(false);
      setTargetsDirty(false);
    }
    void runLocate(intent);
  }, [pendingLocate, targetsOpen, targetsDirty, dependencies, runLocate]);

  // 目标不在当前一页（或列表加载失败）时，用单条读取兜底显示详情；
  // 只读一条，不为了定位加载全部历史。
  useEffect(() => {
    if (!detailId) {
      setDetailFallback(null);
      return;
    }
    if (items.some((i) => i.id === detailId)) {
      setDetailFallback(null);
      return;
    }
    if (loading) return;
    let alive = true;
    void dependencies.files
      .getItem(detailId)
      .then((item) => {
        if (alive) setDetailFallback(item);
      })
      .catch((e) => {
        if (!alive) return;
        setDetailFallback(null);
        showToast(`无法打开暂存条目：${errorMessage(e)}`, { kind: "error" });
        setDetail(null);
      });
    return () => {
      alive = false;
    };
  }, [detailId, items, loading, showToast, setDetail, dependencies]);

  // 胶囊「文件投递 → 管理」的一次性意图：进入本页后展开投递目标面板。
  // 意图由依赖装配订阅；预览为空的订阅，不会打开生产目标管理。
  useEffect(
    () =>
      dependencies.dropTargets.subscribeManageRequest(() => {
        if (!dependencies.dropTargets.editable) return;
        setTargetsOpen(true);
        closeCleanupPanel();
      }),
    [dependencies, closeCleanupPanel],
  );

  // 最近投递目标：批量栏打开「文件操作」时才读取，避免每个暂存架视图都多一次 IPC。
  // 预览使用演示目标，不读取生产 useDropTargetsStore。
  const [dropTargets, setDropTargets] = useState<ShelfDropTarget[]>([]);
  dropTargetsRef.current = dropTargets;
  const loadDropTargets = useCallback(async () => {
    try {
      setDropTargets(await dependencies.dropTargets.list());
    } catch {
      setDropTargets([]);
    }
  }, [dependencies]);

  // 进入目标管理视图时读取目标列表，原生拖入按坐标命中目标卡片。
  useEffect(() => {
    if (!targetsOpen) return;
    void loadDropTargets();
  }, [targetsOpen, loadDropTargets]);

  // 目标列表实时订阅：生产跟随 store，预览为演示目标；预览不读取生产目标列表。
  useEffect(() => dependencies.dropTargets.subscribe(setDropTargets), [dependencies]);

  // 搜索输入去抖：输入框保留即时草稿，避免受控值与 250ms 去抖互相拉扯。
  const [searchDraft, setSearchDraft] = useState(filter.search ?? "");
  useEffect(() => {
    setSearchDraft(filter.search ?? "");
  }, [filter.search]);

  /**
   * 默认「全部」视图按分区展示：
   * - 文件夹只留在「固定文件夹」区，不进入分区内容流；
   * - 类型/收藏/搜索筛选时退回扁平文件区，避免分区与筛选语义互相冲突；
   * - 已知分区即使为空也显示标题与计数；未知 group_id 归入「未分组」。
   * 拖入落点解析也要读同一份口径（见 `showGroupBoardRef`），避免「以为落在
   * 分区、实际按扁平列表兜底」。
   */
  const showGroupBoard =
    groups.length > 0 &&
    filter.group_id === "all" &&
    filter.kind === "all" &&
    !filter.favorite_only &&
    !searchDraft.trim();

  const onSearchInput = useCallback(
    (v: string) => {
      if (searchTimer.current !== null) window.clearTimeout(searchTimer.current);
      searchTimer.current = window.setTimeout(() => {
        searchTimer.current = null;
        void setFilter({ search: v });
      }, 250);
    },
    [setFilter],
  );

  // 卸载时回收待执行的去抖：面板切走后不再写 store 筛选（旧输入不会迟到落地）
  useEffect(
    () => () => {
      if (searchTimer.current !== null) {
        window.clearTimeout(searchTimer.current);
        searchTimer.current = null;
      }
    },
    [],
  );

  /** addPaths 返回的合并结果（预检失败 + 后端失败已在 store 内汇总完毕）。 */
  const reportAdd = useCallback(
    (r: { added: number; failed: ShelfFailedEntry[] }, verb: string) => {
      const failed = r.failed ?? [];
      // 成功与失败并存：只发一条汇总，避免一次拖入刷 N 条错误 toast。
      if (r.added > 0 && failed.length > 0) {
        const first = failed[0];
        showToast(
          `${verb} ${r.added} 项，${failed.length} 项失败：${dropPathName(first.path)} — ${addFailureReason(first)}`,
          { kind: "warning" },
        );
        return;
      }
      if (r.added > 0) {
        showToast(`${verb} ${r.added} 项`, { kind: "success" });
        return;
      }
      if (failed.length > 0) {
        const first = failed[0];
        const more = failed.length > 1 ? `（共 ${failed.length} 项失败）` : "";
        showToast(`无法添加「${dropPathName(first.path)}」：${addFailureReason(first)}${more}`, {
          kind: "error",
        });
        return;
      }
      // 后端既没有成功也没有失败（空批次/全部被过滤）：不得静默当作成功。
      showToast("没有可添加的文件", { kind: "warning" });
    },
    [showToast],
  );

  /** 主动粘贴当前剪贴板的完整反馈：成功/部分失败/空/占用/不支持分别说明。 */
  const reportPaste = useCallback(
    (report: ShelfPasteReport) => {
      if (report.success) {
        const skipped = report.skipped > 0 ? `，跳过 ${report.skipped} 项重复或空路径` : "";
        const duplicates =
          report.duplicates > 0
            ? `，其中 ${report.duplicates} 项与已有条目重复`
            : "";
        if (report.failed.length > 0) {
          const first = report.failed[0];
          const detail = report.failed
            .slice(0, 3)
            .map((f) => `${dropPathName(f.path)}：${addFailureReason(f)}`)
            .join("；");
          showToast(
            `已粘贴 ${report.added.length} 项，${report.failed.length} 项失败：${dropPathName(first.path)} — ${addFailureReason(first)}${skipped}${duplicates}`,
            {
              kind: "warning",
              code: report.failed[0]?.code ?? undefined,
              detail,
            },
          );
        } else if (report.skipped > 0 || report.duplicates > 0) {
          showToast(`已粘贴 ${report.added.length} 项${skipped}${duplicates}`, {
            kind: "info",
          });
        } else {
          showToast(`已粘贴 ${report.added.length} 项到暂存架`, { kind: "success" });
        }
        return;
      }
      const code = report.code ?? "";
      if (code === "CLIPBOARD_BUSY") {
        showToast("剪贴板正被其他程序占用，请稍后重试", {
          kind: "warning",
          code,
        });
      } else if (code === "CLIPBOARD_EMPTY") {
        showToast("剪贴板没有可暂存的内容", { kind: "warning", code });
      } else if (code === "CLIPBOARD_CONTENT_TOO_LARGE") {
        showToast("剪贴板内容超过大小上限，请改用拖入或先保存为文件", {
          kind: "error",
          code,
        });
      } else if (code === "CLIPBOARD_UNSUPPORTED" || code === "CLIPBOARD_UNREADABLE") {
        showToast("当前剪贴板内容暂不支持暂存", { kind: "warning", code });
      } else if (code === "CLIPBOARD_NO_IMAGE") {
        showToast("当前剪贴板没有截图图片，请先截图再暂存", { kind: "warning", code });
      } else {
        const first = report.failed[0];
        showToast(
          first
            ? `粘贴失败：${addFailureReason(first)}`
            : "粘贴失败：未能读取或保存当前剪贴板",
          { kind: "error", code: code || undefined },
        );
      }
    },
    [showToast],
  );

  const pasteCurrentClipboard = useCallback(async () => {
    if (pasteBusyRef.current) return;
    pasteBusyRef.current = true;
    setPasteBusy(true);
    try {
      const { report } = await pasteCurrent(copyOnAdd ? "managed" : "reference", null);
      reportPaste(report);
    } catch (e) {
      showToast(`粘贴失败：${errorMessage(e)}`, { kind: "error" });
    } finally {
      pasteBusyRef.current = false;
      setPasteBusy(false);
    }
  }, [copyOnAdd, pasteCurrent, reportPaste, showToast]);

  /** 截图/剪贴板图片专用入口：只保存图片字节，不偷存文本或文件。 */
  const pasteScreenshot = useCallback(async () => {
    if (pasteBusyRef.current) return;
    pasteBusyRef.current = true;
    setPasteBusy(true);
    try {
      const { report } = await pasteScreenshotAction();
      reportPaste(report);
    } catch (e) {
      showToast(`暂存截图失败：${errorMessage(e)}`, { kind: "error" });
    } finally {
      pasteBusyRef.current = false;
      setPasteBusy(false);
    }
  }, [pasteScreenshotAction, reportPaste, showToast]);

  useEffect(() => {
    let alive = true;
    void dependencies.system
      .sendToStatus()
      .then((status) => {
        if (alive) setSendToEnabled(status.enabled);
      })
      .catch(() => {
        // 非 Windows / 注册表不可读：保持关闭展示，不冒充已启用。
      });
    return () => {
      alive = false;
    };
  }, [dependencies]);

  const toggleSendTo = useCallback(async () => {
    if (sendToBusyRef.current) return;
    sendToBusyRef.current = true;
    try {
      const status = await dependencies.system.sendToStatus();
      if (status.enabled) {
        await dependencies.system.sendToDisable();
        setSendToEnabled(false);
        showToast("已停用资源管理器右键发送", { kind: "success" });
      } else {
        const next = await dependencies.system.sendToEnable();
        setSendToEnabled(next.enabled);
        showToast(
          next.enabled
            ? "已启用：在资源管理器右键文件/文件夹即可发送到 Task Dock"
            : "右键菜单已写入，但状态校验未通过，请重启资源管理器后重试",
          { kind: next.enabled ? "success" : "warning" },
        );
      }
    } catch (e) {
      showToast(`更新右键发送失败：${errorMessage(e)}`, { kind: "error" });
    } finally {
      sendToBusyRef.current = false;
    }
  }, [dependencies, showToast]);

  // 全局热键 / 资源管理器发送到：后台入库完成后刷新并给出计数反馈。
  // 预览的 events 为空订阅，不监听生产事件。
  useEffect(
    () =>
      dependencies.events.subscribeCollected((payload) => {
        const event = payload as ShelfCollectedEvent;
        // 后台收集不经过本页命令；刷新完整列表与统计，避免只在下次手动刷新时出现。
        void shelfStore.getState().load({ silent: true }).catch(() => {});
        void shelfStore.getState().refreshMeta().catch(() => {});
        const prefix =
          event.source === "sendto" ? "已从资源管理器暂存" : "已收集当前剪贴板";
        const skipped = event.skipped > 0 ? `，跳过 ${event.skipped} 项` : "";
        const duplicates =
          (event.duplicates ?? 0) > 0
            ? `，其中 ${event.duplicates} 项与已有条目重复`
            : "";
        if (event.success && event.failed === 0) {
          showToast(`${prefix} ${event.added} 项${skipped}${duplicates}`, {
            kind: event.skipped > 0 || (event.duplicates ?? 0) > 0 ? "info" : "success",
          });
          return;
        }
        if (event.success) {
          showToast(
            `${prefix} ${event.added} 项，${event.failed} 项失败${skipped}${duplicates}`,
            { kind: "warning", code: event.code ?? undefined },
          );
          return;
        }
        if (event.code === "CLIPBOARD_BUSY") {
          showToast("剪贴板正被其他程序占用，请稍后重试", {
            kind: "warning",
            code: event.code,
          });
        } else if (event.code === "CLIPBOARD_EMPTY") {
          showToast("剪贴板没有可暂存的内容", {
            kind: "warning",
            code: event.code,
          });
        } else {
          showToast("收集失败：未能读取或保存内容", {
            kind: "error",
            code: event.code ?? undefined,
          });
        }
      }),
    [dependencies, shelfStore, showToast],
  );

  // Ctrl+V 只在暂存架真实可见、无弹出表单/确认框时生效；编辑控件由守卫放行。
  // 预览的 shortcuts 为空实现，不注册 window 监听。
  useEffect(() => {
    if (!active || !fullViewVisible || capsuleMode || targetsOpen) return;
    if (
      linkOpen ||
      textDraft ||
      clipOpen ||
      cleanupOpen ||
      confirmClear ||
      confirmDelete ||
      confirmCleanup ||
      locateConfirm
    ) {
      return;
    }
    return dependencies.shortcuts.registerPaste(() => {
      void pasteCurrentClipboard();
    });
  }, [
    active,
    dependencies,
    fullViewVisible,
    capsuleMode,
    targetsOpen,
    linkOpen,
    textDraft,
    clipOpen,
    cleanupOpen,
    confirmClear,
    confirmDelete,
    confirmCleanup,
    locateConfirm,
    pasteCurrentClipboard,
  ]);

  // ── OS 文件拖入（统一拖放分发，仅本页签真实可见时认领；随卸载释放）──
  // 不用 `onDragDropEvent` 直接订阅：胶囊「文件投递」也在争用同一条 Webview 事件，
  // 由 `lib/fileDrop` 统一仲裁，一次拖入只会有一个面板处理。
  // `copyOnAdd` / `targetsOpen` 用 ref 读取而不是 effect 依赖：拖拽会话中途切换
  // 添加方式或进出目标管理视图都不应重新注册消费者（重注册会清空 owner，
  // 正在进行的拖入随即丢失）。
  const copyOnAddRef = useRef(copyOnAdd);
  useEffect(() => {
    copyOnAddRef.current = copyOnAdd;
  }, [copyOnAdd]);
  const targetsOpenRef = useRef(targetsOpen);
  useEffect(() => {
    targetsOpenRef.current = targetsOpen;
  }, [targetsOpen]);
  /**
   * 拖入会话只能读快照：分区列表、筛选和看板可见性都可能在拖拽中途变化。
   * 依赖这些值的 effect 会重注册消费者并丢掉进行中的会话，所以统一走 ref。
   */
  const groupsRef = useRef(groups);
  useEffect(() => {
    groupsRef.current = groups;
  }, [groups]);
  const filterRef = useRef(filter);
  useEffect(() => {
    filterRef.current = filter;
  }, [filter]);
  const showGroupBoardRef = useRef(showGroupBoard);
  useEffect(() => {
    showGroupBoardRef.current = showGroupBoard;
  }, [showGroupBoard]);

  /** operationId → 进入会话时拍下的落点。只保留最近 N 条，卸载即清空。 */
  const dropRouteSnapshots = useRef(
    new Map<string, { target: ShelfExternalDropTarget; at: number }>(),
  );
  const rememberDropRoute = useCallback(
    (operationId: string, target: ShelfExternalDropTarget) => {
      const snapshots = dropRouteSnapshots.current;
      snapshots.delete(operationId);
      snapshots.set(operationId, { target, at: Date.now() });
      while (snapshots.size > MAX_DROP_ROUTE_SNAPSHOTS) {
        const oldest = snapshots.keys().next().value;
        if (oldest === undefined) break;
        snapshots.delete(oldest);
      }
    },
    [],
  );
  const takeDropRoute = useCallback(
    (operationId: string): ShelfExternalDropTarget | null => {
      const snapshots = dropRouteSnapshots.current;
      const hit = snapshots.get(operationId) ?? null;
      snapshots.delete(operationId);
      return hit?.target ?? null;
    },
    [],
  );
  useEffect(() => () => dropRouteSnapshots.current.clear(), []);

  /** 目标管理视图里的卡片悬停高亮（投递落点），与整页暂存高亮互斥。 */
  const [overTargetId, setOverTargetId] = useState<string | null>(null);
  const overTargetRef = useRef<string | null>(null);
  const setOverTarget = useCallback((id: string | null) => {
    // over 是高频事件：只在实际换卡时触发渲染
    if (overTargetRef.current === id) return;
    overTargetRef.current = id;
    setOverTargetId(id);
  }, []);
  /** 目标管理视图内是否正有拖入会话：驱动「松手即投递/暂存」提示条。 */
  const [targetsDragging, setTargetsDragging] = useState(false);

  /**
   * 一次原生拖入会话只允许执行一个动作（投递或暂存）。
   * fileDrop 在 drop 后已结束会话，这里再兜一层：重复/迟到的 drop 不得
   * 重复投递或重复暂存；新会话必须由 enter（或 enter 未认领时的 over）开启。
   */
  const dropSession = useRef({ active: false, handled: false });

  /** 只命中「当前配置仍存在的目标卡片」；刚被删除的入口不接收投递。 */
  const hitTarget = useCallback((point: DropPoint): string | null => {
    const id = dropTargetAt(point);
    if (!id) return null;
    return dropTargetsRef.current.some((t) => t.id === id) ? id : null;
  }, []);

  /** 悬停高亮的唯一入口：每次都用当前坐标重新命中，卡片与轻量提示互斥。 */
  const applyTargetOver = useCallback(
    (point: DropPoint | null) => {
      if (!point || !targetsOpenRef.current) {
        setOverTarget(null);
        return;
      }
      setOverTarget(hitTarget(point));
    },
    [hitTarget, setOverTarget],
  );

  /**
   * 文件夹条目本身也是落点：卡片带 `data-shelf-folder`（值 = 条目 id）。
   * 只接受真实存在、带原路径的文件夹引用；失效/托管/文本类一律不认。
   */
  const hitFolder = useCallback((point: DropPoint): ShelfItem | null => {
    const id = dropTargetAt(point, "data-shelf-folder");
    if (!id) return null;
    const item = itemsRef.current.find((i) => i.id === id);
    if (!item || item.kind !== "folder" || !item.original_path) return null;
    if (item.exists_state === "missing") return null;
    return item;
  }, []);

  /** 文件夹卡片的悬停高亮：与轻量落点提示互斥，一次只给一个落点形态。 */
  const applyFolderOver = useCallback(
    (point: DropPoint | null) => {
      if (!point || targetsOpenRef.current) {
        setDropFolderId(null);
        return;
      }
      setDropFolderId(hitFolder(point)?.id ?? null);
    },
    [hitFolder],
  );

  /** 放入文件夹的结果反馈：成功/同名跳过/部分失败都给出真实计数，不粉饰。 */
  const reportFolderDrop = useCallback(
    (report: ShelfDropReport, folderName: string) => {
      const parts: string[] = [];
      if (report.success > 0) parts.push(`已复制 ${report.success} 项到「${folderName}」`);
      if (report.skipped > 0) parts.push(`${report.skipped} 项已跳过（同名或已在目标目录）`);
      if (report.failed > 0) parts.push(`${report.failed} 项失败`);
      if (report.partial > 0) parts.push(`${report.partial} 项部分完成`);
      if (parts.length === 0) parts.push(`没有可复制的文件，目录「${folderName}」未变化`);
      showToast(parts.join("，"), {
        kind: report.failed > 0 || report.partial > 0 ? "warning" : "success",
      });
    },
    [showToast],
  );

  /** 本地路径通道：复制进文件夹（源文件与暂存记录保持不变）。 */
  const deliverPathsToFolder = useCallback(
    async (folder: ShelfItem, paths: string[]) => {
      const dir = folder.original_path;
      if (!dir) return;
      try {
        const report = await dependencies.files.dropPathsToDirectory(dir, paths);
        reportFolderDrop(report, folder.display_name);
      } catch (e) {
        showToast(`放入文件夹失败：${errorMessage(e)}`, { kind: "error" });
      }
    },
    [dependencies, reportFolderDrop, showToast],
  );

  /** 通用拖入通道（图片字节/虚拟文件）：内容已在后端暂存区，只提交 operationId。 */
  const deliverOperationToFolder = useCallback(
    async (folder: ShelfItem, operationId: string) => {
      const dir = folder.original_path;
      if (!dir) return;
      try {
        const report = await dependencies.files.commitPayloadToDirectory(operationId, dir);
        reportFolderDrop(report, folder.display_name);
      } catch (e) {
        showToast(`放入文件夹失败：${errorMessage(e)}`, { kind: "error" });
      }
    },
    [dependencies, reportFolderDrop, showToast],
  );

  /**
   * 图片链接通道：浏览器（含 ChatGPT 网页端）常只给 HTML/URL，没有本地文件。
   * 用户把图片拖到文件夹卡片 = 明确的「保存这张图」，后端下载一次并按实际字节落盘。
   */
  const deliverImageUrlToFolder = useCallback(
    async (folder: ShelfItem, url: string) => {
      const dir = folder.original_path;
      if (!dir) return;
      // 下载有网络耗时：先给一次明确反馈，避免「松手后什么都没发生」。
      showToast(`正在保存图片到「${folder.display_name}」…`, { kind: "info" });
      try {
        const report = await dependencies.files.downloadImageToDirectory(dir, url);
        reportFolderDrop(report, folder.display_name);
      } catch (e) {
        showToast(`保存图片失败：${errorMessage(e)}`, { kind: "error" });
      }
    },
    [dependencies, reportFolderDrop, showToast],
  );

  /**
   * 网页文件链接 → 文件夹卡片：路径带明确文件后缀（pdf/zip/docx…）时，
   * 视为「下载这个文件」的明确意图，由后端下载一次再写入该目录。
   */
  const deliverFileUrlToFolder = useCallback(
    async (folder: ShelfItem, url: string) => {
      const dir = folder.original_path;
      if (!dir) return;
      showToast(`正在下载文件到「${folder.display_name}」…`, { kind: "info" });
      try {
        const report = await dependencies.files.downloadFileToDirectory(dir, url);
        reportFolderDrop(report, folder.display_name);
      } catch (e) {
        showToast(`下载文件失败：${errorMessage(e)}`, { kind: "error" });
      }
    },
    [dependencies, reportFolderDrop, showToast],
  );

  /**
   * 拖到暂存架根（不是文件夹卡片/投递目标）的网页图片：浏览器只给 URL/HTML，
   * 不能像普通链接一样只存一条 URL；下载并校验后作为受管原图新增条目。
   */
  const deliverImageUrlToShelf = useCallback(
    async (url: string, groupId: string) => {
      showToast("正在保存图片到暂存架…", { kind: "info" });
      try {
        const report = await dependencies.files.downloadImageToDirectory("", url, groupId);
        if (report.success <= 0) {
          const first = (report.entries ?? []).find((entry) => entry.status !== "ok");
          throw new Error(first?.reason || "图片未保存到暂存架");
        }
        await Promise.all([load({ silent: true }), refreshMeta()]);
        const batchId = report.batch_id;
        if (report.target_id === "shelf-root" && batchId?.startsWith("url-image-") && report.entries?.some((entry) => entry.status === "ok")) {
          const id = batchId.slice("url-image-".length);
          if (id) showDropReceipt([id], groupId);
        }
        showToast("已保存图片到暂存架", { kind: "success" });
      } catch (e) {
        showToast(`保存图片失败：${errorMessage(e)}`, { kind: "error" });
      }
    },
    [dependencies, load, refreshMeta, showDropReceipt, showToast],
  );

  /** 暂存动作：原始路径直接交给 addPaths，与工具条/选择器同一口径。 */
  const stageDropped = useCallback(
    (paths: string[], groupId: string) => {
      addPaths(paths, copyOnAddRef.current ? "managed" : "reference", "drag", groupId)
        .then((r) => {
          reportAdd(r, "已暂存");
          showDropReceipt(r.addedIds, groupId);
        })
        .catch((e) => showToast(`暂存拖入文件失败：${errorMessage(e)}`, { kind: "error" }));
    },
    [addPaths, reportAdd, showDropReceipt, showToast],
  );

  /** 投递动作：可用性兜底在依赖装配内统一处理；结果条由 store 驱动。 */
  const deliverDropped = useCallback(
    async (targetId: string, paths: string[]) => {
      const result = await dependencies.dropTargets.deliver(targetId, paths);
      if (result.kind === "blocked") {
        showToast(result.reason, { kind: "error" });
        return;
      }
      if (result.kind === "error") {
        showToast(`投递失败：${result.message}`, { kind: "error" });
        return;
      }
      // 失败/部分完成必须显式提示（结果条在目标卡片下方，首次可能收起）。
      const { report, targetName } = result;
      if (report.failed > 0 || report.partial > 0) {
        const parts: string[] = [];
        if (report.failed > 0) parts.push(`${report.failed} 项失败`);
        if (report.partial > 0) parts.push(`${report.partial} 项部分完成`);
        showToast(`投递到「${targetName}」：${parts.join("、")}，详情见目标卡片下方结果`, {
          kind: "warning",
        });
      }
    },
    [showToast],
  );

  /**
   * 拖入内容的类型探测（原生桥）：只驱动提示与「能否投递到文件夹」，
   * 松手落点仍由坐标命中决定。桥未给出探测时为 null，交互保持原样。
   */
  const [dropProbe, setDropProbe] = useState<DragProbe | null>(null);
  /** 当前拖入内容不能变成真实文件（链接/文本/未识别）：目标卡片不给投递承诺。 */
  const dropBlocked = Boolean(targetsDragging && dropProbe && !dropProbe.canDirectory);

  /** 暂存一次拖入会话：内容已在后端暂存区，前端只传 operationId 与目标分区。 */
  const stageOperation = useCallback(
    (operationId: string, groupId: string) => {
      shelfStore
        .getState()
        .commitDragPayload(operationId, copyOnAddRef.current ? "managed" : "reference", groupId)
        .then((r) => {
          reportAdd(r, "已暂存");
          showDropReceipt(r.addedIds, groupId);
        })
        .catch((e) => showToast(`暂存拖入内容失败：${errorMessage(e)}`, { kind: "error" }));
    },
    [reportAdd, shelfStore, showDropReceipt, showToast],
  );

  /** 投递一次拖入会话到目标目录（虚拟文件/图片字节）：兜底与 deliverToTarget 一致。 */
  const deliverOperation = useCallback(
    async (targetId: string, operationId: string, count: number) => {
      const result = await dependencies.dropTargets.deliverOperation(
        targetId,
        operationId,
        count,
      );
      if (result.kind === "blocked") {
        showToast(result.reason, { kind: "error" });
        void discardOperation(operationId, "directory-blocked");
        return;
      }
      if (result.kind === "error") {
        showToast(`投递失败：${result.message}`, { kind: "error" });
        void discardOperation(operationId, "directory-error");
        return;
      }
      const { report, targetName } = result;
      if (report.failed > 0 || report.partial > 0) {
        const parts: string[] = [];
        if (report.failed > 0) parts.push(`${report.failed} 项失败`);
        if (report.partial > 0) parts.push(`${report.partial} 项部分完成`);
        showToast(`投递到「${targetName}」：${parts.join("、")}，详情见目标卡片下方结果`, {
          kind: "warning",
        });
      }
    },
    [showToast],
  );

  /**
   * 网页图片 → 投递目标卡片：按 URL 下载一次再写入目标目录。
   * 结果条与在途守卫由 `useDropTargetsStore.saveImage` 统一维护。
   */
  const deliverImageUrlToTarget = useCallback(
    async (targetId: string, url: string) => {
      try {
        await dependencies.dropTargets.saveImageTo(targetId, url);
      } catch (e) {
        showToast(`保存图片失败：${errorMessage(e)}`, { kind: "error" });
      }
    },
    [dependencies, showToast],
  );

  /**
   * 网页文件链接 → 投递目标卡片：与图片同一套在途守卫与结果条，
   * 只是换成文件下载器（后缀清单 + 拒绝网页响应）。
   */
  const deliverFileUrlToTarget = useCallback(
    async (targetId: string, url: string) => {
      try {
        await dependencies.dropTargets.saveFileTo(targetId, url);
      } catch (e) {
        showToast(`下载文件失败：${errorMessage(e)}`, { kind: "error" });
      }
    },
    [showToast],
  );

  /**
   * 通用拖入载荷路由（原生桥通道）：与路径通道同一套命中——
   * 垃圾桶 → 文件夹卡片 → 投递目标（仅目标视图）→ 可见分区；
   * 分区广播的本地路径/虚拟内容/网页图片分别写入同一 groupId，不默认落根。
   */
  const pointInTrash = useCallback((point: DropPoint | null) => {
    if (!point) return false;
    const rect = trashHitRef.current?.getBoundingClientRect();
    // 未布局/隐藏（宽高为 0）时不能把左上角 (0,0) 当成垃圾桶命中。
    if (!rect || rect.width <= 0 || rect.height <= 0) return false;
    // 命中区比图标外扩 10px（只影响命中与高亮，不改变工具栏布局）。
    const pad = 10;
    return (
      point.x >= rect.left - pad &&
      point.x <= rect.right + pad &&
      point.y >= rect.top - pad &&
      point.y <= rect.bottom + pad
    );
  }, []);

  /** 垃圾桶外扩容差后的矩形（Alt 内部拖动共用同一命中口径）。 */
  const trashHitRect = useCallback((): DOMRect | null => {
    const rect = trashHitRef.current?.getBoundingClientRect();
    if (!rect || rect.width <= 0 || rect.height <= 0) return null;
    const pad = 10;
    return new DOMRect(
      rect.left - pad,
      rect.top - pad,
      rect.width + pad * 2,
      rect.height + pad * 2,
    );
  }, []);

  /**
   * 默认暂存目标：看板可见时是 `shelf-default`，单分区筛选时跟随当前筛选，
   * `none` 才是未分组。绝不把 `all` 当成一个真实分区 ID 传给后端。
   */
  const defaultGroupTarget = useCallback((): Extract<ShelfExternalDropTarget, { kind: "group" }> => {
    const current = filterRef.current.group_id;
    if (current === "none") {
      return {
        kind: "group",
        groupId: "none",
        boardId: UNGROUPED_BOARD_ID,
        label: "未分组",
        via: "filter",
      };
    }
    if (current !== "all") {
      const group = groupsRef.current.find((g) => g.id === current);
      if (group) {
        return {
          kind: "group",
          groupId: group.id,
          boardId: group.id,
          label: group.name,
          via: "filter",
        };
      }
    }
    const fallback = groupsRef.current.find((g) => g.id === DEFAULT_SHELF_GROUP_ID);
    return {
      kind: "group",
      groupId: DEFAULT_SHELF_GROUP_ID,
      boardId: DEFAULT_SHELF_GROUP_ID,
      label: fallback?.name ?? "默认暂存",
      via: "default",
    };
  }, []);

  /**
   * 外部拖入的唯一落点解析（优先级与视觉提示共用，不各写一套）：
   * 垃圾桶 → 文件夹卡片 → 投递目标（仅目标视图）→ 可见分区 → 当前筛选/默认暂存。
   * 命中已失效的分区元素时明确 reject，绝不静默回退默认分区。
   */
  const resolveExternalDropTarget = useCallback(
    (point: DropPoint | null): ShelfExternalDropTarget => {
      if (point && pointInTrash(point)) return { kind: "trash" };
      const folder = point ? hitFolder(point) : null;
      if (folder) return { kind: "folder", folderId: folder.id };
      if (targetsOpenRef.current) {
        const targetId = point ? hitTarget(point) : null;
        if (targetId) return { kind: "target", targetId };
        return defaultGroupTarget();
      }
      if (point) {
        const boardId = dropTargetAt(point, "data-shelf-group-id");
        if (boardId) {
          if (boardId === UNGROUPED_BOARD_ID) {
            if (!showGroupBoardRef.current) {
              return { kind: "reject", reason: "目标分区域已不存在，未暂存任何内容" };
            }
            return {
              kind: "group",
              groupId: "none",
              boardId: UNGROUPED_BOARD_ID,
              label: "未分组",
              via: "hit",
            };
          }
          const group = groupsRef.current.find((g) => g.id === boardId);
          if (!group) {
            return { kind: "reject", reason: "目标分区已不存在，未暂存任何内容" };
          }
          return {
            kind: "group",
            groupId: group.id,
            boardId: group.id,
            label: group.name,
            via: "hit",
          };
        }
      }
      return defaultGroupTarget();
    },
    [defaultGroupTarget, hitFolder, hitTarget, pointInTrash],
  );

  /**
   * 提交前复核快照：目标目录/分区可能已被删除或筛掉。
   * `via=default` 允许分区列表尚未加载的场景（此时后端仍解析默认分区）。
   */
  const externalDropTargetValid = useCallback((target: ShelfExternalDropTarget): boolean => {
    switch (target.kind) {
      case "trash":
        return true;
      case "folder": {
        const folder = itemsRef.current.find((item) => item.id === target.folderId);
        return Boolean(
          folder && folder.kind === "folder" && folder.original_path && folder.exists_state !== "missing",
        );
      }
      case "target":
        return dropTargetsRef.current.some((t) => t.id === target.targetId);
      case "group": {
        // 「未分组」是 SQL NULL 的虚拟区域，永远存在；其余分区必须仍在列表里。
        if (target.groupId === "none") return true;
        if (target.via === "default") return true;
        return groupsRef.current.some((g) => g.id === target.groupId);
      }
      case "reject":
        return false;
    }
    return false;
  }, []);
  /** 外部拖入高亮与提交使用同一个落点解析，但视觉层不参与命中。 */
  const applyExternalOver = useCallback(
    (point: DropPoint | null) => {
      if (targetsOpenRef.current) {
        setExternalGroupOverId(null);
        setDropHintTarget(null);
        return;
      }
      const target = resolveExternalDropTarget(point);
      if (target.kind === "group") {
        // via=filter 时看板不可见；由文件内容区显示真实落点。
        setExternalGroupOverId(showGroupBoardRef.current ? target.boardId : null);
        setDropHintTarget(target.label);
        return;
      }
      setExternalGroupOverId(null);
      setDropHintTarget(null);
    },
    [resolveExternalDropTarget],
  );

  /** 拖拽中途分区被删除：立即撤掉高亮/提示，不继续承诺一个已失效的落点。 */
  useEffect(() => {
    if (!dropSession.current.active) return;
    if (!externalGroupOverId || externalGroupOverId === UNGROUPED_BOARD_ID) return;
    if (groups.some((group) => group.id === externalGroupOverId)) return;
    setExternalGroupOverId(null);
    setDropHintTarget(null);
  }, [groups, externalGroupOverId]);

  /** 外部真实文件 → 回收站：先只读预览，确认前不删除任何文件。 */
  const requestRecycle = useCallback(
    async (paths: string[]) => {
      if (paths.length === 0) return;
      setRecyclePreviewBusy(true);
      try {
        const preview = await dependencies.files.recyclePreview(paths);
        if (preview.ready === 0) {
          const first = preview.entries.find((entry) => entry.status === "blocked");
          showToast(`无法移到回收站：${first?.reason ?? "没有可删除的本地文件"}`, {
            kind: "error",
          });
          return;
        }
        setPendingRecycle({ paths, preview });
      } catch (e) {
        showToast(`检查待删除文件失败：${errorMessage(e)}`, { kind: "error" });
      } finally {
        setRecyclePreviewBusy(false);
      }
    },
    [showToast],
  );

  const routeDropPayload = useCallback(
    (
      payload: DragPayloadView,
      point: DropPoint | null,
      meta: DropPayloadMeta,
      snapshot: ShelfExternalDropTarget | null = null,
    ) => {
      // 优先消费进入会话时拍下的落点；缺失快照时才用本次坐标重新解析。
      const target = snapshot ?? resolveExternalDropTarget(point);
      const rejectDrop = (message: string, reason: string) => {
        showToast(message, { kind: "warning" });
        void discardOperation(meta.operationId, reason);
      };
      if (target.kind === "reject") {
        rejectDrop(target.reason, "drop-target-rejected");
        return;
      }
      // 快照在提交前复核：目录/分区被删除时明确拒绝，不悄悄换落点。
      if (!externalDropTargetValid(target)) {
        rejectDrop("落点已失效（目标目录或分区可能已被删除），未暂存任何内容", "drop-target-stale");
        return;
      }
      // 垃圾桶优先于投递目标与暂存：一次拖入只执行删除，绝不「删完又暂存」。
      if (target.kind === "trash") {
        if (payload.kind === "local-files") {
          void discardOperation(meta.operationId, "trash-delegated");
          void requestRecycle(payload.paths);
          return;
        }
        // 链接/文本/虚拟内容没有可安全删除的本地原文件：明确拒绝，不留孤立副本。
        showToast(
          "垃圾桶只接受真实本地文件；链接、文本与虚拟内容不会删除任何文件",
          { kind: "warning" },
        );
        void discardOperation(meta.operationId, "trash-unsupported-kind");
        return;
      }
      // 未识别内容先按后端原因拒绝：它既不能投递也不能放进文件夹，提示不能被
      // 「不能放进文件夹」这种针对链接/文本的文案覆盖。
      if (payload.kind === "unsupported") {
        // 后端原因是已脱敏的人读说明（只有格式名/计数）；有就展示具体原因。
        showToast(
          payload.reason.trim() || "无法识别拖入内容，未暂存任何东西",
          { kind: "error" },
        );
        void discardOperation(meta.operationId, "unsupported");
        return;
      }
      // 文件夹卡片（列表内的真实目录）同样是一个落点：命中即复制进该目录，
      // 不再走「暂存到暂存架根」。与目标卡片一样，链接/文本不隐式生成文件。
      if (target.kind === "folder") {
        const folder = itemsRef.current.find((item) => item.id === target.folderId) ?? null;
        if (!folder) {
          rejectDrop("目标文件夹已失效，未暂存任何内容", "folder-stale");
          return;
        }
        // 网页图片：浏览器多数只给 HTML/URL（CDN 地址常无扩展名，如 ChatGPT 生成图），
        // 没有本地文件；拖到文件夹卡片视为明确的保存意图，由后端下载一次并落盘。
        const imageUrl = imageUrlOf(payload);
        if (imageUrl) {
          void discardOperation(meta.operationId, "folder-image-url");
          void deliverImageUrlToFolder(folder, imageUrl);
          return;
        }
        // 明确带文件后缀的链接（pdf/zip/docx…）：下载后落盘，不写成 .url/.txt。
        const fileUrl = fileUrlOf(payload);
        if (fileUrl) {
          void discardOperation(meta.operationId, "folder-file-url");
          void deliverFileUrlToFolder(folder, fileUrl);
          return;
        }
        if (!canDropToDirectory(payload)) {
          showToast("此内容不能放进文件夹；链接与文本不会自动生成文件", { kind: "warning" });
          void discardOperation(meta.operationId, "folder-kind-rejected");
          return;
        }
        if (payload.kind === "local-files") {
          void discardOperation(meta.operationId, "folder-delegated");
          void deliverPathsToFolder(folder, payload.paths);
          return;
        }
        void deliverOperationToFolder(folder, meta.operationId);
        return;
      }
      if (target.kind === "target") {
        const targetId = target.targetId;
        // 网页图片同样可以投递：浏览器只给 HTML/URL，后端下载一次再写入目标目录。
        const targetImageUrl = imageUrlOf(payload);
        if (targetImageUrl) {
          void discardOperation(meta.operationId, "directory-image-url");
          void deliverImageUrlToTarget(targetId, targetImageUrl);
          return;
        }
        const targetFileUrl = fileUrlOf(payload);
        if (targetFileUrl) {
          void discardOperation(meta.operationId, "directory-file-url");
          void deliverFileUrlToTarget(targetId, targetFileUrl);
          return;
        }
        if (!canDropToDirectory(payload)) {
          // 链接/文本绝不隐式写成文件，也不留下无主暂存副本。
          showToast("此内容不能直接投递到文件夹；松手不会写入任何目录", { kind: "warning" });
          void discardOperation(meta.operationId, "directory-kind-rejected");
          return;
        }
        if (payload.kind === "local-files") {
          void discardOperation(meta.operationId, "local-files-delegated");
          void deliverDropped(targetId, payload.paths);
          return;
        }
        void deliverOperation(targetId, meta.operationId, payloadCount(payload));
        return;
      }
      // 分区落点：路径交给 addPaths 的直接分区参数；虚拟内容只提交 operationId；
      // 网页图片下载为受管原图后写入同一分区，不能退化成链接。
      const groupId = target.groupId;
      if (payload.kind === "local-files") {
        void discardOperation(meta.operationId, "local-files-delegated");
        stageDropped(payload.paths, groupId);
        return;
      }
      const shelfImageUrl = imageUrlOf(payload);
      if (shelfImageUrl) {
        void discardOperation(meta.operationId, "shelf-image-url");
        void deliverImageUrlToShelf(shelfImageUrl, groupId);
        return;
      }
      stageOperation(meta.operationId, groupId);
    },
    [deliverDropped, deliverFileUrlToFolder, deliverFileUrlToTarget, deliverImageUrlToFolder, deliverImageUrlToTarget, deliverImageUrlToShelf, deliverOperation, deliverOperationToFolder, deliverPathsToFolder, externalDropTargetValid, requestRecycle, resolveExternalDropTarget, showToast, stageDropped, stageOperation],
  );

  const dropEnabled = active && fullViewVisible && !capsuleMode && !browsingFolder;
  const dropCueTarget = dropEnabled && dragOver && !dropFolderId ? dropHintTarget : null;
  useEffect(() => {
    // 胶囊模式下本页被整体隐藏（dock-app inert），极简/紧凑模式下完整面板
    // 同样只是 CSS 隐藏；两种隐藏态都绝不能抢拖入事件——否则拖到可见界面上的
    // 文件会被悄悄塞进隐藏的暂存架。
    // 目标管理视图也是本消费者的落点范围：按松手坐标路由——命中目标卡片
    // 投递到真实目录，未命中仍按暂存处理（一次拖入只执行其中一个动作）。
    if (!dropEnabled) return;
    return registerFileDropConsumer({
      id: "shelf-workspace",
      // 低于胶囊投递卡片：胶囊展开时投递优先，其余情况由暂存架接收
      priority: 10,
      claim: () => true,
      onEnter: (point) => {
        dropSession.current = { active: true, handled: false };
        setOverTarget(null);
        setExternalTrashOver(false);
        // 目标管理视图不给整页提示：落点提示由视图内提示条与卡片高亮承担。
        if (!targetsOpenRef.current) {
          setDragOver(true);
          // Windows 只在鼠标移动时补 over：进入瞬间就命中一次文件夹/分区。
          applyFolderOver(point);
          applyExternalOver(point);
        } else {
          setTargetsDragging(true);
          setDropHintTarget(null);
          setExternalGroupOverId(null);
        }
      },
      onOver: (point) => {
        const session = dropSession.current;
        if (!session.active) {
          // enter 时未认领（例如目标列表刚加载完）允许在 over 阶段补开一次；
          // 已经 drop 过的会话不再接迟到 over，避免重复高亮。
          if (session.handled) return;
          dropSession.current = { active: true, handled: false };
        }
        // 垃圾桶是独立落点：命中时只高亮垃圾桶，不再显示分区/目标卡片提示。
        const inTrash = pointInTrash(point);
        setExternalTrashOver(inTrash);
        if (inTrash) {
          setTargetsDragging(false);
          setOverTarget(null);
          setDropFolderId(null);
          setExternalGroupOverId(null);
          setDropHintTarget(null);
          setDragOver(!targetsOpenRef.current);
          return;
        }
        if (targetsOpenRef.current) {
          setTargetsDragging(true);
          applyTargetOver(point);
          setDropFolderId(null);
          setExternalGroupOverId(null);
          setDropHintTarget(null);
          setDragOver(false);
        } else {
          setDragOver(true);
          applyFolderOver(point);
          applyExternalOver(point);
        }
      },
      onLeave: () => {
        dropSession.current = { active: false, handled: false };
        setDragOver(false);
        setTargetsDragging(false);
        setOverTarget(null);
        setDropProbe(null);
        setExternalTrashOver(false);
        setDropFolderId(null);
        setExternalGroupOverId(null);
        setDropHintTarget(null);
      },
      onDrop: (paths, point) => {
        const session = dropSession.current;
        // 先清高亮：无论后续是否执行，松手后都不能留下提示或卡片高亮。
        setDragOver(false);
        setTargetsDragging(false);
        setOverTarget(null);
        setDropProbe(null);
        setExternalTrashOver(false);
        setDropFolderId(null);
        setExternalGroupOverId(null);
        setDropHintTarget(null);
        // 一次会话只执行一个动作：重复 drop 与 leave 后的迟到 drop 不得再操作文件。
        if (!session.active || session.handled) return;
        session.handled = true;
        session.active = false;
        // 系统未给出路径：静默复位，不调用 addPaths，也不报「已暂存」。
        // （用户拖入的空/相对路径由 store 预检拦截并计入失败，走 reportAdd 明确提示。）
        if (paths.length === 0) return;
        // 松手瞬间重新解析落点（拖拽中分区/筛选可能变化），与视觉提示同一函数。
        const target = resolveExternalDropTarget(point);
        if (target.kind === "reject") {
          showToast(target.reason, { kind: "warning" });
          return;
        }
        // 垃圾桶优先：命中即删除，绝不再暂存同一批文件。
        if (target.kind === "trash") {
          void requestRecycle(paths);
          return;
        }
        // 文件夹卡片：松手坐标重新命中（over 缓存可能过期），命中即复制进该目录。
        if (target.kind === "folder") {
          const folder = itemsRef.current.find((item) => item.id === target.folderId) ?? null;
          if (!folder) {
            showToast("目标文件夹已失效，未暂存任何内容", { kind: "warning" });
            return;
          }
          void deliverPathsToFolder(folder, paths);
          return;
        }
        if (target.kind === "target") {
          // 用松手瞬间的坐标重新命中：over 缓存可能已经过期（悬停 A 后快速移到
          // B 直接松手，不会再收到 over）。无坐标无法命中卡片，退回暂存动作。
          void deliverDropped(target.targetId, paths);
          return;
        }
        stageDropped(paths, target.groupId);
      },
      // 类型探测只更新提示与卡片可用形态，不参与命中。
      onProbe: (next) => {
        setDropProbe(next);
      },
      // 松手已受理、内容仍在后端读取：先拍下落点快照，等载荷到达只消费这一份，
      // 不再用迟到坐标命中「新 DOM」。
      onAccepted: (_probe, point, meta) => {
        dropSession.current = { active: false, handled: true };
        rememberDropRoute(meta.operationId, resolveExternalDropTarget(point));
        setDragOver(false);
        setTargetsDragging(false);
        setOverTarget(null);
        setExternalTrashOver(false);
        setDropFolderId(null);
        setExternalGroupOverId(null);
        setDropHintTarget(null);
      },
      onPayload: (payload, point, meta) => {
        setDropProbe(null);
        setExternalTrashOver(false);
        routeDropPayload(payload, point, meta, takeDropRoute(meta.operationId));
      },
    });
  }, [
    dropEnabled,
    applyExternalOver,
    applyFolderOver,
    applyTargetOver,
    deliverDropped,
    deliverPathsToFolder,
    pointInTrash,
    rememberDropRoute,
    requestRecycle,
    resolveExternalDropTarget,
    routeDropPayload,
    setOverTarget,
    stageDropped,
    takeDropRoute,
    showToast,
  ]);

  // ── 添加动作 ──
  const pickAndAdd = async (dirs: boolean) => {
    try {
      const paths = await dependencies.files.pickPaths(dirs);
      if (!paths) return;
      const r = await addPaths(paths, copyOnAdd ? "managed" : "reference", "picker");
      reportAdd(r, "已暂存");
    } catch (e) {
      showToast(`暂存文件失败：${errorMessage(e)}`, { kind: "error" });
    }
  };

  const submitLink = async () => {
    if (!linkDraft.trim()) return;
    try {
      await addLink(linkDraft.trim());
      setLinkDraft("");
      setLinkOpen(false);
      showToast("链接已暂存", { kind: "success" });
    } catch (e) {
      showToast(`暂存链接失败：${errorMessage(e)}`, { kind: "error" });
    }
  };

  const submitText = async () => {
    if (!textValue.trim()) return;
    try {
      await addText(textValue);
      setTextValue("");
      setTextDraft(false);
      showToast("文本已暂存", { kind: "success" });
    } catch (e) {
      showToast(`暂存文本失败：${errorMessage(e)}`, { kind: "error" });
    }
  };

  const toggleClipboardPicker = async () => {
    const next = !clipOpen;
    setClipOpen(next);
    if (!next) return;
    try {
      setClipboardEntries(await dependencies.clipboard.list());
    } catch (e) {
      showToast(`读取剪贴板列表失败：${errorMessage(e)}`, { kind: "error" });
    }
  };

  const addFromClip = async (entryId: string) => {
    try {
      const r = await addFromClipboard([entryId], copyOnAdd ? "managed" : "reference");
      reportAdd(r, "已从剪贴板添加");
      if (r.added > 0) setClipOpen(false);
    } catch (e) {
      showToast(`从剪贴板添加失败：${errorMessage(e)}`, { kind: "error" });
    }
  };

  // ── 文件操作：移动 / 复制 / 重定位 ──
  const openFileOp = useCallback(
    (op: "move" | "copy", chosen: ShelfItem[]) => {
      const eligible = chosen.filter(op === "move" ? canMoveItem : canCopyItem);
      if (eligible.length === 0) {
        showToast(
          op === "move"
            ? "所选条目没有可移动的原文件（仅引用模式且文件存在时可移动；托管副本请用「导出副本到…」）"
            : "所选条目没有可复制的文件（原文件或托管副本已失效）",
          { kind: "error" },
        );
        return;
      }
      setFileOpRequest({
        op,
        ids: eligible.map((i) => i.id),
        items: eligible,
        excluded: chosen.length - eligible.length,
      });
    },
    [showToast],
  );

  const relocateItemFlow = useCallback(
    async (item: ShelfItem) => {
      try {
        const picked = await dependencies.files.pickPath(item.kind === "folder");
        if (!picked) return;
        await relocateItem(item.id, picked);
        showToast("已重新定位，路径与存在状态已刷新", { kind: "success" });
      } catch (e) {
        showToast(`重新定位失败：${errorMessage(e)}`, { kind: "error" });
      }
    },
    [dependencies, relocateItem, showToast],
  );

  // ── 条目菜单 ──
  const itemMenuFor = useCallback(
    (item: ShelfItem): DropdownMenuItem[] => [
      {
        key: "open",
        label: item.kind === "link" ? "在浏览器打开" : "打开",
        onSelect: () => {
          dependencies.files
            .openItem(item.id)
            .catch((e) => showToast(`打开暂存项失败：${errorMessage(e)}`, { kind: "error" }));
        },
      },
      ...(item.kind === "file" || item.kind === "image" || item.kind === "folder"
        ? [
            {
              key: "reveal",
              label: "所在文件夹",
              onSelect: () => {
                dependencies.files
                  .revealItem(item.id)
                  .catch((e) =>
                    showToast(`打开所在文件夹失败：${errorMessage(e)}`, { kind: "error" }),
                  );
              },
            },
          ]
        : []),
      ...(canMoveItem(item)
        ? [
            {
              key: "move-to",
              label: "移动原文件到…",
              onSelect: () => openFileOp("move", [item]),
            },
          ]
        : []),
      ...(canCopyItem(item)
        ? [
            {
              key: "copy-to",
              label: item.storage_mode === "managed" ? "导出副本到…" : "复制到…",
              onSelect: () => openFileOp("copy", [item]),
            },
          ]
        : []),
      ...(isPhysicalItem(item) &&
      item.storage_mode === "reference" &&
      item.exists_state === "missing"
        ? [
            {
              key: "relocate",
              label: "重新定位…",
              onSelect: () => void relocateItemFlow(item),
            },
          ]
        : []),
      {
        key: "copy-path",
        label: "复制路径",
        onSelect: () => {
          dependencies.files
            .copyPaths([item.id])
            .then(() => showToast("路径已复制", { kind: "success" }))
            .catch((e) => showToast(`复制路径失败：${errorMessage(e)}`, { kind: "error" }));
        },
      },
      ...(item.kind === "file" || item.kind === "image"
        ? [
            {
              key: "copy-file",
              label: "复制文件（资源管理器可粘贴）",
              onSelect: () => {
                dependencies.files
                  .copyFiles([item.id])
                  .then(() => showToast("文件已复制到剪贴板", { kind: "success" }))
                  .catch((e) => showToast(`复制文件失败：${errorMessage(e)}`, { kind: "error" }));
              },
            },
          ]
        : []),
      ...(item.kind === "text" || item.kind === "link"
        ? [
            {
              key: "to-inbox",
              label: "添加到收集箱",
              disabled: toInboxBusy,
              onSelect: () => {
                if (toInboxBusy) return;
                setToInboxBusy(true);
                // 列表载荷不含 content（大文本不进前端内存）：依赖装配先取全量权威行再转存。
                dependencies.system
                  .sendToInbox(item)
                  .then(() =>
                    showToast("已添加到收集箱", {
                      kind: "success",
                      action: { label: "查看", run: () => setTab("inbox") },
                    }),
                  )
                  .catch((e) => showToast(`添加到收集箱失败：${errorMessage(e)}`, { kind: "error" }))
                  .finally(() => setToInboxBusy(false));
              },
            },
          ]
        : []),
      {
        key: "favorite",
        label: item.favorite ? "取消收藏" : "收藏",
        onSelect: () => {
          updateItem(item.id, { favorite: !item.favorite }).catch((e) =>
            showToast(`更新收藏失败：${errorMessage(e)}`, { kind: "error" }),
          );
        },
      },
      {
        key: "pin",
        label: item.pinned ? "取消置顶" : "置顶",
        onSelect: () => {
          updateItem(item.id, { pinned: !item.pinned }).catch((e) =>
            showToast(`更新置顶失败：${errorMessage(e)}`, { kind: "error" }),
          );
        },
      },
      ...(item.kind === "folder"
        ? []
        : groups.map((g) => ({
            key: `group-${g.id}`,
            label: `${item.group_id === g.id ? "✓ " : ""}移动到分组：${g.name}`,
            onSelect: () => {
              moveToGroup([item.id], g.id).catch((e) =>
                showToast(`移动分组失败：${errorMessage(e)}`, { kind: "error" }),
              );
            },
          }))),
      {
        key: "delete",
        label: "删除",
        danger: true,
        onSelect: () => {
          setPendingDelete({
            ids: [item.id],
            includeProtected: item.favorite || item.pinned || item.scene_id != null,
            hasFlags: item.favorite || item.pinned,
            hasScene: item.scene_id != null,
          });
          setConfirmDelete(true);
        },
      },
    ],
    [
      dependencies,
      groups,
      showToast,
      updateItem,
      moveToGroup,
      toInboxBusy,
      setTab,
      openFileOp,
      relocateItemFlow,
    ],
  );

  const detailItem =
    items.find((i) => i.id === detailId) ??
    (detailFallback && detailFallback.id === detailId ? detailFallback : null);
  /**
   * 右栏宿主：外壳右栏可用时，完整详情投送到第三列（左分类 / 中列表 / 右预览）。
   * 宿主不可用（窄窗降级、右栏关闭、测试里没有外壳）时退回内容区内嵌卡片，
   * 操作能力与原先完全一致，不因布局变化丢功能。
   */
  const detailHost = useWorkbenchDetailHost();

  // ── 选择语义（框选 / Ctrl / Shift / 键盘共用）──
  const focusCard = useCallback((id: string) => {
    const container = listRef.current;
    if (!container) return;
    const node = Array.from(
      container.querySelectorAll<HTMLElement>("[data-shelf-id]"),
    ).find((el) => el.dataset.shelfId === id);
    node?.scrollIntoView?.({ block: "nearest" });
  }, []);

  const selectOnly = useCallback(
    (id: string, boardItems?: readonly ShelfItem[]) => {
      setSelection([id], boardItems);
      anchorRef.current = id;
      setFocusId(id);
    },
    [setSelection],
  );

  const selectToggle = useCallback(
    (id: string) => {
      toggleSelect(id);
      anchorRef.current = id;
      setFocusId(id);
    },
    [toggleSelect],
  );

  const resolveLoadedShelfItems = useCallback((
    ids: readonly string[],
    globalItems = itemsRef.current,
    pages: readonly { items: readonly ShelfItem[] }[] = showGroupBoardRef.current
      ? [...Object.values(groupPagesRef.current), nonePageRef.current]
      : [],
  ) => {
    const selected = new Set(ids);
    const chosen = globalItems.filter((item) => selected.has(item.id));
    // Board pages may show rows beyond the global page. Resolve only requested IDs.
    if (pages.length && chosen.length < selected.size) {
      for (const item of chosen) selected.delete(item.id);
      for (const page of pages) {
        for (const item of page.items) {
          if (selected.delete(item.id)) chosen.push(item);
        }
        if (!selected.size) break;
      }
    }
    return chosen;
  }, []);

  const fileOpSelected = resolveLoadedShelfItems(
    selectedIds, items, showGroupBoard ? [...Object.values(groupPages), nonePage] : [],
  );
  /** 归组只接受非文件夹条目；按当前实际加载的选区判断入口。 */
  const groupableSelected = fileOpSelected.filter((item) => item.kind !== "folder");
  /** 快速投递只接受「引用模式且有真实原路径」的条目；托管副本走「导出副本到…」。 */
  const deliverableSelected = fileOpSelected.filter(
    (item) =>
      item.storage_mode === "reference" &&
      item.kind !== "text" &&
      item.kind !== "link" &&
      item.exists_state !== "missing" &&
      Boolean(item.original_path),
  );
  const movableSelected = fileOpSelected.filter(canMoveItem);
  const copyableSelected = fileOpSelected.filter(canCopyItem);
  const copyLabel = copyActionLabel(copyableSelected);
  const copyHasManaged = copyableSelected.some((i) => i.storage_mode === "managed");

  const openDeleteConfirm = useCallback((ids: string[], includeProtected = false) => {
    let unique = [...new Set(ids.filter(Boolean))];
    if (unique.length === 0) return;
    if (unique.length > MAX_TRASH_BATCH) {
      unique = unique.slice(0, MAX_TRASH_BATCH);
      showToast(`一次最多移除 ${MAX_TRASH_BATCH} 项，已取前 ${MAX_TRASH_BATCH} 项`, {
        kind: "warning",
      });
    }
    const chosen = resolveLoadedShelfItems(unique);
    setPendingDelete({
      ids: unique,
      includeProtected,
      hasFlags: chosen.some((item) => item.favorite || item.pinned),
      hasScene: chosen.some((item) => item.scene_id != null),
    });
    setConfirmDelete(true);
  }, [resolveLoadedShelfItems, showToast]);

  /** 单条受保护条目：与卡片「⋯」菜单一致，显式确认后可删；多选仍保守跳过。 */
  const openDeleteConfirmForEntry = useCallback(
    (ids: string[]) => {
      const single =
        ids.length === 1 ? resolveLoadedShelfItems(ids)[0] : undefined;
      const includeProtected = Boolean(
        single && (single.favorite || single.pinned || single.scene_id != null),
      );
      openDeleteConfirm(ids, includeProtected);
    },
    [openDeleteConfirm, resolveLoadedShelfItems],
  );

  /** 右键：已选条目上右键作用于整个选择集；未选中条目先改为单选。 */
  const openContextMenu = useCallback(
    (event: ReactMouseEvent<HTMLElement>, item: ShelfItem, boardItems?: readonly ShelfItem[]) => {
      event.preventDefault();
      const selected = selectedIdsRef.current;
      const ids =
        selected.includes(item.id) && selected.length > 1 ? selected : [item.id];
      if (!selected.includes(item.id)) selectOnly(item.id, boardItems);
      setFocusId(item.id);
      setContextMenu({ x: event.clientX, y: event.clientY, ids, mode: "items" });
    },
    [selectOnly],
  );

  /**
   * 列表空白处右键：打开与工具栏「更多添加方式」同一套菜单。
   * 卡片自己的右键菜单优先（卡片事件会冒泡到这里），按钮/输入/链接保持原生行为；
   * 只有真正的空白（网格行内空位、空态文字区）才拦截。
   */
  const openAddContextMenu = useCallback((event: ReactMouseEvent<HTMLDivElement>) => {
    const target = event.target as Element | null;
    if (target?.closest?.("[data-shelf-id],button,input,textarea,select,a")) return;
    event.preventDefault();
    setContextMenu({ x: event.clientX, y: event.clientY, ids: [], mode: "add" });
  }, []);

  /** 空白右键菜单项：动作清单与工具栏下拉同源，这里只补图标与单选框样式。 */
  const addActionsFor = (): ShelfContextAction[] => {
    const icons: Record<string, ReactNode> = {
      file: <FilePlus2 size={13} aria-hidden="true" />,
      folder: <FolderPlus size={13} aria-hidden="true" />,
      link: <Link2 size={13} aria-hidden="true" />,
      text: <Type size={13} aria-hidden="true" />,
      clip: <Clipboard size={13} aria-hidden="true" />,
      screenshot: <ImageIcon size={13} aria-hidden="true" />,
    };
    return shelfAddActions({
      copyOnAdd,
      onPickFiles: () => void pickAndAdd(false),
      onPickFolder: () => void pickAndAdd(true),
      // 菜单项是「打开该输入」，不跟随工具栏的 toggle：已展开时再次选择不应关掉。
      onAddLink: () => setLinkOpen(true),
      onAddText: () => setTextDraft(true),
      onAddFromClipboard: () => {
        if (!clipOpen) void toggleClipboardPicker();
      },
      onPasteScreenshot: () => void pasteScreenshot(),
      onCopyOnAddChange: setCopyOnAdd,
    }).map((action): ShelfContextAction =>
      action.heading
        ? { key: action.key, label: action.label, disabled: true, onSelect: () => {} }
        : {
            key: action.key,
            label: action.label,
            icon: icons[action.key],
            checked: action.mode ? action.checked : undefined,
            onSelect: () => action.onSelect?.(),
          },
    );
  };

  const onTrashClick = () => {
    if (selectedIdsRef.current.length > 0) {
      openDeleteConfirm(selectedIdsRef.current, false);
      return;
    }
    showToast(
      "先选中条目再点垃圾桶；也可以按住 Alt 把条目拖到这里，或把资源管理器文件直接拖进来",
      { kind: "info" },
    );
  };

  const confirmRecycle = async () => {
    const pending = pendingRecycle;
    if (!pending?.preview || recycleBusy) return;
    const expected = pending.preview.entries
      .filter((entry) => entry.status === "ready")
      .map((entry) => ({
        path: entry.path,
        is_dir: entry.is_dir,
        byte_size: entry.byte_size,
        modified_ms: entry.modified_ms,
      }));
    setRecycleBusy(true);
    try {
      const report = await dependencies.files.recycleExecute(pending.paths, expected);
      const parts = [`已移入回收站 ${report.deleted} 项`];
      if (report.skipped > 0) parts.push(`${report.skipped} 项跳过`);
      if (report.failed > 0) parts.push(`${report.failed} 项失败`);
      const problem = report.entries.find((entry) => entry.status !== "ok");
      showToast(
        `${parts.join("，")}${
          problem ? `：${problem.name} — ${problem.reason ?? "未知原因"}` : "，可在 Windows 回收站恢复"
        }`,
        { kind: report.failed > 0 || report.skipped > 0 ? "warning" : "success" },
      );
      setPendingRecycle(null);
    } catch (e) {
      showToast(`移到回收站失败：${errorMessage(e)}`, { kind: "error" });
    } finally {
      setRecycleBusy(false);
    }
  };

  /** 撤销软删除：按批次恢复条目、标签与项目/任务关联，再走权威列表同步。 */
  const undoTrash = async (batchId: string) => {
    if (!batchId) return;
    try {
      const { report, synced } = await restoreTrash(batchId);
      if (report.restored > 0) {
        showToast(
          `已恢复 ${report.restored} 项${
            report.conflicts > 0 ? `，${report.conflicts} 项因已存在跳过` : ""
          }`,
          { kind: report.conflicts > 0 ? "warning" : "success" },
        );
      } else if (report.conflicts > 0) {
        showToast(`已跳过 ${report.conflicts} 个冲突条目。`, { kind: "warning" });
      } else {
        showToast("撤销失败：回收站中已找不到这些条目", { kind: "error" });
      }
      if (!synced) {
        showToast("恢复已执行，但列表同步失败；可稍后重试同步", {
          kind: "warning",
          action: { label: "重试同步", run: () => void retryShelfSync() },
        });
      }
    } catch (e) {
      showToast(`撤销失败：${errorMessage(e)}`, { kind: "error" });
    }
  };

  const copyLightboxImage = (target: ShelfItem) => {
    dependencies.files
      .copyFiles([target.id])
      .then(() => showToast("图片文件已复制，可在资源管理器粘贴", { kind: "success" }))
      .catch((e) => showToast(`复制图片失败：${errorMessage(e)}`, { kind: "error" }));
  };

  // ── 矩形框选：只写本地 state，松手才提交 selection ──
  const marquee = useShelfMarquee({
    containerRef: listRef,
    enabled:
      active &&
      fullViewVisible &&
      !capsuleMode &&
      !targetsOpen &&
      !fileOpRequest &&
      !pendingRecycle,
    onChange: (ids, _mode, phase) => {
      if (phase === "end") {
        setSelection(ids);
        setMarqueePreview(null);
        anchorRef.current = ids[0] ?? null;
        setFocusId(ids[0] ?? null);
        return;
      }
      setMarqueePreview(ids);
    },
    onCancel: () => setMarqueePreview(null),
    getBaseSelection: () => shelfStore.getState().selectedIds,
  });

  // ── Alt+拖动到垃圾桶 / 分区：应用内手势，不进入 OLE 拖出 ──
  const internalDrag = useShelfInternalDrag({
    enabled: active && fullViewVisible && !capsuleMode && !targetsOpen,
    getTrashRect: trashHitRect,
    onDrop: (ids) => openDeleteConfirmForEntry(ids),
    getGroupTarget: (x, y) => {
      const hit = document
        .elementsFromPoint(x, y)
        .find((el) => el instanceof HTMLElement && el.dataset.shelfGroupId !== undefined) as
        | HTMLElement
        | undefined;
      return hit?.dataset.shelfGroupId ?? null;
    },
    onGroupDrop: (ids, groupId) => {
      // 完整选择集交给 Store：文件夹由 Store 判定并返回 rejected，UI 统一提示，
      // 不再在 hook 层静默剔除（folder-only 松手后必须有反馈）。
      moveToGroup(ids, groupId)
        .then((report) => {
          if (report.rejected.length > 0) {
            showToast(t("shelf.group.folderRejected", { count: report.rejected.length }), {
              kind: "warning",
            });
          } else {
            showToast(groupId ? "已移动到分区" : "已移到未分组", { kind: "success" });
          }
        })
        .catch((e) => showToast(`移动分区失败：${errorMessage(e)}`, { kind: "error" }));
    },
  });

  /** 框选预览期间卡片也显示临时选中态（不写 store）。 */
  const effectiveSelected = useMemo(
    () => new Set(marqueePreview ?? selectedIds),
    [marqueePreview, selectedIds],
  );

  /** 分区只改变呈现：文件夹固定成「固定文件夹」区，其余类型进入「文件」区。 */
  const folderItems = useMemo(
    () => items.filter((item) => item.kind === "folder"),
    [items],
  );
  const fileItems = useMemo(() => {
    const files = items.filter((item) => item.kind !== "folder");
    if (fileSort === "default") return files;
    return [...files].sort((a, b) => {
      const at = Date.parse(a.created_at);
      const bt = Date.parse(b.created_at);
      return (Number.isNaN(bt) ? 0 : bt) - (Number.isNaN(at) ? 0 : at);
    });
  }, [fileSort, items]);

  // 分区看板内容来自各展开分区独立查询；折叠分区不加载内容。全局 items 只继续
  // 服务扁平列表与筛选。kind="files" 由后端排除文件夹，文件夹仍走固定文件夹区。
  useEffect(() => {
    const seq = ++groupPageSeqRef.current;
    if (!showGroupBoard) {
      setGroupPages({});
      setNonePage({ items: [], total: 0, loading: false, error: null, hasMore: false });
      return;
    }
    const expanded = groups.filter((group) => !collapsedGroups[group.id]);
    setGroupPages((prev) => {
      // 折叠只改变可见性：保留折叠分区的已加载内容与分页深度，避免「收起再展开」
      // 后回到第一页，也避免把用户已加载的数据删掉。
      const next: typeof prev = { ...prev };
      for (const group of expanded) {
        next[group.id] = {
          items: prev[group.id]?.items ?? [],
          total: prev[group.id]?.total ?? 0,
          loading: true,
          error: null,
          hasMore: prev[group.id]?.hasMore ?? false,
        };
      }
      return next;
    });

    const loadGroup = async (id: string) => {
      // 已加载过 N 条的分区按 N 条刷新，保持分页深度；没有缓存时才取首屏一页。
      const loadedCount = groupPagesRef.current[id]?.items.length ?? 0;
      const limit = loadedCount > 0 ? loadedCount : 100;
      try {
        const page = await dependencies.listGroupFiles({ group_id: id, limit, offset: 0 });
        return {
          id,
          page: {
            items: page.items,
            total: page.total,
            loading: false,
            error: null,
            hasMore: page.items.length < page.total,
          },
        };
      } catch (e) {
        return {
          id,
          page: {
            items: [] as ShelfItem[],
            total: 0,
            loading: false,
            error: errorMessage(e),
            hasMore: false,
          },
        };
      }
    };

    void Promise.all(expanded.map((group) => loadGroup(group.id))).then((results) => {
      if (seq !== groupPageSeqRef.current) return;
      setGroupPages((prev) => {
        const next = { ...prev };
        for (const { id, page } of results) next[id] = page;
        return next;
      });
    });

    // 未分组区域独立分页：不从全局首屏 fileItems 推算；折叠时不发请求，
    // 但保留已加载内容与分页深度，展开按已加载条数刷新。
    if (collapsedGroups[UNGROUPED_BOARD_ID]) {
      setNonePage((prev) => ({
        ...prev,
        loading: false,
        error: null,
      }));
    } else {
      const loadedCount = nonePageRef.current.items.length;
      const limit = loadedCount > 0 ? loadedCount : 100;
      setNonePage((prev) => ({ ...prev, loading: true, error: null }));
      void dependencies.listGroupFiles({ group_id: "none", limit, offset: 0 })
        .then((page) => {
          if (seq !== groupPageSeqRef.current) return;
          setNonePage({
            items: page.items,
            total: page.total,
            loading: false,
            error: null,
            hasMore: page.items.length < page.total,
          });
        })
        .catch((e) => {
          if (seq !== groupPageSeqRef.current) return;
          setNonePage((prev) => ({ ...prev, loading: false, error: errorMessage(e) }));
        });
    }
    return () => {
      if (groupPageSeqRef.current === seq) groupPageSeqRef.current += 1;
    };
  }, [groups, collapsedGroups, items, showGroupBoard, dependencies]);

  /** 分区「加载更多」：独立追加下一页，不影响其他分区。 */
  const loadMoreGroup = async (id: string) => {
    const current = groupPages[id];
    if (!current || current.loading || !current.hasMore) return;
    const seq = groupPageSeqRef.current;
    setGroupPages((prev) =>
      prev[id] ? { ...prev, [id]: { ...prev[id], loading: true } } : prev,
    );
    try {
      const page = await dependencies.listGroupFiles({
        group_id: id,

        limit: 100,
        offset: current.items.length,
      });
      if (seq !== groupPageSeqRef.current) return;
      setGroupPages((prev) => {
        const cur = prev[id];
        if (!cur) return prev;
        const known = new Set(cur.items.map((item) => item.id));
        const merged = [...cur.items, ...page.items.filter((i) => !known.has(i.id))];
        return {
          ...prev,
          [id]: {
            items: merged,
            total: page.total,
            loading: false,
            error: null,
            hasMore: merged.length < page.total,
          },
        };
      });
    } catch (e) {
      if (seq !== groupPageSeqRef.current) return;
      setGroupPages((prev) =>
        prev[id] ? { ...prev, [id]: { ...prev[id], loading: false, error: errorMessage(e) } } : prev,
      );
    }
  };

  /** 未分组「加载更多」。 */
  const loadMoreNone = async () => {
    if (nonePage.loading || !nonePage.hasMore) return;
    const seq = groupPageSeqRef.current;
    setNonePage((prev) => ({ ...prev, loading: true }));
    try {
      const page = await dependencies.listGroupFiles({
        group_id: "none",

        limit: 100,
        offset: nonePage.items.length,
      });
      if (seq !== groupPageSeqRef.current) return;
      setNonePage((prev) => {
        const known = new Set(prev.items.map((item) => item.id));
        const merged = [...prev.items, ...page.items.filter((i) => !known.has(i.id))];
        return {
          items: merged,
          total: page.total,
          loading: false,
          error: null,
          hasMore: merged.length < page.total,
        };
      });
    } catch (e) {
      if (seq !== groupPageSeqRef.current) return;
      setNonePage((prev) => ({ ...prev, loading: false, error: errorMessage(e) }));
    }
  };

  const groupSections = useMemo(() => {
    if (!showGroupBoard) return [];
    const boards = groups.map((group) => {
      const page = groupPages[group.id];
      return {
        id: group.id,
        name: group.name,
        builtin: group.builtin,
        iconKey: group.icon_key,
        colorToken: group.color_token,
        fileCount: group.file_count,
        folderCount: group.folder_count,
        collapsed: Boolean(collapsedGroups[group.id]),
        contentId: groupContentId(group.id),
        loading: page?.loading ?? false,
        error: page?.error ?? null,
        items: page?.items ?? [],
        hasMore: page?.hasMore ?? false,
      };
    });
    // 未分组区域：以后端真实统计为准，total=0 才隐藏；条目走独立分页。
    const noneTotal = ungrouped?.file_count ?? nonePage.total;
    if (noneTotal > 0) {
      boards.push({
        id: "__none__",
        name: "未分组",
        builtin: false,
        iconKey: "inbox",
        colorToken: "neutral",
        fileCount: noneTotal,
        folderCount: ungrouped?.folder_count ?? 0,
        collapsed: Boolean(collapsedGroups[UNGROUPED_BOARD_ID]),
        contentId: groupContentId(UNGROUPED_BOARD_ID),
        loading: nonePage.loading,
        error: nonePage.error,
        items: nonePage.items,
        hasMore: nonePage.hasMore,
      });
    }
    return boards;
  }, [groups, groupPages, collapsedGroups, showGroupBoard, ungrouped, nonePage]);

  const visibleBoardItems = useMemo(() => showGroupBoard ? [
    ...folderItems,
    ...groupSections.flatMap((group) =>
      group.collapsed || group.error ? [] : group.items,
    ),
  ] : undefined, [showGroupBoard, folderItems, groupSections]);


  /** Shift 连选：按当前加载顺序取锚点到目标的闭区间（替换选择）。 */
  const selectRange = useCallback(
    (id: string) => {
      const list = visibleBoardItems ?? itemsRef.current;
      const to = list.findIndex((item) => item.id === id);
      if (to < 0) return;
      const anchor = anchorRef.current;
      let from = anchor ? list.findIndex((item) => item.id === anchor) : -1;
      if (from < 0) from = to;
      const [start, end] = from <= to ? [from, to] : [to, from];
      setSelection(list.slice(start, end + 1).map((item) => item.id), visibleBoardItems);
      setFocusId(id);
    },
    [setSelection, visibleBoardItems],
  );

  const lightboxListing = useMemo(() => {
    if (!showGroupBoard) return items;
    const rows = groupSections.flatMap((section) =>
      section.collapsed || section.error ? [] : section.items,
    );
    const seen = new Set<string>();
    return rows.filter(({ id }) => {
      if (seen.has(id)) return false;
      seen.add(id);
      return true;
    });
  }, [groupSections, items, showGroupBoard]);
  const imageItems = useMemo(() => imageItemsOf(lightboxListing), [lightboxListing]);
  const lightboxItem = lightboxId ? lightboxListing.find((item) => item.id === lightboxId) ?? null : null;

  // ── 灯箱序列：按当前筛选/排序；到尾部时按需加载下一页 ──
  const navigateLightbox = useCallback(
    async (direction: -1 | 1) => {
      const currentId = lightboxId;
      if (!currentId) return;
      const images = showGroupBoard ? imageItems : imageItemsOf(itemsRef.current);
      const index = images.findIndex((item) => item.id === currentId);
      const next = index + direction;
      if (next >= 0 && next < images.length) {
        setLightboxId(images[next].id);
        return;
      }
      if (!showGroupBoard && direction > 0 && itemsRef.current.length < total) {
        setLightboxLoading(true);
        try {
          // 尾部可能连续多页没有图片：最多继续加载 3 页，避免把「下一页没图」
          // 误报成「已经是最后一张」。
          let advanced = false;
          for (let attempt = 0; attempt < 3; attempt += 1) {
            const before = shelfStore.getState();
            if (before.items.length >= before.total) break;
            await loadMore();
            const latest = shelfStore.getState();
            const after = imageItemsOf(latest.items);
            const at = after.findIndex((item) => item.id === currentId);
            const candidate = at >= 0 ? after[at + 1] : after[after.length - 1];
            if (candidate && candidate.id !== currentId) {
              setLightboxId(candidate.id);
              advanced = true;
              break;
            }
            if (latest.items.length <= before.items.length) break;
          }
          if (!advanced) showToast("已经是最后一张图片", { kind: "info" });
        } catch (e) {
          showToast(`加载更多图片失败：${errorMessage(e)}`, { kind: "error" });
        } finally {
          setLightboxLoading(false);
        }
        return;
      }
      showToast(showGroupBoard ? "已到当前可见图片的边界" : direction < 0 ? "已经是第一张图片" : "已经是最后一张图片", { kind: "info" });
    },
    [imageItems, lightboxId, loadMore, showGroupBoard, showToast, total],
  );

  const folderChildCounts = useMemo(() => {
    const counts = new Map<string, number>();
    for (const folder of folderItems) {
      counts.set(folder.id, folderChildCountOf(items, folder));
    }
    return counts;
  }, [folderItems, items]);

  /** 弹层/详情打开时，Esc 先交给它们；列表只处理“无弹层”的取消选择。 */
  const overlayOpen = Boolean(
    linkOpen ||
      textDraft ||
      clipOpen ||
      cleanupOpen ||
      targetsOpen ||
      confirmClear ||
      confirmDelete ||
      confirmCleanup ||
      locateConfirm ||
      batchLinkTargetIds !== null ||
      tagTargetIds !== null ||
      dedupOpen ||
      rulesOpen ||
      fileOpRequest ||
      pendingRecycle ||
      lightboxId,
  );

  const selectVisibleItems = () => {
    const selectable = visibleBoardItems ?? itemsRef.current;
    const ids = [...new Set(selectable.map((item) => item.id))];
    setSelection(ids, visibleBoardItems);
    anchorRef.current = ids[0] ?? null;
  };

  const handleListKeyDown = (event: ReactKeyboardEvent<HTMLDivElement>) => {
    if (event.defaultPrevented) return;
    const target = event.target as Element | null;
    if (
      target?.closest?.(
        "input,textarea,select,[contenteditable='true'],button,a,[role='button']",
      )
    ) {
      return;
    }
    const list = visibleBoardItems ?? itemsRef.current;

    if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "a") {
      event.preventDefault();
      selectVisibleItems();
      return;
    }
    if (event.key === "Escape") {
      // 框选中按 Esc：交给 useShelfMarquee 取消，保留取消前的选择（不能先清空）。
      if (marquee.active) return;
      if (overlayOpen) return;
      if (detailId) {
        event.preventDefault();
        setDetail(null);
        return;
      }
      if (selectedIdsRef.current.length > 0) {
        event.preventDefault();
        clearSelection();
        anchorRef.current = null;
      }
      return;
    }
    if (event.key === "ArrowDown" || event.key === "ArrowUp") {
      if (list.length === 0) return;
      event.preventDefault();
      const current = focusId
        ? list.findIndex((item) => item.id === focusId)
        : -1;
      const next =
        event.key === "ArrowDown"
          ? Math.min(list.length - 1, current + 1)
          : Math.max(0, current - 1);
      const id = list[next].id;
      if (event.shiftKey) selectRange(id);
      else selectOnly(id, visibleBoardItems);
      setFocusId(id);
      focusCard(id);
      return;
    }
    const actionFocusId = focusId && (!visibleBoardItems || visibleBoardItems.some((item) => item.id === focusId))
      ? focusId
      : null;
    if (event.key === " " || event.key === "Spacebar") {
      if (!actionFocusId) return;
      event.preventDefault();
      selectToggle(actionFocusId);
      return;
    }
    if (event.key === "Enter") {
      if (!actionFocusId) return;
      event.preventDefault();
      const folder = folderItems.find((item) => item.id === actionFocusId);
      if (!folder || !openFolderBrowser(folder)) setDetail(actionFocusId);
      return;
    }
    if (event.key === "Delete") {
      const targetIds =
        selectedIdsRef.current.length > 0
          ? selectedIdsRef.current
          : actionFocusId
            ? [actionFocusId]
            : [];
      if (targetIds.length === 0) return;
      event.preventDefault();
      if (targetIds.length === 1) openDeleteConfirmForEntry(targetIds);
      else openDeleteConfirm(targetIds, false);
      return;
    }
    if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "c") {
      const ids = selectedIdsRef.current;
      if (ids.length === 0) return;
      event.preventDefault();
      const chosen = resolveLoadedShelfItems(ids);
      if (chosen.length === ids.length && chosen.every((item) => item.kind === "text" || item.kind === "link")) {
        void (async () => {
          try {
            await dependencies.files.copyTextContents(chosen.map((item) => item.id));
            showToast("内容已复制", { kind: "success" });
          } catch (e) {
            showToast(`复制内容失败：${errorMessage(e)}`, { kind: "error" });
          }
        })();
        return;
      }
      copySelectedFiles();
    }
  };

  // 空态必须区分「暂存架真空」与「当前筛选无结果」：stats.total 是未筛选总数。
  const hasFilters =
    filter.search.trim() !== "" ||
    filter.kind !== "all" ||
    filter.group_id !== "all" ||
    filter.favorite_only;
  const filterCount =
    (filter.kind !== "all" ? 1 : 0) +
    (filter.group_id !== "all" ? 1 : 0) +
    (filter.favorite_only ? 1 : 0);
  const shelfHasItems = (stats?.total ?? 0) > 0;
  const filteredEmpty = shelfHasItems && total === 0 && items.length === 0;
  const clearFilters = () => {
    setSearchDraft("");
    void setFilter({ search: "", kind: "all", group_id: "all", favorite_only: false });
  };

  const copyFilesOf = (ids: string[]) => {
    dependencies.files
      .copyFiles(ids)
      .then(() => showToast("文件已复制，可在资源管理器粘贴", { kind: "success" }))
      .catch((e) => showToast(`复制所选文件失败：${errorMessage(e)}`, { kind: "error" }));
  };

  const copySelectedFiles = () => copyFilesOf(selectedIds);

  /** 批量收藏（或取消收藏）：逐项收集结果，部分失败明确报告。 */
  const favoriteItems = (ids: readonly string[], favorite = true) => {
    if (ids.length === 0) return;
    void (async () => {
      // 逐项结果单独收集：批量部分失败不能整体丢弃或一律报成功。
      const results = await Promise.all(
        ids.map((id) =>
          updateItem(id, { favorite }).then(
            () => true,
            () => false,
          ),
        ),
      );
      const failed = results.filter((ok) => !ok).length;
      const done = ids.length - failed;
      if (failed === 0) showToast(favorite ? "已收藏所选" : "已取消收藏", { kind: "success" });
      else if (done === 0) showToast("更新收藏失败，请稍后重试", { kind: "error" });
      else showToast(`已更新 ${done} 项，${failed} 项失败`, { kind: "warning" });
    })();
  };

  const favoriteSelected = () => favoriteItems(selectedIds);

  const moveSelectedToGroup = (groupId: string) => {
    moveToGroup(selectedIds, groupId)
      .then((report) => {
        if (report.rejected.length > 0) {
          showToast(t("shelf.group.folderRejected", { count: report.rejected.length }), {
            kind: "warning",
          });
        } else {
          showToast("已移动", { kind: "success" });
        }
      })
      .catch((e) => showToast(`移动分组失败：${errorMessage(e)}`, { kind: "error" }));
  };

  /** 右键菜单项：只列与当前集合相关的动作；不适用项禁用并说明。 */
  const contextActionsFor = (ids: string[]) => {
    const chosen = itemsRef.current.filter((item) => ids.includes(item.id));
    // Open only the exact row behind a single-item menu, including board-only pages.
    const openTarget = ids.length === 1
      ? chosen[0] ?? (showGroupBoardRef.current
        ? [...Object.values(groupPagesRef.current), nonePageRef.current]
            .map((page) => page.items.find((item) => item.id === ids[0]))
            .find((item) => item !== undefined)
        : undefined)
      : undefined;
    const contextItems = resolveLoadedShelfItems(ids);
    const contextCopyable = contextItems.filter(canCopyItem);
    const movable = contextItems.some(canMoveItem);
    const allFavorite = contextItems.length > 0 && contextItems.every((item) => item.favorite);
    return [
      {
        key: "open",
        label: "打开",
        disabled: !openTarget,
        onSelect: () => {
          const first = openTarget;
          if (!first) return;
          dependencies.files
            .openItem(first.id)
            .catch((e) =>
              showToast(`打开暂存项失败：${errorMessage(e)}`, { kind: "error" }),
            );
        },
      },
      {
        key: "detail",
        label: "查看详情",
        icon: <Info size={13} aria-hidden="true" />,
        disabled: !openTarget,
        onSelect: () => openTarget && setDetail(openTarget.id),
      },
      {
        key: "copy-files",
        label: ids.length > 1 ? `复制文件（${contextCopyable.length} 项）` : "复制文件",
        icon: <Copy size={13} aria-hidden="true" />,
        disabled: contextCopyable.length === 0,
        onSelect: () => contextCopyable.length > 0 && copyFilesOf(contextCopyable.map((item) => item.id)),
      },
      {
        key: "copy-paths",
        label: "复制路径",
        disabled: contextItems.length === 0,
        onSelect: () => {
          if (contextItems.length === 0) return;
          dependencies.files
            .copyPaths(ids)
            .then(() => showToast("路径已复制", { kind: "success" }))
            .catch((e) => showToast(`复制路径失败：${errorMessage(e)}`, { kind: "error" }));
        },
      },
      {
        key: "move",
        label: "移动原文件到…",
        disabled: !movable,
        onSelect: () => openFileOp("move", contextItems),
      },
      {
        key: "copy-to",
        label: copyActionLabel(contextCopyable),
        disabled: contextCopyable.length === 0,
        onSelect: () => openFileOp("copy", contextItems),
      },
      {
        key: "favorite",
        label: allFavorite ? "取消收藏" : "收藏",
        icon: <Star size={13} aria-hidden="true" />,
        disabled: contextItems.length === 0,
        onSelect: () => favoriteItems(contextItems.map((item) => item.id), !allFavorite),
      },
      {
        key: "tag",
        label: "添加标签…",
        icon: <Tag size={13} aria-hidden="true" />,
        disabled: contextItems.length === 0 || contextItems.length !== ids.length,
        onSelect: () => setTagTargetIds([...ids]),
      },
      {
        key: "link",
        label: "关联项目或任务…",
        icon: <Link2 size={13} aria-hidden="true" />,
        disabled: contextItems.length === 0 || contextItems.length !== ids.length,
        onSelect: () => setBatchLinkTargetIds([...ids]),
      },
      {
        key: "delete",
        label: ids.length > 1 ? `删除 ${ids.length} 项…` : "删除…",
        icon: <Trash2 size={13} aria-hidden="true" />,
        danger: true,
        disabled: contextItems.length === 0 || contextItems.length !== ids.length,
        onSelect: () => openDeleteConfirmForEntry(ids),
      },
    ];
  };

  /**
   * 批量投递到最近目标：只投递引用模式的真实原文件；托管副本与文本/链接不参与，
   * 并显式说明跳过数量，绝不把「没投递」说成成功。
   */
  const deliverSelectedTo = async (targetId: string) => {
    const chosen = deliverableSelected;
    if (chosen.length === 0) {
      showToast(
        "所选条目没有可投递的原文件（托管副本请用「导出副本到…」，文本/链接不能当文件复制）",
        { kind: "error" },
      );
      return;
    }
    const result = await dependencies.dropTargets.deliver(
      targetId,
      chosen.map((item) => item.original_path as string),
    );
    if (result.kind === "blocked") {
      showToast(result.reason, { kind: "error" });
      return;
    }
    if (result.kind === "error") {
      showToast(`投递失败：${result.message}`, { kind: "error" });
      return;
    }
    const { report, targetName } = result;
    const excluded = selectedIds.length - chosen.length;
    const parts = [`已投递 ${report.success} 项到「${targetName}」`];
    if (report.failed > 0) parts.push(`${report.failed} 项失败`);
    if (report.partial > 0) parts.push(`${report.partial} 项部分完成`);
    if (excluded > 0) parts.push(`${excluded} 项不适用（托管副本/文本/缺失）`);
    showToast(parts.join("，"), {
      kind: report.failed > 0 || report.partial > 0 || excluded > 0 ? "warning" : "success",
      action: {
        label: "打开目标",
        run: () => {
          void dependencies.dropTargets.openDirectory(targetId).catch(() => {});
        },
      },
    });
    // 目标配置为 move 时源文件已被搬走：立即复核存在状态，不留下伪「可用」。
    if (report.op === "move") {
      void verifyExists(chosen.map((item) => item.id));
    }
  };

  /** 选中多选时拖整个选择集；否则只拖当前卡片。 */
  const dragIdsFor = useCallback(
    (item: ShelfItem) =>
      selectedIds.includes(item.id) && selectedIds.length > 1
        ? selectedIds
        : [item.id],
    [selectedIds],
  );

  const onDragSettled = useCallback(
    (result: ShelfDragOutResult, ids: string[]) => {
      if (result.effect !== "move") return;
      // 目标应用按 Windows 默认把源文件搬走；条目保留，但原路径可能已失效。
      void verifyExists(ids);
      showToast(
        "文件已移动；暂存条目保留，原路径可能已失效，可重新定位或删除",
        { kind: "warning" },
      );
    },
    [showToast, verifyExists],
  );

  const onDragError = useCallback(
    (message: string) => showToast(message, { kind: "error" }),
    [showToast],
  );

  /** dry-run 预览：只读，不触发真实清理；关闭面板后迟到的结果直接丢弃。 */
  const previewCleanup = useCallback(async (): Promise<CleanupPreview | null> => {
    if (cleanupPreviewInFlight.current || cleanupBusy) return null;
    cleanupPreviewInFlight.current = true;
    const seq = ++cleanupSeq.current;
    setCleanupPreviewBusy(true);
    try {
      const { report } = await runCleanup(true, false);
      if (seq !== cleanupSeq.current) return null;
      const preview: CleanupPreview = {
        candidates: report.candidates,
        skipped_protected: report.skipped_protected,
        freed_bytes: report.freed_bytes,
      };
      setCleanupPreview(preview);
      return preview;
    } catch (e) {
      if (seq === cleanupSeq.current) {
        showToast(`清理预览失败：${errorMessage(e)}`, { kind: "error" });
      }
      return null;
    } finally {
      cleanupPreviewInFlight.current = false;
      setCleanupPreviewBusy(false);
    }
  }, [cleanupBusy, runCleanup, showToast]);

  const runCleanupPreview = () => {
    void previewCleanup();
  };

  /** 「立即清理过期」：先自动 dry-run 预览，再弹确认；确认前绝不执行真实清理。 */
  const askCleanupNow = async () => {
    const preview = await previewCleanup();
    if (!preview) return;
    if (preview.candidates === 0) {
      // 0 候选不是成功清理：不弹「确认清理」，也不发真实请求。
      showToast("没有需要清理的过期条目。", { kind: "info" });
      return;
    }
    setConfirmCleanup(true);
  };

  /** 二次确认后才执行真实清理；结果反馈与权威同步都由 Store 负责。 */
  const confirmCleanupNow = async () => {
    try {
      const result = await runCleanup(false, false);
      const feedback = shelfCleanupFeedback(result);
      showToast(feedback.message, {
        kind: feedback.kind,
        ...(!result.synced
          ? { action: { label: "重试同步", run: () => void retryShelfSync() } }
          : {}),
      });
      setCleanupPreview(null);
      // 有托管文件残留或列表未同步时保留面板，便于再次预览或重试同步。
      if (result.synced && result.report.failed_files === 0) closeCleanupPanel();
    } catch (e) {
      showToast(`清理失败：${errorMessage(e)}`, { kind: "error" });
    } finally {
      setConfirmCleanup(false);
    }
  };

  /** 右栏详情对象：当前焦点条目（点卡片空白/键盘单选即更新），列表与多选保持原位。 */
  const focusedItem = focusId ? (items.find((item) => item.id === focusId) ?? null) : null;

  useEffect(() => {
    if (browsingFolder || !active || !folderReturnRef.current || !listRef.current) return;
    const { id, scrollTop } = folderReturnRef.current;
    folderReturnRef.current = null;
    const list = listRef.current;
    list.scrollTop = scrollTop;
    const card = Array.from(list.querySelectorAll<HTMLElement>("[data-shelf-id]"))
      .find((element) => element.dataset.shelfId === id);
    (card?.querySelector<HTMLElement>(".shelf-item-name") ?? list).focus({ preventScroll: true });
  }, [active, browsingFolder]);

  const openFolderBrowser = (item: ShelfItem) => {
    if (!dependencies.directoryBrowser || !item.original_path) return false;
    folderBrowserEpochRef.current += 1;
    folderReturnRef.current = { id: item.id, scrollTop: listRef.current?.scrollTop ?? 0 };
    setContextMenu(null);
    setDetail(null);
    setBrowsingFolder(item);
    return true;
  };

  const closeFolderBrowser = () => {
    folderBrowserEpochRef.current += 1;
    setBrowsingFolder(null);
  };

  const relocateBrowsingFolder = async (item: ShelfItem) => {
    if (!active || !fullViewVisible || capsuleMode || targetsOpen || folderRelocatingRef.current) return;
    const epoch = folderBrowserEpochRef.current;
    const ownsBrowser = () => folderBrowserEpochRef.current === epoch;
    // 选择器和落库共用同一把锁，同拍第二次触发也不能进来。
    folderRelocatingRef.current = true;
    setFolderRelocating(true);
    try {
      const picked = await dependencies.files.pickPath(true);
      if (!picked || !ownsBrowser()) return;
      const current = await relocateItem(item.id, picked);
      if (!ownsBrowser()) return;
      setBrowsingFolder((folder) => ownsBrowser() && folder === item ? current : folder);
      showToast("已重新定位文件夹", { kind: "success" });
    } catch (e) {
      if (ownsBrowser()) showToast(`重新定位失败：${errorMessage(e)}`, { kind: "error" });
    } finally {
      folderRelocatingRef.current = false;
      if (folderWorkspaceMountedRef.current) setFolderRelocating(false);
    }
  };

  const stageFromFolder = async (paths: string[], groupId: string) => {
    if (groupId !== "none" && !groupsRef.current.some((group) => group.id === groupId)) {
      showToast("目标分区已不可用，请重新选择", { kind: "error" });
      return null;
    }
    try {
      const result = await addPaths(paths, copyOnAddRef.current ? "managed" : "reference", "manual", groupId);
      reportAdd(result, "已暂存");
      return result;
    } catch (e) {
      showToast(`暂存文件失败：${errorMessage(e)}`, { kind: "error" });
      return null;
    }
  };

  const renderShelfCard = (item: ShelfItem, variant: "default" | "folder-card") => (
    <ShelfItemCard
      key={item.id}
      item={item}
      layout={variant === "folder-card" ? "list" : view}
      variant={variant}
      childCount={
        variant === "folder-card" ? (folderChildCounts.get(item.id) ?? 0) : undefined
      }
      selected={effectiveSelected.has(item.id)}
      focused={focusId === item.id}
      thumbUrl={null}
      menuItems={itemMenuFor(item)}
      imageSource={dependencies.images}
      dragOut={dependencies.files.dragOut}
      onOpen={() => {
        if (variant === "folder-card" && openFolderBrowser(item)) return;
        // 打开详情同时保证该条在列表里有可见焦点；已在多选集合里时保留
        // 整个选择集合，不因为查看一条详情把批量操作清成单选。
        if (selectedIds.includes(item.id)) setFocusId(item.id);
        else selectOnly(item.id, visibleBoardItems);
        setDetail(item.id);
      }}
      onToggleSelect={() => selectToggle(item.id)}
      onSelectOnly={() => selectOnly(item.id, visibleBoardItems)}
      onSelectToggle={() => selectToggle(item.id)}
      onSelectRange={() => selectRange(item.id)}
      onContextMenu={(event) => openContextMenu(event, item, visibleBoardItems)}
      onInternalDragStart={(event) => internalDrag.start(event, dragIdsFor(item))}
      isClickSuppressed={internalDrag.shouldSuppressClick}
      onPreview={() => {
        if (variant !== "folder-card" || !openFolderBrowser(item)) setDetail(item.id);
      }}
      browseFolder={variant === "folder-card" && Boolean(dependencies.directoryBrowser && item.original_path)}
      onPreviewImage={item.kind === "image" ? () => setLightboxId(item.id) : undefined}
      dragEnabled={dependencies.files.nativeDragOut && canCopyItem(item)}
      dropInto={dropFolderId === item.id}
      resolveDragIds={() => dragIdsFor(item)}
      onDragSettled={onDragSettled}
      onDragError={onDragError}
    />
  );

  return (
    <div className={`shelf-workspace ${dragOver || externalTrashOver ? "drag-over" : ""}`}>
      {dropReceipts.map((receipt) => (
        <ShelfDropReceiptFeedback
          key={receipt.id}
          receipt={receipt}
          listRef={listRef}
          visible={active && fullViewVisible && !capsuleMode && !targetsOpen}
          expandGroup={expandDropGroup}
          expire={expireDropReceipt}
        />
      ))}
      {/* 完整详情：外壳右栏可用时投送到第三列；不可用时在内容区内嵌（见文件底部）。 */}
      {!targetsOpen && detailItem && detailHost && (
        <WorkbenchPageDetail>
          {dependencies.detail.render({
            item: detailItem,
            onClose: () => setDetail(null),
            onFileOp: (op) => openFileOp(op, [detailItem]),
            onRelocate: () => void relocateItemFlow(detailItem),
          })}
        </WorkbenchPageDetail>
      )}
      {!targetsOpen && !detailItem && focusedItem && (
        <WorkbenchPageDetail
          title="文件详情"
          actions={
            <button
              type="button"
              className="btn sm"
              onClick={() => setDetail(focusedItem.id)}
            >
              打开详情
            </button>
          }
        >
          <p className="wb-detail-title">
            <span>{focusedItem.display_name}</span>
          </p>
          {focusedItem.note && <p className="wb-detail-desc">{focusedItem.note}</p>}
          <WorkbenchDetailFacts
            rows={[
              { label: "类型", value: KIND_LABELS[focusedItem.kind] ?? focusedItem.kind },
              { label: "大小", value: formatBytes(focusedItem.byte_size) },
              { label: "来源", value: shelfSourceLabel(focusedItem.source_kind) },
              {
                label: "存储位置",
                value:
                  focusedItem.storage_mode === "managed"
                    ? `托管副本${focusedItem.managed_path ? ` · ${focusedItem.managed_path}` : ""}`
                    : `原文件引用${focusedItem.original_path ? ` · ${focusedItem.original_path}` : ""}`,
              },
              { label: "创建时间", value: clipboardTime(focusedItem.created_at) },
              {
                label: "整理状态",
                value: [
                  focusedItem.pinned ? "已置顶" : null,
                  focusedItem.favorite ? "已收藏" : null,
                ]
                  .filter(Boolean)
                  .join(" · ") || "未整理",
              },
            ]}
          />
          <div className="wb-detail-actions">
            <button
              type="button"
              className="btn sm"
              disabled={!isPhysicalItem(focusedItem)}
              onClick={() => {
                void dependencies.files
                  .revealItem(focusedItem.id)
                  .catch((e) => showToast(`定位失败：${errorMessage(e)}`, { kind: "error" }));
              }}
            >
              在资源管理器定位
            </button>
          </div>
        </WorkbenchPageDetail>
      )}
      {targetsOpen ? (
        /* 目标管理是独立内容视图：暂存架工具栏/筛选/列表/空态都不再挂载。
           拖入由 ShelfWorkspace 的消费者统一路由：命中目标卡片即投递，
           未命中仍暂存；这里只透传拖放高亮状态。 */
        dependencies.dropTargets.renderManager?.({
          onClose: () => {
            setTargetsOpen(false);
            setTargetsDirty(false);
          },
          onDirtyChange: setTargetsDirty,
          dragActive: targetsDragging,
          overTargetId,
          dropBlocked,
        }) ?? null
      ) : browsingFolder?.original_path && dependencies.directoryBrowser ? (
        <ShelfPinnedFolderBrowser
          key={browsingFolder.id + ":" + browsingFolder.original_path}
          rootPath={browsingFolder.original_path}
          rootName={browsingFolder.display_name}
          provider={dependencies.directoryBrowser}
          visible={active && fullViewVisible && !capsuleMode}
          onBack={closeFolderBrowser}
          relocating={folderRelocating}
          onRelocate={() => void relocateBrowsingFolder(browsingFolder)}
          onStage={stageFromFolder}
          groups={groups}
          defaultGroupId={DEFAULT_SHELF_GROUP_ID}
        />
      ) : (
        <>
      <ShelfToolbar
        searchDraft={searchDraft}
        onSearchChange={(value) => {
          setSearchDraft(value);
          onSearchInput(value);
        }}
        copyOnAdd={copyOnAdd}
        onCopyOnAddChange={setCopyOnAdd}
        kind={filter.kind}
        onKindChange={(kind) => void setFilter({ kind })}
        groupId={filter.group_id}
        groups={groups}
        onGroupChange={(groupId) => void setFilter({ group_id: groupId })}
        favoriteOnly={filter.favorite_only}
        onFavoriteOnlyChange={(favoriteOnly) =>
          void setFilter({ favorite_only: favoriteOnly })
        }
        hasFilters={hasFilters}
        filterCount={filterCount}
        onClearFilters={clearFilters}
        onPickFiles={() => void pickAndAdd(false)}
        onPickFolder={() => void pickAndAdd(true)}
        onPasteCurrent={() => void pasteCurrentClipboard()}
        onPasteScreenshot={() => void pasteScreenshot()}
        pasteBusy={pasteBusy}
        onAddLink={() => setLinkOpen((value) => !value)}
        onAddText={() => setTextDraft((value) => !value)}
        onAddFromClipboard={() => void toggleClipboardPicker()}
        onOpenTargets={() => {
          if (!dependencies.dropTargets.editable) return;
          setTargetsOpen(true);
          closeCleanupPanel();
        }}
        onOpenGroups={() => setGroupManagerOpen(true)}
        targetsEditable={dependencies.dropTargets.editable}
        onOpenCleanup={() => {
          if (cleanupOpen) {
            closeCleanupPanel();
          } else {
            cleanupSeq.current += 1;
            setCleanupPreview(null);
            setCleanupOpen(true);
          }
        }}
        onClearShelf={() => setConfirmClear(true)}
        onOpenDedup={() => setDedupOpen(true)}
        onOpenRules={() => {
          if (!dependencies.system.collectRules) return;
          setRulesOpen(true);
        }}
        rulesEditable={dependencies.system.collectRules}
        sendToEnabled={sendToEnabled}
        onToggleSendTo={() => {
          void toggleSendTo();
        }}
        helpArticleId="help.capture.shelf"
        view={view}
        onViewChange={setView}
        gridSize={gridSize}
        onGridSizeChange={setGridSize}
        trashRef={trashHitRef}
        trashActive={dragOver || externalTrashOver || internalDrag.active}
        trashOver={externalTrashOver || internalDrag.overTrash}
        onTrashClick={onTrashClick}
      />

      <ShelfGroupManager
        open={groupManagerOpen}
        groups={groups}
        onClose={() => setGroupManagerOpen(false)}
        onCreate={(name) => createGroup(name)}
        onRename={(id, name) => renameGroup(id, name)}
        onDelete={(id) => removeGroup(id)}
        onAppearance={(id, iconKey, colorToken) =>
          updateGroupAppearance(id, iconKey, colorToken)
        }
        onReorder={(ids) => reorderGroups(ids)}
        onDeliver={(group) => {
          setGroupManagerOpen(false);
          setDeliveryGroup(group);
        }}
      />

      {deliveryGroup && (
        <ShelfGroupDeliveryDialog
          open
          groupId={deliveryGroup.id}
          groupName={deliveryGroup.name}
          onClose={() => setDeliveryGroup(null)}
          onManageTargets={() => {
            setDeliveryGroup(null);
            setTargetsOpen(true);
          }}
          onDone={() => {
            void refreshMeta();
            void load({ silent: true });
          }}
        />
      )}

      {/* 投递目标管理已改为独立视图（见顶部 targetsOpen 分支），此处不再内联。 */}

      {/* 清理设置面板 */}
      {cleanupOpen && (
        <CleanupPanel
          stats={stats}
          preview={cleanupPreview}
          busy={cleanupBusy || cleanupPreviewBusy}
          onPreview={runCleanupPreview}
          onRun={() => void askCleanupNow()}
          onClose={closeCleanupPanel}
          system={dependencies.system}
        />
      )}

      {/* 添加链接行 */}
      {linkOpen && (
        <div className="shelf-inline-form" role="form" aria-label="添加网页链接">
          <input
            type="url"
            className="input-embedded"
            placeholder="https://…"
            aria-label="链接地址"
            value={linkDraft}
            autoFocus
            onChange={(e) => setLinkDraft(e.target.value)}
            onKeyDown={(e) => e.key === "Enter" && void submitLink()}
          />
          <button type="button" className="btn sm primary" onClick={() => void submitLink()}>
            添加
          </button>
          <button type="button" className="btn sm" onClick={() => setLinkOpen(false)}>
            取消
          </button>
        </div>
      )}

      {/* 添加文本行 */}
      {textDraft && (
        <div className="shelf-inline-form column" role="form" aria-label="添加文本片段">
          <textarea
            className="shelf-text-input"
            rows={4}
            placeholder="粘贴或输入要暂存的文本（≤512KB）"
            aria-label="文本内容"
            value={textValue}
            autoFocus
            onChange={(e) => setTextValue(e.target.value)}
          />
          <div className="shelf-inline-actions">
            <button type="button" className="btn sm primary" onClick={() => void submitText()}>
              添加
            </button>
            <button
              type="button"
              className="btn sm"
              onClick={() => {
                setTextDraft(false);
                setTextValue("");
              }}
            >
              取消
            </button>
          </div>
        </div>
      )}

      {/* 从剪贴板添加 */}
      {clipOpen && (
        <div className="shelf-clip-picker" role="dialog" aria-label="从剪贴板选择条目">
          <div className="shelf-clip-head">
            <Clipboard size={14} aria-hidden="true" /> 最近的剪贴板条目
            <button
              type="button"
              className="icon-btn sm"
              aria-label="关闭剪贴板选择"
              onClick={() => setClipOpen(false)}
            >
              <X size={12} aria-hidden="true" />
            </button>
          </div>
          {clipboardEntries.length === 0 ? (
            <p className="shelf-clip-empty">剪贴板历史为空或未启用剪贴板模块</p>
          ) : (
            <ul className="shelf-clip-list">
              {clipboardEntries.map((c) => (
                <li key={c.id}>
                  <span className="shelf-clip-kind">
                    {KIND_LABELS[c.kind as ShelfKind] ?? c.kind}
                  </span>
                  <span className="shelf-clip-preview" title={c.preview}>
                    {c.preview}
                  </span>
                  <button type="button" className="btn sm" onClick={() => void addFromClip(c.id)}>
                    添加
                  </button>
                </li>
              ))}
            </ul>
          )}
        </div>
      )}

      {(mutationSyncError || error) && items.length > 0 && (
        <div className="shelf-error" role="alert">
          {mutationSyncError ?? error}
          <button type="button" className="btn sm" onClick={() => void retryShelfSync()}>
            重试同步
          </button>
        </div>
      )}

      {/* 文件操作内嵌面板（移动 / 复制共享） */}
      {fileOpRequest && (
        <ShelfFileOpPanel
          request={fileOpRequest}
          onClose={() => setFileOpRequest(null)}
          store={shelfStore}
          files={dependencies.files}
        />
      )}

      {/* 列表 / 网格：同一个滚动容器与同一批条目，只切换布局。
          框选从容器空白处起拖；卡片主体仍由 useShelfDragOut 负责拖出。 */}
      <div
        className={`shelf-list shelf-list--${view} shelf-grid-${gridSize}`}
        role="list"
        aria-label="暂存条目"
        ref={listRef}
        tabIndex={0}
        onKeyDown={handleListKeyDown}
        onContextMenu={openAddContextMenu}
        onPointerDown={(event) => {
          const target = event.target as Element | null;
          if (
            !target?.closest?.(
              "[data-shelf-id],button,input,textarea,select,a,[data-marquee-ignore]",
            )
          ) {
            listRef.current?.focus({ preventScroll: true });
          }
          marquee.onPointerDown(event);
        }}
        onClickCapture={(event) => {
          // 框选收尾的 click 不得清空刚提交的选择。
          if (marquee.shouldSuppressClick()) {
            event.preventDefault();
            event.stopPropagation();
          }
        }}
      >
        {folderItems.length > 0 && (
          <section className="shelf-section shelf-section--folders" aria-label="固定文件夹">
            <ShelfSectionHead
              icon={<Pin size={15} />}
              title="固定文件夹"
              description="常用或需要持续关注的文件夹，固定显示，便于快速访问"
              count={folderItems.length}
            />
            <div className="shelf-folder-grid ui-adaptive-grid">
              {folderItems.map((item) => renderShelfCard(item, "folder-card"))}
            </div>
          </section>
        )}
        {showGroupBoard &&
          groupSections.map((group) => {
            const Icon = shelfGroupIcon(group.iconKey);
            const isNone = group.id === "__none__";
            const loadMore = isNone ? loadMoreNone : () => loadMoreGroup(group.id);
            return (
              <section
                key={group.id}
                className={`shelf-section shelf-section--group${
                  internalDrag.overGroupId === group.id ? " is-drop-target" : ""
                }${externalGroupOverId === group.id ? " is-external-drop-target" : ""}${
                  group.collapsed ? " is-collapsed" : ""
                }`}
                aria-label={`分区：${group.name}`}
                data-shelf-group-id={group.id}
              >
                {/* 标题主区域整体是折叠/展开按钮；操作按钮放在独立兄弟区，不嵌套。 */}
                <div
                  className="shelf-group-section-head"
                  data-marquee-ignore
                  onClick={(event) => {
                    if (internalDrag.shouldSuppressClick() || marquee.shouldSuppressClick()) return;
                    if ((event.target as Element | null)?.closest?.("button, a, input, [role='button']")) return;
                    toggleGroupCollapsed(group.id);
                  }}
                >
                  <button
                    type="button"
                    className="shelf-group-section-toggle"
                    aria-expanded={!group.collapsed}
                    aria-controls={group.contentId}
                    aria-label={`${group.name}，${group.fileCount} 个文件${
                      group.folderCount > 0 ? `，${group.folderCount} 个文件夹` : ""
                    }`}
                    onClick={() => toggleGroupCollapsed(group.id)}
                  >
                    <span className="shelf-group-section-chevron" aria-hidden="true">
                      <ChevronRight size={13} />
                    </span>
                    <span
                      className={`shelf-group-color-dot ${shelfGroupColorClass(group.colorToken)}`}
                    >
                      <Icon size={15} aria-hidden="true" />
                    </span>
                    <span className="shelf-group-section-name">{group.name}</span>
                    {group.builtin && <span className="shelf-group-builtin">内置</span>}
                    <span className="shelf-group-section-count">
                      {group.loading ? "读取中…" : `${group.fileCount} 个文件`}
                    </span>
                    {group.folderCount > 0 && (
                      <span className="shelf-group-section-folders">
                        {group.folderCount} 个文件夹（固定区）
                      </span>
                    )}
                  </button>
                  <div className="shelf-group-section-actions">
                    {!group.collapsed && !group.loading && group.hasMore && (
                      <button
                        type="button"
                        className="btn sm shelf-group-section-more"
                        onClick={() => void loadMore()}
                      >
                        加载更多
                      </button>
                    )}
                    {!group.collapsed &&
                      !group.loading &&
                      group.fileCount > group.items.length &&
                      !group.hasMore && (
                        <button
                          type="button"
                          className="btn sm shelf-group-section-more"
                          onClick={() =>
                            void setFilter({ group_id: isNone ? "none" : group.id })
                          }
                        >
                          查看全部
                        </button>
                      )}
                    {internalDrag.active && (
                      <span className="shelf-group-section-drop">
                        {internalDrag.overGroupId === group.id ? "松开归入此分区" : "Alt+拖到此分区"}
                      </span>
                    )}
                  </div>
                </div>
                <div
                  id={group.contentId}
                  className="shelf-group-section-content"
                  hidden={group.collapsed}
                >
                  {group.collapsed ? null : group.error ? (
                    <div className="shelf-group-empty is-error" role="alert">
                      <span className="shelf-group-empty-icon" aria-hidden="true">
                        <AlertTriangle size={18} />
                      </span>
                      <p className="shelf-group-empty-title">分区读取失败</p>
                      <p className="shelf-group-empty-hint">{group.error}</p>
                    </div>
                  ) : group.loading && group.items.length === 0 ? (
                    <div className="shelf-group-empty is-loading" role="status" aria-live="polite">
                      <span className="shelf-group-empty-icon" aria-hidden="true">
                        <Loader2 size={18} className="spin" />
                      </span>
                      <p className="shelf-group-empty-title">正在读取此分区…</p>
                      <p className="shelf-group-empty-hint">读取完成后会自动显示该分区的内容</p>
                    </div>
                  ) : group.items.length > 0 ? (
                    <div className={`shelf-file-list shelf-file-list--${view}`}>
                      {group.items.map((item) => renderShelfCard(item, "default"))}
                    </div>
                  ) : (
                    <div className="shelf-group-empty" role="status">
                      <span className="shelf-group-empty-icon" aria-hidden="true">
                        <Icon size={18} />
                      </span>
                      <p className="shelf-group-empty-title">这个分区还没有内容</p>
                      <p className="shelf-group-empty-hint">
                        拖入文件或按住 Alt 拖动卡片，即可归入此分区
                      </p>
                    </div>
                  )}
                </div>
                {dropCueTarget && externalGroupOverId === group.id && (
                  <ShelfDropCue target={dropCueTarget} copy={copyOnAdd} />
                )}
              </section>
            );
          })}

        {!showGroupBoard && fileItems.length > 0 && (
          <section className="shelf-section shelf-section--files" aria-label="文件">
            <ShelfSectionHead
              icon={<FileText size={16} />}
              title="文件"
              description="临时收集的文件，支持筛选、整理与投递"
              count={fileItems.length}
              action={
                <DropdownMenu
                  trigger={({ expanded, ...props }) => (
                    <button
                      {...props}
                      aria-expanded={expanded}
                      type="button"
                      className="shelf-sort-btn"
                      aria-label={`文件排序：${fileSort === "recent" ? "最近插入" : "置顶优先"}`}
                      data-tip="切换文件排序"
                    >
                      {fileSort === "recent" ? "最近插入" : "置顶优先"}
                      <ChevronDown size={13} aria-hidden="true" />
                    </button>
                  )}
                  items={[
                    {
                      key: "recent",
                      label: "最近插入",
                      radio: true,
                      checked: fileSort === "recent",
                      onSelect: () => setFileSort("recent"),
                    },
                    {
                      key: "default",
                      label: "置顶优先",
                      radio: true,
                      checked: fileSort === "default",
                      onSelect: () => setFileSort("default"),
                    },
                  ]}
                  menuLabel="文件排序"
                  placement="bottom-end"
                  menuMinWidth={150}
                />
              }
            />
            <div className={`shelf-file-list shelf-file-list--${view}`}>
              {fileItems.map((item) => renderShelfCard(item, "default"))}
            </div>
            {dropCueTarget && <ShelfDropCue target={dropCueTarget} copy={copyOnAdd} />}
          </section>
        )}
        {items.length === 0 && !loading && (mutationSyncError || error) && (
          <div className="shelf-empty is-error" role="alert">
            <p>暂存架读取失败</p>
            <p className="shelf-empty-sub">{mutationSyncError ?? error}</p>
            <button type="button" className="btn sm" onClick={() => void retryShelfSync()}>
              重试同步
            </button>
          </div>
        )}
        {items.length === 0 && !loading && !error && !mutationSyncError && filteredEmpty && (
          <div className="shelf-empty">
            <FilterX size={22} strokeWidth={1.5} aria-hidden="true" />
            <p>没有匹配的文件</p>
            <p className="shelf-empty-sub">
              {hasFilters
                ? `当前筛选条件下没有结果；暂存架里仍有 ${stats?.total ?? 0} 项。`
                : `暂存架里仍有 ${stats?.total ?? 0} 项，可重新加载查看。`}
            </p>
            <button type="button" className="btn sm" onClick={clearFilters}>
              清除筛选
            </button>
          </div>
        )}
        {items.length === 0 && !loading && !error && !mutationSyncError && !filteredEmpty && (
          <div className="shelf-empty">
            <Upload size={22} strokeWidth={1.5} aria-hidden="true" />
            <p>把文件、图片拖进窗口，或用上方「添加」收纳链接与文本。</p>
            <p className="shelf-empty-sub">
              暂存架与剪贴板互相独立：这里只保存你主动放入的内容，删除剪贴板历史不影响暂存架。
              加入后按住卡片可拖到资源管理器或其他窗口。
            </p>
            <div className="shelf-empty-actions">
              <button type="button" className="btn sm primary" onClick={() => void pickAndAdd(false)}>
                <Plus size={13} aria-hidden="true" /> 添加文件
              </button>
              <button type="button" className="btn sm" onClick={() => void pickAndAdd(true)}>
                添加文件夹
              </button>
            </div>
          </div>
        )}
        {loading && (
          <div className="shelf-loading" aria-live="polite">
            <Loader2 size={16} className="spin" aria-hidden="true" /> 加载中…
          </div>
        )}
        {!showGroupBoard && fileItems.length === 0 && dropCueTarget && (
          <ShelfDropCue target={dropCueTarget} copy={copyOnAdd} />
        )}
        {/* 框选矩形：内容坐标系，随列表滚动；纯视觉层不接收指针事件。 */}
        {marquee.rect && (
          <div
            className="shelf-marquee"
            aria-hidden="true"
            style={{
              left: marquee.rect.left,
              top: marquee.rect.top,
              width: marquee.rect.width,
              height: marquee.rect.height,
            }}
          />
        )}
      </div>

      {items.length < total && (
        <button type="button" className="btn sm shelf-more-btn" onClick={() => void loadMore()}>
          加载更多（{items.length}/{total}）
        </button>
      )}

      {/* 多选操作栏 */}
      {selectedIds.length > 0 && marqueePreview === null && (
        <div className="shelf-selectbar" role="toolbar" aria-label="批量操作">
          <span className="shelf-selectbar-count">已选 {selectedIds.length} 项</span>
          <button
            type="button"
            className="btn sm"
            data-tip="全选本页"
            onClick={selectVisibleItems}
          >
            全选
          </button>
          <span className="flex-spacer" />
          <button
            type="button"
            className="icon-btn sm"
            aria-label="收藏所选"
            data-tip="收藏所选"
            onClick={favoriteSelected}
          >
            <Star size={14} aria-hidden="true" />
          </button>
          <button
            type="button"
            className="icon-btn sm"
            aria-label="批量关联项目或任务"
            data-tip="批量关联项目/任务"
            onClick={() => setBatchLinkTargetIds([...selectedIds])}
          >
            <Link2 size={14} aria-hidden="true" />
          </button>
          <button
            type="button"
            className="icon-btn sm"
            aria-label="批量标签"
            data-tip="批量添加/移除标签"
            onClick={() => setTagTargetIds([...selectedIds])}
          >
            <Tag size={14} aria-hidden="true" />
          </button>
          <button
            type="button"
            className="icon-btn sm"
            aria-label="检测所选重复内容"
            data-tip="检测重复内容（只提示）"
            onClick={() => setDedupOpen(true)}
          >
            <CopyCheck size={14} aria-hidden="true" />
          </button>
          <DropdownMenu
            trigger={({ expanded, ...props }) => (
              <button
                {...props}
                aria-expanded={expanded}
                type="button"
                className="icon-btn sm"
                aria-label="批量文件操作"
                data-tip="移动到分组 / 文件操作"
                onClick={() => {
                  props.onClick?.();
                  // 打开菜单时才读取最近投递目标（不在挂载时增加 IPC）。
                  void loadDropTargets();
                }}
              >
                <FolderInput size={14} aria-hidden="true" />
              </button>
            )}
            items={[
              ...(dropTargets.length > 0
                ? [
                    { key: "deliver-label", label: "投递到目标目录", disabled: true },
                    ...dropTargets.slice(0, 4).map((target) => ({
                      key: `deliver-${target.id}`,
                      label: target.name,
                      disabled: !target.available || deliverableSelected.length === 0,
                      description: target.available
                        ? target.op_mode === "move"
                          ? "移动原文件（投递后原路径失效）"
                          : "复制原文件（保留暂存记录）"
                        : "目录当前不可用",
                      onSelect: () => void deliverSelectedTo(target.id),
                    })),
                  ]
                : []),
              ...(groups.length > 0 && groupableSelected.length > 0
                ? [{ key: "group-label", label: "移动到分组", disabled: true }]
                : []),
              ...(groupableSelected.length > 0
                ? groups.map((group) => ({
                    key: group.id,
                    label: group.name,
                    onSelect: () => moveSelectedToGroup(group.id),
                  }))
                : []),
              ...(groupableSelected.length > 0
                ? [
                    {
                      key: "none",
                      label: "未分组",
                      onSelect: () => moveSelectedToGroup("none"),
                    },
                  ]
                : []),
              {
                key: "copy-files",
                label: "复制文件",
                onSelect: copySelectedFiles,
              },
              {
                key: "move-to",
                label: "移动原文件到…",
                disabled: movableSelected.length === 0,
                description: "仅引用模式且文件存在时可移动",
                onSelect: () => openFileOp("move", resolveLoadedShelfItems(selectedIds)),
              },
              {
                key: "copy-to",
                label: copyLabel,
                disabled: copyableSelected.length === 0,
                description: copyHasManaged
                  ? "托管副本导出为副本，引用文件复制到目标目录"
                  : "复制到目标目录，原文件与暂存记录保持不变",
                onSelect: () => openFileOp("copy", resolveLoadedShelfItems(selectedIds)),
              },
            ]}
            menuLabel="批量文件操作"
            placement="top-end"
            menuMinWidth={190}
          />
          <button
            type="button"
            className="icon-btn sm danger"
            aria-label="删除所选"
            data-tip="删除所选（受保护条目跳过）"
            onClick={() => openDeleteConfirm(selectedIds)}
          >
            <Trash2 size={14} aria-hidden="true" />
          </button>
          <button
            type="button"
            className="icon-btn sm"
            aria-label="取消选择"
            data-tip="取消选择"
            onClick={clearSelection}
          >
            <X size={14} aria-hidden="true" />
          </button>
        </div>
      )}

      {/* 详情（无外壳右栏时的回退）：窄窗 / 右栏关闭时以右侧抽屉呈现，
          不把列表页推长、也不裁掉操作按钮。 */}
      {detailItem && !detailHost && (
        <div className="shelf-detail-drawer" role="region" aria-label="文件详情">
          {dependencies.detail.render({
            item: detailItem,
            onClose: () => setDetail(null),
            onFileOp: (op) => openFileOp(op, [detailItem]),
            onRelocate: () => void relocateItemFlow(detailItem),
          })}
        </div>
      )}


      {/* 批量关联项目/任务（复用关系表，不复制内容） */}
      <ShelfBatchLinkDialog
        open={batchLinkTargetIds !== null}
        ids={batchLinkTargetIds ?? []}
        store={shelfStore}
        relations={dependencies.relations}
        onClose={() => setBatchLinkTargetIds(null)}
      />
      <ShelfTagDialog
        open={tagTargetIds !== null}
        ids={tagTargetIds ?? []}
        store={shelfStore}
        onClose={() => setTagTargetIds(null)}
      />
      <ShelfDuplicateDialog
        open={dedupOpen}
        ids={selectedIds.length > 0 ? selectedIds : undefined}
        store={shelfStore}
        onClose={() => setDedupOpen(false)}
      />
      {dependencies.system.collectRules
        ? dependencies.system.renderCollectRules({
            open: rulesOpen,
            onClose: () => setRulesOpen(false),
          })
        : null}

      {/* 右键菜单：卡片/已选集合走条目操作；列表空白处走「更多添加方式」。 */}
      {contextMenu && (
        <ShelfContextMenu
          open
          x={contextMenu.x}
          y={contextMenu.y}
          label={
            contextMenu.mode === "add"
              ? "更多添加方式"
              : `条目操作（${contextMenu.ids.length} 项）`
          }
          items={
            contextMenu.mode === "add"
              ? addActionsFor()
              : contextActionsFor(contextMenu.ids)
          }
          onClose={() => setContextMenu(null)}
        />
      )}

      {/* 图片灯箱：缩略图单击直达；左右键按当前筛选/排序连续浏览。 */}
      {lightboxItem && (
        <ShelfImageLightbox
          item={lightboxItem}
          images={imageItems}
          imageSource={dependencies.images}
          loadingMore={lightboxLoading}
          onClose={() => setLightboxId(null)}
          onNavigate={(direction) => void navigateLightbox(direction)}
          onRequestDetail={(id) => {
            setLightboxId(null);
            setDetail(id);
          }}
          onFavorite={(item) => {
            updateItem(item.id, { favorite: !item.favorite }).catch((e) =>
              showToast(`更新收藏失败：${errorMessage(e)}`, { kind: "error" }),
            );
          }}
          onCopyImage={copyLightboxImage}
          onReveal={(item) => {
            dependencies.files
              .revealItem(item.id)
              .catch((e) =>
                showToast(`打开所在文件夹失败：${errorMessage(e)}`, { kind: "error" }),
              );
          }}
          onRequestDelete={(item) => {
            setLightboxId(null);
            openDeleteConfirmForEntry([item.id]);
          }}
        />
      )}

      {/* 外部文件拖入垃圾桶：先显示真实数量与保护原因，确认后才调用回收站。 */}
      <ShelfRecycleDialog
        open={Boolean(pendingRecycle)}
        preview={pendingRecycle?.preview ?? null}
        busy={recycleBusy || recyclePreviewBusy}
        onConfirm={() => void confirmRecycle()}
        onCancel={() => {
          if (!recycleBusy) setPendingRecycle(null);
        }}
      />

      {/* Alt+拖动时的轻量跟随提示（不改变列表布局）。 */}
      {internalDrag.active && internalDrag.point && (
        <div
          className="shelf-trash-ghost"
          aria-hidden="true"
          style={{ left: internalDrag.point.x + 14, top: internalDrag.point.y + 14 }}
        >
          <Trash2 size={13} strokeWidth={1.8} />
          松开移入垃圾桶
        </div>
      )}

      {/* 删除确认（含受保护条目提示） */}
      <ConfirmDialog
        open={confirmDelete}
        title={
          pendingDelete?.includeProtected
            ? "删除受保护的条目？"
            : `删除 ${pendingDelete?.ids.length ?? 0} 个条目？`
        }
        detail={
          pendingDelete?.includeProtected
            ? `所选条目${protectedReason(
                pendingDelete.hasFlags,
                pendingDelete.hasScene,
              )}，需要你确认后才会一并删除。${
                pendingDelete.hasScene ? "删除后对应场景会失去这些文件引用。" : ""
              }删除会移入暂存回收站，可立即撤销；引用的原文件不受影响。`
            : `收藏、置顶与被场景引用的条目会被跳过并保留。${
                pendingDelete && (pendingDelete.hasFlags || pendingDelete.hasScene)
                  ? `（本次所选${protectedReason(pendingDelete.hasFlags, pendingDelete.hasScene)}）`
                  : ""
              }删除会移入暂存回收站，7 天内可撤销；引用模式的原文件不受影响。`
        }
        confirmLabel="删除"
        danger
        busy={deletionBusy}
        onConfirm={() => {
          const target = pendingDelete;
          if (!target) return;
          void (async () => {
            try {
              const result = await trashItems(target.ids, target.includeProtected);
              const { report } = result;
              if (report.removed > 0) {
                showToast(
                  `已移除 ${report.removed} 项${
                    report.skipped_protected > 0
                      ? `，${report.skipped_protected} 项受保护已保留`
                      : ""
                  } · 可撤销`,
                  {
                    kind: report.skipped_protected > 0 ? "warning" : "success",
                    action: {
                      label: "撤销",
                      run: () => void undoTrash(report.batch_id),
                    },
                  },
                );
              } else if (report.skipped_protected > 0) {
                showToast(`${report.skipped_protected} 项受保护，未删除`, {
                  kind: "warning",
                });
              } else {
                showToast("没有可删除的条目", { kind: "info" });
              }
              if (!result.synced) {
                showToast("删除已执行，但列表同步失败；可稍后重试同步", {
                  kind: "warning",
                  action: { label: "重试同步", run: () => void retryShelfSync() },
                });
              }
            } catch (e) {
              showToast(`删除暂存项失败：${errorMessage(e)}`, { kind: "error" });
            } finally {
              setConfirmDelete(false);
              setPendingDelete(null);
            }
          })();
        }}
        onCancel={() => {
          setConfirmDelete(false);
          setPendingDelete(null);
        }}
      />

      {/* 清空确认 */}
      <ConfirmDialog
        open={confirmClear}
        title="清空暂存架？"
        detail="删除全部未收藏、未置顶、未被场景引用的条目（收藏、置顶与场景引用条目保留）。清空不会进入暂存回收站，无法撤销；托管副本会立即删除，引用的原文件不受影响。如需可撤销，请改用选择后「删除」。"
        confirmLabel="清空"
        danger
        busy={deletionBusy}
        onConfirm={() => {
          void (async () => {
            try {
              const result = await shelfStore.getState().clearShelf(false);
              notifyShelfMutation(result, "clear");
            } catch (e) {
              showToast(`清空暂存架失败：${errorMessage(e)}`, { kind: "error" });
            } finally {
              setConfirmClear(false);
            }
          })();
        }}
        onCancel={() => setConfirmClear(false)}
      />

      {/* 过期清理确认：dry-run 只做预览；确认后才执行真实清理。
          预览与执行之间可能有时间差，最终以后端执行报告为准。 */}
      <ConfirmDialog
        open={confirmCleanup}
        title="清理过期条目？"
        detail={
          cleanupPreview
            ? `预计清理 ${cleanupPreview.candidates} 项，释放约 ${formatBytes(cleanupPreview.freed_bytes)} 托管空间。${
                cleanupPreview.skipped_protected > 0
                  ? `另有 ${cleanupPreview.skipped_protected} 项因收藏、置顶或场景引用而保留。`
                  : ""
              }只会删除 Task Dock 托管的副本与暂存记录，不会删除你的原始文件；收藏、置顶及被场景引用的条目默认保留。实际结果以执行后报告为准。`
            : undefined
        }
        confirmLabel="确认清理"
        danger
        busy={cleanupBusy}
        onConfirm={() => void confirmCleanupNow()}
        onCancel={() => {
          if (cleanupBusy) return;
          setConfirmCleanup(false);
        }}
      />
        </>
      )}

      {/* 外部定位（胶囊最近暂存/全局搜索）遇到目标管理未保存表单：
          确认后才离开；取消只丢定位意图，保留编辑内容。 */}
      <ConfirmDialog
        open={locateConfirm}
        title="放弃未保存的目标修改并查看文件？"
        detail="投递目标管理中还有未保存的修改。继续会放弃这些输入，返回文件暂存架并定位到该条目。"
        confirmLabel="放弃并定位"
        danger
        onConfirm={() => {
          const intent = locatePending;
          setLocateConfirm(false);
          setLocatePending(null);
          setTargetsOpen(false);
          setTargetsDirty(false);
          if (intent) void runLocate(intent);
        }}
        onCancel={() => {
          setLocateConfirm(false);
          setLocatePending(null);
        }}
      />
    </div>
  );
}

function CleanupPanel({
  stats,
  preview,
  busy,
  onPreview,
  onRun,
  onClose,
  system,
}: {
  stats: ShelfState["stats"];
  preview: CleanupPreview | null;
  busy: boolean;
  onPreview: () => void;
  onRun: () => void;
  onClose: () => void;
  system: ShelfDependencies["system"];
}) {
  const showToast = useUiStore((s) => s.showToast);
  const [auto, setAuto] = useState<boolean | null>(null);
  const [days, setDays] = useState<number>(30);

  useEffect(() => {
    let alive = true;
    system
      .loadSettings()
      .then((settings) => {
        if (!alive) return;
        setAuto(settings.shelf_auto_cleanup_enabled ?? false);
        setDays(settings.shelf_retention_days ?? 30);
      })
      .catch(() => alive && setAuto(false));
    return () => {
      alive = false;
    };
  }, [system]);

  const setAutoCleanup = async (enabled: boolean) => {
    setAuto(enabled);
    try {
      await system.updateSettings({ shelf_auto_cleanup_enabled: enabled });
    } catch (e) {
      setAuto(!enabled);
      showToast(`保存自动清理设置失败：${errorMessage(e)}`, { kind: "error" });
    }
  };

  const setRetention = async (d: number) => {
    const prev = days;
    setDays(d);
    try {
      await system.updateSettings({ shelf_retention_days: d });
    } catch (e) {
      setDays(prev);
      showToast(`保存保留天数失败：${errorMessage(e)}`, { kind: "error" });
    }
  };

  return (
    <div className="shelf-cleanup-panel" role="dialog" aria-label="空间占用与清理设置">
      <div className="shelf-cleanup-head">
        <HardDrive size={14} aria-hidden="true" /> 空间与清理
        <button type="button" className="icon-btn sm" aria-label="关闭清理设置" onClick={onClose}>
          <X size={12} aria-hidden="true" />
        </button>
      </div>
      {stats && (
        <ul className="shelf-cleanup-stats">
          <li>
            条目 {stats.total}（文件 {stats.file_count} · 图片 {stats.image_count} · 文件夹{" "}
            {stats.folder_count} · 链接 {stats.link_count} · 文本 {stats.text_count}）
          </li>
          <li>
            托管占用 {formatBytes(stats.managed_bytes)}（配额 {stats.quota_mb} MB）
          </li>
          <li>磁盘实际占用 {formatBytes(stats.disk_bytes)}</li>
        </ul>
      )}
      <label className="shelf-cleanup-row">
        <input
          type="checkbox"
          checked={auto ?? false}
          onChange={(e) => void setAutoCleanup(e.target.checked)}
        />
        启用自动过期清理（默认关闭；启用后每 1 小时检查一次）
      </label>
      <label className="shelf-cleanup-row">
        过期天数
        <input
          type="number"
          min={1}
          max={3650}
          className="input-embedded shelf-days-input"
          aria-label="过期天数"
          value={days}
          onChange={(e) => {
            const v = Number(e.target.value);
            if (Number.isFinite(v) && v >= 1 && v <= 3650) void setRetention(v);
          }}
        />
        （收藏、置顶、场景引用条目不自动清理）
      </label>
      <p className="shelf-cleanup-hint">
        「立即清理过期」会先预览并二次确认；只删除 Task Dock 托管的副本与暂存记录，不会删除你的原始文件。
      </p>
      <div className="shelf-cleanup-actions">
        <button type="button" className="btn sm" disabled={busy} onClick={onPreview}>
          预览可清理
        </button>
        <button type="button" className="btn sm danger" disabled={busy} onClick={onRun}>
          {busy ? <Loader2 size={13} className="spin" aria-hidden="true" /> : null}
          立即清理过期
        </button>
      </div>
      {preview && (
        <p className="shelf-cleanup-preview" role="status">
          可清理 {preview.candidates} 项，预计释放 {formatBytes(preview.freed_bytes)}
          {preview.skipped_protected > 0 &&
            `；${preview.skipped_protected} 项因收藏、置顶或场景引用被跳过`}
        </p>
      )}
    </div>
  );
}
