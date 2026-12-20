//! 开始菜单全局搜索的纯映射：应用 + Task Dock 内容合并为统一键盘行。

import type { DesktopShellApp } from "../lib/bridge";
import {
  GLOBAL_SEARCH_CATEGORY_LABELS,
  GLOBAL_SEARCH_KIND_LABELS,
  type GlobalSearchCategory,
  type GlobalSearchGroup,
  type GlobalSearchResult,
} from "../lib/globalSearchBridge";
import { searchResultSubtitle } from "../services/searchOpenPlan";

export type StartMenuSearchRow =
  | { kind: "app"; key: string; app: DesktopShellApp }
  | { kind: "content"; key: string; item: GlobalSearchResult; category: string };

export const SEARCH_FILTER_ALL = "all";
export const SEARCH_HISTORY_LIMIT = 8;
const HISTORY_KEYWORD_MAX_CHARS = 80;

/** 纯函数：折叠空白并限制长度；空串返回 null，与后端规范化保持一致。 */
export function normalizeSearchKeyword(input: string): string | null {
  const collapsed = input.trim().split(/\s+/).filter(Boolean).join(" ");
  if (!collapsed) return null;
  return Array.from(collapsed).slice(0, HISTORY_KEYWORD_MAX_CHARS).join("");
}

/** 纯函数：候选框/标签点击复用搜索词时合并历史（最新在前、忽略大小写去重、上限 8）。 */
export function mergeSearchHistory(existing: string[], keyword: string): string[] {
  const normalized = normalizeSearchKeyword(keyword);
  const base = normalized ? [normalized, ...existing] : existing;
  const seen = new Set<string>();
  const out: string[] = [];
  for (const raw of base) {
    const item = normalizeSearchKeyword(raw);
    if (!item) continue;
    const key = item.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(item);
    if (out.length >= SEARCH_HISTORY_LIMIT) break;
  }
  return out;
}

/** 纯函数：内容搜索返回的非空分类顺序（用于分类筛选标签）。 */
export function availableSearchCategories(groups: GlobalSearchGroup[]): string[] {
  return groups.map((group) => group.category);
}

/** 纯函数：筛选值在新结果里不存在时回退到「全部」。 */
export function resolveSearchFilter(groups: GlobalSearchGroup[], activeFilter: string): string {
  if (activeFilter === SEARCH_FILTER_ALL) return SEARCH_FILTER_ALL;
  return groups.some((group) => group.category === activeFilter) ? activeFilter : SEARCH_FILTER_ALL;
}

/** 纯函数：按分类筛选内容分组；「全部」原样返回。 */
export function filterContentGroups(
  groups: GlobalSearchGroup[],
  activeFilter: string,
): GlobalSearchGroup[] {
  if (activeFilter === SEARCH_FILTER_ALL) return groups;
  return groups.filter((group) => group.category === activeFilter);
}

export function searchCategoryLabel(category: string): string {
  return GLOBAL_SEARCH_CATEGORY_LABELS[category as GlobalSearchCategory] ?? category;
}

export function searchItemSubtitle(item: GlobalSearchResult): string {
  return searchResultSubtitle(item) || GLOBAL_SEARCH_KIND_LABELS[item.kind] || item.kind;
}

export function contentRowKey(groupCategory: string, item: GlobalSearchResult): string {
  return `content:${groupCategory}:${item.category}:${item.id}`;
}

export function contentBusyKey(item: GlobalSearchResult): string {
  return `content:${item.category}:${item.id}`;
}

export function buildStartMenuSearchRows(
  apps: DesktopShellApp[],
  groups: GlobalSearchGroup[],
  activeFilter: string = SEARCH_FILTER_ALL,
): StartMenuSearchRow[] {
  const rows: StartMenuSearchRow[] =
    activeFilter === SEARCH_FILTER_ALL
      ? apps.map((app) => ({ kind: "app", key: `app:${app.target_id}`, app }))
      : [];
  for (const group of filterContentGroups(groups, activeFilter)) {
    for (const item of group.items) {
      rows.push({ kind: "content", key: contentRowKey(group.category, item), item, category: group.category });
    }
  }
  return rows;
}

let workbenchRequestSeq = 0;
export function nextWorkbenchRequestId(): number {
  workbenchRequestSeq = (workbenchRequestSeq + 1) % 1000;
  return Date.now() * 1000 + workbenchRequestSeq;
}