// 历史时间轴的行处理：时间格式化、排序、按日分组与合并刷新。
//
// 抽离动机：这些函数只处理「行数组」，与 React 状态无关；调用方需要在
// 刷新与合并两条路径上共用同一套排序/去重口径，单独成文件才能保证
// 「首屏」与「增量合并」不会各写一份排序规则。

import type { AgentEventRow, NotificationRow } from "../../lib/bridge";

/** 右栏时间用本地可读格式；原始 ISO 只保留给接口/日志，不直接暴露给用户。 */
export function formatHistoryTime(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return iso;
  return date.toLocaleString("zh-CN", {
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    hour12: false,
  });
}
export type KindFilter = "all" | "notification" | "event";
export type TimeFilter = "today" | "3d" | "7d" | "all";


const DAY = 86400000; // 仅 sinceIso 使用

export function sinceIso(filter: TimeFilter): string | undefined {
  if (filter === "all") return undefined;
  const now = new Date();
  if (filter === "today") {
    return new Date(now.getFullYear(), now.getMonth(), now.getDate()).toISOString();
  }
  return new Date(now.getTime() - (filter === "3d" ? 3 : 7) * DAY).toISOString();
}

export function sortEvents(rows: AgentEventRow[]): AgentEventRow[] {
  return [...rows].sort((a, b) =>
    a.received_at === b.received_at
      ? a.id < b.id
        ? 1
        : -1
      : a.received_at < b.received_at
        ? 1
        : -1,
  );
}

export function sortNotifications(rows: NotificationRow[]): NotificationRow[] {
  return [...rows].sort((a, b) =>
    a.created_at === b.created_at
      ? a.id < b.id
        ? 1
        : -1
      : a.created_at < b.created_at
        ? 1
        : -1,
  );
}

/** 合并已加载页与新到的首页，返回是否出现无法自动衔接的空隙。 */
export function mergeRefresh<T extends { id: string }>(
  prev: T[],
  next: T[],
  sort: (rows: T[]) => T[],
): { items: T[]; gap: boolean } {
  if (prev.length === 0) return { items: next, gap: false };
  if (next.length === 0) return { items: [], gap: false };
  const prevIds = new Set(prev.map((r) => r.id));
  if (!next.some((r) => prevIds.has(r.id))) {
    // 首页与已加载页不重叠：旧页与最新页之间可能有未加载记录。
    // 保留旧页并提示刷新，避免显示一个缺少中间记录的时间轴。
    return { items: prev, gap: true };
  }
  const map = new Map<string, T>();
  for (const r of prev) map.set(r.id, r);
  for (const r of next) map.set(r.id, r);
  return { items: sort([...map.values()]), gap: false };
}

