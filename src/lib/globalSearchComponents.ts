//! 组件库全局搜索：前端合并内置静态目录（构建期 Manifest）与后端外部索引结果。
//!
//! 内置目录体积大且只在构建期生成，不塞进 Rust 静态表；只在搜索命中组件库时
//! 按需动态加载并缓存归一化搜索行，再由 `mergeComponentSearchResults` 按匹配等级
//! 合并进后端返回的 components 分组，保持固定分组顺序与每类上限。
//!
//! 只读元数据；不加载详情分片、不执行任何组件代码。
//!
//! 与组件库卡片同一口径：Provider / 错误边界 / 常量别名 / 函数内图标变量 / 只转投
//! children 的容器不进入结果（见 `componentLibrary/catalogVisual.ts`）。

import { nonVisualReason } from "./componentLibrary/catalogVisual";
import {
  GLOBAL_SEARCH_CATEGORIES,
  type GlobalSearchResponse,
  type GlobalSearchResult,
} from "./globalSearchBridge";

export const COMPONENT_SEARCH_CATEGORY = "components";
/** 与后端 DEFAULT_LIMIT_PER_CATEGORY 一致：全局搜索每类默认返回 6 条。 */
export const COMPONENT_SEARCH_LIMIT = 6;

const TITLE_MAX_CHARS = 80;
const SNIPPET_MAX_CHARS = 160;

interface BuiltinSearchRow {
  item: GlobalSearchResult;
  searchText: string;
  order: number;
}

/** 只依赖目录字段的最小结构；真实 Manifest 与其结构兼容。 */
export interface BuiltinComponentCatalog {
  assets: ReadonlyArray<{
    id: string;
    name: string;
    exportName?: string;
    exportNames?: string[];
    aliases?: string[];
    description?: string;
    purposeSummary?: string;
    modulePath?: string;
    moduleGroup?: string;
    category?: string;
    /** 目录可见性；用于识别函数体内的图标变量。 */
    visibility?: string;
  }>;
  hooks: ReadonlyArray<Record<string, unknown>>;
  tokens: ReadonlyArray<{
    id?: string;
    name: string;
    value: string;
    category: string;
    source?: string;
  }>;
}

function truncate(value: string, max: number): string {
  const chars = Array.from(value);
  if (chars.length <= max) return value;
  if (max <= 1) return "…";
  return chars.slice(0, max - 1).join("") + "…";
}

function rankMatch(query: string, title: string, body: string): number {
  const needle = query.trim().toLocaleLowerCase();
  if (!needle) return 4;
  const t = title.toLocaleLowerCase();
  if (t === needle) return 0;
  if (t.startsWith(needle)) return 1;
  if (t.includes(needle)) return 2;
  if (body.toLocaleLowerCase().includes(needle)) return 3;
  return 4;
}

function stringArray(value: unknown): string[] {
  return Array.isArray(value) ? value.filter((entry): entry is string => typeof entry === "string") : [];
}

function makeResult(input: {
  id: string;
  kind: GlobalSearchResult["kind"];
  title: string;
  subtitle: string;
  snippet: string;
}): GlobalSearchResult {
  const title = input.title.trim() || input.id;
  return {
    id: input.id,
    category: COMPONENT_SEARCH_CATEGORY,
    kind: input.kind,
    title: truncate(title, TITLE_MAX_CHARS),
    subtitle: truncate(input.subtitle, SNIPPET_MAX_CHARS),
    snippet: truncate(input.snippet.trim(), SNIPPET_MAX_CHARS),
    occurred_at: null,
    status: null,
    priority: null,
    target_id: input.id,
    parent_id: null,
    workspace_project_id: null,
  };
}

function buildBuiltinRows(catalog: BuiltinComponentCatalog): BuiltinSearchRow[] {
  const rows: BuiltinSearchRow[] = [];
  let order = 0;

  for (const asset of catalog.assets) {
    const name = String(asset.name ?? "");
    // 与组件库卡片同一口径：Provider / 边界 / 常量别名 / 函数内图标变量不建行。
    if (nonVisualReason({ name, id: asset.id, visibility: asset.visibility })) continue;
    const description = String(asset.description ?? "");
    const purpose = String(asset.purposeSummary ?? "");
    const moduleGroup = String(asset.moduleGroup ?? "");
    const modulePath = String(asset.modulePath ?? "");
    const searchText = [
      name,
      asset.exportName ?? "",
      ...(asset.aliases ?? []),
      ...(asset.exportNames ?? []),
      description,
      purpose,
      modulePath,
      moduleGroup,
      asset.category ?? "",
    ]
      .join(" ")
      .toLocaleLowerCase();
    const item = makeResult({
      id: asset.id,
      kind: "component",
      title: name,
      subtitle: moduleGroup ? `组件 · ${moduleGroup}` : "组件",
      snippet: purpose || description || modulePath,
    });
    rows.push({ item, searchText, order: order++ });
  }

  for (const hook of catalog.hooks) {
    const name = String(hook.name ?? "");
    const moduleGroup = String(hook.moduleGroup ?? "");
    const modulePath = String(hook.modulePath ?? "");
    const description = String(hook.description ?? "");
    const id = typeof hook.id === "string" && hook.id ? hook.id : `hook:${modulePath}#${name}`;
    const searchText = [
      name,
      typeof hook.exportName === "string" ? hook.exportName : "",
      ...stringArray(hook.aliases),
      ...stringArray(hook.exportNames),
      description,
      modulePath,
      moduleGroup,
    ]
      .join(" ")
      .toLocaleLowerCase();
    const item = makeResult({
      id,
      kind: "hook",
      title: name,
      subtitle: moduleGroup ? `Hook · ${moduleGroup}` : "Hook",
      snippet: description || modulePath,
    });
    rows.push({ item, searchText, order: order++ });
  }

  for (const token of catalog.tokens) {
    const name = String(token.name ?? "");
    const value = String(token.value ?? "");
    const category = String(token.category ?? "");
    const source = String(token.source ?? "");
    const id = token.id || `token:${name}`;
    const searchText = [name, value, category, source].join(" ").toLocaleLowerCase();
    const item = makeResult({
      id,
      kind: "token",
      title: name,
      subtitle: category ? `Token · ${category}` : "Token",
      snippet: value || source,
    });
    rows.push({ item, searchText, order: order++ });
  }

  return rows;
}

const rowCache = new WeakMap<object, BuiltinSearchRow[]>();

function rowsFor(catalog: BuiltinComponentCatalog): BuiltinSearchRow[] {
  const cached = rowCache.get(catalog);
  if (cached) return cached;
  const rows = buildBuiltinRows(catalog);
  rowCache.set(catalog, rows);
  return rows;
}

const KIND_ORDER: Record<string, number> = { component: 0, hook: 1, style: 2, token: 3 };

/** 在给定内置目录中检索（纯函数，便于单测）：同分优先组件 → Hook → Token，再按目录顺序。 */
export function componentResultsFromCatalog(
  catalog: BuiltinComponentCatalog,
  query: string,
  limit = COMPONENT_SEARCH_LIMIT,
): GlobalSearchResult[] {
  const needle = query.trim().toLocaleLowerCase();
  if (!needle || limit <= 0) return [];
  const matched = rowsFor(catalog)
    .filter((row) => row.searchText.includes(needle))
    .map((row) => ({ row, rank: rankMatch(needle, row.item.title, row.searchText) }))
    .sort(
      (a, b) =>
        a.rank - b.rank ||
        (KIND_ORDER[a.row.item.kind] ?? 9) - (KIND_ORDER[b.row.item.kind] ?? 9) ||
        a.row.order - b.row.order,
    );
  return matched.slice(0, limit).map((entry) => entry.row.item);
}

let builtinCatalogPromise: Promise<BuiltinComponentCatalog> | null = null;

function loadBuiltinCatalog(): Promise<BuiltinComponentCatalog> {
  if (!builtinCatalogPromise) {
    builtinCatalogPromise = import("./componentLibrary/builtinCatalog.generated").then(
      (module) => module.BUILTIN_CATALOG as unknown as BuiltinComponentCatalog,
    );
  }
  return builtinCatalogPromise;
}

/** 按需加载内置目录并检索；加载失败按无命中处理，不影响后端结果。 */
export async function searchBuiltinComponents(
  query: string,
  limit = COMPONENT_SEARCH_LIMIT,
): Promise<GlobalSearchResult[]> {
  if (!query.trim()) return [];
  try {
    const catalog = await loadBuiltinCatalog();
    return componentResultsFromCatalog(catalog, query, limit);
  } catch {
    builtinCatalogPromise = null;
    return [];
  }
}

/**
 * 把内置目录命中合并进后端响应的 components 分组：
 * - 合并排序：匹配等级 → 外部（用户扫描来源）优先于内置 → 原顺序；
 * - 每类仍截断到 limit 条并如实维护 has_more 与 total_returned；
 * - 分组位置按 `GLOBAL_SEARCH_CATEGORIES` 固定顺序（apps 之后、agents 之前）。
 */
export function mergeComponentSearchResults(
  response: GlobalSearchResponse,
  builtinItems: GlobalSearchResult[],
  query: string,
  limit = COMPONENT_SEARCH_LIMIT,
): GlobalSearchResponse {
  const externalGroup = response.groups.find((group) => group.category === COMPONENT_SEARCH_CATEGORY);
  if (!externalGroup && builtinItems.length === 0) return response;

  // 外部扫描来源同样会收录 Provider / 边界 / 常量别名；这里只有名称可判，
  // 因此按名称口径过滤，可见性未知的图标变量不猜。
  const externalItems = (externalGroup?.items ?? []).filter(
    (item) => !nonVisualReason({ name: item.title }),
  );

  const merged = [
    ...externalItems.map((item, index) => ({
      item,
      rank: rankMatch(query, item.title, `${item.subtitle} ${item.snippet}`),
      origin: 0,
      index,
    })),
    ...builtinItems.map((item, index) => ({
      item,
      rank: rankMatch(query, item.title, `${item.subtitle} ${item.snippet}`),
      origin: 1,
      index,
    })),
  ].sort((a, b) => a.rank - b.rank || a.origin - b.origin || a.index - b.index);

  const items = merged.slice(0, Math.max(0, limit)).map((entry) => entry.item);
  const without = response.groups.filter((group) => group.category !== COMPONENT_SEARCH_CATEGORY);
  const groups = [...without];

  if (items.length > 0) {
    const componentIndex = (GLOBAL_SEARCH_CATEGORIES as readonly string[]).indexOf(COMPONENT_SEARCH_CATEGORY);
    let insertAt = without.length;
    if (componentIndex >= 0) {
      const nextIndex = without.findIndex((group) => {
        const index = (GLOBAL_SEARCH_CATEGORIES as readonly string[]).indexOf(group.category);
        return index > componentIndex;
      });
      if (nextIndex >= 0) insertAt = nextIndex;
    }
    groups.splice(insertAt, 0, {
      category: COMPONENT_SEARCH_CATEGORY,
      items,
      has_more: Boolean(externalGroup?.has_more) || merged.length > limit,
    });
  }

  const total_returned = groups.reduce((sum, group) => sum + group.items.length, 0);
  return { ...response, groups, total_returned };
}