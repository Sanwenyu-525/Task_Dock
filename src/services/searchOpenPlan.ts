//! 搜索结果打开计划：应用与网址走统一启动（后端按 target_type 区分聚焦/打开网址），其余走工作台导航队列。
//! 不依赖 DOM 与 Tauri，供桌面舱与桌面壳层开始菜单共用。

import type { WorkbenchNavTarget } from "../lib/contracts/models";
import type { GlobalSearchResult } from "../lib/globalSearchBridge";

const LOCATE_TABS: Record<string, string> = {
  tasks: "tasks",
  workspace: "tasks",
  clipboard: "clipboard",
  capture: "inbox",
  shelf: "shelf",
  components: "component-library",
  life: "life",
  planning: "roadmap",
  notes: "inbox",
  knowledge: "capability",
};

export type SearchOpenPlan =
  | { kind: "app"; targetId: string }
  | { kind: "workbench"; target: WorkbenchNavTarget }
  | { kind: "unsupported" };

/**
 * 搜索结果 → 打开计划：应用直接走统一启动，其余走工作台导航队列（与主窗口搜索同一套定位映射）。
 * 不支持分类如实返回 unsupported，不静默吞掉。
 */
export function planSearchOpen(item: GlobalSearchResult, keyword: string): SearchOpenPlan {
  const id = item.target_id ?? item.id;
  if (item.category === "apps" || item.category === "websites") {
    return { kind: "app", targetId: id };
  }
  if (item.category === "agents") {
    const focused = Boolean(item.parent_id && id);
    return {
      kind: "workbench",
      target: {
        tab: "agents",
        sourceId: focused ? item.parent_id : null,
        sessionId: focused ? id : null,
        refId: focused && item.kind === "run" ? item.id : null,
      },
    };
  }
  const tab = LOCATE_TABS[item.category];
  if (!tab) return { kind: "unsupported" };
  return {
    kind: "workbench",
    target: {
      tab,
      locate: {
        category: item.category,
        id,
        kind: item.kind,
        parentId: item.parent_id,
        workspaceProjectId: item.workspace_project_id ?? null,
        keyword,
      },
    },
  };
}

export function searchResultSubtitle(item: GlobalSearchResult): string {
  const parts = [item.subtitle, item.snippet].filter((part) => part && part.trim().length > 0);
  return parts.join(" · ");
}