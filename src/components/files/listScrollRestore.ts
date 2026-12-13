//! 列表/网格的虚拟化可见范围与滚动锚点恢复。
//!
//! 大目录红线同 FileList：可见行范围只按容器滚动偏移与行高换算，不查 DOM；锚点恢复以
//! 「锚点文件 + 视口内偏移」为准，中间条目增删/重排不再依赖首末签名，锚点消失时落到名称
//! 最近邻；滚动位置按会话键写入有界缓存并节流回报调用方（架构 §2.5.2 口径统一：锚点偏移
//! 不含吸顶表头与顶部留白）。

import { useEffect, useMemo, useRef, useState, type RefObject } from "react";

import type { FsEntry } from "../../lib/bridge";
import type { FileGroupRows, FileGroupSection } from "../../lib/filesWorkspace/fileGroups";
import type { PersistedScrollAnchor } from "../../lib/filesWorkspace/persist";
import type { GridSize } from "../../store/useFilesWorkspaceStore";
import { BOTTOM_PAD, TOP_PAD } from "./listMetrics";
import { activeSessions, findAnchorIndex, rememberScroll, resolveSessionKey, scrollCache } from "./listScrollCache";

export function useScrollRange(
  containerRef: RefObject<HTMLElement | null>,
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

export interface ListScrollRestoreOptions {
  containerRef: RefObject<HTMLDivElement | null>;
  entries: FsEntry[];
  groupSections?: readonly FileGroupSection[];
  groupedRows?: FileGroupRows;
  columns: number;
  rowH: number;
  rowsHeight: number;
  headOffset: number;
  viewMode: "list" | "grid";
  gridSize: GridSize;
  gridCols: number;
  dirPath: string;
  sessionKey?: string;
  geometryReady: boolean;
  initialScroll?: PersistedScrollAnchor;
  onScrollAnchorChange?: (anchor: PersistedScrollAnchor) => void;
}

export function useListScrollRestore({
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
}: ListScrollRestoreOptions): void {
  /** 已恢复过位置的会话键：目录刷新重渲染时不重复回写滚动条，避免打断用户滚动。 */
  const restoredRef = useRef<string | null>(null);
  const initialScrollRef = useRef<PersistedScrollAnchor | undefined>(initialScroll);
  initialScrollRef.current = initialScroll;
  const onScrollAnchorChangeRef = useRef(onScrollAnchorChange);
  onScrollAnchorChangeRef.current = onScrollAnchorChange;
  /** 同一标签内换目录：旧目录的会话锚点必须丢弃，不能拿来锚新目录。 */
  const lastDirPathRef = useRef<string | null>(null);
  /**
   * 目录内容代际签名：条目集合/顺序/名称任一变化才视为新代际（仅引用轮换的
   * 后台刷新不触发）。restoredRef 据此重置，内容变化后重新按锚点回写滚动条。
  /** 与调用方同一口径的行数：分组布局用渲染行数，普通布局按列数折算。 */
  const rowCount = groupedRows?.rows.length ?? Math.ceil(entries.length / columns);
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
}
