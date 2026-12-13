//! 文件列表/网格（虚拟化渲染 + 选择 + 缩略图占位）。
//!
//! 大目录红线（任务规范 §10）：数千条目不一次性建 DOM——窗口化渲染，
//! 列表行高固定 26px，网格按列数分行虚拟化；缩略图客户端并发 ≤3、缓存有界。
//! 排序/筛选在内存完成（≤8000 条，JS 排序远低于交互阈值），不重复请求后端。

import {
  memo,
  useEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type KeyboardEvent as ReactKeyboardEvent,
  type PointerEvent as ReactPointerEvent,
  type ReactNode,
} from "react";

import { ArrowDown, ArrowUp, ChevronDown, ChevronRight, Play, Trash2 } from "lucide-react";

import type { FsEntry } from "../../lib/bridge";
import {
  applyBoundaryDrag,
  applyTrailResize,
  DEFAULT_COL_WIDTHS,
  DEFAULT_TRAIL_GHOST,
  effectiveColWidth,
  trailPadFor,
  type ColWidths,
  type ListBoundary,
  type TrailResizeResult,
} from "../../lib/filesWorkspace/columnWidths";
import { fileVisual, formatModified, formatSize, toneVar } from "../../lib/filesWorkspace/fileMeta";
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
import { peekThumbnail, requestThumbnail } from "./preview/thumbnails";
import { useFilesWorkspaceStore, type GridSize, type SortField } from "../../store/useFilesWorkspaceStore";

const LIST_ROW_H = 26;
const GROUP_ROW_H = 32;
export { LIST_ROW_H };
/** 吸顶表头高度（与 .fw-list-head CSS 高度一致；虚拟化 headOffset 按此计入）。 */
const LIST_HEAD_H = 26;
/** 表头可拖拽的列边界（分隔线随光标移动，两侧列互补增减，其余列不动）。 */
const RESIZABLE_BOUNDARIES: readonly ListBoundary[] = ["name-time", "time-size", "size-type"];
/** 可拖拽目标：列边界，或行尾留白那条竖线（它同时是列区右边界，拖它按列最小宽度级联压缩）。 */
type ResizeTarget = ListBoundary | "trail";

/**
 * 行尾线压缩前的自然列宽（完整三列）：已有持久化基线优先，否则取当前有效宽度
 * （包含默认值）。回拖时以此为上限，避免把最右列涨到 MAX 而不是它原来的宽度。
 */
function naturalColWidths(widths: ColWidths): ColWidths {
  return {
    time: effectiveColWidth(widths, "time"),
    size: effectiveColWidth(widths, "size"),
    type: effectiveColWidth(widths, "type"),
  };
}

/** 只保留「改过」的列：等于 CSS 默认宽度的键删除（持久化仍遵守旧口径）。 */
function pruneDefaultColWidths(widths: ColWidths): ColWidths {
  const out: ColWidths = { ...widths };
  for (const col of ["time", "size", "type"] as const) {
    if (out[col] === DEFAULT_COL_WIDTHS[col]) delete out[col];
  }
  return out;
}

/** 表头列名（去「按」字）。语言包本次被其他任务占用，暂以代码内双语映射承载，待空闲后挪入 i18n。 */
const COLUMN_LABELS: Record<"name" | "time" | "size" | "type", { zh: string; en: string }> = {
  name: { zh: "名称", en: "Name" },
  time: { zh: "修改日期", en: "Date modified" },
  size: { zh: "大小", en: "Size" },
  type: { zh: "类型", en: "Type" },
};
export interface GridMetrics {
  /** 卡片宽高（px）；虚拟滚动、框选几何与 CSS 内联尺寸共用同一值。 */
  width: number;
  height: number;
  gap: number;
  /** 图片/视频缩略图显示尺寸（卡片主体）。 */
  thumb: number;
  /** 向缩略图缓存请求的像素尺寸（略大于显示尺寸，避免高分屏发虚）。 */
  thumbRequest: number;
  /** 普通文档/音频的图标容器尺寸：比媒体缩略图小，但仍给两行文件名留空间。 */
  docThumb: number;
  /** 文件夹图形主体的固定较大视觉区域（§15.4：明显大于文档图标容器）。 */
  folderThumb: number;
  /** 缩略图缺失时的类型图标尺寸。 */
  icon: number;
  /** 文件名行字号。 */
  fontSize: number;
}

/**
 * 三档网格卡片。文档卡片不再复用媒体的大方形缩略图区：把普通文档的图标容器
 * 收紧到 56/76/104，卡片高度同步下降；图片/视频仍使用 64/88/144 的缩略图主体；
 * 文件夹图形主体固定使用较大视觉区域（64/88/144）+ 卡片强调色底以示区分。
 * 所有数值同时参与行高、列数、滚动高度、框选与拖拽命中，不能只改 CSS。
 */
export const GRID_METRICS: Record<GridSize, GridMetrics> = {
  small: { width: 104, height: 110, gap: 8, thumb: 64, thumbRequest: 88, docThumb: 56, folderThumb: 64, icon: 28, fontSize: 11 },
  medium: { width: 144, height: 140, gap: 10, thumb: 88, thumbRequest: 120, docThumb: 76, folderThumb: 88, icon: 42, fontSize: 12 },
  large: { width: 208, height: 196, gap: 12, thumb: 144, thumbRequest: 192, docThumb: 104, folderThumb: 144, icon: 62, fontSize: 13 },
};

export const DEFAULT_GRID_SIZE: GridSize = "medium";
/**
 * 滚动容器内容盒左右内边距。镜像 files.css 的 `.fw-body { padding: 0 var(--space-1-5) }`
 * （Token 值 6px）；改这里必须同步改 CSS，两处是同一语义的唯一两份声明。
 */
const BODY_PAD_X = 6;
/**
 * 内容顶部起始留白（2026-11-29 验收补充，与 BOTTOM_PAD 成对）：计入虚拟化换算——
 * 首行视觉起点下移、可见行范围、锚点恢复（+TOP_PAD）、框选内容坐标同源换算，
 * 不用滚动容器 CSS padding 假装，避免虚拟化计算失真。
 */
export const TOP_PAD = 12;
/**
 * 内容末尾结束留白（features §15.5）：计入虚拟化内容高度（rows*rowH+TOP_PAD+BOTTOM_PAD），
 * 不用滚动容器 CSS padding 假装，避免虚拟化换算失真。
 */
export const BOTTOM_PAD = 14;
/**
 * 列表行尾部空白带**默认**宽度（2026-11-29 验收补充，同日多轮调整）：行右预留带
 * （类型列右缘到滚动条）的 pointer 语义等同目录空白处——右键开目录菜单、按下不选中行、
 * 点击清空选择。44px = 删除按钮左隙 10 + 按钮 18 + 行右缘纯空白 16（`--fw-trail-ghost`）。
 * 用户拖动表头最后一条竖线后，实际宽度由 `trailPadFor(trailGhost)` 给出（本常量仅为默认值）。
 */
export const TRAIL_PAD = 44;

/** 网格行的几何解：列数 + 行内左右对称内边距 + 首列起点（框选/命中几何共用）。 */
export interface GridLayout {
  cols: number;
  /** 行内联 `padding: 0 rowPadX px` 的两侧对称值；左右内间距只有这一个来源。 */
  rowPadX: number;
  /** 首列起点到滚动容器边框盒左缘的距离（marquee gridPaddingX 用同一值）。 */
  gridPaddingX: number;
}

/**
 * 网格对称几何（响应式验收：左右内间距必须一致）。
 * 列数按容器宽取整后，余数不再全部落在右侧：把「容器宽 − 左右基础内边距 −
 * 已用宽度」对半分到行的左右 padding（floor 差 ≤1px 落在一侧）。
 * 列数/尺寸只来自 GRID_METRICS + 本函数；没有额外的隐藏增量，
 * 框选命中（gridPaddingX）与行内联样式共用同一结果。
 */
export function gridLayout(contentWidth: number, grid: GridMetrics): GridLayout {
  if (contentWidth <= 0) {
    // jsdom/隐藏容器占位：2 列，行内边距 0，首列起点=基础内边距（无第二来源）。
    return { cols: 2, rowPadX: 0, gridPaddingX: BODY_PAD_X };
  }
  const per = Math.max(1, Math.floor((contentWidth - BODY_PAD_X * 2 + grid.gap) / (grid.width + grid.gap)));
  const used = per * grid.width + (per - 1) * grid.gap;
  const free = Math.max(0, contentWidth - BODY_PAD_X * 2 - used);
  const rowPadX = Math.floor(free / 2);
  return { cols: per, rowPadX, gridPaddingX: BODY_PAD_X + rowPadX };
}
/** 鼠标移动超过该距离才从「空白点击」升级为框选，避免手抖误清空/误选。 */
const MARQUEE_THRESHOLD_PX = 5;
const MARQUEE_AUTO_SCROLL_MAX = 14;
const MARQUEE_AUTO_SCROLL_EDGE = 44;

function scheduleFrame(callback: FrameRequestCallback): number {
  if (typeof window.requestAnimationFrame === "function") return window.requestAnimationFrame(callback);
  return window.setTimeout(() => callback(Date.now()), 16);
}

function cancelFrame(id: number): void {
  if (typeof window.cancelAnimationFrame === "function") window.cancelAnimationFrame(id);
  else window.clearTimeout(id);
}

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

type ListViewMode = "list" | "grid";

// ── 缩略图（并发 ≤3 + 有界缓存）───────────────────────────────────────
// 实现已抽到 `preview/thumbnails.ts`，与漫剧等其它面板共用同一队列与缓存；
// 这里只保留渲染侧的使用。

// ── 滚动位置会话缓存（会话内内存，不落库）───────────────────────────────
// 归属键 = 稳定标签 tabId：分栏交换、双栏↔四宫格、最大化/恢复导致窗格重挂载后，
// 同一标签的浏览位置不丢；两个标签打开同一路径时位置互不覆盖。拿不到标签上下文
// （孤立挂载/测试）时退回目录路径兜底。缓存有界 LRU，活跃标签受保护不被驱逐。

interface ScrollEntry {
  /** 视口内首个可见条目的文件名（锚点文件）；空目录为空串。 */
  anchorName: string;
  /** 锚点行相对视口顶部的像素偏移（含吸顶表头之外的半行/滚过距离）。 */
  anchorOffset: number;
  viewMode: ListViewMode;
  seq: number;
}

const scrollCache = new Map<string, ScrollEntry>();
const SCROLL_CACHE_MAX = 200;
/** 当前挂载中的会话键：LRU 驱逐不得淘汰正在浏览的标签。 */
const activeSessions = new Set<string>();
let scrollSeq = 0;

/**
 * 锚点索引（架构 §2.5.2）：「名称→索引」映射 O(1) 精确定位，不再假设数组按名称
 * 有序（文件夹优先/修改日期/大小/类型排序下二分查找会失配）；锚点文件被删除/过滤时
 * 按当前排序取名称最近邻（同距优先后继，与旧插入位语义一致），候选索引钳制到界内。
 */
function findAnchorIndex(entries: FsEntry[], anchorName: string): number {
  if (!entries.length) return -1;
  const indexByName = new Map(entries.map((e, i) => [e.name, i] as const));
  const exact = anchorName ? indexByName.get(anchorName) : undefined;
  if (exact !== undefined) return exact;
  // localeCompare 的返回值只有符号意义（-1/0/1），不表达名称距离：
  // 最近邻按比较序找「名称小于锚点的最大前驱」与「大于锚点的最小后继」，
  // 同存时优先后继（与旧插入位语义一致），再钳制到界内。
  let predecessor = -1;
  let successor = -1;
  for (let i = 0; i < entries.length; i += 1) {
    const name = entries[i].name;
    const cmp = name.localeCompare(anchorName, "zh-CN", { numeric: true });
    if (cmp < 0) {
      if (predecessor < 0 || name.localeCompare(entries[predecessor].name, "zh-CN", { numeric: true }) > 0) {
        predecessor = i;
      }
    } else if (cmp > 0) {
      if (successor < 0 || name.localeCompare(entries[successor].name, "zh-CN", { numeric: true }) < 0) {
        successor = i;
      }
    }
  }
  const candidate = successor >= 0 ? successor : predecessor >= 0 ? predecessor : 0;
  return Math.min(Math.max(candidate, 0), entries.length - 1);
}

function resolveSessionKey(
  el: HTMLElement | null,
  fallbackPath: string,
  prop?: string,
): string {
  if (prop) return `tab:${prop}`;
  const paneEl = el?.closest?.("[data-fw-pane-id]");
  if (paneEl) {
    const paneId = paneEl.getAttribute("data-fw-pane-id");
    const pane = paneId ? useFilesWorkspaceStore.getState().panes[paneId] : undefined;
    const tabId = pane?.tabs.find((t) => t.tabId === pane.activeTabId)?.tabId;
    if (tabId) return `tab:${tabId}`;
  }
  return `path:${fallbackPath}`;
}

function rememberScroll(key: string, entry: Omit<ScrollEntry, "seq">): void {
  if (!Number.isFinite(entry.anchorOffset)) return;
  scrollCache.set(key, { ...entry, seq: ++scrollSeq });
  if (scrollCache.size > SCROLL_CACHE_MAX) {
    // 优先淘汰非活跃会话中最久未访问者；活跃标签位置受保护，不被容量回收丢掉。
    let oldest: string | undefined;
    let oldestSeq = Number.POSITIVE_INFINITY;
    for (const [k, entry] of scrollCache) {
      if (activeSessions.has(k)) continue;
      if (entry.seq < oldestSeq) {
        oldestSeq = entry.seq;
        oldest = k;
      }
    }
    if (oldest === undefined) oldest = scrollCache.keys().next().value;
    if (oldest !== undefined) scrollCache.delete(oldest);
  }
}

/** 标签关闭/移出后由面板层调用：释放已不在任何窗格或收纳中的会话缓存。 */
export function pruneScrollSessions(liveTabIds: ReadonlySet<string>): void {
  for (const key of scrollCache.keys()) {
    if (!key.startsWith("tab:")) continue;
    if (!liveTabIds.has(key.slice("tab:".length))) scrollCache.delete(key);
  }
}

/** 测试用：清空会话缓存与活跃登记。 */
export function __resetScrollCache(): void {
  scrollCache.clear();
  activeSessions.clear();
}

/** 测试用：暴露缓存内部句柄，验证 LRU 有界与活跃保护（不进入产品 API）。 */
export const __scrollCacheForTest = {
  remember: rememberScroll,
  cache: scrollCache,
  active: activeSessions,
  max: SCROLL_CACHE_MAX,
};

/** category 属于可出缩略图的类型（图片/视频）；失败回落图标。 */
function thumbCapable(category: string): boolean {
  return category === "image" || category === "video";
}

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

// ── 行/单元格 ───────────────────────────────────────────────────────────

interface EntryRowProps {
  entry: FsEntry;
  path: string;
  selected: boolean;
  active: boolean;
  isDropTarget: boolean;
  isSavedDrop: boolean;
  dropLabel?: string;
  /** 剪切来源视觉态（Windows 资源管理器习惯：整体降透明度，文字保持可读）。 */
  cut: boolean;
  index: number;
  thumbnails: boolean;
  /** 缩略图显式失效代次（仅网格卡片使用）。 */
  thumbnailEpoch?: number;
  /** 悬停删除按钮文案（locale key 已在 FileList 层翻译）；缺省不渲染按钮。 */
  deleteLabel?: string;
  /** 行尾部空白带的「等同空白」语义回调（仅列表行提供；见 TRAIL_PAD）。 */
  onTrailPointerDown?: (e: React.PointerEvent) => void;
  onTrailContextMenu?: (e: React.MouseEvent) => void;
  onTrailBlankClick?: () => void;
  /** 行尾预留带宽度（用户拖表头最后一条竖线后的实际值；默认 TRAIL_PAD）。 */
  trailPad?: number;
  onPointerDown: (e: React.PointerEvent, entry: FsEntry, index: number) => void;
  onDoubleClick: (entry: FsEntry) => void;
  onContextMenu: (e: React.MouseEvent, entry: FsEntry) => void;
  onDelete?: (entry: FsEntry) => void;
}

/** 行/卡片右上角的悬停删除按钮：pointerdown/双击不外泄，不破坏选择/框选/拖拽。 */
function EntryDeleteButton({
  entry,
  label,
  onDelete,
}: {
  entry: FsEntry;
  label: string;
  onDelete: (entry: FsEntry) => void;
}) {
  return (
    <button
      type="button"
      className="fw-entry-delete"
      aria-label={label}
      data-tip={label}
      onPointerDown={(e) => e.stopPropagation()}
      onDoubleClick={(e) => e.stopPropagation()}
      onClick={(e) => {
        e.stopPropagation();
        onDelete(entry);
      }}
    >
      <Trash2 size={13} strokeWidth={1.6} aria-hidden="true" />
    </button>
  );
}

const ListRow = memo(function ListRow({
  entry,
  path,
  selected,
  active,
  isDropTarget,
  isSavedDrop,
  dropLabel,
  cut,
  index,
  deleteLabel,
  typeLabel,
  onTrailPointerDown,
  onTrailContextMenu,
  onTrailBlankClick,
  trailPad = TRAIL_PAD,
  onPointerDown,
  onDoubleClick,
  onContextMenu,
  onDelete,
}: EntryRowProps & { typeLabel: string }) {
  const visual = fileVisual(entry.category);
  const Icon = visual.icon;
  /** 尾部空白带命中：删除按钮除外，行右缘预留带内且几何有效（jsdom 宽 0 时不算）。 */
  const trailHit = (e: React.PointerEvent | React.MouseEvent): boolean => {
    if ((e.target as HTMLElement).closest(".fw-entry-delete")) return false;
    const rect = (e.currentTarget as HTMLElement).getBoundingClientRect();
    return rect.width > 0 && rect.right - e.clientX <= trailPad;
  };
  return (
    <div
      className={`fw-row${selected ? " is-selected" : ""}${active ? " is-active" : ""}${isDropTarget ? " is-drop-folder" : ""}${cut ? " is-cut" : ""}`}
      style={{ height: LIST_ROW_H }}
      data-fw-path={path}
      data-fw-drop-saved={isSavedDrop ? "true" : undefined}
      data-fw-kind={entry.kind}
      role="option"
      aria-selected={selected}
      onPointerDown={(e) => {
        if (onTrailPointerDown && trailHit(e)) {
          onTrailPointerDown(e);
          return;
        }
        onPointerDown(e, entry, index);
      }}
      onDoubleClick={() => onDoubleClick(entry)}
      onClick={(e) => {
        // 空白带普通点击等同空白：清空选择（与目录空白区同一出口）。
        if (onTrailBlankClick && trailHit(e)) onTrailBlankClick();
      }}
      onContextMenu={(e) => {
        if (onTrailContextMenu && trailHit(e)) {
          onTrailContextMenu(e);
          return;
        }
        onContextMenu(e, entry);
      }}
    >
      <span className="fw-row-icon" aria-hidden="true" style={{ color: toneVar(visual.tone) }}>
        <Icon size={15} strokeWidth={1.6} />
      </span>
      <span className="fw-row-name" title={entry.name}>
        {entry.name}
      </span>
      {isDropTarget && dropLabel ? (
        <span className="fw-row-drop-hint" title={path}>{dropLabel}</span>
      ) : null}
      <span className="fw-row-time">{formatModified(entry.modifiedMs)}</span>
      <span className="fw-row-size">{entry.kind === "dir" ? "—" : formatSize(entry.size)}</span>
      <span className="fw-row-type">{typeLabel}</span>
      {onDelete && deleteLabel ? (
        <EntryDeleteButton entry={entry} label={deleteLabel} onDelete={onDelete} />
      ) : null}
    </div>
  );
});

const GridCell = memo(function GridCell({
  entry,
  path,
  selected,
  active,
  isDropTarget,
  isSavedDrop,
  dropLabel,
  cut,
  index,
  thumbnails,
  thumbnailEpoch = 0,
  grid,
  deleteLabel,
  onPointerDown,
  onDoubleClick,
  onContextMenu,
  onDelete,
}: EntryRowProps & { grid: GridMetrics }) {
  const visual = fileVisual(entry.category);
  const Icon = visual.icon;
  const media = thumbCapable(entry.category);
  const folder = entry.kind === "dir";
  const artKind = folder ? "folder" : media ? "media" : entry.category === "audio" ? "audio" : "document";
  /* 文档/音频使用更小的图标容器；文件夹用固定的较大视觉区域（§15.4）；
     只有图片/视频把真实缩略图当卡片主体。 */
  const artSize = folder ? grid.folderThumb : media ? grid.thumb : grid.docThumb;
  // 缩略图版本 = 文件修改时间 + 大小：列表刷新得到新版本即换缓存键，旧图不再命中。
  const thumbVersion = useMemo(
    () => ({ modifiedMs: entry.modifiedMs, size: entry.size }),
    [entry.modifiedMs, entry.size],
  );
  const [thumb, setThumb] = useState<string | null>(
    thumbnails && media ? (peekThumbnail(path, grid.thumbRequest, thumbVersion) ?? null) : null,
  );
  useEffect(() => {
    if (!thumbnails || !media) {
      setThumb(null);
      return;
    }
    // 版本变化立即清掉旧图：绝不让上一版内容继续冒充最新缩略图。
    setThumb(peekThumbnail(path, grid.thumbRequest, thumbVersion) ?? null);
    return requestThumbnail(path, grid.thumbRequest, setThumb, thumbVersion);
  }, [thumbnails, path, media, grid.thumbRequest, thumbVersion, thumbnailEpoch]);
  return (
    <div
      className={`fw-cell${selected ? " is-selected" : ""}${active ? " is-active" : ""}${isDropTarget ? " is-drop-folder" : ""}${cut ? " is-cut" : ""}`}
      style={{ width: grid.width, height: grid.height, fontSize: grid.fontSize }}
      data-fw-path={path}
      data-fw-drop-saved={isSavedDrop ? "true" : undefined}
      data-fw-kind={entry.kind}
      data-fw-category={entry.category}
      role="option"
      aria-selected={selected}
      onPointerDown={(e) => onPointerDown(e, entry, index)}
      onDoubleClick={() => onDoubleClick(entry)}
      onContextMenu={(e) => onContextMenu(e, entry)}
    >
      <span
        className={`fw-cell-thumb is-${artKind}`}
        aria-hidden="true"
        style={{
          width: artSize,
          height: artSize,
          borderRadius: grid.width >= 200 ? 8 : 6,
        }}
      >
        {thumb ? (
          <img src={thumb} alt="" draggable={false} loading="lazy" />
        ) : (
          <Icon size={grid.icon} strokeWidth={1.4} style={{ color: toneVar(visual.tone) }} />
        )}
        {thumb && entry.category === "video" ? (
          <span className="fw-cell-play">
            <Play size={12} fill="currentColor" aria-hidden="true" />
          </span>
        ) : null}
      </span>
      <span className="fw-cell-name" data-tip={entry.name} style={{ fontSize: grid.fontSize }}>
        {entry.name}
      </span>
      {isDropTarget && dropLabel ? (
        <span className="fw-cell-drop-hint" title={path}>{dropLabel}</span>
      ) : null}
      {onDelete && deleteLabel ? (
        <EntryDeleteButton entry={entry} label={deleteLabel} onDelete={onDelete} />
      ) : null}
    </div>
  );
});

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

  // ── 表头列宽拖拽（边界语义，2026-11-22 用户确认）──────────────────────
  // 手柄在列边界上：拖动只移动被抓住的那条分隔线，它左右两列互补增减
  // （总宽恒定），其余列与其他分隔线不动。名称列保持弹性自动占满，不落存储。
  // 行尾最后一条竖线也是列区右边界，向左拖时从最右可见列开始逐列压到最小宽度。
  // 列宽是全分栏共享的 store 状态；拖拽期间只更新本地预览（rAF 节流），
  // 松手才提交 store 触发防抖持久化，避免拖拽过程高频写盘。
  const colWidths = useFilesWorkspaceStore((s) => s.colWidths);
  const trailGhost = useFilesWorkspaceStore((s) => s.trailGhost);
  const [colDrag, setColDrag] = useState<ColWidths | null>(null);
  /** 拖拽中的行尾纯空白宽度（松手才写 store；与列宽拖拽同一套 rAF 节流）。 */
  const [trailDrag, setTrailDrag] = useState<number | null>(null);
  /** 本次行尾拖拽的压缩基线（按下时确定，拖动中不随 store 变化）。 */
  const trailBaseRef = useRef<ColWidths | null>(null);
  const colResizeRef = useRef<{
    target: ResizeTarget;
    startClientX: number;
    pending: number;
    frame: number | null;
  } | null>(null);
  const mergedColWidths: ColWidths = colDrag ? { ...colWidths, ...colDrag } : colWidths;
  const effectiveGhost = trailDrag ?? trailGhost;
  const trailPad = trailPadFor(effectiveGhost);

  const startColResize = (target: ResizeTarget) => (event: ReactPointerEvent<HTMLDivElement>) => {
    if (event.button !== 0) return;
    event.stopPropagation();
    event.preventDefault();
    colResizeRef.current = {
      target,
      startClientX: event.clientX,
      pending: 0,
      frame: null,
    };
    event.currentTarget.setPointerCapture?.(event.pointerId);
    // 行尾线按下时锁定压缩基线：已有基线优先，否则取当前自然列宽。
    const store = useFilesWorkspaceStore.getState();
    trailBaseRef.current =
      target === "trail" ? store.trailBaseWidths ?? naturalColWidths(store.colWidths) : null;
  };

  const moveColResize = (event: ReactPointerEvent<HTMLDivElement>) => {
    const session = colResizeRef.current;
    if (!session) return;
    // 光标右移为正：分隔线随光标移动，两侧列互补增减（钳制在提交时统一算）。
    session.pending = event.clientX - session.startClientX;
    if (session.frame !== null) return;
    session.frame = scheduleFrame(() => {
      const current = colResizeRef.current;
      if (!current) return;
      current.frame = null;
      if (current.target === "trail") {
        const result = applyTrailResize(
          headRef.current?.getBoundingClientRect().width ?? 0,
          colWidths,
          trailGhost,
          current.pending,
          trailBaseRef.current,
        );
        setTrailDrag(result.ghost);
        setColDrag(Object.keys(result.widths).length > 0 ? result.widths : null);
        return;
      }
      const { widths } = applyBoundaryDrag(
        containerRef.current?.clientWidth ?? 0,
        colWidths,
        current.target,
        current.pending,
      );
      setColDrag(widths);
    });
  };

  /** 行尾线提交：留白与级联列宽一起写；压缩态记录基线，回到默认留白时清空基线。 */
  const commitTrailResize = (result: TrailResizeResult, base: ColWidths | null) => {
    const store = useFilesWorkspaceStore.getState();
    const widthsChanged = Object.keys(result.widths).length > 0;
    if (result.applied === 0 && !widthsChanged) return;
    if (widthsChanged) {
      // 回涨到默认宽度的列不再保留键（与「colWidths 只存定制列」的持久化口径一致）。
      const merged: ColWidths = { ...store.colWidths, ...result.widths };
      store.setColWidths(pruneDefaultColWidths(merged));
    }
    if (result.ghost !== store.trailGhost) store.setTrailGhost(result.ghost);
    if (result.ghost > DEFAULT_TRAIL_GHOST) {
      // 实际压缩过列宽时才需要记录恢复基线。
      if (widthsChanged && base) store.setTrailBaseWidths(base);
    } else if (store.trailBaseWidths) {
      store.setTrailBaseWidths(null);
    }
  };

  const endColResize = (cancel: boolean) => () => {
    const session = colResizeRef.current;
    if (!session) return;
    colResizeRef.current = null;
    const base = trailBaseRef.current;
    trailBaseRef.current = null;
    if (session.frame !== null) cancelFrame(session.frame);
    setColDrag(null);
    setTrailDrag(null);
    if (cancel) return;
    if (session.target === "trail") {
      // 原地单击（未拖动）不改留白/列宽、不写持久化；捏住拖拽提交留白 + 级联列宽。
      const store = useFilesWorkspaceStore.getState();
      const result = applyTrailResize(
        headRef.current?.getBoundingClientRect().width ?? 0,
        store.colWidths,
        store.trailGhost,
        session.pending,
        base,
      );
      commitTrailResize(result, base);
      return;
    }
    // 原地单击（未拖动）不改列宽、不写持久化。
    const { widths, applied } = applyBoundaryDrag(
      containerRef.current?.clientWidth ?? 0,
      useFilesWorkspaceStore.getState().colWidths,
      session.target,
      session.pending,
    );
    if (applied === 0) return;
    const store = useFilesWorkspaceStore.getState();
    store.setColWidths({ ...store.colWidths, ...widths });
  };

  const nudgeBoundary = (target: ResizeTarget) => (event: ReactKeyboardEvent<HTMLDivElement>) => {
    if (event.key !== "ArrowLeft" && event.key !== "ArrowRight") return;
    event.preventDefault();
    event.stopPropagation();
    // 方向键跟随视觉：→=分隔线右移（左列变宽 / 行尾留白变窄），←=左移。
    const delta = event.key === "ArrowRight" ? 8 : -8;
    if (target === "trail") {
      const store = useFilesWorkspaceStore.getState();
      const base = store.trailBaseWidths ?? naturalColWidths(store.colWidths);
      const result = applyTrailResize(
        headRef.current?.getBoundingClientRect().width ?? 0,
        store.colWidths,
        store.trailGhost,
        delta,
        base,
      );
      commitTrailResize(result, base);
      return;
    }
    const { widths, applied } = applyBoundaryDrag(
      containerRef.current?.clientWidth ?? 0,
      useFilesWorkspaceStore.getState().colWidths,
      target,
      delta,
    );
    if (applied === 0) return;
    const store = useFilesWorkspaceStore.getState();
    store.setColWidths({ ...store.colWidths, ...widths });
  };

  const resetBoundary = (target: ResizeTarget) => {
    const store = useFilesWorkspaceStore.getState();
    // 行尾留白：双击回默认 16px；若存在压缩基线，连压缩前的列宽一起恢复。
    if (target === "trail") {
      if (store.trailBaseWidths) {
        store.setColWidths(
          pruneDefaultColWidths({ ...store.colWidths, ...store.trailBaseWidths }),
        );
      }
      store.setTrailGhost(DEFAULT_TRAIL_GHOST);
      return;
    }
    // name-time 只复位日期列；time-size 复位日期+大小；size-type 复位大小+类型。
    const cols =
      target === "name-time"
        ? (["time"] as const)
        : target === "time-size"
          ? (["time", "size"] as const)
          : (["size", "type"] as const);
    const next = { ...store.colWidths };
    for (const col of cols) delete next[col];
    store.setColWidths(next);
  };

  // 表头列名与手柄文案：语言包本次被其他任务占用，暂以代码内双语映射承载（COLUMN_LABELS），待空闲后挪入 i18n。
  const zh = locale.startsWith("zh");
  const columnLabel = (col: "name" | "time" | "size" | "type") => (zh ? COLUMN_LABELS[col].zh : COLUMN_LABELS[col].en);
  const sortColumns = [
    { field: "name" as const, cls: "fw-row-name", label: columnLabel("name") },
    { field: "modified" as const, cls: "fw-row-time", label: columnLabel("time") },
    { field: "size" as const, cls: "fw-row-size", label: columnLabel("size") },
    { field: "type" as const, cls: "fw-row-type", label: columnLabel("type") },
  ];
  const colHandleText = RESIZABLE_BOUNDARIES.map((boundary) => {
    const pair: Record<ListBoundary, ["name" | "time" | "size" | "type", "time" | "size" | "type"]> = {
      "name-time": ["name", "time"],
      "time-size": ["time", "size"],
      "size-type": ["size", "type"],
    };
    const [left, right] = pair[boundary];
    const label = zh
      ? `调整${COLUMN_LABELS[left].zh}与${COLUMN_LABELS[right].zh}列宽`
      : `Resize ${COLUMN_LABELS[left].en} & ${COLUMN_LABELS[right].en} columns`;
    return { boundary, label, tip: zh ? "拖动调整列宽，双击恢复默认" : "Drag to resize, double-click to reset" };
  });
  /** 行尾竖线：向左拖时增加行尾留白，并按最小宽度从右往左压缩可见列。 */
  const trailHandleText = {
    label: zh ? "调整行尾留白与列宽" : "Resize trailing space and columns",
    tip: zh
      ? "向左拖动按列最小宽度从右往左压缩，双击恢复留白与压缩前列宽"
      : "Drag left to shrink columns right-to-left to their minimum; double-click to restore trailing space and pre-compression widths",
  };

  /** 仅给用户定制/拖拽中的列注入 CSS 变量；未定制列保持 files.css 默认（含窄栏 360px 覆盖）。 */
  const colStyleVars = {
    // 留白变量始终注入：拖拽预览需要即时生效，默认值也由这里统一给出（与 TRAIL_PAD 同源）。
    "--fw-trail-ghost": `${effectiveGhost}px`,
    "--fw-trail-pad": `${trailPad}px`,
    ...(mergedColWidths.time !== undefined ? { "--fw-col-time": `${mergedColWidths.time}px` } : {}),
    ...(mergedColWidths.size !== undefined ? { "--fw-col-size": `${mergedColWidths.size}px` } : {}),
    ...(mergedColWidths.type !== undefined ? { "--fw-col-type": `${mergedColWidths.type}px` } : {}),
  } as CSSProperties;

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
                colResizeRef.current?.target === boundary ? " is-dragging" : ""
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
              colResizeRef.current?.target === "trail" ? " is-dragging" : ""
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
