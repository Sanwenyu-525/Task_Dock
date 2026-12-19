//! 桌面舱纯函数：分区归类视图、今日待办、最近文件与搜索结果跳转计划。
//! 不依赖 DOM 与 Tauri，便于单测。

import type { WorkbenchNavTarget } from "../../lib/contracts/models";
import type { GlobalSearchResult } from "../../lib/globalSearchBridge";
import type { CabinAgendaTask, DesktopFileItem } from "../../lib/bridge/desktopLayer";

export type CabinZone = "dev" | "docs" | "apps" | "inbox";

export const CABIN_ZONES: Array<{
  key: CabinZone;
  labelKey:
    | "desktopLayer.cabin.zone.dev"
    | "desktopLayer.cabin.zone.docs"
    | "desktopLayer.cabin.zone.apps"
    | "desktopLayer.cabin.zone.inbox";
}> = [
  { key: "dev", labelKey: "desktopLayer.cabin.zone.dev" },
  { key: "docs", labelKey: "desktopLayer.cabin.zone.docs" },
  { key: "apps", labelKey: "desktopLayer.cabin.zone.apps" },
  { key: "inbox", labelKey: "desktopLayer.cabin.zone.inbox" },
];

export function zoneCounts(items: DesktopFileItem[]): Record<CabinZone, number> {
  const counts: Record<CabinZone, number> = { dev: 0, docs: 0, apps: 0, inbox: 0 };
  for (const item of items) {
    if (item.zone in counts) counts[item.zone] += 1;
  }
  return counts;
}

export function filterZone(items: DesktopFileItem[], zone: CabinZone): DesktopFileItem[] {
  return items.filter((item) => item.zone === zone);
}

/** 首次打开默认落点：文档资料优先，其次开发项目、常用应用、待整理。 */
export function pickInitialZone(items: DesktopFileItem[]): CabinZone {
  const counts = zoneCounts(items);
  const preferred: CabinZone[] = ["docs", "dev", "apps", "inbox"];
  return preferred.find((zone) => counts[zone] > 0) ?? "docs";
}

/** 最近文件：按修改时间倒序取前 N 个（全部来自只读桌面枚举）。 */
export function recentFiles(items: DesktopFileItem[], limit = 4): DesktopFileItem[] {
  return [...items]
    .sort((left, right) => right.modified_ms - left.modified_ms)
    .slice(0, limit);
}

export function monthKey(now: Date): string {
  return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}`;
}

function localDayKey(date: Date): string {
  return `${date.getFullYear()}-${date.getMonth()}-${date.getDate()}`;
}

/** due_at 解析为本地日期后与 now 同一天才算「今日待办」；非法时间直接排除。 */
export function isDueOnDay(dueAt: string, now: Date): boolean {
  const due = new Date(dueAt);
  if (Number.isNaN(due.getTime())) return false;
  return localDayKey(due) === localDayKey(now);
}

export function isDoneStatus(status: string): boolean {
  return status === "done" || status === "completed" || status === "cancelled";
}

export interface TodayTasks {
  items: CabinAgendaTask[];
  done: number;
  total: number;
}

/** 今日待办：未完成排前，已完成排后；统计包含今日全部到期任务。 */
export function todayTasks(tasks: CabinAgendaTask[], now: Date): TodayTasks {
  const dueToday = tasks.filter((task) => isDueOnDay(task.due_at, now));
  const sorted = [...dueToday].sort(
    (left, right) => Number(isDoneStatus(left.status)) - Number(isDoneStatus(right.status)),
  );
  const done = dueToday.filter((task) => isDoneStatus(task.status)).length;
  return { items: sorted, done, total: dueToday.length };
}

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
  if (item.category === "apps") return { kind: "app", targetId: id };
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