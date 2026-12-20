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
): StartMenuSearchRow[] {
  const rows: StartMenuSearchRow[] = apps.map((app) => ({
    kind: "app",
    key: `app:${app.target_id}`,
    app,
  }));
  for (const group of groups) {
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