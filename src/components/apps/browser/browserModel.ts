//! 浏览器应用的纯数据逻辑：网址展示、默认名称、视图筛选、分区看板与浏览器候选。
//! 不接触 React / Tauri，便于单测覆盖边界；组件只做编排。

import type {
  GroupColorToken,
  GroupIconKey,
  GroupPresentation,
} from "../../../lib/contracts/models/grouping";
import type { NavTarget } from "../../../lib/navigation";
import { targetDisplayLabels } from "../../../lib/appsKernel";

export type BrowserView = "all" | "favorite" | "recent";

/** 主内容筛选范围：固定视图或某个真实分区（`groupId=null` = 未分组）。 */
export type BrowserScope = BrowserView | { kind: "group"; groupId: string | null };

/** 卡片读模型：完整 URL 与展示 URL 分离，复制永远用 `url`（原始地址）。 */
export interface BrowserItem {
  id: string;
  name: string;
  /** 原始完整地址，复制/编辑/打开只用它。 */
  url: string;
  /** 完整地址的解析结果；展示不丢路径、端口与参数语义。 */
  presentation: WebsiteUrlPresentation;
  /** 展示用域名（含非默认端口，保留子域名）。 */
  host: string;
  favorite: boolean;
  lastUsedAt: string | null;
  /** 仅 url 目标：指定浏览器（application 目标 id）；null = 跟随全局默认 */
  browserTargetId: string | null;
  /** 所属分区；null = 未分组。 */
  groupId: string | null;
  /** 分区内手动排序位次；0 = 未手动排序。 */
  sortOrder: number;
}

export interface WebsiteUrlPresentation {
  /** 原始地址（唯一身份，永远不截断/脱敏）。 */
  fullUrl: string;
  /** 域名（含非默认端口）。 */
  host: string;
  /** 路径（已解析，保留百分号编码）。 */
  path: string;
  /** 常态展示：https 省略协议、首页省略末尾 `/`；不含查询与片段。 */
  displayUrl: string;
  /** 是否带查询参数（值不进入常态展示）。 */
  hasQuery: boolean;
  /** 是否带片段（值不进入常态展示）。 */
  hasFragment: boolean;
}

/** 从任意 URL 文本取 host；解析失败时原样返回（用于展示，不做安全判断）。 */
export function hostOf(raw: string): string {
  try {
    return new URL(raw).host;
  } catch {
    return raw.trim();
  }
}

/** 原始文本里的 host（保留 Unicode 域名与端口；不用于安全判断）。 */
function rawHostOf(raw: string): string {
  const match = raw
    .trim()
    .match(/^[a-z][a-z0-9+.-]*:\/\/([^/?#]+)/i);
  if (!match) return "";
  const authority = match[1];
  const at = authority.lastIndexOf("@");
  return (at >= 0 ? authority.slice(at + 1) : authority).toLowerCase();
}

/**
 * 网址展示模型：
 * - https 常态省略协议；非 https 保留 `http://` 等，避免安全语义误判；
 * - 首页省略末尾 `/`；深层路径保留；
 * - 保留子域名与非默认端口；
 * - 查询参数 / 片段不进入常态展示（避免敏感值常驻卡片），但完整地址保留；
 * - 非法 URL 原样展示，不伪造结构。
 */
export function formatWebsiteUrl(raw: string): WebsiteUrlPresentation {
  const fullUrl = raw;
  const trimmed = raw.trim();
  let parsed: URL | null = null;
  try {
    parsed = new URL(trimmed);
  } catch {
    parsed = null;
  }
  if (!parsed) {
    return {
      fullUrl,
      host: trimmed,
      path: "",
      displayUrl: trimmed,
      hasQuery: false,
      hasFragment: false,
    };
  }
  const rawHost = rawHostOf(trimmed);
  const host = rawHost || parsed.host;
  const path = parsed.pathname || "";
  const hasQuery = Boolean(parsed.search);
  const hasFragment = Boolean(parsed.hash);
  const pathForDisplay = path === "/" ? "" : path;
  const scheme =
    parsed.protocol === "https:" ? "" : `${parsed.protocol}//`;
  return {
    fullUrl,
    host,
    path,
    displayUrl: `${scheme}${host}${pathForDisplay}`,
    hasQuery,
    hasFragment,
  };
}

/** 只把未隐藏的 url 目标转成浏览器卡片；其他类型一律忽略。 */
export function toBrowserItem(target: NavTarget): BrowserItem | null {
  if (target.target_type !== "url" || target.hidden) return null;
  const presentation = formatWebsiteUrl(target.url);
  return {
    id: target.id,
    name: target.display_name,
    url: target.url,
    presentation,
    host: presentation.host,
    favorite: target.favorite,
    lastUsedAt: target.last_used_at,
    browserTargetId: target.browser_target_id || null,
    groupId: target.browser_group_id || null,
    sortOrder: target.browser_sort_order ?? 0,
  };
}

export function browserItems(targets: readonly NavTarget[]): BrowserItem[] {
  // 同名网址的展示消歧（内核纯函数，胶囊应用面板同一份）：只在同组冲突时
  // 追加路径/域名提示（如「Chatgpt · 首页」/「Chatgpt · /g/g-p-6af4…」）。
  const labels = targetDisplayLabels(targets);
  return targets
    .map(toBrowserItem)
    .filter((item): item is BrowserItem => item !== null)
    .map((item) => {
      const label = labels.get(item.id);
      return label && label !== item.name ? { ...item, name: label } : item;
    });
}

/** 最近打开：按 last_used_at 倒序；无使用记录的不进入该视图。 */
export function recentFirst(items: readonly BrowserItem[]): BrowserItem[] {
  return items
    .filter((item) => Boolean(item.lastUsedAt))
    .slice()
    .sort((a, b) => (b.lastUsedAt ?? "").localeCompare(a.lastUsedAt ?? ""));
}

/** 分区内顺序：手动位次（>0）优先，其余按名称稳定排序。 */
export function sortGroupItems(items: readonly BrowserItem[]): BrowserItem[] {
  return items.slice().sort((a, b) => {
    const ao = a.sortOrder > 0 ? a.sortOrder : Number.MAX_SAFE_INTEGER;
    const bo = b.sortOrder > 0 ? b.sortOrder : Number.MAX_SAFE_INTEGER;
    if (ao !== bo) return ao - bo;
    return a.name.localeCompare(b.name, "zh-CN");
  });
}

/** 只搜索卡片标题；网址和域名不是实际标题的备用检索字段。 */
function matchesQuery(item: BrowserItem, keyword: string): boolean {
  return item.name.toLowerCase().includes(keyword);
}

/**
 * 范围 + 搜索过滤。
 * - `all`：全部分区（分区看板自行分桶）；
 * - `favorite` / `recent`：扁平列表，保持全局排序语义；
 * - `{kind:'group'}`：只取该分区（null = 未分组），分区内按手动位次排序。
 * 视图计数由调用方基于全量计算，本函数只返回结果列表。
 */
export function filterBrowserItems(
  items: readonly BrowserItem[],
  scope: BrowserScope,
  query: string,
): BrowserItem[] {
  const keyword = query.trim().toLowerCase();
  let list: BrowserItem[];
  if (scope === "favorite") {
    list = items.filter((item) => item.favorite);
  } else if (scope === "recent") {
    list = recentFirst(items);
  } else if (scope === "all") {
    list = items.slice();
  } else {
    list = sortGroupItems(items.filter((item) => item.groupId === scope.groupId));
  }
  if (keyword) list = list.filter((item) => matchesQuery(item, keyword));
  return list;
}

export type UrlInputError = "empty" | "scheme" | "credentials" | "host";

export type ParseUrlResult =
  | { ok: true; url: string }
  | { ok: false; reason: UrlInputError };

/**
 * 归一用户输入的网址：
 * - 空 → empty；
 * - 无协议或 `www.` 开头 → 补 `https://`（只补协议，不猜路径）；
 * - 只允许 http/https，不允许 URL 内嵌账号密码。
 */
export function parseWebsiteUrl(raw: string): ParseUrlResult {
  let value = raw.trim();
  if (!value) return { ok: false, reason: "empty" };
  // 已知危险/非 HTTP scheme 直接拒绝，不能先补 https:// 再解析（那会把
  // `javascript:alert(1)` 变成合法主机名，错误原因也失真）。
  if (/^(javascript|data|file|ftp|mailto|chrome|about|blob|vbscript):/i.test(value)) {
    return { ok: false, reason: "scheme" };
  }
  if (/^www\./i.test(value)) {
    value = `https://${value}`;
  } else if (!/^[a-z][a-z0-9+.-]*:\/\//i.test(value)) {
    value = `https://${value}`;
  }
  let parsed: URL;
  try {
    parsed = new URL(value);
  } catch {
    return { ok: false, reason: "host" };
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    return { ok: false, reason: "scheme" };
  }
  if (parsed.username || parsed.password) {
    return { ok: false, reason: "credentials" };
  }
  if (!parsed.hostname) return { ok: false, reason: "host" };
  return { ok: true, url: parsed.toString() };
}

/**
 * 默认网站名：
 * - 首页：取域名主干（去掉 `www.` 与端口），首字母大写；
 * - 深层路径：取安全解析后的路径末段（如 `github.com/owner/task-dock` → `task-dock`），
 *   仅在用户未手动命名时作为建议；
 * - 中文域名 / 纯 IP 原样保留，不伪造品牌名。
 */
export function defaultWebsiteName(raw: string): string {
  const parsed = parseWebsiteUrl(raw);
  let hostname = "";
  let pathname = "";
  if (parsed.ok) {
    const url = new URL(parsed.url);
    hostname = url.hostname;
    pathname = url.pathname;
  } else {
    hostname = hostOf(raw);
  }
  // 纯 IP（IPv4/IPv6）不做「取第一段」——那会得到 "192"，不是可读名称。
  if (/^\d{1,3}(\.\d{1,3}){3}$/.test(hostname) || hostname.includes(":")) return hostname;
  const segments = pathname.split("/").filter(Boolean);
  if (segments.length > 0) {
    const last = segments[segments.length - 1];
    let decoded = last;
    try {
      decoded = decodeURIComponent(last);
    } catch {
      // 非法百分号编码：保留原样，不猜测。
    }
    const cleaned = decoded.trim();
    if (cleaned) return cleaned;
  }
  const withoutWww = hostname.replace(/^www\./i, "");
  const label = withoutWww.split(".")[0] || withoutWww;
  if (!label) return hostname;
  return label.charAt(0).toUpperCase() + label.slice(1);
}

/**
 * 可作为浏览器的应用候选：必须是已登记 application 且分类为 browser。
 * 与设置页「默认浏览器」完全同源，不把任意 EXE 当浏览器。
 */
export function browserCandidates(targets: readonly NavTarget[]): NavTarget[] {
  return targets
    .filter(
      (target) =>
        target.target_type === "application" &&
        !target.hidden &&
        target.category?.trim().toLowerCase() === "browser",
    )
    .slice()
    .sort((a, b) => a.display_name.localeCompare(b.display_name, "zh-CN"));
}

/** 视图计数：全部 / 收藏 / 最近，均来自真实字段。 */
export function browserViewCounts(items: readonly BrowserItem[]): Record<BrowserView, number> {
  return {
    all: items.length,
    favorite: items.filter((item) => item.favorite).length,
    recent: items.filter((item) => Boolean(item.lastUsedAt)).length,
  };
}

/** 左栏分区计数：真实分区 + 未分组（`null`）。 */
export function browserGroupCounts(
  items: readonly BrowserItem[],
  groups: readonly GroupPresentation[],
): Map<string | null, number> {
  const counts = new Map<string | null, number>();
  for (const group of groups) counts.set(group.id, 0);
  let ungrouped = 0;
  for (const item of items) {
    if (item.groupId && counts.has(item.groupId)) {
      counts.set(item.groupId, (counts.get(item.groupId) ?? 0) + 1);
    } else if (!item.groupId) {
      ungrouped += 1;
    } else {
      // 分区已删除但目标行还带旧 id（并发窗口）：按未分组展示，计数不丢失。
      ungrouped += 1;
    }
  }
  counts.set(null, ungrouped);
  return counts;
}

export interface BrowserGroupSection {
  /** null = 未分组（虚拟区域，不参与持久化排序）。 */
  id: string | null;
  name: string;
  iconKey: GroupIconKey;
  colorToken: GroupColorToken;
  items: BrowserItem[];
}

/**
 * 全部网址视图的分区看板：
 * - 按分区的真实 sort_order 排列，空分区也保留；
 * - 未分组固定在最后；
 * - 搜索命中数为 0 的分区仍保留标题，避免「分区突然消失」；
 * - 分区已删除但目标仍带旧 id 时，归入未分组，绝不丢卡片。
 */
export function buildBrowserGroupSections(
  items: readonly BrowserItem[],
  groups: readonly GroupPresentation[],
  query = "",
  ungroupedName = "未分组",
): BrowserGroupSection[] {
  const filtered = filterBrowserItems(items, "all", query);
  const sections: BrowserGroupSection[] = groups
    .slice()
    .sort((a, b) => a.sort_order - b.sort_order)
    .map((group) => ({
      id: group.id,
      name: group.name,
      iconKey: group.icon_key,
      colorToken: group.color_token,
      items: sortGroupItems(filtered.filter((item) => item.groupId === group.id)),
    }));
  const known = new Set(groups.map((group) => group.id));
  const ungroupedItems = sortGroupItems(
    filtered.filter((item) => !item.groupId || !known.has(item.groupId)),
  );
  sections.push({
    id: null,
    name: ungroupedName,
    iconKey: "inbox",
    colorToken: "neutral",
    items: ungroupedItems,
  });
  return sections;
}

/** 某分区（null = 未分组）的可见网址；用于页头计数与批量操作。 */
export function itemsInGroup(
  items: readonly BrowserItem[],
  groupId: string | null,
): BrowserItem[] {
  return sortGroupItems(
    items.filter((item) => {
      if (groupId === null) return !item.groupId;
      return item.groupId === groupId;
    }),
  );
}
