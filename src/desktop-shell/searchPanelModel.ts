//! 独立搜索面板纯模型：来源分组、多关键词 AND 匹配、快捷操作定义与扁平行构建。
//! 不依赖 React / Tauri，便于 Vitest 单测。

import type {
  DesktopShellApp,
  DesktopShellSystemAction,
} from "../lib/bridge";
import type { GlobalSearchGroup, GlobalSearchResult } from "../lib/globalSearchBridge";
import type { DesktopFileItem } from "../lib/bridge/desktopLayer";
import type { QuickPanelIntent } from "./quickPanelIntent";

/** 最近搜索历史上限（与开始菜单一致）。 */
export const SEARCH_PANEL_HISTORY_LIMIT = 8;
/** 空状态推荐应用数量上限。 */
export const SEARCH_PANEL_RECOMMENDED_LIMIT = 6;
/** 空状态最近文件数量上限。 */
export const SEARCH_PANEL_RECENT_FILE_LIMIT = 6;
/** 结果列表每个分类展示上限，超出部分内部滚动并提示「还有更多」。 */
export const SEARCH_PANEL_GROUP_LIMIT = 6;

export type SearchScope = "all" | "apps" | "files" | "content" | "actions";

export interface SearchAppRow {
  kind: "app";
  key: string;
  app: DesktopShellApp;
}

export interface SearchFileRow {
  kind: "file";
  key: string;
  file: DesktopFileItem;
}

export interface SearchContentRow {
  kind: "content";
  key: string;
  item: GlobalSearchResult;
  category: string;
}

export interface SearchActionRow {
  kind: "action";
  key: string;
  action: SearchActionDef;
}

export interface SearchWebRow {
  kind: "web";
  key: string;
  query: string;
  url: string;
}

export type SearchRow =
  | SearchAppRow
  | SearchFileRow
  | SearchContentRow
  | SearchActionRow
  | SearchWebRow;

/** 网页搜索地址：固定 Bing 查询，由系统默认浏览器打开（不内嵌网页）。 */
export function webSearchUrl(query: string): string {
  return `https://www.bing.com/search?q=${encodeURIComponent(query.trim())}`;
}

/** 快捷操作文案键后缀（与 zh / en 分域文案一一对应）。 */
export type SearchActionLabelKey =
  | "TaskbarSettings"
  | "AudioOutput"
  | "PowerBattery"
  | "WifiList"
  | "Lock"
  | "TaskManager"
  | "AllSettings";

/** 快捷操作定义：系统动作直达或快速设置子页意图（与托盘右键菜单同一机制）。 */
export interface SearchActionDef {
  id: string;
  kind: "system" | "quick";
  /** 系统动作 ID（kind=system）。 */
  action?: DesktopShellSystemAction;
  /** 快速设置直达意图（kind=quick）。 */
  intent?: QuickPanelIntent;
  /** 文案键后缀，组件内按静态记录解析。 */
  labelKey: SearchActionLabelKey;
  /** 本地匹配别名（小写英文 / 拼音）。 */
  aliases: string[];
}

/** 面板内可用的真实快捷操作（不出现不存在的设置项）。 */
export const SEARCH_QUICK_ACTIONS: SearchActionDef[] = [
  {
    id: "taskbar-settings",
    kind: "system",
    action: "open_taskbar_settings",
    labelKey: "TaskbarSettings",
    aliases: ["taskbar", "settings", "renwulan", "taskbar settings"],
  },
  {
    id: "audio-output",
    kind: "quick",
    intent: { sub: "audio" },
    labelKey: "AudioOutput",
    aliases: ["audio", "sound", "shengyin", "output", "声音"],
  },
  {
    id: "power-battery",
    kind: "quick",
    intent: { sub: "power" },
    labelKey: "PowerBattery",
    aliases: ["power", "battery", "dianyuan", "dianchi", "电源"],
  },
  {
    id: "wifi-list",
    kind: "quick",
    intent: { sub: "wifi" },
    labelKey: "WifiList",
    aliases: ["wifi", "wlan", "network", "wuwifi", "网络"],
  },
  {
    id: "lock",
    kind: "system",
    action: "lock",
    labelKey: "Lock",
    aliases: ["lock", "suoding", "lock desktop", "锁定"],
  },
  {
    id: "task-manager",
    kind: "system",
    action: "open_task_manager",
    labelKey: "TaskManager",
    aliases: ["task manager", "taskmgr", "renwuguanqi", "任务管理器"],
  },
  {
    id: "all-settings",
    kind: "system",
    action: "open_all_settings",
    labelKey: "AllSettings",
    aliases: ["settings", "all settings", "shezhi", "设置"],
  },
];

/** 空白拆词、小写归一；空查询返回空数组。 */
export function queryTokens(query: string): string[] {
  return query.trim().toLowerCase().split(/\s+/).filter(Boolean);
}

/** 多关键词 AND：名称 / 扩展名 / 分区 / 路径任一子串命中，全部 token 都需命中；空查询不做过滤。 */
export function fileMatches(file: DesktopFileItem, tokens: string[]): boolean {
  if (tokens.length === 0) return true;
  const hay = [file.name, file.ext, file.zone, file.auto_zone ?? "", file.path]
    .join(" ")
    .toLowerCase();
  return tokens.every((token) => hay.includes(token.toLowerCase()));
}

/** 快捷操作本地匹配：展示名由文案层提供，别名在此定义；空查询不做过滤。 */
export function actionMatches(action: SearchActionDef, tokens: string[], label: string): boolean {
  if (tokens.length === 0) return true;
  const hay = [label, ...action.aliases].join(" ").toLowerCase();
  return tokens.every((token) => hay.includes(token.toLowerCase()));
}

export function appRowKey(app: DesktopShellApp): string {
  return `app:${app.target_id}`;
}

export function fileRowKey(file: DesktopFileItem): string {
  return `file:${file.id}`;
}

export function contentRowKey(groupCategory: string, item: GlobalSearchResult): string {
  return `content:${groupCategory}:${item.category}:${item.id}`;
}

export function actionRowKey(action: SearchActionDef): string {
  return `action:${action.id}`;
}

/** 按修改时间倒序取最近文件。 */
export function recentFiles(files: DesktopFileItem[], limit: number): DesktopFileItem[] {
  return [...files].sort((a, b) => b.modified_ms - a.modified_ms).slice(0, limit);
}

export interface SearchRowInput {
  apps: DesktopShellApp[];
  files: DesktopFileItem[];
  contentGroups: GlobalSearchGroup[];
  actions: SearchActionDef[];
  scope: SearchScope;
  tokens: string[];
  /** 操作 id → 展示名（文案层解析）。 */
  actionLabels: Record<string, string>;
  /** 非空关键词时在「全部」范围末尾追加「网页搜索」一行。 */
  webQuery?: string;
}

/** 按分类范围合并为统一扁平行；本地来源（应用 / 文件 / 操作）按 token 过滤，内容保留后端结果。 */
export function buildSearchRows(input: SearchRowInput): SearchRow[] {
  const rows: SearchRow[] = [];
  const showApps = input.scope === "all" || input.scope === "apps";
  const showFiles = input.scope === "all" || input.scope === "files";
  const showContent = input.scope === "all" || input.scope === "content";
  const showActions = input.scope === "all" || input.scope === "actions";

  if (showApps) {
    for (const app of input.apps) rows.push({ kind: "app", key: appRowKey(app), app });
  }
  if (showFiles) {
    for (const file of input.files) {
      if (fileMatches(file, input.tokens)) {
        rows.push({ kind: "file", key: fileRowKey(file), file });
      }
    }
  }
  if (showContent) {
    for (const group of input.contentGroups) {
      for (const item of group.items) {
        rows.push({ kind: "content", key: contentRowKey(group.category, item), item, category: group.category });
      }
    }
  }
  if (showActions) {
    for (const action of input.actions) {
      const label = input.actionLabels[action.id] ?? action.id;
      if (actionMatches(action, input.tokens, label)) {
        rows.push({ kind: "action", key: actionRowKey(action), action });
      }
    }
  }
  const webQuery = input.webQuery?.trim();
  if (webQuery && input.scope === "all") {
    rows.push({
      kind: "web",
      key: `web:${webQuery.toLowerCase()}`,
      query: webQuery,
      url: webSearchUrl(webQuery),
    });
  }
  return rows;
}

/** 各分类命中数（用于范围标签禁用 / 计数）。 */
export function rowCounts(input: SearchRowInput): Record<SearchScope, number> {
  const all = buildSearchRows({ ...input, scope: "all" });
  const byKind = (kind: SearchRow["kind"]) => all.filter((row) => row.kind === kind).length;
  return {
    all: all.length,
    apps: byKind("app"),
    files: byKind("file"),
    content: byKind("content"),
    actions: byKind("action"),
  };
}
