//! 内嵌浏览器标签组（v24）纯函数：归一化、连续块、渲染条目与快捷键槽位、默认配色/命名。
//!
//! 约束：`tabs` 的扁平顺序是标签栏的唯一事实源；组是「连续的一批同 `groupId` 标签 + 组元数据」。
//! 任何可能打散连续性的变更（加入/移出/会话恢复）都经 [`normalizeTabGroups`] 归位：
//! 组的显示位置取该组首个成员在扁平数组中的位置，同组成员按原相对顺序紧跟其后。

import type { BrowserTabGroup, BrowserTabGroupColor } from "../../lib/browser";

/** 标签组配色（与 Chrome 一致的 9 个语义色名）；实际色值由 `--browser-group-*` 令牌按主题提供。 */
export const TAB_GROUP_COLORS: readonly BrowserTabGroupColor[] = [
  "grey",
  "blue",
  "red",
  "yellow",
  "green",
  "pink",
  "purple",
  "cyan",
  "orange",
];

export const MAX_TAB_GROUPS = 12;
export const MAX_TAB_GROUP_NAME_CHARS = 24;

/** 参与分组的标签最小形状；BrowserTab 直接满足。 */
export interface TabGroupMember {
  id: string;
  groupId: string | null;
}

export function isTabGroupColor(value: unknown): value is BrowserTabGroupColor {
  return typeof value === "string" && (TAB_GROUP_COLORS as readonly string[]).includes(value);
}

/** 组名归一化：去首尾空白、折叠内部连续空白、按字符（非 UTF-16 码元）截断到 24 字。 */
export function normalizeTabGroupName(raw: string): string {
  const collapsed = String(raw ?? "")
    .replace(/\s+/g, " ")
    .trim();
  const chars = Array.from(collapsed);
  return chars.length <= MAX_TAB_GROUP_NAME_CHARS
    ? collapsed
    : chars.slice(0, MAX_TAB_GROUP_NAME_CHARS).join("").trim();
}

/** 新组的默认名称：`{base} 1`、`{base} 2`… 取第一个未占用序号。 */
export function nextTabGroupName(groups: readonly Pick<BrowserTabGroup, "name">[], base: string): string {
  const names = new Set(groups.map((group) => group.name));
  for (let n = 1; n < 1000; n += 1) {
    const candidate = `${base} ${n}`;
    if (!names.has(candidate)) return candidate;
  }
  return base;
}

/** 新组的默认颜色：优先用尚未占用的色名，色板用尽后按组数循环。 */
export function nextTabGroupColor(
  groups: readonly Pick<BrowserTabGroup, "color">[],
): BrowserTabGroupColor {
  const used = new Set(groups.map((group) => group.color));
  return (
    TAB_GROUP_COLORS.find((color) => !used.has(color)) ??
    TAB_GROUP_COLORS[groups.length % TAB_GROUP_COLORS.length]!
  );
}

/**
 * 归一化标签与组：
 * - 去重组 id、限制组数、清洗组名/颜色/折叠态；
 * - 悬空 `groupId`（指向不存在或被裁掉的组）降为 null；
 * - 把每个组的成员收拢成连续块（位置取首个成员位置，块内保持原相对顺序）；
 * - 丢弃没有任何成员的组。
 */
export function normalizeTabGroups<T extends TabGroupMember>(
  tabs: readonly T[],
  groups: readonly BrowserTabGroup[],
  fallbackName = "标签组",
): { tabs: T[]; groups: BrowserTabGroup[] } {
  const kept: BrowserTabGroup[] = [];
  const keptIds = new Set<string>();
  for (const group of groups) {
    if (kept.length >= MAX_TAB_GROUPS) break;
    const id = typeof group?.id === "string" ? group.id.trim() : "";
    if (!id || keptIds.has(id)) continue;
    keptIds.add(id);
    const name = normalizeTabGroupName(group.name ?? "");
    kept.push({
      id,
      name: name || fallbackName,
      color: isTabGroupColor(group.color) ? group.color : "grey",
      collapsed: Boolean(group.collapsed),
    });
  }

  const sanitized = tabs.map((tab) =>
    tab.groupId && keptIds.has(tab.groupId) ? tab : { ...tab, groupId: null },
  );

  const ordered: T[] = [];
  const emittedTabs = new Set<string>();
  const emittedGroups = new Set<string>();
  for (const tab of sanitized) {
    const gid = tab.groupId;
    if (!gid) {
      ordered.push(tab);
      continue;
    }
    if (emittedGroups.has(gid)) continue;
    emittedGroups.add(gid);
    for (const member of sanitized) {
      if (member.groupId === gid && !emittedTabs.has(member.id)) {
        emittedTabs.add(member.id);
        ordered.push(member);
      }
    }
  }

  const usedGroupIds = new Set<string>();
  for (const tab of ordered) {
    if (tab.groupId) usedGroupIds.add(tab.groupId);
  }
  return {
    tabs: ordered,
    groups: kept.filter((group) => usedGroupIds.has(group.id)),
  };
}

export type TabGroupStripEntry<T extends TabGroupMember> =
  | { kind: "tab"; tab: T }
  | { kind: "group"; group: BrowserTabGroup; tabs: T[]; activeTabId: string | null };

/** 按标签栏视觉顺序（展开态）生成渲染条目：散标签原样输出，连续同组标签合并为一个组条目。 */
export function buildStripItems<T extends TabGroupMember>(
  tabs: readonly T[],
  groups: readonly BrowserTabGroup[],
  activeId: string | null = null,
): TabGroupStripEntry<T>[] {
  const normalized = normalizeTabGroups(tabs, groups);
  const groupById = new Map(normalized.groups.map((group) => [group.id, group]));
  const items: TabGroupStripEntry<T>[] = [];
  let index = 0;
  while (index < normalized.tabs.length) {
    const tab = normalized.tabs[index]!;
    if (!tab.groupId) {
      items.push({ kind: "tab", tab });
      index += 1;
      continue;
    }
    const gid = tab.groupId;
    const members: T[] = [];
    while (index < normalized.tabs.length && normalized.tabs[index]!.groupId === gid) {
      members.push(normalized.tabs[index]!);
      index += 1;
    }
    const group = groupById.get(gid);
    if (!group) {
      for (const member of members) items.push({ kind: "tab", tab: member });
      continue;
    }
    const activeTabId = members.find((member) => member.id === activeId)?.id ?? null;
    items.push({ kind: "group", group, tabs: members, activeTabId });
  }
  return items;
}

export interface TabSlot {
  tabId: string;
  groupId: string | null;
}

/**
 * Ctrl+1…9 的可视槽位：散标签与展开组内的每个标签各占一槽；
 * 折叠组整体占一槽（定位到组内当前活动标签，没有则首成员；激活时会自动展开）。
 */
export function selectableTabSlots<T extends TabGroupMember>(
  tabs: readonly T[],
  groups: readonly BrowserTabGroup[],
  activeId: string | null,
): TabSlot[] {
  const slots: TabSlot[] = [];
  for (const item of buildStripItems(tabs, groups, activeId)) {
    if (item.kind === "tab") {
      slots.push({ tabId: item.tab.id, groupId: null });
      continue;
    }
    if (!item.group.collapsed) {
      for (const member of item.tabs) {
        slots.push({ tabId: member.id, groupId: item.group.id });
      }
      continue;
    }
    const targetId = item.activeTabId ?? item.tabs[0]?.id;
    if (targetId) slots.push({ tabId: targetId, groupId: item.group.id });
  }
  return slots;
}