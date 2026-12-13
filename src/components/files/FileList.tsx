//! 文件列表/网格（虚拟化渲染 + 选择 + 缩略图占位）。
//!
//! 大目录红线（任务规范 §10）：数千条目不一次性建 DOM——窗口化渲染，
//! 列表行高固定 26px，网格按列数分行虚拟化；缩略图客户端并发 ≤3、缓存有界。
//! 排序/筛选在内存完成（≤8000 条，JS 排序远低于交互阈值），不重复请求后端。

import {
  useEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type PointerEvent as ReactPointerEvent,
  type ReactNode,
} from "react";

import { ArrowDown, ArrowUp, ChevronDown, ChevronRight } from "lucide-react";

import type { FsEntry } from "../../lib/bridge";
import { layoutFileGroups, type FileEntryGroup, type FileGroupRows, type FileGroupSection } from "../../lib/filesWorkspace/fileGroups";
import { basename, joinPath, pathKey } from "../../lib/filesWorkspace/pathUtils";
import type { PersistedScrollAnchor } from "../../lib/filesWorkspace/persist";
import {
  autoScrollVelocity,
  marqueeHitTest,
  normalizeMarqueeRect,
  toMarqueeContentPoint,
  type MarqueeBodyRect,
  type MarqueeGeometry,
} from "../../lib/filesWorkspace/marqueeSelection";
import { getFwDragState, subscribeFwDrag } from "../../lib/filesWorkspace/interactions";
import { filterTransferablePaths } from "../../lib/filesWorkspace/transfer";
import { useLocale } from "../../hooks/useLocale";
import type { GridSize, SortField } from "../../store/useFilesWorkspaceStore";

import {
  BODY_PAD_X,
  BOTTOM_PAD,
  DEFAULT_GRID_SIZE,
  GROUP_ROW_H,
  GRID_METRICS,
  LIST_HEAD_H,
  LIST_ROW_H,
  TOP_PAD,
  gridLayout,
  type GridLayout,
} from "./listMetrics";
import {
  activeSessions,
  findAnchorIndex,
  rememberScroll,
  resolveSessionKey,
  scrollCache,
} from "./listScrollCache";

// 拆分后仍从本文件导出：测试与调用方按原路径取几何常量与滚动缓存工具。
export {
  BOTTOM_PAD,
  DEFAULT_GRID_SIZE,
  GRID_METRICS,
  LIST_ROW_H,
  TOP_PAD,
  TRAIL_PAD,
  gridLayout,
} from "./listMetrics";
export type { GridLayout, GridMetrics } from "./listMetrics";
export { __resetScrollCache, __scrollCacheForTest, pruneScrollSessions } from "./listScrollCache";

/** 鼠标移动超过该距离才从「空白点击」升级为框选，避免手抖误清空/误选。 */
const MARQUEE_THRESHOLD_PX = 5;
const MARQUEE_AUTO_SCROLL_MAX = 14;
const MARQUEE_AUTO_SCROLL_EDGE = 44;

import { cancelFrame, scheduleFrame } from "./listFrame";
import { useListHeaderResize } from "./listHeaderResize";

interface MarqueeSession {
  pointerId: number;
  startClientX: number;
  startClientY: number;
  /** pointerdown 时锁定的内容坐标；预览期间不因容器位移/滚动重算起点。 */
  startContentX: number;
  startContentY: number;
  ctrlKey: boolean;
  shiftKey: boolean;
  started: boolean;
  lastClientX: number;
  lastClientY: number;
  lastPathsKey: string;
  moveFrame: number | null;
  autoFrame: number | null;
}

interface MarqueeViewportRect {
  left: number;
  top: number;
  width: number;
  height: number;
}

// ── 缩略图（并发 ≤3 + 有界缓存）───────────────────────────────────────
// 实现已抽到 `preview/thumbnails.ts`，与漫剧等其它面板共用同一队列与缓存；
// 这里只保留渲染侧的使用。

import { GridCell, ListRow } from "./listRows";

export type { EntryRowProps } from "./listRows";

// ── 虚拟化范围计算 ──────────────────────────────────────────────────────

function useScrollRange(
  containerRef: React.RefObject<HTMLElement | null>,
  itemHeight: number,
  count: number,
  headOffset = 0,
  contentTopPad = 0,
  groups?: FileGroupRows,
): { start: number; end: number; viewportH: number } {
  const [range, setRange] = useState({ start: 0, end: 40, viewportH: 480 });
  useEffect(() => {
    const el = containerRef.current;
    if (!el) return;
    const measure = () => {
      const viewportH = Math.max(el.clientHeight, 120);
      // 吸顶表头（headOffset）与内容顶部留白（contentTopPad）都在行空间之外：
      // 可见行范围按「顶部留白之下」的滚动偏移换算。
      const visibleTop = Math.max(0, el.scrollTop - headOffset - contentTopPad);
      const start = Math.max(0, (groups?.rowAt(visibleTop) ?? Math.floor(visibleTop / itemHeight)) - 4);
      const end = Math.min(count, (groups ? groups.rowAt(visibleTop + viewportH) + 1 : Math.ceil((visibleTop + viewportH) / itemHeight)) + 4);
      setRange({ start, end, viewportH });
    };
    measure();
    el.addEventListener("scroll", measure, { passive: true });
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => {
      el.removeEventListener("scroll", measure);
      ro.disconnect();
    };
  }, [containerRef, itemHeight, count, headOffset, contentTopPad, groups]);
  return range;
}

// ── 列表主体 ────────────────────────────────────────────────────────────

export interface FileListProps {
  entries: FsEntry[];
  groupSections?: readonly FileGroupSection[];
  onGroupToggle?: (group: FileEntryGroup) => void;
  dirPath: string;
  viewMode: "list" | "grid";
  /** 网格尺寸档；缺省按 medium（旧调用/旧持久化不沿用 104px 小卡片）。 */
  gridSize?: GridSize;
  /** 当前排序字段；列表表头据此显示升/降序箭头。 */
  sortField?: SortField;
  sortAsc?: boolean;
  /** 点击表头：同一列再次点击切换升降序，由调用方决定排序与持久化。 */
  onSortChange?: (field: SortField) => void;
  /**
   * 稳定会话标识（标签 tabId）。显式传入时滚动缓存按它归属；缺省时组件从最近的
   * `[data-fw-pane-id]` 窗格反查活动标签，再退回目录路径兜底。
   */
  sessionKey?: string;
  savedDropPaths?: readonly string[];
  savedDropHighlightPaths?: readonly string[];
  /** 新建文件回执即使已在视口中，也尽可能定位到垂直中间。 */
  centerSavedPath?: boolean;
  /** 重启后的持久化滚动锚点；同会话缓存优先（用户刚滚过的位置更新）。 */
  initialScroll?: PersistedScrollAnchor;
  /** 滚动锚点变化（节流后）回调；用于写入标签会话并随布局持久化。 */
  onScrollAnchorChange?: (anchor: PersistedScrollAnchor) => void;
  selectedPaths: ReadonlySet<string>;
  activePath: string | null;
  dropTargetPath: string | null;
  /**
   * 剪切来源路径集合（调用方归一化为小写）。行按 `joinPath(dirPath, name)` 的小写
   * 形式做 Set 命中（O(1)/行），绝不逐行遍历剪切数组；目标窗格同名文件路径不同，
   * 不会被误标记。
   */
  cutPaths?: ReadonlySet<string>;
  thumbnails: boolean;
  /**
   * 缩略图显式失效代次：手动刷新成功后由调用方递增，强制已挂载卡片重新解码
   * （覆盖 mtime+size 未变但内容被替换的极端情况）。缺省 0 = 不额外失效。
   */
  thumbnailEpoch?: number;
  onEntryPointerDown: (e: React.PointerEvent, entry: FsEntry, index: number) => void;
  onEntryActivate: (entry: FsEntry) => void;
  onEntryContextMenu: (e: React.MouseEvent, entry: FsEntry) => void;
  onBodyPointerDown: (e: React.PointerEvent) => void;
  onBodyContextMenu: (e: React.MouseEvent) => void;
  /**
   * 框选阶段回调。`start` 表示阈值已达、基准集合应由 FilePane 记录；
   * `preview` 每次候选实际变化时调用；`commit` 在 pointerup 提交；`cancel` 恢复基准。
   * 不传时禁用框选（布局编辑模式/回收站等）。
   */
  onMarqueeChange?: (payload: {
    phase: "start" | "preview" | "commit" | "cancel";
    paths: string[];
    ctrlKey: boolean;
    shiftKey: boolean;
  }) => void;
  /** 空白处普通点击（未形成框选）时清空选择，由 FilePane 处理。 */
  onBlankClick?: () => void;
  /** 网格列数变化时同步给键盘导航使用。 */
  onGridColsChange?: (cols: number) => void;
  /**
   * 行/卡片悬停删除（2026-11-29 验收）：提供时渲染 hover-reveal 删除按钮。
   * 只回调条目，确认对话框与 fsDeleteJobStart(paths,false) 链路由调用方统一执行。
   */
  onEntryDelete?: (entry: FsEntry) => void;
  /** 列表行尾部空白带「等同空白」语义（TRAIL_PAD）：按下/右键/点击由调用方接空白处理。 */
  onTrailPointerDown?: (e: React.PointerEvent) => void;
  onTrailContextMenu?: (e: React.MouseEvent) => void;
  marqueeEnabled?: boolean;
  children?: ReactNode;
}

export default function FileList({
  entries,
  groupSections,
  onGroupToggle,
  dirPath,
  viewMode,
  gridSize = DEFAULT_GRID_SIZE,
  sortField = "name",
  sortAsc = true,
  onSortChange,
  sessionKey,
  savedDropPaths,
  savedDropHighlightPaths,
  centerSavedPath = false,
  initialScroll,
  onScrollAnchorChange,
  selectedPaths,
  activePath,
  dropTargetPath,
  cutPaths,
  thumbnails,
  thumbnailEpoch = 0,
  onEntryPointerDown,
  onEntryActivate,
  onEntryContextMenu,
  onBodyPointerDown,
  onBodyContextMenu,
  onMarqueeChange,
  onBlankClick,
  onGridColsChange,
  onEntryDelete,
  onTrailPointerDown,
  onTrailContextMenu,
  marqueeEnabled = true,
  children,
}: FileListProps) {
  // 选区命中按 Windows 路径语义（大小写不敏感）归一化，调用方按真实路径传集合即可。
  const selectedKeys = useMemo(() => new Set([...selectedPaths].map(pathKey)), [selectedPaths]);
  const containerRef = useRef<HTMLDivElement>(null);
  /** 表头内容盒宽度 = 行内容盒宽度：行尾竖线级联的列区几何基准。 */
  const headRef = useRef<HTMLDivElement>(null);
  const [layout, setLayout] = useState<GridLayout>(() => gridLayout(0, GRID_METRICS[gridSize]));
  const marqueeRef = useRef<MarqueeSession | null>(null);
  const [marqueeView, setMarqueeView] = useState<MarqueeViewportRect | null>(null);
  /** 网格列数测量完成前不恢复锚点：初始列数只是占位，按错误列数换算会落到错误行。 */
  const [geometryReady, setGeometryReady] = useState(false);
  /** 已恢复过位置的会话键：目录刷新重渲染时不重复回写滚动条，避免打断用户滚动。 */
  const restoredRef = useRef<string | null>(null);
  const initialScrollRef = useRef<PersistedScrollAnchor | undefined>(initialScroll);
  initialScrollRef.current = initialScroll;
  const onScrollAnchorChangeRef = useRef(onScrollAnchorChange);
  onScrollAnchorChangeRef.current = onScrollAnchorChange;
  /** 同一标签内换目录：旧目录的会话锚点必须丢弃，不能拿来锚新目录。 */
  const lastDirPathRef = useRef<string | null>(null);
  const { t, locale } = useLocale();
  const [dragState, setDragState] = useState(() => getFwDragState());
  const grid = GRID_METRICS[gridSize];

  const {
    colStyleVars,
    sortColumns,
    colHandleText,
    trailHandleText,
    startColResize,
    moveColResize,
    endColResize,
    nudgeBoundary,
    resetBoundary,
    trailPad,
    draggingTarget,
  } = useListHeaderResize({ headRef, containerRef, locale });

  // 只在目录行成为落点后订阅；标签随 Ctrl/Shift/真实卷判定即时刷新。
  useEffect(() => {
    if (!dropTargetPath) return;
    setDragState(getFwDragState());
    return subscribeFwDrag(setDragState);
  }, [dropTargetPath]);

  const dropLabel = useMemo(() => {
    if (!dropTargetPath || dragState.payload?.kind !== "files") return undefined;
    const accepted = filterTransferablePaths(dragState.payload.paths, dropTargetPath);
    const target = basename(dropTargetPath) || dropTargetPath;
    if (!accepted.length) return t("fw.drag.folderInvalid", { target });
    return dragState.effect === "copy"
      ? t("fw.drag.folderCopy", { count: accepted.length, target })
      : t("fw.drag.folderMove", { count: accepted.length, target });
  }, [dropTargetPath, dragState, t]);

  /** 悬停删除按钮文案；未提供 onEntryDelete（回收站等只读场景）时按钮不渲染。 */
  const deleteLabel = onEntryDelete ? t("fw.menu.delete") : undefined;
  const folderTypeLabel = t("fw.inspector.kindFolder");
  const fileTypeLabel = t("fw.inspector.kindFile");

  // 网格按容器宽度计算列数与对称内边距（分栏宽度变化自适应）。
  useEffect(() => {
    setGeometryReady(false);
    const el = containerRef.current;
    if (!el || viewMode !== "grid") {
      setGeometryReady(true);
      onGridColsChange?.(1);
      return;
    }
    const measure = () => {
      // clientWidth 已排除竖向滚动条；列数与左右对称内边距由 gridLayout 单一计算。
      const next = gridLayout(el.clientWidth, grid);
      setLayout(next);
      onGridColsChange?.(next.cols);
      setGeometryReady(true);
    };
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
  }, [viewMode, onGridColsChange, grid, grid.gap, grid.width]);

  const gridCols = Math.max(1, layout.cols);
  const columns = viewMode === "list" ? 1 : gridCols;
  const rowH = viewMode === "list" ? LIST_ROW_H : grid.height + grid.gap;
  const groupedRows = useMemo(() => groupSections
    ? layoutFileGroups(groupSections, columns, rowH, GROUP_ROW_H)
    : undefined, [groupSections, columns, rowH]);
  const rowCount = groupedRows?.rows.length ?? Math.ceil(entries.length / columns);
  const rowsHeight = groupedRows?.height ?? rowCount * rowH;
  // 吸顶表头占去顶部 LIST_HEAD_H：可见行范围按「表头之下」的滚动偏移换算。
  const headOffset = viewMode === "list" ? LIST_HEAD_H : 0;
  const { start, end } = useScrollRange(containerRef, rowH, rowCount, headOffset, TOP_PAD, groupedRows);
  /**
   * 目录内容代际签名：条目集合/顺序/名称任一变化才视为新代际（仅引用轮换的
   * 后台刷新不触发）。restoredRef 据此重置，内容变化后重新按锚点回写滚动条。
   */
  const dirSignature = useMemo(() => {
    let h = 0;
    for (let i = 0; i < entries.length; i += 1) {
      const name = entries[i].name;
      for (let j = 0; j < name.length; j += 1) h = (h * 31 + name.charCodeAt(j)) | 0;
      h = (h * 31 + i) | 0;
    }
    return `${entries.length}:${h}:${groupSections?.map(({ expanded, group }) => [group.key, expanded, group.entries.length].join(":")).join("|") ?? ""}`;
  }, [entries, groupSections]);
  /** 上次恢复的代际上下文：会话键/viewMode/gridSize/目录代际/列数任一变化都重新恢复。 */
  const restoreContextRef = useRef<string | null>(null);

  // 重挂载（布局切换/分栏重排/最大化恢复）后按「锚点文件 + 视口内偏移」恢复：
  // 中间条目增删/重排不再依赖首末签名，不会恢复错位置；锚点消失时落到名称最近邻。
  useEffect(() => {
    const el = containerRef.current;
    if (!el) return;
    const key = resolveSessionKey(el, dirPath, sessionKey);
    activeSessions.add(key);
    // 同一标签换目录：旧目录的会话缓存不能用来锚新目录；持久化锚点同理已由 store 清空。
    if (lastDirPathRef.current !== null && lastDirPathRef.current !== dirPath) {
      scrollCache.delete(key);
      restoredRef.current = null;
    }
    lastDirPathRef.current = dirPath;
    // 跨视图连续（§15.3）：viewMode/gridSize/列数/目录代际变化后重新按锚点文件
    // 换算滚动位置，而不是保留 scrollTop 落到另一个文件上。
    const restoreContext = `${key}|${viewMode}|${gridSize}|${dirSignature}|${gridCols}`;
    if (restoreContextRef.current !== restoreContext) {
      restoredRef.current = null;
      restoreContextRef.current = restoreContext;
    }
    const cached = scrollCache.get(key);
    const initial = initialScrollRef.current;
    // 恢复不再比对 viewMode（持久化的 viewMode 字段保留只写不比对，版本 1 兼容不变）。
    const saved = cached ?? (initial ? { ...initial, seq: 0 } : undefined);
    if (saved && saved.anchorName && entries.length) {
      if (restoredRef.current !== key && (viewMode === "list" || geometryReady)) {
        const index = findAnchorIndex(entries, saved.anchorName);
        const row = groupedRows?.entryRows[index] ?? Math.floor(index / columns);
        const maxScroll = Math.max(
          0,
          headOffset + TOP_PAD + rowsHeight + BOTTOM_PAD - el.clientHeight,
        );
        // anchorOffset 统一为「不含表头/顶部留白」口径：恢复时列表加回吸顶表头高度
        // 与顶部留白，网格只加顶部留白。
        const rowTop = groupedRows?.rows[row]?.top ?? Math.max(0, row) * rowH;
        const target = rowTop + saved.anchorOffset + headOffset + TOP_PAD;
        el.scrollTop = Math.min(maxScroll, Math.max(0, target));
        restoredRef.current = key;
      }
    }
    let pendingAnchor: PersistedScrollAnchor | null = null;
    let reportTimer: ReturnType<typeof setTimeout> | null = null;
    const flushAnchor = () => {
      if (reportTimer) {
        clearTimeout(reportTimer);
        reportTimer = null;
      }
      if (!pendingAnchor) return;
      const anchor = pendingAnchor;
      pendingAnchor = null;
      onScrollAnchorChangeRef.current?.(anchor);
    };
    const onScroll = () => {
      if (!entries.length) return;
      const visibleTop = Math.max(0, el.scrollTop - headOffset - TOP_PAD);
      const row = groupedRows?.rowAt(visibleTop) ?? Math.floor(visibleTop / rowH);
      const index = Math.min(groupedRows?.rows[row]?.first ?? row * columns, entries.length - 1);
      const anchor = entries[index];
      const anchorRow = groupedRows?.entryRows[index] ?? row;
      const rowTop = groupedRows?.rows[anchorRow]?.top ?? row * rowH;
      const next: PersistedScrollAnchor = {
        anchorName: anchor?.name ?? "",
        // 锚点行顶到视口顶的偏移，不含吸顶表头与顶部留白（架构 §2.5.2 统一口径）：
        // 列表与网格同式，恢复时列表加回 headOffset+TOP_PAD、网格加 TOP_PAD。
        anchorOffset: visibleTop - rowTop,
        viewMode,
      };
      rememberScroll(key, next);
      // 滚动期间不逐帧写 store：400ms 合并一次；卸载/重挂载前立即冲刷最后位置。
      pendingAnchor = next;
      if (!reportTimer) reportTimer = setTimeout(flushAnchor, 400);
    };
    el.addEventListener("scroll", onScroll, { passive: true });
    return () => {
      el.removeEventListener("scroll", onScroll);
      flushAnchor();
      activeSessions.delete(key);
    };
  }, [
    dirPath,
    viewMode,
    sessionKey,
    gridSize,
    entries,
    dirSignature,
    rowCount,
    rowH,
    rowsHeight,
    groupedRows,
    columns,
    headOffset,
    gridCols,
    geometryReady,
  ]);

  const dropRevealKeys = useMemo(() => new Set(savedDropPaths?.map(basename)), [savedDropPaths]);
  const savedDropKeys = useMemo(
    () => savedDropHighlightPaths ? new Set(savedDropHighlightPaths.map(basename)) : dropRevealKeys,
    [savedDropHighlightPaths, dropRevealKeys],
  );
  const revealedDrop = useRef<readonly string[] | undefined>(undefined);
  useEffect(() => {
    const el = containerRef.current;
    if (!el || !savedDropPaths || revealedDrop.current === savedDropPaths || (viewMode === "grid" && !geometryReady)) return;
    for (let index = 0; index < entries.length; index += 1) {
      if (!dropRevealKeys.has(entries[index].name)) continue;
      const row = groupedRows ? groupedRows.entryRows[index] : Math.floor(index / columns);
      if (row == null || row < 0) continue;
      const rowTop = groupedRows?.rows[row]?.top ?? row * rowH;
      const top = rowTop + TOP_PAD + headOffset;
      if (centerSavedPath || top < el.scrollTop + headOffset || top + rowH > el.scrollTop + el.clientHeight) {
        el.scrollTop = Math.max(0, rowTop + TOP_PAD - (el.clientHeight - headOffset - rowH) / 2);
      }
      revealedDrop.current = savedDropPaths;
      break;
    }
  }, [savedDropPaths, dropRevealKeys, entries, groupedRows, columns, rowH, headOffset, viewMode, geometryReady, centerSavedPath]);

  // ── 矩形框选（空白区按下；与行上的文件选择/拖拽互斥）────────────────
  // 只把指针坐标按虚拟几何换算为候选路径，不查询当前 DOM 的 .fw-row；
  // 因此滚出视口的行、25000 项目录和网格都能得到一致结果。
  const entriesRef = useRef(entries);
  const colsRef = useRef(gridCols);
  const groupedRowsRef = useRef(groupedRows);
  /** 对称几何的最新值：框选事件闭包可能晚于重渲染，经 ref 取单次计算的最新结果。 */
  const layoutRef = useRef(layout);
  const marqueeCallbacksRef = useRef({ onMarqueeChange, onBlankClick });
  entriesRef.current = entries;
  colsRef.current = gridCols;
  groupedRowsRef.current = groupedRows;
  layoutRef.current = layout;
  marqueeCallbacksRef.current = { onMarqueeChange, onBlankClick };
  const stopMarqueeRef = useRef<((cancel: boolean) => void) | null>(null);

  useEffect(() => {
    return () => stopMarqueeRef.current?.(true);
  }, []);

  const marqueeGeometry = (el: HTMLElement): MarqueeGeometry => ({
    viewMode: viewMode === "grid" ? "grid" : "list",
    rowHeight: rowH,
    groupedRows: groupedRowsRef.current,
    gridCols: Math.max(1, colsRef.current),
    gridCellWidth: grid.width,
    gridCellHeight: grid.height,
    gridGap: grid.gap,
    // 与行内联 padding 同源的对称偏移：框选命中与视觉一致。
    gridPaddingX: layoutRef.current.gridPaddingX,
    bodyPaddingX: BODY_PAD_X,
    // 列表行右预留带（用户可拖表头竖线调整；默认 TRAIL_PAD=44）不参与框选命中。
    listTrailPad: viewMode === "list" ? trailPad : 0,
    bodyWidth: Math.max(0, el.clientWidth),
  });

  const marqueeBodyRect = (el: HTMLElement): MarqueeBodyRect => {
    const rect = el.getBoundingClientRect();
    return {
      left: rect.left,
      top: rect.top,
      width: Math.max(0, el.clientWidth || rect.width),
      height: Math.max(0, el.clientHeight || rect.height),
    };
  };

  const marqueePaths = (
    session: MarqueeSession,
    clientX: number,
    clientY: number,
  ): { paths: string[]; view: MarqueeViewportRect | null } => {
    const el = containerRef.current;
    if (!el) return { paths: [], view: null };
    const body = marqueeBodyRect(el);
    const head = viewMode === "list" ? LIST_HEAD_H : 0;
    const topBound = body.top + head;
    const bottomBound = body.top + body.height;
    const rightBound = body.left + body.width;
    // 指针只在内容区（表头之下、滚动条之外）参与几何计算；视觉矩形同样钳制。
    const x = Math.min(Math.max(clientX, body.left), rightBound);
    const y = Math.min(Math.max(clientY, topBound), bottomBound);
    // 内容点换算到「行空间」：扣除顶部留白（与锚点/虚拟化同一 TOP_PAD 来源），
    // 使框选命中 y 坐标与行几何一致。
    const current = toMarqueeContentPoint(x, y, body, el.scrollTop - TOP_PAD, head);
    const contentRect = normalizeMarqueeRect(
      session.startContentX,
      session.startContentY,
      current.x,
      current.y,
    );
    const hits = marqueeHitTest(entriesRef.current, dirPath, contentRect, marqueeGeometry(el));
    // Project the content-space anchor back into the current viewport before clipping.
    const anchorX = Math.min(Math.max(x - (current.x - session.startContentX), body.left), rightBound);
    const anchorY = Math.min(Math.max(y - (current.y - session.startContentY), topBound), bottomBound);
    const view: MarqueeViewportRect = {
      left: Math.min(anchorX, x),
      top: Math.min(anchorY, y),
      width: Math.abs(x - anchorX),
      height: Math.abs(y - anchorY),
    };
    return { paths: hits, view };
  };

  const updateMarquee = (session: MarqueeSession, commit = false): string[] => {
    if (marqueeRef.current !== session) return [];
    const next = marqueePaths(session, session.lastClientX, session.lastClientY);
    setMarqueeView(next.view);
    const key = next.paths.join("\u0000");
    if (commit || key !== session.lastPathsKey) {
      session.lastPathsKey = key;
      marqueeCallbacksRef.current.onMarqueeChange?.({
        phase: commit ? "commit" : "preview",
        paths: next.paths,
        ctrlKey: session.ctrlKey,
        shiftKey: session.shiftKey,
      });
    }
    return next.paths;
  };

  const stopMarquee = (session: MarqueeSession, cancel: boolean): void => {
    if (marqueeRef.current !== session) return;
    marqueeRef.current = null;
    if (session.moveFrame !== null) {
      cancelFrame(session.moveFrame);
      session.moveFrame = null;
    }
    if (session.autoFrame !== null) {
      cancelFrame(session.autoFrame);
      session.autoFrame = null;
    }
    const el = containerRef.current;
    try {
      if (el?.hasPointerCapture?.(session.pointerId)) el.releasePointerCapture(session.pointerId);
    } catch {
      /* pointer capture 已由系统释放（PointerCancel） */
    }
    if (cancel && session.started) {
      marqueeCallbacksRef.current.onMarqueeChange?.({
        phase: "cancel",
        paths: [],
        ctrlKey: session.ctrlKey,
        shiftKey: session.shiftKey,
      });
    }
    setMarqueeView(null);
    if (stopMarqueeRef.current) stopMarqueeRef.current = null;
  };

  const startAutoScroll = (session: MarqueeSession): void => {
    if (session.autoFrame !== null) return;
    const tick = () => {
      if (marqueeRef.current !== session) {
        session.autoFrame = null;
        return;
      }
      const el = containerRef.current;
      if (!el) {
        session.autoFrame = null;
        return;
      }
      const body = marqueeBodyRect(el);
      const top = body.top + (viewMode === "list" ? LIST_HEAD_H : 0);
      const bottom = body.top + body.height;
      const step = autoScrollVelocity(session.lastClientY, top, bottom, {
        edge: MARQUEE_AUTO_SCROLL_EDGE,
        maxSpeed: MARQUEE_AUTO_SCROLL_MAX,
      });
      if (step !== 0) {
        const maxScroll = Math.max(0, el.scrollHeight - el.clientHeight);
        const before = el.scrollTop;
        el.scrollTop = Math.min(maxScroll, Math.max(0, before + step));
        if (el.scrollTop !== before) updateMarquee(session);
      }
      session.autoFrame = scheduleFrame(tick);
    };
    session.autoFrame = scheduleFrame(tick);
  };

  const handleBodyPointerDown = (e: ReactPointerEvent<HTMLDivElement>): void => {
    onBodyPointerDown(e);
    if (!marqueeEnabled || !marqueeCallbacksRef.current.onMarqueeChange) return;
    if (marqueeRef.current) return;
    if (e.button !== 0 || e.pointerType === "touch") return;
    const el = containerRef.current;
    if (!el) return;
    const target = e.target as HTMLElement;
    // 行/表头/工具按钮/滚动条不启动框选；行上的按下继续走 FilePane 的
    // 文件选择或文件拖拽候选，两个手势从命中目标起即互斥。
    if (target.closest("[data-fw-path], .fw-list-head, button, a, input, textarea, select, [data-fw-no-marquee]")) {
      return;
    }
    const body = marqueeBodyRect(el);
    const head = viewMode === "list" ? LIST_HEAD_H : 0;
    const xInBody = e.clientX - body.left;
    const yInBody = e.clientY - body.top;
    if (xInBody < 0 || yInBody < 0 || xInBody > el.clientWidth || yInBody > el.clientHeight) return;
    if (yInBody < head) return;

    e.preventDefault();
    // 与 marqueePaths 同一换算：起点也落在行空间（扣除 TOP_PAD）。
    const startContent = toMarqueeContentPoint(e.clientX, e.clientY, body, el.scrollTop - TOP_PAD, head);
    const session: MarqueeSession = {
      pointerId: e.pointerId,
      startClientX: e.clientX,
      startClientY: e.clientY,
      startContentX: startContent.x,
      startContentY: startContent.y,
      ctrlKey: e.ctrlKey || e.metaKey,
      shiftKey: e.shiftKey,
      started: false,
      lastClientX: e.clientX,
      lastClientY: e.clientY,
      lastPathsKey: "",
      moveFrame: null,
      autoFrame: null,
    };
    marqueeRef.current = session;
    try {
      el.setPointerCapture?.(e.pointerId);
    } catch {
      /* 某些合成事件没有可捕获指针；窗口监听仍可完成框选 */
    }

    const onMove = (event: PointerEvent) => {
      if (marqueeRef.current !== session || event.pointerId !== session.pointerId) return;
      session.lastClientX = event.clientX;
      session.lastClientY = event.clientY;
      if (!session.started) {
        if (
          Math.hypot(
            session.lastClientX - session.startClientX,
            session.lastClientY - session.startClientY,
          ) < MARQUEE_THRESHOLD_PX
        ) {
          return;
        }
        session.started = true;
        marqueeCallbacksRef.current.onMarqueeChange?.({
          phase: "start",
          paths: [],
          ctrlKey: session.ctrlKey,
          shiftKey: session.shiftKey,
        });
        startAutoScroll(session);
      }
      if (session.moveFrame === null) {
        session.moveFrame = scheduleFrame(() => {
          session.moveFrame = null;
          if (marqueeRef.current === session) updateMarquee(session);
        });
      }
    };

    const onUp = (event: PointerEvent) => {
      if (event.pointerId !== session.pointerId) return;
      session.lastClientX = event.clientX;
      session.lastClientY = event.clientY;
      if (session.started) {
        updateMarquee(session, true);
      } else {
        marqueeCallbacksRef.current.onBlankClick?.();
      }
      cleanup(false);
    };

    const onCancel = (event: PointerEvent) => {
      if (event.pointerId !== session.pointerId) return;
      cleanup(true);
    };

    const onBlur = () => cleanup(true);

    const onKey = (event: KeyboardEvent) => {
      if (event.key !== "Escape" || marqueeRef.current !== session) return;
      // 捕获阶段截断：Escape 只取消本次框选并恢复基准选择，不再让面板清空选择。
      event.preventDefault();
      event.stopPropagation();
      cleanup(true);
    };

    const cleanup = (cancel: boolean) => {
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onUp);
      window.removeEventListener("pointercancel", onCancel);
      window.removeEventListener("blur", onBlur);
      window.removeEventListener("keydown", onKey, true);
      stopMarquee(session, cancel);
    };
    stopMarqueeRef.current = cleanup;
    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", onUp);
    window.addEventListener("pointercancel", onCancel);
    window.addEventListener("blur", onBlur);
    window.addEventListener("keydown", onKey, true);
  };

  const renderRow = (rowIndex: number): ReactNode => {
    if (rowIndex >= rowCount) return null;
    const row = groupedRows?.rows[rowIndex];
    if (row?.header) {
      const { group, expanded } = row.header;
      const label = "text" in group.label ? group.label.text : t(group.label.key);
      const count = t("fw.group.count", { count: group.entries.length });
      const Chevron = expanded ? ChevronDown : ChevronRight;
      return (
        <button type="button" key={group.key} className="fw-group-heading" style={{ height: GROUP_ROW_H }}
          aria-label={`${label} ${count}`} aria-expanded={expanded} onClick={() => onGroupToggle?.(group)}>
          <Chevron size={14} aria-hidden="true" />
          <span>{label}</span>
          <span className="fw-group-count">{count}</span>
        </button>
      );
    }
    const first = row?.first ?? rowIndex * columns;
    if (viewMode === "list") {
      const entry = entries[first];
      if (!entry) return null;
      const path = joinPath(dirPath, entry.name);
      return (
        <ListRow
          key={entry.name}
          entry={entry}
          path={path}
          index={first}
          selected={selectedKeys.has(pathKey(path))}
          active={activePath === path}
          cut={cutPaths?.has(path.toLowerCase()) ?? false}
          isDropTarget={dropTargetPath === path && entry.kind === "dir"}
          isSavedDrop={savedDropKeys.has(entry.name)}
          dropLabel={dropTargetPath === path ? dropLabel : undefined}
          thumbnails={thumbnails}
          deleteLabel={deleteLabel}
          typeLabel={entry.kind === "dir" ? folderTypeLabel : entry.ext ? entry.ext.toUpperCase() : fileTypeLabel}
          onTrailPointerDown={onTrailPointerDown}
          onTrailContextMenu={onTrailContextMenu}
          onTrailBlankClick={onBlankClick}
          trailPad={trailPad}
          onPointerDown={onEntryPointerDown}
          onDoubleClick={onEntryActivate}
          onContextMenu={onEntryContextMenu}
          onDelete={onEntryDelete}
        />
      );
    }
    const slice = entries.slice(first, first + (row?.count ?? columns));
    return (
      <div
        key={rowIndex}
        className="fw-grid-row"
        style={{
          height: grid.height,
          gap: grid.gap,
          marginBottom: grid.gap,
          // 左右对称内边距：列数取整的余数对半分（单一来源 gridLayout，覆盖 CSS 兜底 4px）。
          padding: `0 ${layout.rowPadX}px`,
        }}
      >
        {slice.map((entry, i) => {
          const path = joinPath(dirPath, entry.name);
          return (
            <GridCell
              key={entry.name}
              entry={entry}
              path={path}
              index={first + i}
              selected={selectedKeys.has(pathKey(path))}
              active={activePath === path}
              cut={cutPaths?.has(path.toLowerCase()) ?? false}
              isDropTarget={dropTargetPath === path && entry.kind === "dir"}
              isSavedDrop={savedDropKeys.has(entry.name)}
              dropLabel={dropTargetPath === path ? dropLabel : undefined}
              thumbnails={thumbnails}
              thumbnailEpoch={thumbnailEpoch}
              grid={grid}
              deleteLabel={deleteLabel}
              onPointerDown={onEntryPointerDown}
              onDoubleClick={onEntryActivate}
              onContextMenu={onEntryContextMenu}
              onDelete={onEntryDelete}
            />
          );
        })}
      </div>
    );
  };

  const innerStyle: CSSProperties = {
    // 顶部起始留白 + 末尾结束留白都计入虚拟化内容高度（§15.5 + 验收补充），
    // 第一行不贴工具栏/地址栏，最后一行不被 footer/裁切贴住。
    height: TOP_PAD + rowsHeight + BOTTOM_PAD,
    position: "relative",
  };
  const offsetStyle: CSSProperties = {
    position: "absolute",
    top: TOP_PAD + (groupedRows?.rows[start]?.top ?? start * rowH),
    left: 0,
    right: 0,
  };

  return (
    <div
      className={`fw-body fw-${viewMode}${marqueeView ? " is-marquee-active" : ""}`}
      ref={containerRef}
      style={colStyleVars}
      onPointerDown={handleBodyPointerDown}
      onContextMenu={onBodyContextMenu}
    >
      {viewMode === "list" && (
        <div className="fw-list-head" ref={headRef}>
          {sortColumns.map(({ field, cls, label }) => {
            const active = sortField === field;
            const aria = active
              ? t("fw.sort.headerAria", {
                  column: label,
                  order: sortAsc ? t("fw.sort.asc") : t("fw.sort.desc"),
                })
              : t("fw.sort.byColumn", { column: label });
            return (
              <button
                key={field}
                type="button"
                className={`fw-head-sort ${cls}${active ? " is-sorted" : ""}`}
                aria-label={aria}
                aria-pressed={active}
                data-tip={aria}
                onClick={() => onSortChange?.(field)}
              >
                <span className="fw-head-sort-label">{label}</span>
                {/* 非当前排序列默认不画箭头；悬停时才出现低对比方向提示。 */}
                {active ? (
                  <span className="fw-head-sort-direction" data-direction={sortAsc ? "asc" : "desc"}>
                    {sortAsc ? (
                      <ArrowUp size={11} aria-hidden="true" />
                    ) : (
                      <ArrowDown size={11} aria-hidden="true" />
                    )}
                  </span>
                ) : (
                  <ArrowUp size={11} aria-hidden="true" className="fw-head-sort-hint" />
                )}
              </button>
            );
          })}
          {colHandleText.map(({ boundary, label, tip }) => (
            <div
              key={boundary}
              className={`fw-col-handle fw-col-handle--${boundary.split("-")[1]}${
                draggingTarget === boundary ? " is-dragging" : ""
              }`}
              role="separator"
              aria-orientation="vertical"
              aria-label={label}
              tabIndex={0}
              data-tip={tip}
              onPointerDown={startColResize(boundary)}
              onPointerMove={moveColResize}
              onPointerUp={endColResize(false)}
              onPointerCancel={endColResize(true)}
              onDoubleClick={() => resetBoundary(boundary)}
              onKeyDown={nudgeBoundary(boundary)}
            />
          ))}
          {/* 行尾竖线与删除按钮右缘共线，由 --fw-trail-ghost 定位。 */}
          <div
            className={`fw-col-handle fw-col-handle--trail${
              draggingTarget === "trail" ? " is-dragging" : ""
            }`}
            role="separator"
            aria-orientation="vertical"
            aria-label={trailHandleText.label}
            tabIndex={0}
            data-tip={trailHandleText.tip}
            onPointerDown={startColResize("trail")}
            onPointerMove={moveColResize}
            onPointerUp={endColResize(false)}
            onPointerCancel={endColResize(true)}
            onDoubleClick={() => resetBoundary("trail")}
            onKeyDown={nudgeBoundary("trail")}
          />
        </div>
      )}
      {/* 表头含可交互排序按钮，不能作为 listbox 子项；用 display:contents 保持绝对定位与滚动几何。 */}
      <div role="listbox" aria-multiselectable="true" style={{ display: "contents" }}>
        <div style={innerStyle}>
          <div style={offsetStyle}>
            {Array.from({ length: Math.max(0, end - start) }, (_, i) => renderRow(start + i))}
          </div>
        </div>
      </div>
      {/* 翻页按钮等附加内容不属于 listbox 选项，放在包装外；视觉位置仍在行之后。 */}
      {children}
      {marqueeView && (
        <div
          className="fw-marquee"
          aria-hidden="true"
          style={{
            left: marqueeView.left,
            top: marqueeView.top,
            width: marqueeView.width,
            height: marqueeView.height,
          }}
        />
      )}
    </div>
  );
}
