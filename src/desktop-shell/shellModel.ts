//! 桌面壳层纯函数：搜索过滤/排序、选择循环、最近时间格式化、截断。
//! 不依赖 DOM 与 Tauri，便于 Vitest 直接单测。

import type { DesktopShellApp } from "../lib/bridge";

export function normalizeQuery(query: string): string {
  return query.trim().toLowerCase();
}

/** 把查询切成以空白分隔的词（任一命中即可参与打分，全部词都需命中才算匹配）。 */
export function queryTerms(query: string): string[] {
  return normalizeQuery(query).split(/\s+/).filter(Boolean);
}

/**
 * 过滤并排序应用：所有词都需命中（名称 / search_keys / 分类 子串），
 * 精确键命中（如拼音首字母 wx）> 前缀命中 > 包含命中，同档按使用次数与名称排序。
 */
export function filterApps(apps: DesktopShellApp[], query: string): DesktopShellApp[] {
  const terms = queryTerms(query);
  if (terms.length === 0) return [];
  const scored: Array<{ app: DesktopShellApp; rank: number }> = [];
  for (const app of apps) {
    const name = app.display_name.toLowerCase();
    const keys = [name, ...app.search_keys.map((key) => key.toLowerCase()), app.category.toLowerCase()];
    let rank = -1;
    let matchedAll = true;
    for (const term of terms) {
      if (!keys.some((key) => key.includes(term))) {
        matchedAll = false;
        break;
      }
      const termRank = keys.some((key) => key === term)
        ? 0
        : keys.some((key) => key.startsWith(term))
          ? 1
          : 2;
      if (rank === -1 || termRank > rank) rank = termRank;
    }
    if (matchedAll) scored.push({ app, rank });
  }
  scored.sort((a, b) => {
    if (a.rank !== b.rank) return a.rank - b.rank;
    if (a.app.use_count !== b.app.use_count) return b.app.use_count - a.app.use_count;
    return a.app.display_name.localeCompare(b.app.display_name);
  });
  return scored.map((entry) => entry.app);
}

export function pickDockItems(pinned: DesktopShellApp[], limit = 8): DesktopShellApp[] {
  return pinned.slice(0, Math.max(0, limit));
}

export function pickMenuPinned(pinned: DesktopShellApp[], limit = Number.POSITIVE_INFINITY): DesktopShellApp[] {
  return pinned.slice(0, Math.max(0, limit));
}

/**
 * 应用持久化的开始菜单固定项顺序：先按 order 列出命中项，未列出的项保持原相对顺序排在末尾。
 * 未知 id 会被忽略，不会产生空磁贴。
 */
export function applyPinnedOrder(
  pinned: DesktopShellApp[],
  order: string[] | null | undefined,
): DesktopShellApp[] {
  if (!order || order.length === 0) return pinned;
  const remaining = [...pinned];
  const ordered: DesktopShellApp[] = [];
  for (const id of order) {
    const index = remaining.findIndex((app) => app.target_id === id);
    if (index >= 0) ordered.push(...remaining.splice(index, 1));
  }
  ordered.push(...remaining);
  return ordered;
}

/**
 * 计算固定项拖拽落位后的完整顺序：把 draggedId 从原位置取出后插入 targetIndex。
 * targetIndex 基于拖拽开始时的格子位置（邻位实时让位算法，与原型一致）。
 */
export function reorderPinnedIds(
  order: string[],
  draggedId: string,
  targetIndex: number,
): string[] {
  const others = order.filter((id) => id !== draggedId);
  const index = Math.max(0, Math.min(others.length, Math.trunc(targetIndex)));
  others.splice(index, 0, draggedId);
  return others;
}

function normalizeExePath(raw: string | undefined): string {
  return (raw ?? "").trim().replace(/\//g, "\\").replace(/\\+$/g, "").toLowerCase();
}

/**
 * 合并应用库/固定项（base）与全量已安装索引（installed）：
 * 同一应用按 exe 路径、已安装 app_key 或显示名去重，保留先出现的基础条目
 * （带使用次数 / 固定身份 / winpin 启动链路）；已安装索引只补充未入库应用。
 */
export function mergeInstalledApps(
  base: DesktopShellApp[],
  installed: DesktopShellApp[],
): DesktopShellApp[] {
  const seen = new Set<string>();
  const out: DesktopShellApp[] = [];
  for (const app of [...base, ...installed]) {
    const keys: string[] = [];
    const exe = normalizeExePath(app.exe_path);
    if (exe) keys.push(`exe:${exe}`);
    if (app.target_id.startsWith("installed:") && app.app_key) {
      keys.push(`key:${app.app_key.trim().toLowerCase()}`);
    }
    const name = app.display_name.trim().toLowerCase();
    if (name) keys.push(`name:${name}`);
    if (keys.length === 0 || keys.some((key) => seen.has(key))) continue;
    for (const key of keys) seen.add(key);
    out.push(app);
  }
  return out;
}

/** 「全部应用」列表排序：按显示名不区分大小写排序，同名用 target_id 稳定兜底。 */
export function sortAppsAlphabetically(apps: DesktopShellApp[]): DesktopShellApp[] {
  return [...apps].sort((a, b) => {
    const left = a.display_name.toLowerCase();
    const right = b.display_name.toLowerCase();
    if (left < right) return -1;
    if (left > right) return 1;
    return a.target_id.localeCompare(b.target_id);
  });
}

/** 循环移动选中索引（total<=0 返回 0）。 */
export function moveSelection(index: number, delta: number, total: number): number {
  if (total <= 0) return 0;
  const current = Number.isFinite(index) ? Math.trunc(index) : 0;
  return (((current + delta) % total) + total) % total;
}

/** 过滤结果变化后的选中索引：有结果回到首项（或保持范围内），无结果 -1。 */
export function nextSelectionAfterFilter(total: number, previous = 0): number {
  if (total <= 0) return -1;
  if (!Number.isFinite(previous) || previous < 0) return 0;
  return Math.min(Math.trunc(previous), total - 1);
}

/**
 * 最近使用时间：刚刚 / N 分钟前 / N 小时前 / 昨天 / 月日。
 * `locale` 仅影响「刚刚 / 昨天」与日期格式。
 */
export function formatRecentTime(
  iso: string | null | undefined,
  now: number = Date.now(),
  locale: string = "zh-CN",
): string {
  if (!iso) return "";
  const ts = Date.parse(iso);
  if (!Number.isFinite(ts)) return "";
  const diffMs = now - ts;
  const isEn = locale.toLowerCase().startsWith("en");
  if (diffMs < 60_000) return isEn ? "Just now" : "刚刚";
  const minutes = Math.floor(diffMs / 60_000);
  if (minutes < 60) return isEn ? `${minutes}m ago` : `${minutes} 分钟前`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return isEn ? `${hours}h ago` : `${hours} 小时前`;
  if (hours < 48) return isEn ? "Yesterday" : "昨天";
  const date = new Date(ts);
  if (isEn) {
    return new Intl.DateTimeFormat("en-US", { month: "short", day: "numeric" }).format(date);
  }
  return `${date.getMonth() + 1}月${date.getDate()}日`;
}

/** 首字母色块回退：取名称首个字符并依据名称哈希出稳定色相。 */
export function fallbackIconInitial(displayName: string): string {
  const first = Array.from(displayName.trim())[0] ?? "?";
  return first.toUpperCase();
}

export function fallbackIconHue(displayName: string): number {
  let hash = 0;
  for (const ch of displayName) {
    hash = (hash * 31 + (ch.codePointAt(0) ?? 0)) >>> 0;
  }
  return hash % 360;
}