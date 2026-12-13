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
  type ReactNode,
} from "react";

import { ArrowDown, ArrowUp, ChevronDown, ChevronRight } from "lucide-react";

import type { FsEntry } from "../../lib/bridge";
import { layoutFileGroups, type FileEntryGroup, type FileGroupSection } from "../../lib/filesWorkspace/fileGroups";
import { basename, joinPath, pathKey } from "../../lib/filesWorkspace/pathUtils";
import type { PersistedScrollAnchor } from "../../lib/filesWorkspace/persist";
import { getFwDragState, subscribeFwDrag } from "../../lib/filesWorkspace/interactions";
import { filterTransferablePaths } from "../../lib/filesWorkspace/transfer";
import { useLocale } from "../../hooks/useLocale";
import type { GridSize, SortField } from "../../store/useFilesWorkspaceStore";

import {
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
import { useListScrollRestore, useScrollRange } from "./listScrollRestore";

import { useListHeaderResize } from "./listHeaderResize";
import { useListMarquee } from "./listMarquee";

// ── 缩略图（并发 ≤3 + 有界缓存）───────────────────────────────────────
// 实现已抽到 `preview/thumbnails.ts`，与漫剧等其它面板共用同一队列与缓存；
// 这里只保留渲染侧的使用。

import { GridCell, ListRow } from "./listRows";

export type { EntryRowProps } from "./listRows";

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
  /** 网格列数测量完成前不恢复锚点：初始列数只是占位，按错误列数换算会落到错误行。 */
  const [geometryReady, setGeometryReady] = useState(false);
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
  useListScrollRestore({
    containerRef,
    entries,
    groupSections,
    groupedRows,
    columns,
    rowH,
    rowsHeight,
    headOffset,
    viewMode,
    gridSize,
    gridCols,
    dirPath,
    sessionKey,
    geometryReady,
    initialScroll,
    onScrollAnchorChange,
  });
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
  // 候选命中、自动滚动与监听生命周期下沉到 `useListMarquee`；本组件只消费框选矩形与
  // body 的 pointerdown 入口，保持「行内选择/拖拽」与「空白框选」两条手势互斥。
  const { marqueeView, handleBodyPointerDown } = useListMarquee({
    containerRef,
    marqueeEnabled,
    viewMode,
    rowHeight: rowH,
    grid,
    trailPad,
    layout,
    entries,
    gridCols,
    groupedRows,
    dirPath,
    onBodyPointerDown,
    onMarqueeChange,
    onBlankClick,
  });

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
