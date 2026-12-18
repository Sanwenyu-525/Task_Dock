//! 地址栏输入建议（纯函数）：搜索提示 + 当前其他标签页 + 浏览历史 + 网址库（收藏优先）。
//!
//! 仅在用户输入时展示；建议项最多 [`MAX_ADDRESS_SUGGESTIONS`] 条，
//! 选择后把对应 `input` 交给 `submitNavigation`（搜索项提交原查询词）。

import type { BrowserHistoryEntry } from "../../lib/browser";
import type { NavTarget } from "../../lib/navigation";
import type { BrowserTab } from "./browserStore";

export const MAX_ADDRESS_SUGGESTIONS = 7;

export type AddressSuggestionKind = "search" | "tab" | "history" | "bookmark";

export interface AddressSuggestion {
  /** 列表内稳定 key（同时用于 aria-activedescendant）。 */
  id: string;
  kind: AddressSuggestionKind;
  /** 主标题（搜索项为原始查询词，由界面按 kind 本地化）。 */
  title: string;
  /** 副标题（网址或空串）。 */
  subtitle: string;
  /** 选中后提交给地址栏解析器的原始输入。 */
  input: string;
}

function isHttpUrl(raw: string | undefined | null): raw is string {
  if (!raw) return false;
  try {
    const parsed = new URL(raw.trim());
    return parsed.protocol === "http:" || parsed.protocol === "https:";
  } catch {
    return false;
  }
}

function canonicalUrl(raw: string): string {
  try {
    return new URL(raw.trim()).toString();
  } catch {
    return raw.trim();
  }
}

function matchesTokens(query: string, ...fields: Array<string | undefined | null>): boolean {
  const tokens = query.toLowerCase().split(/\s+/).filter(Boolean);
  if (tokens.length === 0) return false;
  const haystack = fields.filter(Boolean).join(" ").toLowerCase();
  return tokens.every((token) => haystack.includes(token));
}

/**
 * 根据当前输入构造建议列表：
 * 1. 顶部固定一条「搜索 query」（Google 搜索）；
 * 2. 匹配输入的其他已打开标签页（排除当前标签）；
 * 3. 匹配输入的浏览历史（最新在前），跳过已出现 URL；
 * 4. 匹配输入的网址库目标（收藏优先，其次按名称排序），跳过已出现 URL。
 */
export function buildAddressSuggestions(
  rawQuery: string,
  tabs: BrowserTab[],
  targets: NavTarget[],
  activeTabId: string | null,
  history: BrowserHistoryEntry[] = [],
): AddressSuggestion[] {
  const query = rawQuery.trim();
  if (!query) return [];

  const result: AddressSuggestion[] = [
    { id: "suggestion-search", kind: "search", title: query, subtitle: "", input: query },
  ];
  const seen = new Set<string>();

  for (const tab of tabs) {
    if (result.length >= MAX_ADDRESS_SUGGESTIONS) break;
    if (tab.id === activeTabId || !isHttpUrl(tab.url)) continue;
    if (!matchesTokens(query, tab.title, tab.url)) continue;
    const key = canonicalUrl(tab.url!);
    if (seen.has(key)) continue;
    seen.add(key);
    result.push({
      id: `suggestion-tab-${tab.id}`,
      kind: "tab",
      title: tab.title.trim() || key,
      subtitle: tab.url!,
      input: tab.url!,
    });
  }

  history.forEach((entry, index) => {
    if (result.length >= MAX_ADDRESS_SUGGESTIONS) return;
    if (!entry || !isHttpUrl(entry.url)) return;
    if (!matchesTokens(query, entry.title, entry.url)) return;
    const key = canonicalUrl(entry.url);
    if (seen.has(key)) return;
    seen.add(key);
    result.push({
      id: `suggestion-history-${index}`,
      kind: "history",
      title: entry.title?.trim() || key,
      subtitle: entry.url.trim(),
      input: entry.url.trim(),
    });
  });

  const urlTargets = targets
    .filter((target) => target.target_type === "url" && !target.hidden && isHttpUrl(target.url))
    .sort((a, b) => {
      const favDelta = Number(Boolean(b.favorite)) - Number(Boolean(a.favorite));
      if (favDelta !== 0) return favDelta;
      return (a.display_name || a.url).localeCompare(b.display_name || b.url);
    });

  for (const target of urlTargets) {
    if (result.length >= MAX_ADDRESS_SUGGESTIONS) break;
    if (!matchesTokens(query, target.display_name, target.url)) continue;
    const key = canonicalUrl(target.url);
    if (seen.has(key)) continue;
    seen.add(key);
    result.push({
      id: `suggestion-bookmark-${target.id}`,
      kind: "bookmark",
      title: target.display_name.trim() || key,
      subtitle: target.url.trim(),
      input: target.url.trim(),
    });
  }

  return result.slice(0, MAX_ADDRESS_SUGGESTIONS);
}