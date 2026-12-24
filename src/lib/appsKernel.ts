//! 应用目标内核（纯函数部分，不依赖 React）：胶囊应用面板与完整应用中心共用。
//!
//! 1. `targetDisplayLabels`：同名网址的展示消歧。按忽略大小写的显示名分组，
//!    只有网址且同组冲突时才追加提示——默认用路径尾巴（首页 → 「首页」，
//!    深层路径截断为 `/g/g-p-6af4…`）；路径仍冲突降级为 host+path；
//!    再冲突降级为完整地址。未冲突的条目原样返回显示名，既有展示与测试不变。
//! 2. `searchableTarget` / `searchTargetList`：NavTarget → SearchableApp 的
//!    统一字段映射与本地过滤，两个面板不再各写一份。

import type { NavTarget } from "./navigation";
import { searchApps, type SearchableApp } from "./appSearch";

/** 路径提示的最大字符数：`/g/g-p-6af4…`（保留开头的可辨识前缀）。 */
export const URL_PATH_HINT_LIMIT = 11;

/**
 * 网址的路径提示：「首页」或截断后的路径。
 * 只用于同名网址的展示区分，不改变复制/跳转使用的原始 URL。
 */
export function urlPathHint(raw: string): string {
  const value = (raw ?? "").trim();
  if (!value) return "首页";
  let parsed: URL | null = null;
  try {
    parsed = new URL(value);
  } catch {
    parsed = null;
  }
  if (!parsed) return value;
  const path = (parsed.pathname || "").replace(/\/+$/, "");
  if (!path) return "首页";
  return path.length > URL_PATH_HINT_LIMIT ? `${path.slice(0, URL_PATH_HINT_LIMIT)}…` : path;
}

function urlHostOf(raw: string): string {
  try {
    return new URL((raw ?? "").trim()).host;
  } catch {
    return "";
  }
}

/**
 * 目标展示标签（id → 文本）：默认就是 `display_name`；
 * 仅当多个网址目标的显示名相同（忽略大小写与首尾空白）时，给它们追加区分后缀。
 */
export function targetDisplayLabels(targets: readonly NavTarget[]): Map<string, string> {
  const labels = new Map<string, string>();
  const urlGroups = new Map<string, NavTarget[]>();
  for (const target of targets) {
    labels.set(target.id, target.display_name);
    if (target.target_type !== "url") continue;
    const key = (target.display_name ?? "").trim().toLowerCase();
    const group = urlGroups.get(key);
    if (group) group.push(target);
    else urlGroups.set(key, [target]);
  }
  for (const group of urlGroups.values()) {
    if (group.length < 2) continue;
    const hints = disambiguateUrlHints(group);
    group.forEach((target, index) => {
      const hint = hints[index];
      if (hint) labels.set(target.id, `${target.display_name} · ${hint}`);
    });
  }
  return labels;
}

/** 同组网址的逐级消歧：路径提示 → host+路径 → 完整地址。 */
function disambiguateUrlHints(group: readonly NavTarget[]): string[] {
  const levels = group.map(() => 0);
  const hintAt = (target: NavTarget, level: number): string => {
    const url = (target.url ?? "").trim();
    const path = urlPathHint(url);
    if (level === 0) return path;
    const host = urlHostOf(url);
    if (level === 1) {
      if (!host) return url || path;
      if (path === "首页") return host;
      return `${host}${path.startsWith("/") ? path : `/${path}`}`;
    }
    return url || path;
  };
  for (let round = 0; round <= 2; round += 1) {
    const hints = group.map((target, index) => hintAt(target, levels[index]));
    const counts = new Map<string, number>();
    for (const hint of hints) counts.set(hint, (counts.get(hint) ?? 0) + 1);
    let changed = false;
    group.forEach((_, index) => {
      if ((counts.get(hints[index]) ?? 0) > 1 && levels[index] < 2) {
        levels[index] += 1;
        changed = true;
      }
    });
    if (!changed) return hints;
  }
  return group.map((target, index) => hintAt(target, levels[index]));
}

/** NavTarget → 选择器搜索字段（与全局选择器同一份字段口径）。 */
export function searchableTarget(target: NavTarget): SearchableApp {
  return {
    key: target.id,
    displayName: target.display_name,
    category: target.category,
    exePath: target.exe_path || target.url || target.path,
    identity: target.app_key,
  };
}

/** 已加载目标列表的本地搜索（与选择器共用规则）；query 为空时原样返回副本。 */
export function searchTargetList<T extends NavTarget>(list: readonly T[], query: string): T[] {
  const keyword = query.trim();
  if (!keyword) return list.slice();
  const byId = new Map(list.map((t) => [t.id, t]));
  return searchApps(list.map(searchableTarget), keyword)
    .map((s) => byId.get(s.key))
    .filter((t): t is T => !!t);
}