/**
 * 暂存架的本地 UI 状态：偏好排序、框选预览、焦点、灯箱、待回收、垃圾桶悬停、
 * 右键菜单，以及三个「最新值镜像」ref（选择集 / 条目 / 拖入目标）。
 *
 * 这里的每项都只服务渲染与手势，不落库；唯一会被写回的是排序与视图偏好，
 * 由三个 effect 顺手持久化。失效清理也放在本层：筛选或视图一变，框选预览、
 * 右键菜单与已不可见的焦点立即作废，避免松手提交到看不见的行。
 */
import { useCallback, useEffect, useRef, useState } from "react";
import type { Dispatch, SetStateAction } from "react";

import type {
  ShelfDropTarget,
  ShelfItem,
  ShelfRecyclePreview,
} from "../../lib/contracts/models";
import type { ShelfDependencies } from "./shelfDependencyTypes";
import {
  SHELF_FILE_SORT_KEY,
  SHELF_GRID_SIZE_KEY,
  SHELF_VIEW_KEY,
  readFileSortPref,
  writePref,
  type ShelfFileSort,
} from "./shelfWorkspacePrefs";
import type { CleanupPreview } from "./shelfWorkspaceText";

type StoreState = ReturnType<ShelfDependencies["store"]["getState"]>;

export interface ShelfLocalStateDeps {
  /** 视图形态（列表/网格/看板）与网格尺寸，来自偏好。 */
  view: string;
  gridSize: string;
  setCleanupOpen: Dispatch<SetStateAction<boolean>>;
  cleanupOpen: boolean;
  cleanupSeq: { current: number };
  setCleanupPreview: Dispatch<SetStateAction<CleanupPreview | null>>;
  setConfirmCleanup: Dispatch<SetStateAction<boolean>>;
  filter: StoreState["filter"];
  items: ShelfItem[];
  selectedIds: string[];
}

export function useShelfLocalState(input: ShelfLocalStateDeps) {
  const {
    view,
    gridSize,
    setCleanupOpen,
    cleanupOpen,
    cleanupSeq,
    setCleanupPreview,
    setConfirmCleanup,
    filter,
    items,
    selectedIds,
  } = input;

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



  // 全局搜索 / 胶囊最近暂存定位：必须先回到文件暂存架视图，再打开详情。
  // 目标管理有未保存表单时不能静默丢弃：弹确认，取消后意图已消费，不会延迟误执行。
  // 定位意图通过依赖装配订阅；预览的 locate 为空实现，不会消费生产 pendingLocate。

  return {
    fileSort,
    setFileSort,
    marqueePreview,
    setMarqueePreview,
    focusId,
    setFocusId,
    anchorRef,
    lightboxId,
    setLightboxId,
    lightboxLoading,
    setLightboxLoading,
    pendingRecycle,
    setPendingRecycle,
    recycleBusy,
    setRecycleBusy,
    recyclePreviewBusy,
    setRecyclePreviewBusy,
    externalTrashOver,
    setExternalTrashOver,
    trashHitRef,
    contextMenu,
    setContextMenu,
    selectedIdsRef,
    itemsRef,
    dropTargetsRef,
    closeCleanupPanel,
  };
}
