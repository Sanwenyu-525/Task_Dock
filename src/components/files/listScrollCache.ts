//! 文件列表的滚动位置会话缓存（会话内内存，不落库）。
//!
//! 归属键 = 稳定标签 tabId：分栏交换、双栏↔四宫格、最大化/恢复导致窗格重挂载后，
//! 同一标签的浏览位置不丢；两个标签打开同一路径时位置互不覆盖。拿不到标签上下文
//! （孤立挂载/测试）时退回目录路径兜底。缓存有界 LRU，活跃标签受保护不被驱逐。

import type { FsEntry } from "../../lib/bridge";
import { useFilesWorkspaceStore } from "../../store/useFilesWorkspaceStore";

/** 列表/网格两种浏览模式；滚动会话按模式分开记住，切回来时几何才对得上。 */
export type ListViewMode = "list" | "grid";

// ── 滚动位置会话缓存（会话内内存，不落库）───────────────────────────────
// 归属键 = 稳定标签 tabId：分栏交换、双栏↔四宫格、最大化/恢复导致窗格重挂载后，
// 同一标签的浏览位置不丢；两个标签打开同一路径时位置互不覆盖。拿不到标签上下文
// （孤立挂载/测试）时退回目录路径兜底。缓存有界 LRU，活跃标签受保护不被驱逐。

export interface ScrollEntry {
  /** 视口内首个可见条目的文件名（锚点文件）；空目录为空串。 */
  anchorName: string;
  /** 锚点行相对视口顶部的像素偏移（含吸顶表头之外的半行/滚过距离）。 */
  anchorOffset: number;
  viewMode: ListViewMode;
  seq: number;
}

export const scrollCache = new Map<string, ScrollEntry>();
export const SCROLL_CACHE_MAX = 200;
/** 当前挂载中的会话键：LRU 驱逐不得淘汰正在浏览的标签。 */
export const activeSessions = new Set<string>();
let scrollSeq = 0;

/**
 * 锚点索引（架构 §2.5.2）：「名称→索引」映射 O(1) 精确定位，不再假设数组按名称
 * 有序（文件夹优先/修改日期/大小/类型排序下二分查找会失配）；锚点文件被删除/过滤时
 * 按当前排序取名称最近邻（同距优先后继，与旧插入位语义一致），候选索引钳制到界内。
 */
export function findAnchorIndex(entries: FsEntry[], anchorName: string): number {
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

export function resolveSessionKey(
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

export function rememberScroll(key: string, entry: Omit<ScrollEntry, "seq">): void {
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

