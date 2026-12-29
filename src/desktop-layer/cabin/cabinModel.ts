//! 桌面舱纯函数：分区归类视图、今日待办、最近文件与搜索结果跳转计划。
//! 不依赖 DOM 与 Tauri，便于单测。

import type { CabinAgendaTask, DesktopFileItem, DesktopBuiltinZone, DesktopPartitionId } from "../../lib/bridge/desktopLayer";
import { BUILTIN_PARTITIONS, isCustomZone, visiblePartitions, type PartitionEntry } from "../partitionCatalog";

export {
  planSearchOpen,
  searchResultSubtitle,
  type SearchOpenPlan,
} from "../../services/searchOpenPlan";

export type CabinZone = DesktopPartitionId;

export const CABIN_ZONES: Array<{
  key: DesktopBuiltinZone;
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

/** 场景包含的分区（对齐原型：编码隐藏文档资料、写作隐藏开发项目、专注不显示分区）。 */
export const SCENE_ZONES: Record<"daily" | "coding" | "writing" | "focus", CabinZone[]> = {
  daily: ["dev", "docs", "apps", "inbox"],
  coding: ["dev", "apps", "inbox"],
  writing: ["docs", "apps", "inbox"],
  focus: [],
};

/** 当前场景可见分区键；未知场景回退日常（全部分区）。 */
export function visibleCabinZones(scene: string | null | undefined): CabinZone[] {
  return SCENE_ZONES[scene as keyof typeof SCENE_ZONES] ?? SCENE_ZONES.daily;
}

/** 按场景筛选的分区定义列表（用于侧栏 / 分区网格）。 */
export function visibleZoneDefs(
  scene: string | null | undefined,
): Array<(typeof CABIN_ZONES)[number]> {
  const zones = visibleCabinZones(scene);
  return CABIN_ZONES.filter((entry) => zones.includes(entry.key));
}

/** 场景下应显示的分区：保留当前分区，否则挑首个非空分区，再否则取首个可见分区；无分区返回 null。 */
export function resolveSceneZone(
  scene: string | null | undefined,
  current: CabinZone | null | undefined,
  counts: Record<CabinZone, number>,
  entries: readonly PartitionEntry[] = BUILTIN_PARTITIONS,
): CabinZone | null {
  const zones = visiblePartitions(scene, entries).map(entry => entry.key);
  if (zones.length === 0) return null;
  if (current && zones.includes(current)) return current;
  if (isCustomZone(current) && !entries.some(entry => entry.key === current) && zones.includes("inbox")) return "inbox";
  return zones.find((zone) => counts[zone] > 0) ?? zones[0];
}

export function zoneCounts(items: DesktopFileItem[], entries: readonly PartitionEntry[] = BUILTIN_PARTITIONS): Record<CabinZone, number> {
  const counts: Record<CabinZone, number> = { dev: 0, docs: 0, apps: 0, inbox: 0 };
  for (const entry of entries) counts[entry.key] = 0;
  for (const item of items) {
    if (Object.prototype.hasOwnProperty.call(counts, item.zone)) counts[item.zone] += 1;
  }
  return counts;
}

export function filterZone(items: DesktopFileItem[], zone: CabinZone): DesktopFileItem[] {
  return items.filter((item) => item.zone === zone);
}

/** 首次打开默认落点：文档资料优先，其次开发项目、常用应用、待整理。 */
export function pickInitialZone(items: DesktopFileItem[], entries: readonly PartitionEntry[] = BUILTIN_PARTITIONS): CabinZone {
  const counts = zoneCounts(items, entries);
  const preferred: CabinZone[] = ["docs", "dev", "apps", "inbox"];
  return preferred.find((zone) => counts[zone] > 0) ?? entries.find(entry => counts[entry.key] > 0)?.key ?? "docs";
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