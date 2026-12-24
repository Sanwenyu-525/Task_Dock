//! 桌面舱全量搜索纯模型：多关键词 AND 匹配、本地分组与扁平行模型。
//! 不依赖 DOM 与 Tauri，便于单测；global_search 结果只按后端分类分组，不做后过滤。

import type { DesktopFileItem } from "../../lib/bridge/desktopLayer";
import type { ShelfItem } from "../../lib/contracts/models";
import type { GlobalSearchGroup, GlobalSearchResult } from "../../lib/globalSearchBridge";
import type { CabinZone } from "./cabinModel";

/** 快捷指令 ID；与舱内既有动作一一对应。 */
export type CommandId =
  | "focus-toggle"
  | "scene-coding"
  | "scene-writing"
  | "scene-daily"
  | "tidy"
  | "open-tray"
  | "open-workbench-shelf"
  | "open-workbench-tasks"
  | "open-note";

/** 快捷指令行：aliases 仅用于匹配，不渲染。 */
export interface CommandRow {
  kind: "command";
  id: CommandId;
  label: string;
  desc: string;
  hint: string;
  aliases: string[];
}

export interface FileRow {
  kind: "file";
  item: DesktopFileItem;
  zoneLabel: string;
}

export interface ShelfRow {
  kind: "shelf";
  item: ShelfItem;
}

export interface GlobalRow {
  kind: "global";
  group: GlobalSearchGroup;
  item: GlobalSearchResult;
}

export type SearchRow = CommandRow | FileRow | ShelfRow | GlobalRow;

export interface SearchSection {
  id: string;
  label: string;
  rows: SearchRow[];
}

/** 查询按空白拆 token，统一小写；空查询返回空数组。 */
export function tokenizeQuery(query: string): string[] {
  return query
    .trim()
    .toLowerCase()
    .split(/\s+/)
    .filter(Boolean);
}

/** AND 匹配：每个 token 都要在 haystack 中出现；无 token 视为全命中。 */
export function matchTokens(haystack: string, tokens: string[]): boolean {
  if (tokens.length === 0) return true;
  const hay = haystack.toLowerCase();
  return tokens.every((token) => hay.includes(token));
}

function fileHaystack(item: DesktopFileItem, zoneLabel: string): string {
  return [item.name, item.ext, zoneLabel, item.path, item.auto_zone ?? ""].join(" ");
}

function shelfHaystack(item: ShelfItem): string {
  return [item.display_name, item.file_ext ?? "", item.kind, item.original_path ?? "", item.note ?? ""].join(" ");
}

/**
 * 本地结果分组：快捷指令 → 桌面文件 → 暂存托盘。
 * 分组内顺序保持传入顺序；无命中的分组不输出。
 */
export function buildLocalSections(
  query: string,
  files: DesktopFileItem[],
  zoneLabels: Record<CabinZone, string>,
  shelfItems: ShelfItem[],
  commands: CommandRow[],
): SearchSection[] {
  const tokens = tokenizeQuery(query);
  if (tokens.length === 0) return [];
  const sections: SearchSection[] = [];

  const commandRows = commands.filter((command) =>
    matchTokens([command.label, command.desc, command.hint, ...command.aliases].join(" "), tokens),
  );
  if (commandRows.length > 0) {
    sections.push({ id: "commands", label: "", rows: commandRows });
  }

  const fileRows = files
    .filter((item) => matchTokens(fileHaystack(item, zoneLabels[item.zone] ?? ""), tokens))
    .map((item) => ({ kind: "file" as const, item, zoneLabel: zoneLabels[item.zone] ?? "" }));
  if (fileRows.length > 0) {
    sections.push({ id: "files", label: "", rows: fileRows });
  }

  const shelfRows = shelfItems
    .filter((item) => matchTokens(shelfHaystack(item), tokens))
    .map((item) => ({ kind: "shelf" as const, item }));
  if (shelfRows.length > 0) {
    sections.push({ id: "shelf", label: "", rows: shelfRows });
  }

  return sections;
}

/**
 * 合并后端 global_search 分组。暂存类（shelf）条目若已在本地暂存托盘出现，
 * 不再重复展示；其余分类原样保留，不做关键词后过滤。
 */
export function mergeGlobalSections(
  localSections: SearchSection[],
  groups: GlobalSearchGroup[],
  localShelfIds: ReadonlySet<string>,
): SearchSection[] {
  const sections = [...localSections];
  for (const group of groups) {
    const items = group.items.filter(
      (item) => item.category !== "shelf" || !localShelfIds.has(item.id),
    );
    if (items.length === 0) continue;
    sections.push({
      id: `global-${group.category}`,
      label: group.category,
      rows: items.map((item) => ({ kind: "global" as const, group, item })),
    });
  }
  return sections;
}

/** 扁平展开所有分组，供 ↑↓ 键盘导航与高亮使用。 */
export function flattenSections(sections: SearchSection[]): SearchRow[] {
  return sections.flatMap((section) => section.rows);
}
